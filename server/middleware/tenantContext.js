import jwt from "jsonwebtoken";

import Tenant from "../models/Tenant.js";
import { runWithContext } from "../models/base.js";

// ---------------------------------------------------------------------------
// Resolving which business a request belongs to.
//
// Three ways in, in priority order:
//   1. A bearer token — the tenant is in the JWT, so an authenticated request
//      can never be pointed at another business by a header.
//   2. An explicit slug: x-tenant header or ?tenant= query.
//   3. A subdomain: shop.example.com -> "shop".
//
// The resolved tenant is put into AsyncLocalStorage for the rest of the
// request, where the tenancy plugin reads it and filters every query.
// ---------------------------------------------------------------------------

// Slug lookups happen on every public storefront request, so they are cached.
// A 60s TTL keeps a tenant rename visible quickly while removing the cost from
// the hot path.
const slugCache = new Map();
const activeTenantCache = new Map();
const CACHE_TTL_MS = 60_000;
const MAX_CACHE_ENTRIES = 500;
const IPV4_HOST = /^\d{1,3}(\.\d{1,3}){3}$/;
const OBJECT_ID_RE = /^[0-9a-fA-F]{24}$/;

const setBoundedCache = (cache, key, value) => {
  if (cache.has(key)) cache.delete(key);
  cache.set(key, value);
  if (cache.size > MAX_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) cache.delete(oldestKey);
  }
};

export const clearTenantCache = () => {
  slugCache.clear();
  activeTenantCache.clear();
  tenantCountCache = { value: null, at: 0 };
};

const slugFromHost = (host = "") => {
  const name = String(host).split(":")[0].toLowerCase();
  // localhost, IPv4 addresses (e.g. 127.0.0.1), and bare hosts have no subdomain to read.
  if (!name || IPV4_HOST.test(name)) return "";
  const parts = name.split(".");
  if (parts.length < 3) return "";
  // Treat www and api as platform hosts, not shops.
  if (["www", "api", "app"].includes(parts[0])) return "";
  return parts[0];
};

const tenantBySlug = async (slug) => {
  if (!slug) return null;

  const cached = slugCache.get(slug);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.tenant;

  const tenant = await Tenant.findOne({ slug, active: true }).select("_id slug name").lean();
  setBoundedCache(slugCache, slug, { tenant, at: Date.now() });
  return tenant;
};

const isTenantActive = async (tenantId) => {
  const key = String(tenantId || "");
  if (!OBJECT_ID_RE.test(key)) return false;

  const cached = activeTenantCache.get(key);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.active;

  const active = Boolean(await Tenant.exists({ _id: key, active: true }));
  setBoundedCache(activeTenantCache, key, { active, at: Date.now() });
  return active;
};

const tokenPayload = (req) => {
  const header = req.headers.authorization || "";
  if (!header.startsWith("Bearer ")) return null;
  try {
    return jwt.verify(header.slice(7), process.env.JWT_SECRET);
  } catch {
    // An invalid token is not this middleware's problem: protect rejects it
    // with a proper 401. Falling through means an anonymous request.
    return null;
  }
};

// A tenant id that matches nothing. Used when a request arrives with no way to
// tell which business it belongs to, on a platform that has businesses: the
// query is then scoped to this id and returns nothing, instead of returning
// every business's catalogue. On a single-tenant install with no tenants in the
// database the sentinel is never applied, so existing behaviour is unchanged.
export const NO_TENANT = "000000000000000000000000";

let tenantCountCache = { value: null, at: 0 };
const platformHasTenants = async () => {
  // Only a positive answer is cached. Caching "no tenants yet" would pin the
  // platform into single-tenant behaviour for a minute after the very first
  // business signs up — which is exactly when the sentinel must start working.
  if (tenantCountCache.value === true && Date.now() - tenantCountCache.at < CACHE_TTL_MS) {
    return true;
  }
  const exists = await Tenant.exists({});
  if (exists) {
    tenantCountCache = { value: true, at: Date.now() };
    return true;
  }
  return false;
};

export const resolveTenant = async (req, res, next) => {
  try {
    const context = { tenantId: null, outletId: null, userId: null, unresolved: false };

    const payload = tokenPayload(req);
    if (payload) {
      if (payload.tenant) {
        const active = await isTenantActive(payload.tenant);
        if (active) {
          context.tenantId = String(payload.tenant);
        } else {
          // Deactivated or missing tenant: lock to NO_TENANT so it cannot fall
          // back to an x-tenant header/query or run unscoped queries.
          context.tenantId = NO_TENANT;
          context.unresolved = true;
        }
      }
      const tokenOutlet = payload.outlet ? String(payload.outlet) : "";
      context.outletId = OBJECT_ID_RE.test(tokenOutlet) ? tokenOutlet : null;
      context.userId = payload.id || null;
    }

    if (!context.tenantId) {
      const slug = String(
        req.headers["x-tenant"] || req.query.tenant || slugFromHost(req.headers.host) || ""
      )
        .trim()
        .toLowerCase();

      const tenant = await tenantBySlug(slug);
      if (tenant) context.tenantId = String(tenant._id);
    }

    // The explicit outlet header wins over the outlet baked into the token, so
    // a chain manager can switch branches without logging in again. Only accept
    // well-formed ObjectIds here so base.js never CastErrors on bad headers;
    // auth.js rejects invalid x-outlet headers with 400/403.
    const headerOutlet = req.headers["x-outlet"] ? String(req.headers["x-outlet"]).trim() : "";
    if (headerOutlet) {
      context.outletId = OBJECT_ID_RE.test(headerOutlet) ? headerOutlet : null;
    }

    if (!context.tenantId && (await platformHasTenants())) {
      context.tenantId = NO_TENANT;
      context.unresolved = true;
    }

    req.tenantId = context.tenantId;
    req.outletId = context.outletId;
    req.tenantUnresolved = context.unresolved;

    runWithContext(context, () => next());
  } catch (err) {
    next(err);
  }
};

// For routes that write on behalf of the public — a storefront order with no
// resolvable tenant must be refused rather than written into a nameless bucket.
//
// Only an *unresolved* context is rejected. On a platform that has no tenants
// at all (a fresh install, or the test suite) there is nothing to resolve, and
// refusing would make single-tenant use impossible.
export const requireTenant = (req, res, next) => {
  if (req.tenantUnresolved) {
    return res.status(400).json({
      message: "This request needs a business context. Pass ?tenant=<slug>, the x-tenant header, or use the business subdomain.",
    });
  }
  next();
};
