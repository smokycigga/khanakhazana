import jwt from "jsonwebtoken";
import User from "../models/User.js";
import Outlet from "../models/Outlet.js";
import { currentTenantId, tenantContext } from "../models/base.js";
import { PERMISSIONS } from "./permissions.js";

const OBJECT_ID_RE = /^[0-9a-fA-F]{24}$/;

// Verifies the JWT and loads the user (server-enforced, PRD §20).
export const protect = async (req, res, next) => {
  try {
    const header = req.headers.authorization || "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : null;

    if (!token) {
      return res.status(401).json({ message: "Not authenticated" });
    }

    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const user = await User.findById(decoded.id);

    if (!user || !user.active) {
      return res.status(401).json({ message: "Account not found or deactivated" });
    }

    if (user.tenant && currentTenantId() && String(user.tenant) !== String(currentTenantId())) {
      return res.status(401).json({ message: "Invalid or expired session" });
    }

    // Switching outlet is allowed per request, but only into an active outlet
    // belonging to this tenant that this person is allowed to access.
    const requestedOutlet = req.headers["x-outlet"] ? String(req.headers["x-outlet"]).trim() : "";
    if (requestedOutlet) {
      if (!OBJECT_ID_RE.test(requestedOutlet)) {
        return res.status(400).json({ message: "Invalid outlet id" });
      }
      if (!user.canSeeOutlet(requestedOutlet)) {
        return res.status(403).json({ message: "You do not have access to this outlet" });
      }
      const outletExists = await Outlet.exists({
        _id: requestedOutlet,
        active: true,
        ...(user.tenant ? { tenant: user.tenant } : {}),
      });
      if (!outletExists) {
        return res.status(403).json({ message: "You do not have access to this outlet" });
      }
    } else if (req.outletId && user.outlets?.length > 0 && !user.canSeeOutlet(req.outletId)) {
      // Token carries a stale outlet after user's outlet list was restricted; fall back safely.
      const fallback = user.defaultOutlet && user.canSeeOutlet(user.defaultOutlet)
        ? String(user.defaultOutlet)
        : String(user.outlets[0]);
      req.outletId = fallback;
      const ctx = tenantContext();
      if (ctx) ctx.outletId = fallback;
    }

    req.user = user;
    next();
  } catch (err) {
    return res.status(401).json({ message: "Invalid or expired session" });
  }
};

// For routes that are public but widen what they return for a signed-in user
// (GET /categories?all=1). A missing or bad token is not an error here — the
// caller is simply treated as anonymous. Verifying the token rather than
// trusting the presence of the header matters: the previous check was
// `Boolean(req.headers.authorization)`, so "Bearer nonsense" was enough to
// read the shop's hidden categories.
export const optionalProtect = async (req, res, next) => {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : null;
  if (!token) return next();

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const user = await User.findById(decoded.id);
    if (
      user &&
      user.active &&
      (!user.tenant || !currentTenantId() || String(user.tenant) === String(currentTenantId()))
    ) {
      req.user = user;
    }
  } catch {
    // Deliberately silent: the request proceeds as anonymous.
  }
  next();
};

// Checks the user's role against the permission matrix.
export const requirePerm = (perm) => (req, res, next) => {
  const allowed = PERMISSIONS[perm];
  if (!allowed) {
    return res.status(500).json({ message: `Unknown permission: ${perm}` });
  }
  if (!req.user || !allowed.includes(req.user.role)) {
    return res.status(403).json({ message: "You do not have permission to do this" });
  }
  next();
};

