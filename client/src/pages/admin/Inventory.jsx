import { useEffect, useMemo, useState } from "react";
import { Plus, Search, PackagePlus, AlertTriangle, History, Boxes, Trash2, Pencil } from "lucide-react";
import toast from "react-hot-toast";

import api, { errMsg } from "../../lib/api";
import { inr, fmtDateTime } from "../../lib/format";
import {
  Badge, Button, ConfirmButton, EmptyState, Field, inputCls, Modal,
  PageHeader, Spinner, StatCard, TableWrap, Td, Th,
} from "../../components/admin/ui";
import { useAuth } from "../../store/AuthContext";

const UNITS = [
  { value: "g", label: "g" },
  { value: "kg", label: "kg" },
  { value: "ml", label: "ml" },
  { value: "l", label: "l" },
  { value: "pcs", label: "pcs" },
];

const REASONS = [
  { value: "purchase", label: "Purchase / delivery" },
  { value: "opening", label: "Opening balance" },
  { value: "wastage", label: "Wastage / spoilage" },
  { value: "return", label: "Return to supplier" },
  { value: "adjustment", label: "Correction" },
];

const REASON_TONE = {
  consumption: "text-rose-600",
  wastage: "text-rose-600",
  purchase: "text-emerald-600",
  opening: "text-emerald-600",
  return: "text-emerald-600",
  adjustment: "text-cocoa-600",
};

const EMPTY_INGREDIENT = {
  name: "", sku: "", unit: "g", costPerUnit: "", reorderLevel: "", supplier: "", notes: "",
  currentStock: "",
};

const EMPTY_ADJUST = { delta: "", reason: "purchase", note: "" };

