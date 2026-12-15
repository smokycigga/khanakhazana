import bcrypt from "bcryptjs";
import { z } from "zod";

import User from "../models/User.js";
import Outlet from "../models/Outlet.js";
import { ROLES } from "../config/constants.js";
import { protect, requirePerm } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import { writeAudit } from "../utils/audit.js";

const objectIdSchema = z.string().regex(/^[0-9a-fA-F]{24}$/, "must be a valid id");

const createSchema = z.object({
  name: z.string().trim().min(1),
  email: z.string().trim().email(),
  password: z.string().min(8),
  role: z.enum(ROLES),
  outlets: z.array(objectIdSchema).optional(),
  defaultOutlet: objectIdSchema.nullable().optional(),
  monthlySalary: z.number().min(0).optional(),
});

const updateSchema = z.object({
  name: z.string().trim().min(1).optional(),
  role: z.enum(ROLES).optional(),
  active: z.boolean().optional(),
  password: z.string().min(8).optional(),
  outlets: z.array(objectIdSchema).optional(),
  defaultOutlet: objectIdSchema.nullable().optional(),
  monthlySalary: z.number().min(0).optional(),
});

const outletsBelongToTenant = async (outlets, defaultOutlet) => {
  const ids = new Set(outlets || []);
  if (defaultOutlet) ids.add(defaultOutlet);
  if (ids.size === 0) return true;
  const count = await Outlet.countDocuments({ _id: { $in: [...ids] } });
  return count === ids.size;
};

export const listUsers = [protect, requirePerm("users:manage"), async (req, res) => {
  const users = await User.find().sort({ createdAt: 1 });
  res.json({ users: users.map((u) => u.toSafeJSON()) });
}];

export const listAssignableUsers = [protect, requirePerm("customers:read"), async (req, res) => {
  const users = await User.find({ active: true }).select("name email role active").sort({ name: 1 }).lean();
  res.json({ users });
}];

export const createUser = [protect, requirePerm("users:manage"), validate(createSchema), async (req, res) => {
  const { name, email, password, role, outlets, defaultOutlet, monthlySalary } = req.body;
  const normalisedEmail = email.toLowerCase();

  // Email is globally unique across the platform, so this check must not be
  // limited to the current business.
  const exists = await User.findOne({ email: normalisedEmail }).setOptions({ skipTenant: true });
  if (exists) {
    return res.status(409).json({ message: "A user with this email already exists" });
  }

  const uniqueOutlets = outlets ? [...new Set(outlets)] : undefined;
  if (!(await outletsBelongToTenant(uniqueOutlets, defaultOutlet))) {
    return res.status(400).json({ message: "One or more outlets do not belong to this business" });
  }

  let user;
  try {
    user = await User.create({
      name,
      email: normalisedEmail,
      role,
      passwordHash: await bcrypt.hash(password, 10),
      ...(uniqueOutlets !== undefined ? { outlets: uniqueOutlets } : {}),
      ...(defaultOutlet !== undefined ? { defaultOutlet } : {}),
      ...(monthlySalary !== undefined ? { monthlySalary } : {}),
    });
  } catch (err) {
    if (err?.code === 11000) {
      return res.status(409).json({ message: "A user with this email already exists" });
    }
    throw err;
  }

  await writeAudit({ req, action: "user.create", entity: "User", entityId: user._id });

  res.status(201).json({ user: user.toSafeJSON() });
}];

export const updateUser = [protect, requirePerm("users:manage"), validate(updateSchema), async (req, res) => {
  const user = await User.findById(req.params.id).select("+passwordHash");
  if (!user) return res.status(404).json({ message: "User not found" });

  const before = user.toSafeJSON();

  // Guardrails: the owner account cannot be demoted or deactivated by itself.
  if (user.role === "owner" && req.body.role && req.body.role !== "owner") {
    return res.status(400).json({ message: "The owner role cannot be changed" });
  }
  if (user._id.equals(req.user._id) && req.body.active === false) {
    return res.status(400).json({ message: "You cannot deactivate your own account" });
  }

  const uniqueOutlets = req.body.outlets ? [...new Set(req.body.outlets)] : undefined;
  if (!(await outletsBelongToTenant(uniqueOutlets, req.body.defaultOutlet))) {
    return res.status(400).json({ message: "One or more outlets do not belong to this business" });
  }

  if (req.body.name !== undefined) user.name = req.body.name;
  if (req.body.role !== undefined) user.role = req.body.role;
  if (req.body.active != null) user.active = req.body.active;
  if (req.body.password) user.passwordHash = await bcrypt.hash(req.body.password, 10);
  if (uniqueOutlets !== undefined) user.outlets = uniqueOutlets;
  if (req.body.defaultOutlet !== undefined) user.defaultOutlet = req.body.defaultOutlet;
  if (req.body.monthlySalary !== undefined) user.monthlySalary = req.body.monthlySalary;

  try {
    await user.save();
  } catch (err) {
    if (err?.code === 11000) {
      return res.status(409).json({ message: "A user with this email already exists" });
    }
    throw err;
  }

  await writeAudit({
    req,
    action: "user.update",
    entity: "User",
    entityId: user._id,
    before,
    after: user.toSafeJSON(),
    fields: ["name", "role", "active", "outlets", "defaultOutlet", "monthlySalary"],
  });

  res.json({ user: user.toSafeJSON() });
}];

