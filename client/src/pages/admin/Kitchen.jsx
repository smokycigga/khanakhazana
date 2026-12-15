import { useEffect, useState } from "react";
import { ChefHat, RefreshCw, ArrowRight } from "lucide-react";
import toast from "react-hot-toast";

import api, { errMsg } from "../../lib/api";
import { Badge, Button, EmptyState, PageHeader, Spinner } from "../../components/admin/ui";

const NEXT = { pending: "preparing", preparing: "ready", ready: "served" };
const NEXT_LABEL = { pending: "Start", preparing: "Ready", ready: "Served" };

const COLUMNS = [
  { id: "pending", label: "New" },
  { id: "preparing", label: "Preparing" },
  { id: "ready", label: "Ready" },
];

export default function Kitchen() {
  const [kots, setKots] = useState(null);
  const [stations, setStations] = useState([]);
  const [station, setStation] = useState("");
  const [busy, setBusy] = useState(false);

  const load = () => {
    api.get("/pos/kots", { params: station ? { station } : {} })
      .then((res) => {
        setKots(res.data.kots || []);
        setStations(res.data.stations || []);
      })
      .catch((err) => {
        toast.error(errMsg(err));
        setKots([]);
      });
  };

  useEffect(() => {
    load();
    // A kitchen board is a live screen; refresh without asking.
    const timer = setInterval(load, 15000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [station]);

  const bump = async (kot) => {
    setBusy(true);
    try {
      await api.put(`/pos/kots/${kot._id}/status`, { status: NEXT[kot.status] });
      await load();
    } catch (err) {
      toast.error(errMsg(err));
    } finally {
      setBusy(false);
    }
  };

  if (kots === null) return <Spinner />;

  const byStatus = (status) => kots.filter((kot) => kot.status === status);

  return (
    <div>
      <PageHeader
        title="Kitchen"
        subtitle="Live tickets by station. Bump a ticket as it moves along."
        actions={
          <div className="flex items-center gap-2">
            <select
              className="border border-wine-100 rounded-xl px-3 py-2 text-sm bg-white"
              value={station}
              onChange={(e) => setStation(e.target.value)}
            >
              <option value="">All stations</option>
              {stations.map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
            <Button variant="outline" onClick={load} disabled={busy}>
              <RefreshCw className="w-4 h-4" /> Refresh
            </Button>
          </div>
        }
      />

      {kots.length === 0 ? (
        <EmptyState icon="🧑‍🍳" title="No open tickets" hint="Tickets appear here the moment a bill is opened." />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {COLUMNS.map((column) => (
            <div key={column.id} className="bg-wine-50/40 rounded-2xl p-2.5">
              <div className="flex items-center justify-between px-1.5 mb-2">
                <span className="text-xs font-semibold uppercase tracking-wide text-cocoa-500">
                  {column.label}
                </span>
                <span className="text-[11px] text-cocoa-400">{byStatus(column.id).length}</span>
              </div>

              <div className="space-y-2">
                {byStatus(column.id).length === 0 && (
                  <div className="text-[11px] text-cocoa-300 text-center py-4">Nothing here</div>
                )}

                {byStatus(column.id).map((kot) => (
                  <div key={kot._id} className="bg-white rounded-xl border border-wine-100 p-3">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-sm font-semibold text-cocoa-900">{kot.orderNumber}</div>
                        <div className="text-[11px] text-cocoa-400">
                          {kot.station}
                          {kot.tableLabel ? ` · ${kot.tableLabel}` : ""}
                          {kot.captainName ? ` · ${kot.captainName}` : ""}
                        </div>
                      </div>
                      <Badge className="capitalize">{kot.orderType?.replace("_", " ") || ""}</Badge>
                    </div>

                    <div className="mt-2 space-y-0.5">
                      {kot.lines.map((line, index) => (
                        <div key={index} className="text-sm text-cocoa-700">
                          <span className="font-medium">{line.quantity}×</span> {line.name}
                          {line.variantName ? ` (${line.variantName})` : ""}
                          {line.notes && (
                            <div className="text-[11px] text-rose-600 ml-4">{line.notes}</div>
                          )}
                        </div>
                      ))}
                    </div>

                    {NEXT[kot.status] && NEXT[kot.status] !== "served" && (
                      <Button
                        variant="outline"
                        className="w-full mt-2.5"
                        onClick={() => bump(kot)}
                        disabled={busy}
                      >
                        {NEXT_LABEL[kot.status]} <ArrowRight className="w-3.5 h-3.5" />
                      </Button>
                    )}
                    {kot.status === "ready" && (
                      <Button
                        variant="ghost"
                        className="w-full mt-2.5"
                        onClick={() => bump(kot)}
                        disabled={busy}
                      >
                        <ChefHat className="w-3.5 h-3.5" /> Mark served
                      </Button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
