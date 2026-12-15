import { useEffect, useState } from "react";
import { Plus, Pencil, Trash2, Wallet, TrendingUp } from "lucide-react";
import toast from "react-hot-toast";

import api, { errMsg } from "../../lib/api";
import { inr, fmtDate } from "../../lib/format";
import {
  Badge, Button, ConfirmButton, EmptyState, Field, inputCls, Modal, PageHeader,
  Spinner, StatCard, TableWrap, Td, Th,
} from "../../components/admin/ui";
import { useAuth } from "../../store/AuthContext";

const EMPTY = { name: "", code: "", phone: "", incentivePercent: "", incentiveFlat: "", notes: "" };

export default function Captains() {
  const { can } = useAuth();
  const writable = can("captains:write");

  const [captains, setCaptains] = useState(null);
  const [performance, setPerformance] = useState([]);
  const [modalOpen, setModalOpen] = useState(false);
  const [editId, setEditId] = useState(null);
  const [form, setForm] = useState(EMPTY);
  const [saving, setSaving] = useState(false);

  const [detail, setDetail] = useState(null);
  const [incentives, setIncentives] = useState(null);

  const load = () => {
    api.get("/captains")
      .then((res) => setCaptains(res.data.captains || []))
      .catch((err) => {
        toast.error(errMsg(err));
        setCaptains([]);
      });
    api.get("/captains/performance")
      .then((res) => setPerformance(res.data.performance || []))
      .catch(() => setPerformance([]));
  };

  useEffect(() => {
    load();
  }, []);

  const openCreate = () => {
    setEditId(null);
    setForm(EMPTY);
    setModalOpen(true);
  };

  const openEdit = (captain) => {
    setEditId(captain._id);
    setForm({
      name: captain.name || "",
      code: captain.code || "",
      phone: captain.phone || "",
      incentivePercent: String(captain.incentivePercent ?? ""),
      incentiveFlat: String(captain.incentiveFlat ?? ""),
      notes: captain.notes || "",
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
        incentivePercent: Number(form.incentivePercent) || 0,
        incentiveFlat: Number(form.incentiveFlat) || 0,
        notes: form.notes,
      };
      if (editId) await api.put(`/captains/${editId}`, payload);
      else await api.post("/captains", payload);
      toast.success(editId ? "Captain updated" : "Captain added");
      setModalOpen(false);
      load();
    } catch (err) {
      toast.error(errMsg(err));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (captain) => {
    try {
      const { data } = await api.delete(`/captains/${captain._id}`);
      toast.success(data.archived ? "Archived — has incentive history" : "Captain deleted");
      load();
    } catch (err) {
      toast.error(errMsg(err));
    }
  };

  const settle = async (captain) => {
    try {
      const { data } = await api.post("/captains/incentives/settle", { captainId: captain._id });
      toast.success(data.settled ? `Settled ${inr(data.amount)}` : "Nothing to settle");
      load();
      if (detail?._id === captain._id) openDetail(captain);
    } catch (err) {
      toast.error(errMsg(err));
    }
  };

  const openDetail = async (captain) => {
    setDetail(captain);
    setIncentives(null);
    try {
      const { data } = await api.get(`/captains/${captain._id}/incentives`);
      setIncentives(data);
    } catch (err) {
      toast.error(errMsg(err));
      setIncentives({ incentives: [], totals: { accrued: 0, paid: 0, count: 0 } });
    }
  };

  if (captains === null) return <Spinner />;

  const totalAccrued = captains.reduce((sum, captain) => sum + (captain.incentives?.accrued || 0), 0);
  const totalPaid = captains.reduce((sum, captain) => sum + (captain.incentives?.paid || 0), 0);

  return (
    <div>
      <PageHeader
        title="Captains"
        subtitle="Floor staff, their tabs, and what they have earned."
        actions={writable && <Button onClick={openCreate}><Plus className="w-4 h-4" /> Add captain</Button>}
      />

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-6">
        <StatCard label="Captains" value={captains.length} sub="on the floor" />
        <StatCard label="Unpaid incentive" value={inr(totalAccrued)} sub="accrued, not settled" tone={totalAccrued > 0 ? "warn" : "default"} />
        <StatCard label="Paid out" value={inr(totalPaid)} sub="settled" />
        <StatCard label="Tabs opened" value={captains.reduce((sum, c) => sum + (c.incentives?.orders || 0), 0)} sub="with a captain" />
      </div>

      {captains.length === 0 ? (
        <EmptyState
          icon="🧑‍💼"
          title="No captains yet"
          hint="Add a captain, give them an incentive rule, then assign them to tables on the counter screen."
        />
      ) : (
        <TableWrap>
          <thead>
            <tr>
              <Th>Captain</Th>
              <Th>Incentive rule</Th>
              <Th>Tabs</Th>
              <Th>Accrued</Th>
              <Th>Paid</Th>
              <Th className="text-right">Actions</Th>
            </tr>
          </thead>
          <tbody>
            {captains.map((captain) => (
              <tr key={captain._id}>
                <Td label="Captain">
                  <div className="font-medium text-cocoa-900">
                    {captain.name}
                    {!captain.active && <Badge className="ml-2">archived</Badge>}
                  </div>
                  <div className="text-[11px] text-cocoa-400">
                    {captain.code || "—"}{captain.phone ? ` · ${captain.phone}` : ""}
                  </div>
                </Td>
                <Td label="Incentive rule">
                  <span className="text-cocoa-600 text-sm">
                    {captain.incentivePercent ? `${captain.incentivePercent}%` : "—"}
                    {captain.incentiveFlat ? ` + ${inr(captain.incentiveFlat)}` : ""}
                    {!captain.incentivePercent && !captain.incentiveFlat ? "not set" : ""}
                  </span>
                </Td>
                <Td label="Tabs">{captain.incentives?.orders || 0}</Td>
                <Td label="Accrued">
                  <span className={captain.incentives?.accrued ? "font-semibold text-amber-600" : "text-cocoa-400"}>
                    {inr(captain.incentives?.accrued || 0)}
                  </span>
                </Td>
                <Td label="Paid">{inr(captain.incentives?.paid || 0)}</Td>
                <Td className="text-right whitespace-nowrap">
                  <div className="inline-flex items-center gap-1">
                    <button
                      onClick={() => openDetail(captain)}
                      className="p-1.5 rounded-lg hover:bg-wine-50 text-cocoa-500"
                      title="Incentive history"
                    >
                      <TrendingUp className="w-4 h-4" />
                    </button>
                    {writable && captain.incentives?.accrued > 0 && (
                      <Button variant="outline" onClick={() => settle(captain)}>
                        <Wallet className="w-3.5 h-3.5" /> Settle
                      </Button>
                    )}
                    {writable && (
                      <>
                        <button
                          onClick={() => openEdit(captain)}
                          className="p-1.5 rounded-lg hover:bg-wine-50 text-cocoa-500"
                          title="Edit"
                        >
                          <Pencil className="w-4 h-4" />
                        </button>
                        <ConfirmButton
                          onConfirm={() => remove(captain)}
                          confirmLabel="Delete?"
                          className="p-1.5 rounded-lg hover:bg-rose-50 text-rose-500"
                          title="Delete"
                        >
                          <Trash2 className="w-4 h-4" />
                        </ConfirmButton>
                      </>
                    )}
                  </div>
                </Td>
              </tr>
            ))}
          </tbody>
        </TableWrap>
      )}

      {performance.length > 0 && (
        <div className="mt-8">
          <h3 className="text-sm font-semibold text-cocoa-900 mb-2">Sales by captain (last 30 days)</h3>
          <TableWrap>
            <thead>
              <tr>
                <Th>Captain</Th>
                <Th>Tabs</Th>
                <Th>Sales</Th>
                <Th>Guests</Th>
                <Th>Average bill</Th>
              </tr>
            </thead>
            <tbody>
              {performance.map((row) => (
                <tr key={row.captainId}>
                  <Td label="Captain">{row.name}</Td>
                  <Td label="Tabs">{row.orders}</Td>
                  <Td label="Sales">{inr(row.sales)}</Td>
                  <Td label="Guests">{row.guests}</Td>
                  <Td label="Average">{inr(row.avgBill)}</Td>
                </tr>
              ))}
            </tbody>
          </TableWrap>
        </div>
      )}

      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title={editId ? "Edit captain" : "Add captain"}>
        <form onSubmit={save} className="grid grid-cols-2 gap-3">
          <Field label="Name" span={2}>
            <input className={inputCls} value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} required />
          </Field>
          <Field label="Code">
            <input className={inputCls} value={form.code} onChange={(e) => setForm((f) => ({ ...f, code: e.target.value }))} placeholder="Optional" />
          </Field>
          <Field label="Phone">
            <input className={inputCls} value={form.phone} onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))} placeholder="Optional" />
          </Field>
          <Field label="Incentive %" hint="Of net sales, before tax">
            <input type="number" min="0" max="100" step="0.1" className={inputCls} value={form.incentivePercent} onChange={(e) => setForm((f) => ({ ...f, incentivePercent: e.target.value }))} placeholder="0" />
          </Field>
          <Field label="Flat per bill" hint="Added on top of the percentage">
            <input type="number" min="0" step="1" className={inputCls} value={form.incentiveFlat} onChange={(e) => setForm((f) => ({ ...f, incentiveFlat: e.target.value }))} placeholder="0" />
          </Field>
          <div className="col-span-2 flex justify-end gap-2 pt-2">
            <Button variant="ghost" onClick={() => setModalOpen(false)}>Cancel</Button>
            <Button type="submit" disabled={saving}>{saving ? "Saving…" : "Save"}</Button>
          </div>
        </form>
      </Modal>

      <Modal open={!!detail} onClose={() => setDetail(null)} title={`Incentives — ${detail?.name || ""}`} wide>
        {incentives === null ? (
          <Spinner />
        ) : incentives.incentives.length === 0 ? (
          <p className="text-sm text-cocoa-500">No incentive earned yet.</p>
        ) : (
          <>
            <div className="flex gap-4 mb-3 text-sm">
              <span className="text-cocoa-600">Accrued <strong className="text-amber-600">{inr(incentives.totals.accrued)}</strong></span>
              <span className="text-cocoa-600">Paid <strong>{inr(incentives.totals.paid)}</strong></span>
              <span className="text-cocoa-400">{incentives.totals.count} entries</span>
            </div>
            <TableWrap>
              <thead>
                <tr>
                  <Th>Earned</Th>
                  <Th>Order</Th>
                  <Th>Net sales</Th>
                  <Th>Rule</Th>
                  <Th>Amount</Th>
                  <Th>Status</Th>
                </tr>
              </thead>
              <tbody>
                {incentives.incentives.map((row) => (
                  <tr key={row._id}>
                    <Td label="Earned">{fmtDate(row.earnedAt)}</Td>
                    <Td label="Order">{row.orderNumber}</Td>
                    <Td label="Net sales">{inr(row.baseAmount)}</Td>
                    <Td label="Rule">
                      {row.percent ? `${row.percent}%` : ""}
                      {row.flat ? ` + ${inr(row.flat)}` : ""}
                    </Td>
                    <Td label="Amount"><span className="font-medium">{inr(row.amount)}</span></Td>
                    <Td label="Status"><Badge>{row.status}</Badge></Td>
                  </tr>
                ))}
              </tbody>
            </TableWrap>
            {writable && incentives.totals.accrued > 0 && (
              <div className="flex justify-end mt-3">
                <Button onClick={() => settle(detail)}>
                  <Wallet className="w-4 h-4" /> Settle {inr(incentives.totals.accrued)}
                </Button>
              </div>
            )}
          </>
        )}
      </Modal>
    </div>
  );
}
