import { useEffect, useMemo, useState } from "react";
import { Plus, Pencil, Trash2, Building2, TrendingUp } from "lucide-react";
import toast from "react-hot-toast";

import api, { errMsg } from "../../lib/api";
import { inr } from "../../lib/format";
import {
  Badge, Button, ConfirmButton, EmptyState, Field, inputCls, Modal, PageHeader,
  Spinner, StatCard, TableWrap, Td, Th,
} from "../../components/admin/ui";
import { useAuth } from "../../store/AuthContext";

const EMPTY = { name: "", code: "", phone: "", city: "" };

const rangeStart = () => {
  const date = new Date();
  date.setDate(date.getDate() - 30);
  return date.toISOString().slice(0, 10);
};

export default function Outlets() {
  const { can } = useAuth();
  const writable = can("outlets:write");

  const [outlets, setOutlets] = useState(null);
  const [report, setReport] = useState(null);
  const [range, setRange] = useState({ from: rangeStart(), to: new Date().toISOString().slice(0, 10) });

  const [modalOpen, setModalOpen] = useState(false);
  const [editId, setEditId] = useState(null);
  const [form, setForm] = useState(EMPTY);
  const [saving, setSaving] = useState(false);

  const load = () => {
    api.get("/outlets")
      .then((res) => setOutlets(res.data.outlets || []))
      .catch((err) => {
        toast.error(errMsg(err));
        setOutlets([]);
      });

    api.get("/outlets/consolidated", { params: range })
      .then((res) => setReport(res.data))
      .catch(() => setReport(null));
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [range]);

  const totals = useMemo(() => {
    if (!outlets) return { count: 0, sales: 0 };
    return {
      count: outlets.length,
      sales: outlets.reduce((sum, outlet) => sum + (outlet.stats?.sales || 0), 0),
    };
  }, [outlets]);

  const openCreate = () => {
    setEditId(null);
    setForm(EMPTY);
    setModalOpen(true);
  };

  const openEdit = (outlet) => {
    setEditId(outlet._id);
    setForm({
      name: outlet.name || "",
      code: outlet.code || "",
      phone: outlet.phone || "",
      city: outlet.address?.city || "",
    });
    setModalOpen(true);
  };

  const save = async (event) => {
    event.preventDefault();
    setSaving(true);
    try {
      const payload = {
        name: form.name.trim(),
        code: form.code.trim(),
        phone: form.phone.trim(),
        address: { city: form.city.trim() },
      };
      if (editId) await api.put(`/outlets/${editId}`, payload);
      else await api.post("/outlets", payload);
      toast.success(editId ? "Outlet updated" : "Outlet added");
      setModalOpen(false);
      load();
    } catch (err) {
      toast.error(errMsg(err));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (outlet) => {
    try {
      const { data } = await api.delete(`/outlets/${outlet._id}`);
      toast.success(data.archived ? "Archived — it has trading history" : "Outlet deleted");
      load();
    } catch (err) {
      toast.error(errMsg(err));
    }
  };

  const switchTo = (outlet) => {
    localStorage.setItem("cs_outlet", outlet._id);
    window.location.reload();
  };

  if (outlets === null) return <Spinner />;

  const rangeLabel = `${range.from} → ${range.to}`;

  return (
    <div>
      <PageHeader
        title="Outlets"
        subtitle="Every branch under this business, and how each one is trading."
        actions={writable && <Button onClick={openCreate}><Plus className="w-4 h-4" /> Add outlet</Button>}
      />

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-6">
        <StatCard label="Outlets" value={totals.count} sub="branches" />
        <StatCard label={`Sales (${rangeLabel})`} value={inr(report?.totals?.sales ?? totals.sales)} sub="all outlets" />
        <StatCard label={`Orders (${rangeLabel})`} value={report?.totals?.orders ?? 0} sub="all outlets" />
        <StatCard
          label="Best outlet"
          value={report?.byOutlet?.[0]?.name || "—"}
          sub={report?.byOutlet?.[0] ? inr(report.byOutlet[0].sales) : ""}
        />
      </div>

      {outlets.length === 0 ? (
        <EmptyState
          icon="🏬"
          title="Only one outlet so far"
          hint="Add a branch to keep separate books for each restaurant while sharing one menu and one customer list."
        />
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 mb-8">
          {outlets.map((outlet) => (
            <div key={outlet._id} className="bg-white border border-wine-100 rounded-2xl p-4">
              <div className="flex items-start justify-between">
                <div>
                  <div className="font-semibold text-cocoa-900 flex items-center gap-1.5">
                    <Building2 className="w-4 h-4 text-wine-700" /> {outlet.name}
                  </div>
                  <div className="text-[11px] text-cocoa-400 mt-0.5">
                    {outlet.code || "—"}
                    {outlet.address?.city ? ` · ${outlet.address.city}` : ""}
                  </div>
                </div>
                {outlet.isDefault && <Badge className="bg-wine-50 text-wine-700">default</Badge>}
              </div>

              <div className="mt-3 grid grid-cols-2 gap-2 text-sm">
                <div>
                  <div className="text-[10px] uppercase tracking-wide text-cocoa-400">Orders</div>
                  <div className="font-medium">{outlet.stats?.orders || 0}</div>
                </div>
                <div>
                  <div className="text-[10px] uppercase tracking-wide text-cocoa-400">Sales</div>
                  <div className="font-medium">{inr(outlet.stats?.sales || 0)}</div>
                </div>
              </div>

              <div className="flex items-center gap-1 mt-3">
                <Button variant="outline" onClick={() => switchTo(outlet)}>Work here</Button>
                {writable && (
                  <>
                    <button
                      onClick={() => openEdit(outlet)}
                      className="p-1.5 rounded-lg hover:bg-wine-50 text-cocoa-500"
                      title="Edit"
                    >
                      <Pencil className="w-4 h-4" />
                    </button>
                    <ConfirmButton
                      onConfirm={() => remove(outlet)}
                      confirmLabel="Delete?"
                      className="p-1.5 rounded-lg hover:bg-rose-50 text-rose-500"
                      title="Delete"
                    >
                      <Trash2 className="w-4 h-4" />
                    </ConfirmButton>
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
        <h3 className="text-sm font-semibold text-cocoa-900 flex items-center gap-1.5">
          <TrendingUp className="w-4 h-4" /> Consolidated across outlets
        </h3>
        <div className="flex items-center gap-2">
          <input
            type="date"
            className={inputCls}
            value={range.from}
            onChange={(e) => setRange((r) => ({ ...r, from: e.target.value }))}
          />
          <span className="text-cocoa-400 text-sm">to</span>
          <input
            type="date"
            className={inputCls}
            value={range.to}
            onChange={(e) => setRange((r) => ({ ...r, to: e.target.value }))}
          />
        </div>
      </div>

      {!report || report.byOutlet.length === 0 ? (
        <p className="text-sm text-cocoa-500">No sales in this period.</p>
      ) : (
        <TableWrap>
          <thead>
            <tr>
              <Th>Outlet</Th>
              <Th>Orders</Th>
              <Th>Sales</Th>
              <Th>Guests</Th>
              <Th>Average bill</Th>
            </tr>
          </thead>
          <tbody>
            {report.byOutlet.map((row) => (
              <tr key={row.outletId || row.name}>
                <Td label="Outlet">
                  <span className="font-medium text-cocoa-900">{row.name}</span>
                  {row.code ? <span className="text-[11px] text-cocoa-400 ml-1.5">{row.code}</span> : null}
                </Td>
                <Td label="Orders">{row.orders}</Td>
                <Td label="Sales">{inr(row.sales)}</Td>
                <Td label="Guests">{row.guests}</Td>
                <Td label="Average">{inr(row.averageBill)}</Td>
              </tr>
            ))}
            <tr className="bg-wine-50/40">
              <Td><strong>Total</strong></Td>
              <Td>{report.totals.orders}</Td>
              <Td><strong>{inr(report.totals.sales)}</strong></Td>
              <Td>{report.totals.guests}</Td>
              <Td>—</Td>
            </tr>
          </tbody>
        </TableWrap>
      )}

      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title={editId ? "Edit outlet" : "Add outlet"}>
        <form onSubmit={save} className="grid grid-cols-2 gap-3">
          <Field label="Name" span={2}>
            <input className={inputCls} value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} required placeholder="Sweet Crumbs — Patia" />
          </Field>
          <Field label="Code">
            <input className={inputCls} value={form.code} onChange={(e) => setForm((f) => ({ ...f, code: e.target.value }))} placeholder="PAT" />
          </Field>
          <Field label="Phone">
            <input className={inputCls} value={form.phone} onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))} placeholder="Optional" />
          </Field>
          <Field label="City" span={2}>
            <input className={inputCls} value={form.city} onChange={(e) => setForm((f) => ({ ...f, city: e.target.value }))} placeholder="Bhubaneswar" />
          </Field>
          <div className="col-span-2 flex justify-end gap-2 pt-2">
            <Button variant="ghost" onClick={() => setModalOpen(false)}>Cancel</Button>
            <Button type="submit" disabled={saving}>{saving ? "Saving…" : "Save"}</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
