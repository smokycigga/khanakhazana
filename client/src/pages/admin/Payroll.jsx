import { useEffect, useState } from "react";
import { RefreshCw, Banknote, Check } from "lucide-react";
import toast from "react-hot-toast";

import api, { errMsg } from "../../lib/api";
import { inr } from "../../lib/format";
import {
  Badge, Button, EmptyState, Field, inputCls, Modal, PageHeader,
  Spinner, StatCard, TableWrap, Td, Th,
} from "../../components/admin/ui";
import { useAuth } from "../../store/AuthContext";

const thisMonth = () => new Date().toISOString().slice(0, 7);

export default function Payroll() {
  const { can } = useAuth();
  const writable = can("finance:write");

  const [month, setMonth] = useState(thisMonth());
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);

  const [editRow, setEditRow] = useState(null);
  const [form, setForm] = useState({ baseSalary: "", deductions: "", advance: "", notes: "" });

  const load = () => {
    api.get("/payroll", { params: { month } })
      .then((res) => setData(res.data))
      .catch((err) => {
        toast.error(errMsg(err));
        setData({ rows: [], totals: { staff: 0, net: 0, unpaid: 0 } });
      });
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [month]);

  const generate = async () => {
    setBusy(true);
    try {
      const res = await api.post("/payroll/generate", { month });
      toast.success(`${res.data.created} payslip(s) prepared`);
      load();
    } catch (err) {
      toast.error(errMsg(err));
    } finally {
      setBusy(false);
    }
  };

  const openEdit = (row) => {
    setEditRow(row);
    setForm({
      baseSalary: String(row.baseSalary ?? ""),
      deductions: String(row.deductions ?? ""),
      advance: String(row.advance ?? ""),
      notes: row.notes || "",
    });
  };

  const save = async (event) => {
    event.preventDefault();
    setBusy(true);
    try {
      await api.put(`/payroll/${editRow._id}`, {
        baseSalary: Number(form.baseSalary) || 0,
        deductions: Number(form.deductions) || 0,
        advance: Number(form.advance) || 0,
        notes: form.notes,
      });
      toast.success("Payslip updated");
      setEditRow(null);
      load();
    } catch (err) {
      toast.error(errMsg(err));
    } finally {
      setBusy(false);
    }
  };

  const payAll = async () => {
    const drafts = (data?.rows || []).filter((row) => row.status === "draft");
    if (drafts.length === 0) return toast.error("Nothing unpaid");

    setBusy(true);
    try {
      const res = await api.post("/payroll/pay", { ids: drafts.map((row) => row._id) });
      toast.success(`${res.data.paid} payslip(s) paid — ${inr(res.data.amount)}`);
      load();
    } catch (err) {
      toast.error(errMsg(err));
    } finally {
      setBusy(false);
    }
  };

  if (!data) return <Spinner />;

  const drafts = data.rows.filter((row) => row.status === "draft");

  return (
    <div>
      <PageHeader
        title="Payroll"
        subtitle="Monthly payslips. Captain incentives are pulled from the incentive ledger, so nothing is paid twice."
        actions={
          <div className="flex items-center gap-2">
            <input
              type="month"
              className={`${inputCls} w-auto`}
              value={month}
              onChange={(e) => setMonth(e.target.value)}
            />
            {writable && (
              <>
                <Button variant="outline" onClick={generate} disabled={busy}>
                  <RefreshCw className="w-4 h-4" /> {busy ? "Working…" : "Generate"}
                </Button>
                <Button onClick={payAll} disabled={busy || drafts.length === 0}>
                  <Banknote className="w-4 h-4" /> Pay {drafts.length || ""}
                </Button>
              </>
            )}
          </div>
        }
      />

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-6">
        <StatCard label="Payslips" value={data.totals.staff} sub={month} />
        <StatCard label="Net payroll" value={inr(data.totals.net)} sub="this month" />
        <StatCard label="Unpaid" value={inr(data.totals.unpaid)} sub="draft" tone={data.totals.unpaid ? "warn" : "default"} />
        <StatCard label="Paid" value={inr(data.totals.net - data.totals.unpaid)} sub="settled" />
      </div>

      {data.rows.length === 0 ? (
        <EmptyState
          icon="🧾"
          title="No payslips for this month"
          hint="Set a monthly salary on a user, then press Generate. Captain incentives earned this month are added automatically."
        />
      ) : (
        <TableWrap>
          <thead>
            <tr>
              <Th>Name</Th><Th>Base</Th><Th>Incentive</Th><Th>Deductions</Th><Th>Advance</Th>
              <Th>Net pay</Th><Th>Status</Th><Th className="text-right">Actions</Th>
            </tr>
          </thead>
          <tbody>
            {data.rows.map((row) => (
              <tr key={row._id}>
                <Td label="Name"><span className="font-medium text-cocoa-900">{row.name}</span></Td>
                <Td label="Base">{inr(row.baseSalary)}</Td>
                <Td label="Incentive">
                  <span className={row.incentive ? "text-emerald-600" : "text-cocoa-400"}>{inr(row.incentive)}</span>
                </Td>
                <Td label="Deductions">{inr(row.deductions)}</Td>
                <Td label="Advance">{inr(row.advance)}</Td>
                <Td label="Net pay"><span className="font-semibold">{inr(row.netPay)}</span></Td>
                <Td label="Status">
                  <Badge className={row.status === "paid" ? "bg-emerald-50 text-emerald-700" : ""}>{row.status}</Badge>
                </Td>
                <Td className="text-right">
                  {writable && row.status === "draft" && (
                    <Button variant="ghost" onClick={() => openEdit(row)}>Adjust</Button>
                  )}
                  {row.status === "paid" && (
                    <span className="text-[11px] text-cocoa-400 inline-flex items-center gap-1">
                      <Check className="w-3.5 h-3.5" /> settled
                    </span>
                  )}
                </Td>
              </tr>
            ))}
          </tbody>
        </TableWrap>
      )}

      <Modal open={!!editRow} onClose={() => setEditRow(null)} title={`Adjust — ${editRow?.name || ""}`}>
        <form onSubmit={save} className="grid grid-cols-2 gap-3">
          <Field label="Base salary" span={2}>
            <input type="number" min="0" className={inputCls} value={form.baseSalary}
              onChange={(e) => setForm((f) => ({ ...f, baseSalary: e.target.value }))} />
          </Field>
          <Field label="Deductions">
            <input type="number" min="0" className={inputCls} value={form.deductions}
              onChange={(e) => setForm((f) => ({ ...f, deductions: e.target.value }))} placeholder="0" />
          </Field>
          <Field label="Advance already taken">
            <input type="number" min="0" className={inputCls} value={form.advance}
              onChange={(e) => setForm((f) => ({ ...f, advance: e.target.value }))} placeholder="0" />
          </Field>
          <Field label="Note" span={2}>
            <input className={inputCls} value={form.notes}
              onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))} placeholder="Optional" />
          </Field>
          <div className="col-span-2 flex justify-end gap-2 pt-2">
            <Button variant="ghost" onClick={() => setEditRow(null)}>Cancel</Button>
            <Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save"}</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
