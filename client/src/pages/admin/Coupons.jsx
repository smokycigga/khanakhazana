import { useEffect, useState } from "react";
import { Plus, Pencil, Trash2, Tag } from "lucide-react";
import toast from "react-hot-toast";

import api, { errMsg } from "../../lib/api";
import { inr, fmtDate } from "../../lib/format";
import {
  Badge, Button, ConfirmButton, EmptyState, Field, inputCls, Modal, PageHeader,
  Spinner, StatCard, TableWrap, Td, Th,
} from "../../components/admin/ui";
import { useAuth } from "../../store/AuthContext";

const EMPTY = {
  code: "", description: "", type: "percent", value: "", maxDiscount: "",
  minOrderValue: "", appliesTo: "all", validFrom: "", validUntil: "",
  usageLimit: "", perCustomerLimit: "", active: true,
};

const STATE_TONE = {
  live: "bg-emerald-50 text-emerald-700",
  expired: "bg-rose-50 text-rose-700",
  exhausted: "bg-amber-50 text-amber-700",
  inactive: "",
};

export default function Coupons() {
  const { can } = useAuth();
  const writable = can("finance:write");

  const [coupons, setCoupons] = useState(null);
  const [open, setOpen] = useState(false);
  const [editId, setEditId] = useState(null);
  const [form, setForm] = useState(EMPTY);
  const [saving, setSaving] = useState(false);

  const load = () => {
    api.get("/promo/coupons")
      .then((res) => setCoupons(res.data.coupons || []))
      .catch((err) => {
        toast.error(errMsg(err));
        setCoupons([]);
      });
  };

  useEffect(() => { load(); }, []);

  const openCreate = () => {
    setEditId(null);
    setForm(EMPTY);
    setOpen(true);
  };

  const openEdit = (coupon) => {
    setEditId(coupon._id);
    setForm({
      code: coupon.code,
      description: coupon.description || "",
      type: coupon.type,
      value: String(coupon.value ?? ""),
      maxDiscount: coupon.maxDiscount == null ? "" : String(coupon.maxDiscount),
      minOrderValue: String(coupon.minOrderValue ?? ""),
      appliesTo: coupon.appliesTo || "all",
      validFrom: coupon.validFrom ? String(coupon.validFrom).slice(0, 10) : "",
      validUntil: coupon.validUntil ? String(coupon.validUntil).slice(0, 10) : "",
      usageLimit: coupon.usageLimit == null ? "" : String(coupon.usageLimit),
      perCustomerLimit: coupon.perCustomerLimit == null ? "" : String(coupon.perCustomerLimit),
      active: coupon.active !== false,
    });
    setOpen(true);
  };

  const save = async (event) => {
    event.preventDefault();
    setSaving(true);
    try {
      const payload = {
        code: form.code.trim(),
        description: form.description,
        type: form.type,
        value: Number(form.value) || 0,
        maxDiscount: form.maxDiscount === "" ? null : Number(form.maxDiscount),
        minOrderValue: Number(form.minOrderValue) || 0,
        appliesTo: form.appliesTo,
        validFrom: form.validFrom || null,
        validUntil: form.validUntil || null,
        usageLimit: form.usageLimit === "" ? null : Number(form.usageLimit),
        perCustomerLimit: form.perCustomerLimit === "" ? null : Number(form.perCustomerLimit),
        active: form.active,
      };
      if (editId) await api.put(`/promo/coupons/${editId}`, payload);
      else await api.post("/promo/coupons", payload);
      toast.success(editId ? "Coupon updated" : "Coupon created");
      setOpen(false);
      load();
    } catch (err) {
      toast.error(errMsg(err));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (coupon) => {
    try {
      const { data } = await api.delete(`/promo/coupons/${coupon._id}`);
      toast.success(data.archived ? "Deactivated — it has been used" : "Coupon deleted");
      load();
    } catch (err) {
      toast.error(errMsg(err));
    }
  };

  if (coupons === null) return <Spinner />;

  const live = coupons.filter((coupon) => coupon.state === "live").length;
  const used = coupons.reduce((sum, coupon) => sum + (coupon.usedCount || 0), 0);

  return (
    <div>
      <PageHeader
        title="Coupons"
        subtitle="Discount codes, their rules and how often each has been used."
        actions={writable && <Button onClick={openCreate}><Plus className="w-4 h-4" /> New coupon</Button>}
      />

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-6">
        <StatCard label="Coupons" value={coupons.length} sub="total" />
        <StatCard label="Live" value={live} sub="redeemable now" tone={live ? "good" : "default"} />
        <StatCard label="Redemptions" value={used} sub="all time" />
        <StatCard label="Best" value={[...coupons].sort((a, b) => (b.usedCount || 0) - (a.usedCount || 0))[0]?.code || "—"} sub="most used" />
      </div>

      {coupons.length === 0 ? (
        <EmptyState
          icon="🏷️"
          title="No coupons yet"
          hint="Create a code like WELCOME10 and it can be applied at the counter or quoted before the bill is raised."
        />
      ) : (
        <TableWrap>
          <thead>
            <tr>
              <Th>Code</Th><Th>Offer</Th><Th>Rules</Th><Th>Used</Th><Th>Valid until</Th><Th>State</Th>
              <Th className="text-right">Actions</Th>
            </tr>
          </thead>
          <tbody>
            {coupons.map((coupon) => (
              <tr key={coupon._id}>
                <Td label="Code">
                  <span className="font-mono font-medium text-cocoa-900">{coupon.code}</span>
                  {coupon.description && (
                    <div className="text-[11px] text-cocoa-400">{coupon.description}</div>
                  )}
                </Td>
                <Td label="Offer">
                  <span className="inline-flex items-center gap-1 text-sm">
                    <Tag className="w-3.5 h-3.5 text-wine-700" />
                    {coupon.type === "percent" ? `${coupon.value}%` : inr(coupon.value)}
                  </span>
                  {coupon.maxDiscount != null && (
                    <div className="text-[11px] text-cocoa-400">max {inr(coupon.maxDiscount)}</div>
                  )}
                </Td>
                <Td label="Rules">
                  <div className="text-[11px] text-cocoa-500 space-y-0.5">
                    {coupon.minOrderValue > 0 && <div>min {inr(coupon.minOrderValue)}</div>}
                    <div>{coupon.appliesTo === "all" ? "any order" : coupon.appliesTo.replace("_", " ")}</div>
                    {coupon.perCustomerLimit != null && <div>{coupon.perCustomerLimit}/customer</div>}
                  </div>
                </Td>
                <Td label="Used">
                  {coupon.usedCount || 0}
                  {coupon.usageLimit != null && <span className="text-cocoa-400"> / {coupon.usageLimit}</span>}
                </Td>
                <Td label="Valid until">{coupon.validUntil ? fmtDate(coupon.validUntil) : "—"}</Td>
                <Td label="State"><Badge className={STATE_TONE[coupon.state]}>{coupon.state}</Badge></Td>
                <Td className="text-right whitespace-nowrap">
                  {writable && (
                    <div className="inline-flex items-center gap-1">
                      <button onClick={() => openEdit(coupon)} className="p-1.5 rounded-lg hover:bg-wine-50 text-cocoa-500" title="Edit">
                        <Pencil className="w-4 h-4" />
                      </button>
                      <ConfirmButton
                        onConfirm={() => remove(coupon)}
                        confirmLabel="Delete?"
                        className="p-1.5 rounded-lg hover:bg-rose-50 text-rose-500"
                        title="Delete"
                      >
                        <Trash2 className="w-4 h-4" />
                      </ConfirmButton>
                    </div>
                  )}
                </Td>
              </tr>
            ))}
          </tbody>
        </TableWrap>
      )}

      <Modal open={open} onClose={() => setOpen(false)} title={editId ? "Edit coupon" : "New coupon"} wide>
        <form onSubmit={save} className="grid grid-cols-2 gap-3">
          <Field label="Code">
            <input className={`${inputCls} font-mono uppercase`} value={form.code}
              onChange={(e) => setForm((f) => ({ ...f, code: e.target.value.toUpperCase() }))} required placeholder="WELCOME10" />
          </Field>
          <Field label="Description">
            <input className={inputCls} value={form.description}
              onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))} placeholder="Optional" />
          </Field>
          <Field label="Type">
            <select className={inputCls} value={form.type} onChange={(e) => setForm((f) => ({ ...f, type: e.target.value }))}>
              <option value="percent">Percentage off</option>
              <option value="flat">Flat amount off</option>
            </select>
          </Field>
          <Field label={form.type === "percent" ? "Percent off" : "Amount off"}>
            <input type="number" min="0" step="0.01" className={inputCls} value={form.value}
              onChange={(e) => setForm((f) => ({ ...f, value: e.target.value }))} required />
          </Field>
          <Field label="Max discount" hint="Caps a percentage offer">
            <input type="number" min="0" className={inputCls} value={form.maxDiscount}
              onChange={(e) => setForm((f) => ({ ...f, maxDiscount: e.target.value }))} placeholder="No cap" />
          </Field>
          <Field label="Minimum bill">
            <input type="number" min="0" className={inputCls} value={form.minOrderValue}
              onChange={(e) => setForm((f) => ({ ...f, minOrderValue: e.target.value }))} placeholder="0" />
          </Field>
          <Field label="Applies to">
            <select className={inputCls} value={form.appliesTo} onChange={(e) => setForm((f) => ({ ...f, appliesTo: e.target.value }))}>
              <option value="all">Any order</option>
              <option value="dine_in">Dine-in only</option>
              <option value="takeaway">Takeaway only</option>
              <option value="delivery">Delivery only</option>
            </select>
          </Field>
          <Field label="Total uses" hint="Blank = unlimited">
            <input type="number" min="1" className={inputCls} value={form.usageLimit}
              onChange={(e) => setForm((f) => ({ ...f, usageLimit: e.target.value }))} placeholder="Unlimited" />
          </Field>
          <Field label="From">
            <input type="date" className={inputCls} value={form.validFrom}
              onChange={(e) => setForm((f) => ({ ...f, validFrom: e.target.value }))} />
          </Field>
          <Field label="Until">
            <input type="date" className={inputCls} value={form.validUntil}
              onChange={(e) => setForm((f) => ({ ...f, validUntil: e.target.value }))} />
          </Field>
          <Field label="Uses per customer" hint="Blank = unlimited">
            <input type="number" min="1" className={inputCls} value={form.perCustomerLimit}
              onChange={(e) => setForm((f) => ({ ...f, perCustomerLimit: e.target.value }))} placeholder="Unlimited" />
          </Field>
          <label className="flex items-center gap-2 text-sm text-cocoa-600 mt-5">
            <input type="checkbox" checked={form.active} onChange={(e) => setForm((f) => ({ ...f, active: e.target.checked }))} />
            Active
          </label>
          <div className="col-span-2 flex justify-end gap-2 pt-2">
            <Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" disabled={saving}>{saving ? "Saving…" : "Save"}</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
