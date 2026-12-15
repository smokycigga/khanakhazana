import { useEffect, useState } from "react";
import { Plus, Search } from "lucide-react";
import toast from "react-hot-toast";

import api, { errMsg } from "../../lib/api";
import { inr, fmtDateTime } from "../../lib/format";
import {
  Badge, Button, EmptyState, Field, inputCls, Modal, PageHeader,
  Spinner, StatCard, TableWrap, Td, Th,
} from "../../components/admin/ui";
import { useAuth } from "../../store/AuthContext";

const METHODS = [
  { value: "cash", label: "Cash" },
  { value: "upi", label: "UPI" },
  { value: "card", label: "Card" },
  { value: "razorpay", label: "Online" },
];

export default function Wallet() {
  const { can } = useAuth();
  const writable = can("finance:write");

  const [wallets, setWallets] = useState(null);
  const [total, setTotal] = useState(0);
  const [search, setSearch] = useState("");

  const [detail, setDetail] = useState(null);
  const [history, setHistory] = useState(null);

  const [topupFor, setTopupFor] = useState(null);
  const [form, setForm] = useState({ amount: "", method: "cash", note: "" });
  const [busy, setBusy] = useState(false);

  const load = () => {
    api.get("/promo/wallets")
      .then((res) => {
        setWallets(res.data.wallets || []);
        setTotal(res.data.totalLiability || 0);
      })
      .catch((err) => {
        toast.error(errMsg(err));
        setWallets([]);
      });
  };

  useEffect(() => { load(); }, []);

  const openHistory = async (wallet) => {
    setDetail(wallet);
    setHistory(null);
    try {
      const res = await api.get(`/promo/wallets/${wallet.customer?._id || wallet.customer}`);
      setHistory(res.data.transactions || []);
    } catch {
      setHistory([]);
    }
  };

  const topUp = async (event) => {
    event.preventDefault();
    setBusy(true);
    try {
      await api.post("/promo/wallets/topup", {
        customerId: topupFor.customer?._id || topupFor.customer,
        amount: Number(form.amount) || 0,
        method: form.method,
        note: form.note,
      });
      toast.success("Wallet topped up");
      setTopupFor(null);
      setForm({ amount: "", method: "cash", note: "" });
      load();
      if (detail) openHistory(detail);
    } catch (err) {
      toast.error(errMsg(err));
    } finally {
      setBusy(false);
    }
  };

  if (wallets === null) return <Spinner />;

  const term = search.trim().toLowerCase();
  const visible = term
    ? wallets.filter((wallet) =>
        `${wallet.customer?.name || ""} ${wallet.customer?.phone || ""}`.toLowerCase().includes(term)
      )
    : wallets;

  return (
    <div>
      <PageHeader
        title="Prepaid wallet"
        subtitle="Customer balances held with the business. This is money you owe them."
      />

      <div className="grid grid-cols-2 lg:grid-cols-3 gap-3 mb-6">
        <StatCard label="Outstanding" value={inr(total)} sub="total wallet liability" tone="warn" />
        <StatCard label="Wallets" value={wallets.length} sub="with a balance" />
        <StatCard
          label="Largest"
          value={inr(wallets[0]?.balance || 0)}
          sub={wallets[0]?.customer?.name || "—"}
        />
      </div>

      <div className="relative mb-4 max-w-sm">
        <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-cocoa-400" />
        <input
          className={`${inputCls} pl-9`}
          placeholder="Search name or phone"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>

      {visible.length === 0 ? (
        <EmptyState
          icon="💳"
          title="No wallet balances"
          hint="Top up a customer's wallet from their profile or from here, and they can pay with it at the counter."
        />
      ) : (
        <TableWrap>
          <thead>
            <tr><Th>Customer</Th><Th>Phone</Th><Th>Balance</Th><Th className="text-right">Actions</Th></tr>
          </thead>
          <tbody>
            {visible.map((wallet) => (
              <tr key={wallet._id}>
                <Td label="Customer">
                  <span className="font-medium text-cocoa-900">{wallet.customer?.name || "—"}</span>
                </Td>
                <Td label="Phone">{wallet.customer?.phone || "—"}</Td>
                <Td label="Balance">
                  <span className="font-semibold text-cocoa-900">{inr(wallet.balance)}</span>
                </Td>
                <Td className="text-right whitespace-nowrap">
                  <div className="inline-flex items-center gap-1">
                    <button
                      onClick={() => openHistory(wallet)}
                      className="px-2.5 py-1.5 rounded-lg hover:bg-wine-50 text-[12px] text-cocoa-600"
                    >
                      History
                    </button>
                    {writable && (
                      <Button variant="outline" onClick={() => { setTopupFor(wallet); setForm({ amount: "", method: "cash", note: "" }); }}>
                        <Plus className="w-3.5 h-3.5" /> Top up
                      </Button>
                    )}
                  </div>
                </Td>
              </tr>
            ))}
          </tbody>
        </TableWrap>
      )}

      <Modal open={!!topupFor} onClose={() => setTopupFor(null)} title={`Top up — ${topupFor?.customer?.name || ""}`}>
        <form onSubmit={topUp} className="space-y-3">
          <div className="text-sm text-cocoa-600 bg-wine-50/60 rounded-xl px-3.5 py-2.5">
            Current balance: <strong>{inr(topupFor?.balance || 0)}</strong>
          </div>
          <Field label="Amount">
            <input type="number" min="1" className={inputCls} value={form.amount}
              onChange={(e) => setForm((f) => ({ ...f, amount: e.target.value }))} required />
          </Field>
          <Field label="Taken via">
            <select className={inputCls} value={form.method} onChange={(e) => setForm((f) => ({ ...f, method: e.target.value }))}>
              {METHODS.map((method) => <option key={method.value} value={method.value}>{method.label}</option>)}
            </select>
          </Field>
          <Field label="Note">
            <input className={inputCls} value={form.note}
              onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))} placeholder="Optional" />
          </Field>
          <div className="flex justify-end gap-2 pt-1">
            <Button variant="ghost" onClick={() => setTopupFor(null)}>Cancel</Button>
            <Button type="submit" disabled={busy}>{busy ? "Saving…" : "Top up"}</Button>
          </div>
        </form>
      </Modal>

      <Modal open={!!detail} onClose={() => setDetail(null)} title={`Wallet — ${detail?.customer?.name || ""}`} wide>
        {history === null ? (
          <Spinner />
        ) : history.length === 0 ? (
          <p className="text-sm text-cocoa-500">No movements yet.</p>
        ) : (
          <TableWrap>
            <thead>
              <tr><Th>When</Th><Th>Type</Th><Th>Change</Th><Th>Balance</Th><Th>Note</Th></tr>
            </thead>
            <tbody>
              {history.map((row) => (
                <tr key={row._id}>
                  <Td label="When"><span className="text-[12px] text-cocoa-500">{fmtDateTime(row.at)}</span></Td>
                  <Td label="Type"><Badge>{row.type}</Badge></Td>
                  <Td label="Change">
                    <span className={row.delta > 0 ? "text-emerald-600 font-medium" : "text-rose-600 font-medium"}>
                      {row.delta > 0 ? "+" : ""}{inr(row.delta)}
                    </span>
                  </Td>
                  <Td label="Balance">{inr(row.balanceAfter)}</Td>
                  <Td label="Note"><span className="text-[12px] text-cocoa-500">{row.note || "—"}</span></Td>
                </tr>
              ))}
            </tbody>
          </TableWrap>
        )}
      </Modal>
    </div>
  );
}