export default function Inventory() {
  const { can } = useAuth();
  const writable = can("inventory:write");

  const [tab, setTab] = useState("stock");
  const [summary, setSummary] = useState(null);
  const [ingredients, setIngredients] = useState(null);
  const [low, setLow] = useState([]);
  const [ledger, setLedger] = useState(null);
  const [search, setSearch] = useState("");

  const [ingredientModal, setIngredientModal] = useState(false);
  const [editId, setEditId] = useState(null);
  const [form, setForm] = useState(EMPTY_INGREDIENT);
  const [saving, setSaving] = useState(false);

  const [adjustTarget, setAdjustTarget] = useState(null);
  const [adjustForm, setAdjustForm] = useState(EMPTY_ADJUST);

  const loadAll = () => {
    api.get("/inventory/summary").then((r) => setSummary(r.data)).catch(() => setSummary(null));
    api.get("/inventory/ingredients").then((r) => setIngredients(r.data.ingredients)).catch(() => setIngredients([]));
    api.get("/inventory/stock/low").then((r) => setLow(r.data.ingredients || [])).catch(() => setLow([]));
    api.get("/inventory/ledger", { params: { limit: 100 } }).then((r) => setLedger(r.data.entries)).catch(() => setLedger([]));
  };

  useEffect(() => {
    loadAll();
  }, []);

  const visible = useMemo(() => {
    if (!ingredients) return null;
    const term = search.trim().toLowerCase();
    if (!term) return ingredients;
    return ingredients.filter((ing) =>
      [ing.name, ing.sku, ing.supplier].filter(Boolean).some((v) => String(v).toLowerCase().includes(term))
    );
  }, [ingredients, search]);

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const openCreate = () => {
    setEditId(null);
    setForm(EMPTY_INGREDIENT);
    setIngredientModal(true);
  };

  const openEdit = (ing) => {
    setEditId(ing._id);
    setForm({
      name: ing.name || "",
      sku: ing.sku || "",
      unit: ing.unit || "g",
      costPerUnit: String(ing.costPerUnit ?? ""),
      reorderLevel: String(ing.reorderLevel ?? ""),
      supplier: ing.supplier || "",
      notes: ing.notes || "",
      currentStock: "",
    });
    setIngredientModal(true);
  };

  const saveIngredient = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      const payload = {
        name: form.name.trim(),
        sku: form.sku.trim(),
        unit: form.unit,
        costPerUnit: Number(form.costPerUnit) || 0,
        reorderLevel: Number(form.reorderLevel) || 0,
        supplier: form.supplier.trim(),
        notes: form.notes,
      };
      // The opening balance is only meaningful on create; on edit stock moves
      // through an adjustment so the ledger keeps the reason.
      if (!editId && form.currentStock !== "") payload.currentStock = Number(form.currentStock) || 0;

      if (editId) await api.put(`/inventory/ingredients/${editId}`, payload);
      else await api.post("/inventory/ingredients", payload);

      toast.success(editId ? "Ingredient updated" : "Ingredient added");
      setIngredientModal(false);
      loadAll();
    } catch (err) {
      toast.error(errMsg(err));
    } finally {
      setSaving(false);
    }
  };

  const removeIngredient = async (ing) => {
    try {
      const { data } = await api.delete(`/inventory/ingredients/${ing._id}`);
      toast.success(data.archived ? "Archived — it has stock history" : "Ingredient deleted");
      loadAll();
    } catch (err) {
      toast.error(errMsg(err));
    }
  };

  const submitAdjust = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      await api.post("/inventory/stock/adjust", {
        ingredient: adjustTarget._id,
        delta: Number(adjustForm.delta),
        reason: adjustForm.reason,
        note: adjustForm.note,
      });
      toast.success("Stock updated");
      setAdjustTarget(null);
      setAdjustForm(EMPTY_ADJUST);
      loadAll();
    } catch (err) {
      toast.error(errMsg(err));
    } finally {
      setSaving(false);
    }
  };

  const tabs = [
    { id: "stock", label: "Stock", icon: Boxes, count: ingredients?.length },
    { id: "low", label: "Low stock", icon: AlertTriangle, count: low.length },
    { id: "ledger", label: "Movement", icon: History, count: null },
  ];

  return (
    <div>
      <PageHeader
        title="Inventory"
        subtitle="Raw materials, stock on hand and what each product consumes."
        actions={
          writable && (
            <Button onClick={openCreate}>
              <Plus className="w-4 h-4" /> Add ingredient
            </Button>
          )
        }
      />

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-6">
        <StatCard label="Stock value" value={summary ? inr(summary.stockValue) : "—"} sub="at cost" />
        <StatCard label="Ingredients" value={summary?.ingredients ?? "—"} sub="tracked" />
        <StatCard
          label="Low stock"
          value={summary?.lowStock ?? "—"}
          sub={summary?.negativeStock ? `${summary.negativeStock} negative` : "at or below reorder"}
          tone={summary?.lowStock ? "warn" : "default"}
        />
        <StatCard
          label="No recipe"
          value={summary?.withoutRecipe ?? "—"}
          sub="products that won't draw stock"
          tone={summary?.withoutRecipe ? "warn" : "default"}
        />
      </div>

      <div className="flex items-center gap-1 mb-4 border-b border-wine-100">
        {tabs.map(({ id, label, icon: Icon, count }) => (
          <button
            key={id}
            onClick={() => setTab(id)}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2.5 text-sm font-medium border-b-2 -mb-px transition-colors ${
              tab === id
                ? "border-wine-700 text-wine-800"
                : "border-transparent text-cocoa-500 hover:text-cocoa-700"
            }`}
          >
            <Icon className="w-4 h-4" /> {label}
            {count != null && (
              <span className="text-[11px] px-1.5 py-0.5 rounded-full bg-wine-50 text-wine-700">{count}</span>
            )}
          </button>
        ))}
      </div>

      {tab === "stock" && (
        <>
          <div className="relative mb-4 max-w-sm">
            <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-cocoa-400" />
            <input
              className={`${inputCls} pl-9`}
              placeholder="Search name, SKU or supplier"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>

          {visible === null ? (
            <Spinner />
          ) : visible.length === 0 ? (
            <EmptyState
              icon="📦"
              title="No ingredients yet"
              hint="Add flour, butter, cream — then attach a recipe to a product so orders draw stock down."
            />
          ) : (
            <TableWrap>
              <thead>
                <tr>
                  <Th>Ingredient</Th>
                  <Th>On hand</Th>
                  <Th>Reorder at</Th>
                  <Th>Cost / unit</Th>
                  <Th>Value</Th>
                  <Th className="text-right">Actions</Th>
                </tr>
              </thead>
              <tbody>
                {visible.map((ing) => {
                  const isLow = ing.low;
                  const negative = (Number(ing.currentStock) || 0) < 0;
                  return (
                    <tr key={ing._id}>
                      <Td label="Ingredient">
                        <div className="font-medium text-cocoa-900">{ing.name}</div>
                        <div className="text-[11px] text-cocoa-400">
                          {ing.sku || "—"}
                          {ing.supplier ? ` · ${ing.supplier}` : ""}
                        </div>
                      </Td>
                      <Td label="On hand">
                        <span className={`font-semibold ${negative ? "text-rose-600" : isLow ? "text-amber-600" : "text-cocoa-900"}`}>
                          {ing.currentStock} {ing.unit}
                        </span>
                        {negative && <Badge className="ml-2 bg-rose-50 text-rose-700">unrecorded</Badge>}
                      </Td>
                      <Td label="Reorder at">
                        {ing.reorderLevel ? `${ing.reorderLevel} ${ing.unit}` : "—"}
                      </Td>
                      <Td label="Cost">{ing.costPerUnit ? inr(ing.costPerUnit) : "—"}</Td>
                      <Td label="Value">{inr(ing.stockValue || 0)}</Td>
                      <Td className="text-right whitespace-nowrap">
                        {writable && (
                          <div className="inline-flex items-center gap-1">
                            <button
                              onClick={() => {
                                setAdjustTarget(ing);
                                setAdjustForm(EMPTY_ADJUST);
                              }}
                              className="p-1.5 rounded-lg hover:bg-wine-50 text-cocoa-500"
                              title="Adjust stock"
                            >
                              <PackagePlus className="w-4 h-4" />
                            </button>
                            <button
                              onClick={() => openEdit(ing)}
                              className="p-1.5 rounded-lg hover:bg-wine-50 text-cocoa-500"
                              title="Edit"
                            >
                              <Pencil className="w-4 h-4" />
                            </button>
                            <ConfirmButton
                              onConfirm={() => removeIngredient(ing)}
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
                  );
                })}
              </tbody>
            </TableWrap>
          )}
        </>
      )}

      {tab === "low" && (
        low.length === 0 ? (
          <EmptyState icon="✅" title="Nothing running low" hint="Ingredients appear here when stock drops to the reorder level." />
        ) : (
          <TableWrap>
            <thead>
              <tr>
                <Th>Ingredient</Th>
                <Th>On hand</Th>
                <Th>Reorder at</Th>
                <Th>Short by</Th>
                <Th className="text-right">Actions</Th>
              </tr>
            </thead>
            <tbody>
              {low.map((ing) => (
                <tr key={ing._id}>
                  <Td label="Ingredient"><span className="font-medium text-cocoa-900">{ing.name}</span></Td>
                  <Td label="On hand"><span className="text-amber-600 font-semibold">{ing.currentStock} {ing.unit}</span></Td>
                  <Td label="Reorder at">{ing.reorderLevel} {ing.unit}</Td>
                  <Td label="Short by"><span className="text-rose-600 font-semibold">{ing.shortfall} {ing.unit}</span></Td>
                  <Td className="text-right">
                    {writable && (
                      <Button
                        variant="outline"
                        onClick={() => {
                          setAdjustTarget(ing);
                          setAdjustForm({ delta: String(ing.shortfall), reason: "purchase", note: "Restock" });
                        }}
                      >
                        Restock
                      </Button>
                    )}
                  </Td>
                </tr>
              ))}
            </tbody>
          </TableWrap>
        )
      )}

      {tab === "ledger" && (
        ledger === null ? (
          <Spinner />
        ) : ledger.length === 0 ? (
          <EmptyState icon="🧾" title="No movement yet" hint="Every purchase, order and wastage entry will be listed here." />
        ) : (
          <TableWrap>
            <thead>
              <tr>
                <Th>When</Th>
                <Th>Ingredient</Th>
                <Th>Change</Th>
                <Th>Balance</Th>
                <Th>Reason</Th>
                <Th>Note</Th>
                <Th>By</Th>
              </tr>
            </thead>
            <tbody>
              {ledger.map((entry) => (
                <tr key={entry._id}>
                  <Td label="When"><span className="text-cocoa-500 text-[12px]">{fmtDateTime(entry.at)}</span></Td>
                  <Td label="Ingredient">{entry.ingredient?.name || "—"}</Td>
                  <Td label="Change">
                    <span className={`font-semibold ${REASON_TONE[entry.reason] || "text-cocoa-900"}`}>
                      {entry.delta > 0 ? "+" : ""}{entry.delta} {entry.ingredient?.unit || ""}
                    </span>
                  </Td>
                  <Td label="Balance">{entry.balanceAfter} {entry.ingredient?.unit || ""}</Td>
                  <Td label="Reason"><Badge>{entry.reason}</Badge></Td>
                  <Td label="Note"><span className="text-cocoa-500 text-[12px]">{entry.note || "—"}</span></Td>
                  <Td label="By"><span className="text-cocoa-500 text-[12px]">{entry.by?.name || "system"}</span></Td>
                </tr>
              ))}
            </tbody>
          </TableWrap>
        )
      )}

      {/* Create / edit ingredient */}
      <Modal open={ingredientModal} onClose={() => setIngredientModal(false)} title={editId ? "Edit ingredient" : "Add ingredient"}>
        <form onSubmit={saveIngredient} className="grid grid-cols-2 gap-3">
          <Field label="Name" span={2}>
            <input className={inputCls} value={form.name} onChange={set("name")} required placeholder="Refined flour" />
          </Field>
          <Field label="SKU">
            <input className={inputCls} value={form.sku} onChange={set("sku")} placeholder="Optional" />
          </Field>
          <Field label="Unit">
            <select className={inputCls} value={form.unit} onChange={set("unit")}>
              {UNITS.map((u) => <option key={u.value} value={u.value}>{u.label}</option>)}
            </select>
          </Field>
          <Field label="Cost per unit" hint="Used for food cost and stock value">
            <input type="number" min="0" step="0.01" className={inputCls} value={form.costPerUnit} onChange={set("costPerUnit")} placeholder="0.50" />
          </Field>
          <Field label="Reorder level" hint="Alert at or below this">
            <input type="number" min="0" step="0.001" className={inputCls} value={form.reorderLevel} onChange={set("reorderLevel")} placeholder="5" />
          </Field>
          {!editId && (
            <Field label="Opening stock" span={2} hint="Current quantity on hand, in the unit above">
              <input type="number" step="0.001" className={inputCls} value={form.currentStock} onChange={set("currentStock")} placeholder="0" />
            </Field>
          )}
          <Field label="Supplier" span={2}>
            <input className={inputCls} value={form.supplier} onChange={set("supplier")} placeholder="Optional" />
          </Field>
          <div className="col-span-2 flex justify-end gap-2 pt-2">
            <Button variant="ghost" onClick={() => setIngredientModal(false)}>Cancel</Button>
            <Button type="submit" disabled={saving}>{saving ? "Saving…" : "Save"}</Button>
          </div>
        </form>
      </Modal>

      {/* Adjust stock */}
      <Modal open={!!adjustTarget} onClose={() => setAdjustTarget(null)} title={`Adjust — ${adjustTarget?.name || ""}`}>
        <form onSubmit={submitAdjust} className="space-y-3">
          <div className="text-sm text-cocoa-600 bg-wine-50/60 rounded-xl px-3.5 py-2.5">
            On hand now: <strong>{adjustTarget?.currentStock} {adjustTarget?.unit}</strong>
          </div>
          <Field label="Change" hint="Positive adds stock, negative removes it">
            <input
              type="number"
              step="0.001"
              className={inputCls}
              value={adjustForm.delta}
              onChange={(e) => setAdjustForm((f) => ({ ...f, delta: e.target.value }))}
              required
              placeholder="e.g. 25 or -2.5"
            />
          </Field>
          <Field label="Reason">
            <select
              className={inputCls}
              value={adjustForm.reason}
              onChange={(e) => setAdjustForm((f) => ({ ...f, reason: e.target.value }))}
            >
              {REASONS.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
            </select>
          </Field>
          <Field label="Note">
            <input
              className={inputCls}
              value={adjustForm.note}
              onChange={(e) => setAdjustForm((f) => ({ ...f, note: e.target.value }))}
              placeholder="Optional"
            />
          </Field>
          <div className="flex justify-end gap-2 pt-1">
            <Button variant="ghost" onClick={() => setAdjustTarget(null)}>Cancel</Button>
            <Button type="submit" disabled={saving}>{saving ? "Saving…" : "Apply"}</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
