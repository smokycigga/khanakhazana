import api from "./api";

// ---------------------------------------------------------------------------
// Offline order queue.
//
// The rule that makes this safe: every queued order carries a clientRef, and
// the server treats that ref as an idempotency key. A till that retries the
// same bill five times across a flaky connection produces exactly one order.
//
// Storage is localStorage rather than IndexedDB because a counter queues a
// handful of bills, not thousands, and synchronous reads make the banner
// trivially correct. If this ever needs to hold days of orders, move it.
// ---------------------------------------------------------------------------

const QUEUE_KEY = "cs_offline_orders";
const listeners = new Set();
let syncing = false;

const read = () => {
  try {
    const parsed = JSON.parse(localStorage.getItem(QUEUE_KEY) || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

const write = (entries) => {
  localStorage.setItem(QUEUE_KEY, JSON.stringify(entries));
  for (const listener of listeners) listener();
};

export const isOnline = () => (typeof navigator === "undefined" ? true : navigator.onLine !== false);

export const listQueue = () => read();
export const queueLength = () => read().length;

/** Subscribe to queue changes and connectivity. Returns an unsubscribe fn. */
export const subscribe = (listener) => {
  listeners.add(listener);
  const onOnline = () => listener();
  const onOffline = () => listener();
  window.addEventListener("online", onOnline);
  window.addEventListener("offline", onOffline);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("online", onOnline);
    window.removeEventListener("offline", onOffline);
  };
};

const newRef = () => {
  if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
  return `ref-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
};

export const enqueueOrder = (payload) => {
  const outletId = typeof localStorage !== "undefined" ? localStorage.getItem("cs_outlet") || null : null;
  const entry = {
    clientRef: newRef(),
    payload,
    outletId,
    queuedAt: new Date().toISOString(),
    attempts: 0,
  };
  write([...read(), entry]);
  return entry;
};

export const clearQueue = () => write([]);

/**
 * Push queued orders to the server.
 *
 * A 4xx (other than 401/403) means the payload itself is wrong — retrying
 * forever would jam the queue behind one bad bill, so those are dropped and
 * reported. Auth failures (401/403), offline errors, 5xx, and timeouts stay
 * queued so re-authenticating or reconnecting syncs them.
 */
export const syncQueue = async () => {
  if (syncing) return { synced: 0, failed: 0, remaining: read().length };
  const entries = read();
  if (entries.length === 0) return { synced: 0, failed: 0, remaining: 0 };

  syncing = true;
  const batchRefs = new Set(entries.map((entry) => entry.clientRef));
  const remaining = [];
  let synced = 0;
  let failed = 0;

  try {
    for (const entry of entries) {
      try {
        const config = entry.outletId ? { headers: { "x-outlet": entry.outletId } } : undefined;
        await api.post("/pos/orders", { ...entry.payload, clientRef: entry.clientRef }, config);
        synced += 1;
      } catch (err) {
        const status = err?.response?.status;
        if (status && status >= 400 && status < 500 && status !== 401 && status !== 403) {
          failed += 1;
          continue;
        }
        remaining.push({ ...entry, attempts: entry.attempts + 1 });
      }
    }

    // Preserve any new bills queued while this sync batch was awaiting network.
    const newlyQueued = read().filter((entry) => !batchRefs.has(entry.clientRef));
    write([...remaining, ...newlyQueued]);
    return { synced, failed, remaining: remaining.length + newlyQueued.length };
  } finally {
    syncing = false;
  }
};

// Auto-sync the moment connectivity returns.
if (typeof window !== "undefined") {
  window.addEventListener("online", () => {
    if (queueLength() > 0) {
      syncQueue().catch(() => {});
    }
  });
}
