import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { z } from "zod";

import User from "../models/User.js";
import Tenant from "../models/Tenant.js";
import Outlet from "../models/Outlet.js";
import Setting from "../models/Setting.js";
import { runWithContext } from "../models/base.js";
import { clearTenantCache } from "../middleware/tenantContext.js";
import { validate } from "../middleware/validate.js";
import { protect } from "../middleware/auth.js";

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

// Onboarding: one call creates the business, its first outlet, the owner
// account and a settings document. The tenant is created first, then everything
// else is written inside its context so the documents are stamped with it.
const registerSchema = z.object({
  businessName: z.string().min(2).max(120),
  slug: z
    .string()
    .min(2)
    .max(32)
    .regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/, "Use lowercase letters, numbers and hyphens only"),
  name: z.string().min(2).max(120),
  email: z.string().email(),
  password: z.string().min(8, "Password must be at least 8 characters"),
  phone: z.string().max(20).optional(),
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(8, "Password must be at least 8 characters"),
});

// Best-effort brute-force guard (per instance; serverless instances vary).
const ATTEMPT_WINDOW_MS = 10 * 60 * 1000;
const failedAttempts = new Map();

const pruneExpiredAttempts = (now = Date.now()) => {
  if (failedAttempts.size <= 500) return;
  for (const [key, entry] of failedAttempts) {
    if (now - entry.at >= ATTEMPT_WINDOW_MS) failedAttempts.delete(key);
  }
};

const tooManyAttempts = (email) => {
  const entry = failedAttempts.get(email);
  if (!entry) return false;
  if (Date.now() - entry.at >= ATTEMPT_WINDOW_MS) {
    failedAttempts.delete(email);
    return false;
  }
  return entry.count >= 8;
};

const recordFailure = (email) => {
  const now = Date.now();
  pruneExpiredAttempts(now);
  const entry = failedAttempts.get(email);
  if (entry && now - entry.at < ATTEMPT_WINDOW_MS) {
    entry.count += 1;
  } else {
    failedAttempts.set(email, { count: 1, at: now });
  }
};

export const login = [validate(loginSchema), async (req, res) => {
  const email = req.body.email.trim().toLowerCase();
  const { password } = req.body;

  if (tooManyAttempts(email)) {
    return res.status(429).json({ message: "Too many attempts. Try again in 10 minutes." });
  }

  // Deliberately unscoped: the whole point of logging in is to find out which
  // business this person belongs to. A tenant-scoped lookup here can never
  // match, because the request has no tenant yet.
  const user = await User.findOne({ email })
    .select("+passwordHash")
    .setOptions({ skipTenant: true });
  if (!user || !user.active) {
    recordFailure(email);
    return res.status(401).json({ message: "Invalid email or password" });
  }

  const ok = await bcrypt.compare(password, user.passwordHash);
  if (!ok) {
    recordFailure(email);
    return res.status(401).json({ message: "Invalid email or password" });
  }

  if (user.tenant) {
    const tenant = await Tenant.findById(user.tenant).select("active").lean();
    if (!tenant || !tenant.active) {
      return res.status(403).json({ message: "This business account is inactive" });
    }
  }

  failedAttempts.delete(email);

  const token = jwt.sign(
    {
      id: user._id,
      role: user.role,
      // The tenant is in the token, not in a header, so an authenticated
      // request cannot be pointed at another business.
      tenant: user.tenant ? String(user.tenant) : null,
      outlet: user.defaultOutlet ? String(user.defaultOutlet) : null,
    },
    process.env.JWT_SECRET,
    { expiresIn: "7d" }
  );

  res.json({ token, user: user.toSafeJSON() });
}];

export const register = [validate(registerSchema), async (req, res) => {
  const { businessName, name, email, password, phone } = req.body;
  const slug = req.body.slug.toLowerCase().trim();
  const normalisedEmail = email.toLowerCase().trim();

  if (await Tenant.exists({ slug })) {
    return res.status(409).json({ message: "That business URL is already taken" });
  }
  if (await User.exists({ email: normalisedEmail }).setOptions({ skipTenant: true })) {
    return res.status(409).json({ message: "An account with this email already exists" });
  }

  const tenant = await Tenant.create({
    name: businessName.trim(),
    slug,
    ownerEmail: normalisedEmail,
    phone: phone || "",
    plan: "trial",
    trialEndsAt: new Date(Date.now() + 14 * 864e5),
  });

  // Everything else is written inside the tenant's context, so the plugin
  // stamps it automatically. Roll back the tenant if provisioning fails so an
  // aborted signup never leaves an orphaned slug behind.
  let outlet;
  let user;
  try {
    ({ outlet, user } = await runWithContext({ tenantId: String(tenant._id) }, async () => {
      const firstOutlet = await Outlet.create({
        name: businessName.trim(),
        isDefault: true,
        phone: phone || "",
      });
      const owner = await User.create({
        name: name.trim(),
        email: normalisedEmail,
        passwordHash: await bcrypt.hash(password, 10),
        role: "owner",
        defaultOutlet: firstOutlet._id,
      });
      // Create the settings document now rather than lazily on first read, so a
      // brand-new business never shares a half-built settings state.
      await Setting.getSettings();
      return { outlet: firstOutlet, user: owner };
    }));
  } catch (err) {
    await Promise.allSettled([
      Outlet.deleteMany({ tenant: tenant._id }).setOptions({ skipTenant: true }),
      User.deleteMany({ tenant: tenant._id }).setOptions({ skipTenant: true }),
      Setting.deleteMany({ tenant: tenant._id }).setOptions({ skipTenant: true }),
      Tenant.deleteOne({ _id: tenant._id }),
    ]);
    if (err?.code === 11000) {
      return res.status(409).json({ message: "An account or business URL with these details already exists" });
    }
    throw err;
  }

  clearTenantCache();

  const token = jwt.sign(
    { id: user._id, role: user.role, tenant: String(tenant._id), outlet: String(outlet._id) },
    process.env.JWT_SECRET,
    { expiresIn: "7d" }
  );

  res.status(201).json({
    token,
    user: user.toSafeJSON(),
    tenant: { _id: tenant._id, name: tenant.name, slug: tenant.slug, plan: tenant.plan },
    outlet: { _id: outlet._id, name: outlet.name },
  });
}];

export const me = [protect, (req, res) => {
  res.json({ user: req.user.toSafeJSON() });
}];

export const changePassword = [protect, validate(changePasswordSchema), async (req, res) => {
  const user = await User.findById(req.user._id).select("+passwordHash");
  const ok = await bcrypt.compare(req.body.currentPassword, user.passwordHash);
  if (!ok) {
    return res.status(401).json({ message: "Current password is incorrect" });
  }
  user.passwordHash = await bcrypt.hash(req.body.newPassword, 10);
  await user.save();
  res.json({ message: "Password updated" });
}];

