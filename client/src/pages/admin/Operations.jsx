import { useEffect, useState } from "react";
import { Lock, Star, CalendarDays, Plus } from "lucide-react";
import toast from "react-hot-toast";

import api, { errMsg } from "../../lib/api";
import { inr, fmtDate, todayStr } from "../../lib/format";
import {
  Badge, Button, EmptyState, Field, inputCls, Modal, PageHeader,
  Spinner, StatCard, TableWrap, Td, Th,
} from "../../components/admin/ui";

const TABS = [
  { id: "close", label: "Day close", icon: Lock },
  { id: "feedback", label: "Feedback", icon: Star },
  { id: "reservations", label: "Reservations", icon: CalendarDays },
];

export default function Operations() {
  const [tab, setTab] = useState("close");

  return (
    <div>
      <PageHeader title="Operations" subtitle="End of day, guest feedback and the reservation book." />

      <div className="flex items-center gap-1 mb-5 border-b border-wine-100">
        {TABS.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            onClick={() => setTab(id)}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2.5 text-sm font-medium border-b-2 -mb-px ${
              tab === id ? "border-wine-700 text-wine-800" : "border-transparent text-cocoa-500"
            }`}
          >
            <Icon className="w-4 h-4" /> {label}
          </button>
        ))}
      </div>

      {tab === "close" && <DayCloseTab />}
      {tab === "feedback" && <FeedbackTab />}
      {tab === "reservations" && <ReservationsTab />}
    </div>
  );
}

// ---------------------------------------------------------------------------
function DayCloseTab() {
  const [preview, setPreview] = useState(null);
  const [history, setHistory] = useState([]);
  const [form, setForm] = useState({ openingFloat: "0", countedCash: "", notes: "" });
  const [busy, setBusy] = useState(false);

  const load = () => {
    api.get("/day-close/preview").then((res) => setPreview(res.data)).catch(() => setPreview(null));
    api.get("/day-close").then((res) => setHistory(res.data.closes || [])).catch(() => setHistory([]));
  };

  useEffect(() => { load(); }, []);

  const close = async () => {
    setBusy(true);
    try {
      await api.post("/day-close", {
        openingFloat: Number(form.openingFloat) || 0,
        countedCash: Number(form.countedCash) || 0,
        notes: form.notes,
      });
      toast.success("Day closed");
      setForm({ openingFloat: "0", countedCash: "", notes: "" });
      load();
    } catch (err) {
      toast.error(errMsg(err));
    } finally {
      setBusy(false);
    }
  };

  if (!preview) return <Spinner />;

  const expected = (Number(form.openingFloat) || 0) + (preview.byMethod?.cash || 0) - (preview.cashExpenses || 0);
  const variance = (Number(form.countedCash) || 0) - expected;

  return (
    <>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-5">
        <StatCard label="Orders" value={preview.orders} sub={preview.businessDate} />
        <StatCard label="Gross sales" value={inr(preview.grossSales)} sub={`discount ${inr(preview.discounts)}`} />
        <StatCard label="Collected" value={inr(preview.collected)} sub="all methods" />
        <StatCard label="Cash in drawer" value={inr(preview.byMethod?.cash || 0)} sub="from recorded payments" />
      </div>

      {preview.closed ? (
        <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-4 py-3 text-sm text-emerald-800 mb-4">
          Today is already closed. Variance recorded:{" "}
          <strong>{inr(preview.existing?.variance || 0)}</strong>
        </div>
      ) : (
        <div className="bg-white border border-wine-100 rounded-2xl p-4 mb-5">
          <h3 className="text-sm font-semibold text-cocoa-900 mb-3">Cash up</h3>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <Field label="Opening float">
              <input type="number" min="0" className={inputCls} value={form.openingFloat}
                onChange={(e) => setForm((f) => ({ ...f, openingFloat: e.target.value }))} />
            </Field>
            <Field label="Counted cash" hint="What is actually in the drawer">
              <input type="number" min="0" className={inputCls} value={form.countedCash}
                onChange={(e) => setForm((f) => ({ ...f, countedCash: e.target.value }))} />
            </Field>
            <Field label="Notes">
              <input className={inputCls} value={form.notes}
                onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))} placeholder="Optional" />
            </Field>
          </div>

          <div className="flex flex-wrap items-center gap-4 mt-3 text-sm">
            <span className="text-cocoa-600">Expected <strong>{inr(expected)}</strong></span>
            <span className={variance === 0 ? "text-emerald-600" : variance > 0 ? "text-amber-600" : "text-rose-600"}>
              Variance <strong>{inr(variance)}</strong>
            </span>
            <Button onClick={close} disabled={busy || form.countedCash === ""} className="ml-auto">
              <Lock className="w-4 h-4" /> {busy ? "Closing…" : "Close day"}
            </Button>
          </div>
        </div>
      )}

      <h3 className="text-sm font-semibold text-cocoa-900 mb-2">Recent closes</h3>
      {history.length === 0 ? (
        <p className="text-sm text-cocoa-500">Nothing closed yet.</p>
      ) : (
        <TableWrap>
          <thead>
            <tr><Th>Date</Th><Th>Orders</Th><Th>Sales</Th><Th>Expected cash</Th><Th>Counted</Th><Th>Variance</Th></tr>
          </thead>
          <tbody>
            {history.map((row) => (
              <tr key={row._id}>
                <Td label="Date">{row.businessDate}</Td>
                <Td label="Orders">{row.orders}</Td>
                <Td label="Sales">{inr(row.grossSales)}</Td>
                <Td label="Expected">{inr(row.expectedCash)}</Td>
                <Td label="Counted">{inr(row.countedCash)}</Td>
                <Td label="Variance">
                  <span className={row.variance === 0 ? "" : row.variance > 0 ? "text-amber-600" : "text-rose-600"}>
                    {inr(row.variance)}
                  </span>
                </Td>
              </tr>
            ))}
          </tbody>
        </TableWrap>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
function FeedbackTab() {
  const [summary, setSummary] = useState(null);
  const [feedbacks, setFeedbacks] = useState(null);

  useEffect(() => {
    api.get("/feedback/summary").then((res) => setSummary(res.data)).catch(() => setSummary(null));
    api.get("/feedback").then((res) => setFeedbacks(res.data.feedbacks || [])).catch(() => setFeedbacks([]));
  }, []);

  if (!summary || feedbacks === null) return <Spinner />;

  return (
    <>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-5">
        <StatCard
          label="NPS"
          value={summary.nps.score == null ? "—" : summary.nps.score}
          sub={`${summary.nps.responses} responses`}
          tone={summary.nps.score >= 50 ? "good" : summary.nps.score < 0 ? "bad" : "default"}
        />
        <StatCard label="Promoters" value={summary.nps.promoters} sub="score 9–10" />
        <StatCard label="Detractors" value={summary.nps.detractors} sub="score 0–6" />
        <StatCard label="Food rating" value={summary.averages.food ?? "—"} sub="out of 5" />
      </div>

      {summary.detractors.length > 0 && (
        <div className="rounded-xl bg-rose-50 border border-rose-200 p-4 mb-5">
          <h3 className="text-sm font-semibold text-rose-800 mb-2">Worth reading first</h3>
          <div className="space-y-1.5">
            {summary.detractors.map((row) => (
              <div key={row.orderNumber} className="text-[12px] text-rose-700">
                <strong>{row.score}/10</strong> · {row.comment}{" "}
                <span className="text-rose-400">({row.orderNumber})</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {feedbacks.length === 0 ? (
        <EmptyState icon="⭐" title="No feedback yet" hint="Guests reach the feedback form from the table QR or a message after their order." />
      ) : (
        <TableWrap>
          <thead>
            <tr><Th>When</Th><Th>Order</Th><Th>Score</Th><Th>Sentiment</Th><Th>Comment</Th></tr>
          </thead>
          <tbody>
            {feedbacks.map((row) => (
              <tr key={row._id}>
                <Td label="When">{fmtDate(row.createdAt)}</Td>
                <Td label="Order">{row.orderNumber}</Td>
                <Td label="Score">{row.score ?? "—"}</Td>
                <Td label="Sentiment"><Badge>{row.sentiment || "—"}</Badge></Td>
                <Td label="Comment"><span className="text-[12px] text-cocoa-600">{row.comment || "—"}</span></Td>
              </tr>
            ))}
          </tbody>
        </TableWrap>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
function ReservationsTab() {
  const [rows, setRows] = useState(null);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ name: "", phone: "", date: todayStr(), time: "19:30", guests: "2", notes: "" });
  const [saving, setSaving] = useState(false);

  const load = () => {
    api.get("/reservations", { params: { date: form.date } })
      .then((res) => setRows(res.data.reservations || []))
      .catch(() => setRows([]));
  };

  // Reload when the date changes; load() closes over form.date only.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [form.date]);

  const save = async (event) => {
    event.preventDefault();
    setSaving(true);
    try {
      await api.post("/reservations", {
        name: form.name, phone: form.phone, date: form.date, time: form.time,
        guests: Number(form.guests) || 1, notes: form.notes,
      });
      toast.success("Table booked");
      setOpen(false);
      setForm((f) => ({ ...f, name: "", phone: "", notes: "" }));
      load();
    } catch (err) {
      toast.error(errMsg(err));
    } finally {
      setSaving(false);
    }
  };

  const setStatus = async (row, status) => {
    try {
      await api.put(`/reservations/${row._id}/status`, { status });
      load();
    } catch (err) {
      toast.error(errMsg(err));
    }
  };

  if (rows === null) return <Spinner />;

  return (
    <>
      <div className="flex flex-wrap items-center gap-2 mb-4">
        <input type="date" className={`${inputCls} w-auto`} value={form.date}
          onChange={(e) => setForm((f) => ({ ...f, date: e.target.value }))} />
        <Button onClick={() => setOpen(true)} className="ml-auto"><Plus className="w-4 h-4" /> New booking</Button>
      </div>

      {rows.length === 0 ? (
        <EmptyState icon="📅" title="No bookings for this day" hint="Take a booking and it appears here, with the table held." />
      ) : (
        <TableWrap>
          <thead>
            <tr><Th>Time</Th><Th>Guest</Th><Th>Phone</Th><Th>Guests</Th><Th>Status</Th><Th className="text-right">Actions</Th></tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row._id}>
                <Td label="Time">{row.time}</Td>
                <Td label="Guest"><span className="font-medium">{row.name}</span></Td>
                <Td label="Phone">{row.phone}</Td>
                <Td label="Guests">{row.guests}</Td>
                <Td label="Status"><Badge>{row.status}</Badge></Td>
                <Td className="text-right whitespace-nowrap">
                  {row.status === "booked" && (
                    <>
                      <Button variant="outline" onClick={() => setStatus(row, "seated")}>Seat</Button>{" "}
                      <Button variant="ghost" onClick={() => setStatus(row, "no_show")}>No show</Button>
                    </>
                  )}
                  {row.status === "seated" && (
                    <Button variant="ghost" onClick={() => setStatus(row, "completed")}>Done</Button>
                  )}
                </Td>
              </tr>
            ))}
          </tbody>
        </TableWrap>
      )}

      <Modal open={open} onClose={() => setOpen(false)} title="New booking">
        <form onSubmit={save} className="grid grid-cols-2 gap-3">
          <Field label="Name" span={2}>
            <input className={inputCls} value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} required />
          </Field>
          <Field label="Phone">
            <input className={inputCls} value={form.phone} onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))} required />
          </Field>
          <Field label="Guests">
            <input type="number" min="1" className={inputCls} value={form.guests} onChange={(e) => setForm((f) => ({ ...f, guests: e.target.value }))} />
          </Field>
          <Field label="Time">
            <input type="time" className={inputCls} value={form.time} onChange={(e) => setForm((f) => ({ ...f, time: e.target.value }))} />
          </Field>
          <Field label="Date">
            <input type="date" className={inputCls} value={form.date} onChange={(e) => setForm((f) => ({ ...f, date: e.target.value }))} />
          </Field>
          <div className="col-span-2 flex justify-end gap-2 pt-2">
            <Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" disabled={saving}>{saving ? "Saving…" : "Book"}</Button>
          </div>
        </form>
      </Modal>
    </>
  );
}
