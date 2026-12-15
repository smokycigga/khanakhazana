import { useEffect, useState } from "react";
import { Plug, RefreshCw, Upload, AlertTriangle, CheckCircle2 } from "lucide-react";
import toast from "react-hot-toast";

import api, { errMsg } from "../../lib/api";
import { inr, fmtDateTime } from "../../lib/format";
import {
  Badge, Button, Field, inputCls, Modal, PageHeader, Spinner, StatCard,
  TableWrap, Td, Th,
} from "../../components/admin/ui";
import { useAuth } from "../../store/AuthContext";

const PROVIDERS = [
  { id: "zomato", label: "Zomato" },
  { id: "swiggy", label: "Swiggy" },
];

const EMPTY_PROVIDER = { enabled: false, storeId: "", secret: "", commissionPercent: 0, pushUrl: "" };

export default function Aggregator() {
  const { can } = useAuth();
  const configurable = can("settings:write");

  const [integrations, setIntegrations] = useState(null);
  const [orders, setOrders] = useState(null);
  const [summary, setSummary] = useState(null);
  const [saving, setSaving] = useState(false);

  const [reconcileFor, setReconcileFor] = useState(null);
  const [paste, setPaste] = useState("");
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = () => {
    api.get("/settings")
      .then((res) => setIntegrations(res.data.settings.integrations || {}))
      .catch(() => setIntegrations({}));

    api.get("/aggregator/orders")
      .then((res) => {
        setOrders(res.data.orders || []);
        setSummary(res.data.summary || null);
      })
      .catch((err) => {
        toast.error(errMsg(err));
        setOrders([]);
      });
  };

  useEffect(() => {
    load();
  }, []);

  const configFor = (provider) => ({ ...EMPTY_PROVIDER, ...(integrations?.[provider] || {}) });

  const update = (provider, key, value) =>
    setIntegrations((current) => ({
      ...current,
      [provider]: { ...configFor(provider), [key]: value },
    }));

  const save = async () => {
    setSaving(true);
    try {
      const payload = {};
      for (const provider of PROVIDERS) {
        const config = configFor(provider.id);
        payload[provider.id] = {
          ...config,
          commissionPercent: Number(config.commissionPercent) || 0,
        };
      }
      await api.put("/settings", { integrations: payload });
      toast.success("Integration settings saved");
    } catch (err) {
      toast.error(errMsg(err));
    } finally {
      setSaving(false);
    }
  };

  const runReconcile = async () => {
    setBusy(true);
    try {
      // Accept "orderId,gross,commission,net" per line, or JSON array.
      let lines;
      const text = paste.trim();
      if (text.startsWith("[")) {
        lines = JSON.parse(text);
      } else {
        lines = text
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean)
          .filter((line) => !/^order/i.test(line))
          .map((line) => {
            const [externalOrderId, grossAmount, commission, netPayout] = line.split(",").map((part) => part.trim());
            return {
              externalOrderId,
              grossAmount: Number(grossAmount) || 0,
              commission: Number(commission) || 0,
              netPayout: Number(netPayout) || 0,
            };
          });
      }

      if (!lines.length) {
        toast.error("Nothing to reconcile");
        return;
      }

      const { data } = await api.post(`/aggregator/${reconcileFor}/settlements`, { lines });
      setResult(data);
      toast.success(`${data.settlement.totals.orders} line(s) reconciled`);
      load();
    } catch (err) {
      toast.error(errMsg(err));
    } finally {
      setBusy(false);
    }
  };

  if (integrations === null) return <Spinner />;

  return (
    <div>
      <PageHeader
        title="Zomato &amp; Swiggy"
        subtitle="Order ingestion, menu sync and payout reconciliation."
        actions={
          configurable && (
            <Button onClick={save} disabled={saving}>{saving ? "Saving…" : "Save settings"}</Button>
          )
        }
      />

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-6">
        <StatCard label="Aggregator orders" value={summary?.orders ?? 0} sub="imported" />
        <StatCard label="Gross" value={inr(summary?.gross || 0)} sub="before commission" />
        <StatCard label="Commission" value={inr(summary?.commission || 0)} sub="platform cut" tone="warn" />
        <StatCard label="Net" value={inr((summary?.gross || 0) - (summary?.commission || 0))} sub="your payout" />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 mb-8">
        {PROVIDERS.map((provider) => {
          const config = configFor(provider.id);
          return (
            <div key={provider.id} className="bg-white border border-wine-100 rounded-2xl p-5">
              <div className="flex items-center justify-between mb-3">
                <div className="flex items-center gap-2">
                  <Plug className="w-4 h-4 text-wine-700" />
                  <h3 className="text-sm font-semibold text-cocoa-900">{provider.label}</h3>
                  <Badge className={config.enabled ? "bg-emerald-50 text-emerald-700" : ""}>
                    {config.enabled ? "live" : "off"}
                  </Badge>
                </div>
                <label className="inline-flex items-center gap-2 text-xs text-cocoa-500">
                  <input
                    type="checkbox"
                    checked={!!config.enabled}
                    disabled={!configurable}
                    onChange={(e) => update(provider.id, "enabled", e.target.checked)}
                  />
                  Enabled
                </label>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <Field label="Store id">
                  <input
                    className={inputCls}
                    value={config.storeId}
                    disabled={!configurable}
                    onChange={(e) => update(provider.id, "storeId", e.target.value)}
                    placeholder="From the partner dashboard"
                  />
                </Field>
                <Field label="Commission %">
                  <input
                    type="number"
                    min="0"
                    max="100"
                    step="0.1"
                    className={inputCls}
                    value={config.commissionPercent}
                    disabled={!configurable}
                    onChange={(e) => update(provider.id, "commissionPercent", e.target.value)}
                  />
                </Field>
                <Field label="Webhook secret" span={2} hint="Signs every inbound order. Without it, ingestion refuses to run.">
                  <input
                    type="password"
                    className={inputCls}
                    value={config.secret}
                    disabled={!configurable}
                    onChange={(e) => update(provider.id, "secret", e.target.value)}
                    placeholder="Shared key"
                  />
                </Field>
                <Field label="Menu push URL" span={2} hint="Leave blank to download the menu payload and upload it yourself.">
                  <input
                    className={inputCls}
                    value={config.pushUrl}
                    disabled={!configurable}
                    onChange={(e) => update(provider.id, "pushUrl", e.target.value)}
                    placeholder="https://…"
                  />
                </Field>
              </div>

              <div className="mt-3 rounded-xl bg-wine-50/60 px-3 py-2 text-[11px] text-cocoa-600 font-mono break-all">
                POST /api/aggregator/{provider.id}/webhook
              </div>

              <div className="flex gap-2 mt-3">
                <Button variant="outline" onClick={() => setReconcileFor(provider.id)}>
                  <Upload className="w-4 h-4" /> Reconcile payout
                </Button>
                <Button
                  variant="ghost"
                  onClick={async () => {
                    try {
                      const { data } = await api.get(`/aggregator/${provider.id}/menu`);
                      toast.success(`${data.count} items · ${data.unmapped} without an id`);
                    } catch (err) {
                      toast.error(errMsg(err));
                    }
                  }}
                >
                  <RefreshCw className="w-4 h-4" /> Menu preview
                </Button>
              </div>
            </div>
          );
        })}
      </div>

      <h3 className="text-sm font-semibold text-cocoa-900 mb-2">Imported orders</h3>
      {orders === null ? (
        <Spinner />
      ) : orders.length === 0 ? (
        <p className="text-sm text-cocoa-500">
          No aggregator orders yet. Once a provider is enabled and its webhook is live, orders land here automatically.
        </p>
      ) : (
        <TableWrap>
          <thead>
            <tr>
              <Th>Order</Th>
              <Th>Provider</Th>
              <Th>External id</Th>
              <Th>Total</Th>
              <Th>Commission</Th>
              <Th>Status</Th>
              <Th>Received</Th>
            </tr>
          </thead>
          <tbody>
            {orders.map((order) => (
              <tr key={order._id}>
                <Td label="Order">{order.orderNumber}</Td>
                <Td label="Provider"><Badge className="capitalize">{order.aggregator?.provider}</Badge></Td>
                <Td label="External id">
                  <span className="font-mono text-[11px] text-cocoa-500">{order.aggregator?.externalOrderId}</span>
                </Td>
                <Td label="Total">{inr(order.grandTotal)}</Td>
                <Td label="Commission">{inr(order.aggregator?.commissionAmount || 0)}</Td>
                <Td label="Status"><Badge className="capitalize">{order.status?.replace("_", " ")}</Badge></Td>
                <Td label="Received">
                  <span className="text-[11px] text-cocoa-400">{fmtDateTime(order.createdAt)}</span>
                </Td>
              </tr>
            ))}
          </tbody>
        </TableWrap>
      )}

      <Modal
        open={!!reconcileFor}
        onClose={() => {
          setReconcileFor(null);
          setResult(null);
          setPaste("");
        }}
        title={`Reconcile ${reconcileFor || ""} payout`}
        wide
      >
        {result ? (
          <div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-4">
              <StatCard label="Lines" value={result.settlement.totals.orders} />
              <StatCard label="Gross" value={inr(result.settlement.totals.gross)} />
              <StatCard
                label="Commission variance"
                value={inr(result.settlement.totals.commissionVariance)}
                tone={Math.abs(result.settlement.totals.commissionVariance) > 0.5 ? "bad" : "good"}
              />
              <StatCard
                label="Missing from payout"
                value={result.settlement.totals.missingFromPayout}
                tone={result.settlement.totals.missingFromPayout ? "bad" : "good"}
              />
            </div>

            {Math.abs(result.settlement.totals.commissionVariance) > 0.5 && (
              <div className="flex items-start gap-2 rounded-xl bg-rose-50 border border-rose-200 px-3 py-2 mb-3">
                <AlertTriangle className="w-4 h-4 text-rose-600 mt-0.5 shrink-0" />
                <p className="text-[12px] text-rose-700">
                  The platform charged {inr(result.settlement.totals.commissionVariance)} more (or less) commission than
                  the configured rate. Raise it with your account manager.
                </p>
              </div>
            )}

            {result.settlement.totals.missingFromPayout === 0 && (
              <div className="flex items-start gap-2 rounded-xl bg-emerald-50 border border-emerald-200 px-3 py-2 mb-3">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 mt-0.5 shrink-0" />
                <p className="text-[12px] text-emerald-700">Every order you recorded appears on the payout sheet.</p>
              </div>
            )}

            <TableWrap>
              <thead>
                <tr>
                  <Th>External id</Th>
                  <Th>Order</Th>
                  <Th>Expected</Th>
                  <Th>Paid</Th>
                  <Th>Variance</Th>
                  <Th>Status</Th>
                </tr>
              </thead>
              <tbody>
                {result.settlement.lines.map((line) => (
                  <tr key={line.externalOrderId}>
                    <Td label="External id">
                      <span className="font-mono text-[11px]">{line.externalOrderId}</span>
                    </Td>
                    <Td label="Order">{line.orderNumber || "—"}</Td>
                    <Td label="Expected">{inr(line.expectedPayout)}</Td>
                    <Td label="Paid">{inr(line.netPayout)}</Td>
                    <Td label="Variance">
                      <span className={Math.abs(line.payoutVariance) > 0.5 ? "text-rose-600 font-medium" : ""}>
                        {inr(line.payoutVariance)}
                      </span>
                    </Td>
                    <Td label="Status"><Badge>{line.status}</Badge></Td>
                  </tr>
                ))}
              </tbody>
            </TableWrap>

            {result.missingFromPayout.length > 0 && (
              <div className="mt-4">
                <h4 className="text-xs font-semibold uppercase tracking-wide text-cocoa-400 mb-1.5">
                  Recorded but not on the payout sheet
                </h4>
                <div className="text-[12px] text-cocoa-600 space-y-0.5">
                  {result.missingFromPayout.map((row) => (
                    <div key={row.orderNumber}>
                      {row.orderNumber} · <span className="font-mono">{row.externalOrderId}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        ) : (
          <>
            <p className="text-[12px] text-cocoa-500 mb-2">
              Paste the payout sheet, one line per order:{" "}
              <code className="text-[11px]">orderId,gross,commission,net</code>
            </p>
            <textarea
              className={`${inputCls} font-mono text-[12px]`}
              rows={8}
              value={paste}
              onChange={(e) => setPaste(e.target.value)}
              placeholder={"ZOM-1001,500,90,410\nZOM-1002,750,135,615"}
            />
            <div className="flex justify-end gap-2 mt-3">
              <Button variant="ghost" onClick={() => setReconcileFor(null)}>Cancel</Button>
              <Button onClick={runReconcile} disabled={busy}>
                {busy ? "Checking…" : "Reconcile"}
              </Button>
            </div>
          </>
        )}
      </Modal>
    </div>
  );
}
