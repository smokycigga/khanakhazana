import { AsyncLocalStorage } from "node:async_hooks";

import mongoose from "mongoose";

// ---------------------------------------------------------------------------
// Tenancy
//
// Every document belongs to a tenant (a business). The tenant is never passed
// around as an argument — it travels with the request in AsyncLocalStorage and
// is applied to every query by a global mongoose plugin.
//
// That choice matters: a developer who forgets to filter by tenant gets a
// filtered query anyway. The alternative — an explicit `tenant` argument on
// every call — fails open the first time someone forgets, and leaks one shop's
// customers into another's screen.
//
// This module must be imported before any model is compiled, which is why every
// model file imports it on its first line.
// ---------------------------------------------------------------------------

export const tenantStore = new AsyncLocalStorage();

export const tenantContext = () => tenantStore.getStore() || {};
export const currentTenantId = () => tenantContext().tenantId || null;
export const currentOutletId = () => tenantContext().outletId || null;

export const runWithContext = (context, fn) => tenantStore.run(context, fn);

// Query middleware names. Anything that reads or writes documents by filter.
const SCOPED_OPERATIONS =
  /^(find|findOne|findOneAndUpdate|findOneAndDelete|findOneAndReplace|count|countDocuments|estimatedDocumentCount|updateOne|updateMany|replaceOne|deleteOne|deleteMany|distinct|exists)/;

const tenantObjectId = (value) => {
  try {
    return new mongoose.Types.ObjectId(String(value));
  } catch {
    return null;
  }
};

export const tenancyPlugin = (schema, options = {}) => {
  // Root collections opt out: Tenant itself, and anything explicitly marked.
  // Checked on both the plugin options and the schema options, because mongoose
  // passes schema options through and they are easy to miss.
  if (options.tenantless || schema.options?.tenantless) return;

  schema.add({
    tenant: { type: mongoose.Schema.Types.ObjectId, ref: "Tenant", index: true },
  });

  // Reads, updates and deletes: constrain the filter.
  schema.pre(SCOPED_OPERATIONS, function scopeByTenant() {
    const id = currentTenantId();
    if (!id) return;
    if (this.getOptions?.().skipTenant) return;
    this.where({ tenant: id });
  });

  // New documents inherit (and cannot override) the request's tenant.
  schema.pre("save", function assignTenant(next) {
    const id = currentTenantId();
    if (id) this.tenant = id;
    // Outlet is stamped only on schemas that declare it, so a chain's orders,
    // tables and invoices land on the right branch without every controller
    // remembering to pass it.
    if (!this.outlet && schema.path("outlet")) {
      const outlet = currentOutletId();
      if (outlet) this.outlet = outlet;
    }
    next();
  });

  schema.pre("insertMany", function assignTenantMany(next, docs) {
    const id = currentTenantId();
    const outlet = currentOutletId();
    for (const doc of docs) {
      if (id) doc.tenant = id;
      if (outlet && schema.path("outlet") && !doc.outlet) doc.outlet = outlet;
    }
    next();
  });

  // Aggregation bypasses query filters entirely, so the match has to be
  // prepended to the pipeline or every aggregate would span all tenants.
  schema.pre("aggregate", function scopeAggregate(next) {
    const id = currentTenantId();
    if (!id || this.options?.skipTenant) return next();

    const objectId = tenantObjectId(id);
    if (!objectId) return next();

    this.pipeline().unshift({ $match: { tenant: objectId } });
    next();
  });
};

// Register once, for every schema compiled from here on.
if (!mongoose.plugin.tenancyRegistered) {
  mongoose.plugin(tenancyPlugin);
  mongoose.plugin.tenancyRegistered = true;
}
