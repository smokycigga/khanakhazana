import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Plus, Minus, Search, Trash2, ReceiptText, ChefHat, SplitSquareHorizontal, X, Check,
} from "lucide-react";
import toast from "react-hot-toast";

import api, { errMsg } from "../../lib/api";
import { inr } from "../../lib/format";
import { orderTotalsPreview } from "../../lib/invoiceTotals";
import { Badge, Button, EmptyState, Field, inputCls, Modal, Spinner } from "../../components/admin/ui";
import OfflineBanner from "../../components/admin/OfflineBanner";
import { enqueueOrder, isOnline } from "../../lib/offline";
import { useAuth } from "../../store/AuthContext";
import { useSettings } from "../../store/SettingsContext";

const ORDER_TYPES = [
  { id: "dine_in", label: "Dine-in" },
  { id: "takeaway", label: "Takeaway" },
  { id: "delivery", label: "Delivery" },
];

const PAYMENT_METHODS = [
  { value: "cash", label: "Cash" },
  { value: "upi", label: "UPI" },
  { value: "card", label: "Card" },
  { value: "razorpay", label: "Online" },
];

const lineKey = (productId, variantName) => `${productId}::${variantName || ""}`;

export default function Pos() {
  const { can } = useAuth();
  const settings = useSettings();
  const [menu, setMenu] = useState(null);
  const [tables, setTables] = useState([]);
  const [captains, setCaptains] = useState([]);

  const [category, setCategory] = useState("");
  const [search, setSearch] = useState("");

  const [orderType, setOrderType] = useState("dine_in");
  const [selectedTables, setSelectedTables] = useState([]);
  const [guests, setGuests] = useState("2");
  const [captainId, setCaptainId] = useState("");
  const [cart, setCart] = useState([]);
  const [discount, setDiscount] = useState("");
  const [paymentMethod, setPaymentMethod] = useState("cash");
  const [address, setAddress] = useState({ line1: "", city: "", pincode: "" });

  const [variantFor, setVariantFor] = useState(null);
  const [tablePickerOpen, setTablePickerOpen] = useState(false);
  const [splitOpen, setSplitOpen] = useState(false);
  const [splitForm, setSplitForm] = useState({ mode: "equal", guests: "2", parts: [] });
  const [billOpen, setBillOpen] = useState(null);
  const [kots, setKots] = useState([]);
  const [busy, setBusy] = useState(false);

  const canReadCaptains = can("captains:read");

  const load = useCallback(() => {
    api.get("/pos/menu")
      .then((res) => setMenu(res.data.products || []))
      .catch((err) => {
        toast.error(errMsg(err));
        setMenu([]);
      });
    api.get("/pos/tables")
      .then((res) => setTables(res.data.tables || []))
      .catch(() => {});
    if (canReadCaptains) {
      api.get("/captains")
        .then((res) => setCaptains(res.data.captains || []))
        .catch(() => {});
    }
  }, [canReadCaptains]);

  useEffect(() => {
    load();
  }, [load]);

  const categories = useMemo(() => {
    if (!menu) return [];
    return [...new Set(menu.map((product) => product.category))].sort();
  }, [menu]);

  const visible = useMemo(() => {
    if (!menu) return [];
    const term = search.trim().toLowerCase();
    return menu.filter((product) => {
      if (category && product.category !== category) return false;
      if (!term) return true;
      return `${product.name} ${product.sku}`.toLowerCase().includes(term);
    });
  }, [menu, category, search]);

  const addToCart = (product, variantName = "", unitPrice = product.price) => {
    const key = lineKey(product._id, variantName);
    setCart((current) => {
      const existing = current.find((line) => line.key === key);
      if (existing) {
        return current.map((line) =>
          line.key === key ? { ...line, quantity: line.quantity + 1 } : line
        );
      }
      return [
        ...current,
        {
          key,
          productId: product._id,
          name: product.name,
          variantName,
          unitPrice,
          quantity: 1,
        },
      ];
    });
  };

  const chooseProduct = (product) => {
    if (product.variants?.length) {
      setVariantFor(product);
      return;
    }
    addToCart(product);
  };

  const changeQty = (key, delta) => {
    setCart((current) =>
      current
        .map((line) => (line.key === key ? { ...line, quantity: line.quantity + delta } : line))
        .filter((line) => line.quantity > 0)
    );
  };

  const subtotal = cart.reduce((sum, line) => sum + line.unitPrice * line.quantity, 0);
  const preview = orderTotalsPreview({
    subtotal,
    discount: Number(discount) || 0,
    taxRate: settings?.tax?.enabled ? settings.tax.rate : 0,
    taxInclusive: Boolean(settings?.tax?.inclusive),
  });
  const discountValue = preview.discount;

  const resetBill = () => {
    setCart([]);
    setDiscount("");
    setSelectedTables([]);
    setGuests("2");
    setCaptainId("");
    setBillOpen(null);
    setKots([]);
    setAddress({ line1: "", city: "", pincode: "" });
    load();
  };

  const submit = async () => {
    if (cart.length === 0) return toast.error("Add at least one item");
    if (orderType === "dine_in" && selectedTables.length === 0) {
      return toast.error("Pick a table for a dine-in bill");
    }
    if (orderType === "delivery" && (!address.line1.trim() || !address.city.trim() || !address.pincode.trim())) {
      return toast.error("Delivery address, city, and pincode are required");
    }

    const payload = {
      orderType,
      items: cart.map((line) => ({
        productId: line.productId,
        variantName: line.variantName || undefined,
        quantity: line.quantity,
      })),
      tableIds: orderType === "dine_in" ? selectedTables : undefined,
      guests: Number(guests) || 0,
      captainId: captainId || undefined,
      discount: discountValue || undefined,
      address: orderType === "delivery" ? address : undefined,
    };

    // Offline: hold the bill on this device rather than losing it. The queue
    // carries a clientRef, so a retry can never create a second bill.
    if (!isOnline()) {
      enqueueOrder(payload);
      toast.success("Offline — bill queued on this device");
      resetBill();
      return;
    }

    setBusy(true);
    try {
      const { data } = await api.post("/pos/orders", payload);
      setBillOpen(data.order);
      setKots(data.kots || []);
      toast.success(`Bill ${data.order.orderNumber} opened`);
      load();
    } catch (err) {
      // No response at all means the request never reached the server, which is
      // exactly the case worth queuing. A 4xx is a real refusal and is shown.
      if (!err?.response) {
        enqueueOrder(payload);
        toast.success("Connection lost — bill queued on this device");
        resetBill();
      } else {
        toast.error(errMsg(err));
      }
    } finally {
      setBusy(false);
    }
  };

  const settle = async () => {
    if (!billOpen) return;
    setBusy(true);
    try {
      const due = Math.max(0, billOpen.grandTotal - (billOpen.amountPaid || 0));
      const { data } = await api.post(`/pos/orders/${billOpen._id}/settle`, {
        payments: due > 0 ? [{ amount: due, method: paymentMethod }] : [],
      });
      toast.success(`Settled — ${inr(data.order.grandTotal)}`);
      resetBill();
    } catch (err) {
      toast.error(errMsg(err));
    } finally {
      setBusy(false);
    }
  };

  const applySplit = async () => {
    if (!billOpen) return;
    setBusy(true);
    try {
      const body =
        splitForm.mode === "equal"
          ? { mode: "equal", guests: Number(splitForm.guests) || 2 }
          : {
              mode: "custom",
              parts: splitForm.parts
                .filter((part) => Number(part.amount) > 0)
                .map((part) => ({ amount: Number(part.amount), method: part.method || "cash" })),
            };

      const { data } = await api.post(`/pos/orders/${billOpen._id}/split-bill`, body);
      setBillOpen(data.order);
      toast.success(`${data.splits.length} split(s) recorded`);
      if (data.fullyPaid) setSplitOpen(false);
    } catch (err) {
      toast.error(errMsg(err));
    } finally {
      setBusy(false);
    }
  };

  if (menu === null) return <Spinner />;

  return (
    <div>
      <OfflineBanner />
    <div className="grid grid-cols-1 xl:grid-cols-[1fr_400px] gap-4">
      {/* ---------------- catalogue ---------------- */}
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2 mb-3">
          <div className="relative flex-1 min-w-[180px]">
            <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-cocoa-400" />
            <input
              className={`${inputCls} pl-9`}
              placeholder="Search the menu"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <div className="flex gap-1 overflow-x-auto">
            <button
              onClick={() => setCategory("")}
              className={`px-3 py-2 rounded-xl text-sm whitespace-nowrap ${
                category === "" ? "bg-wine-700 text-white" : "bg-white border border-wine-100 text-cocoa-600"
              }`}
            >
              All
            </button>
            {categories.map((name) => (
              <button
                key={name}
                onClick={() => setCategory(name)}
                className={`px-3 py-2 rounded-xl text-sm whitespace-nowrap ${
                  category === name ? "bg-wine-700 text-white" : "bg-white border border-wine-100 text-cocoa-600"
                }`}
              >
                {name}
              </button>
            ))}
          </div>
        </div>

        {visible.length === 0 ? (
          <EmptyState icon="🍽️" title="Nothing on the menu" hint="Publish a product to sell it at the counter." />
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2">
            {visible.map((product) => (
              <button
                key={product._id}
                onClick={() => chooseProduct(product)}
                className="text-left bg-white border border-wine-100 rounded-xl p-3 hover:border-wine-300 hover:shadow-sm transition-all"
              >
                <div className="text-sm font-medium text-cocoa-900 line-clamp-2">{product.name}</div>
                <div className="text-[11px] text-cocoa-400 mt-0.5">{product.station}</div>
                <div className="text-sm font-semibold text-wine-700 mt-1.5">{inr(product.price)}</div>
                {product.variants?.length > 0 && (
                  <div className="text-[10px] text-cocoa-400 mt-1">{product.variants.length} sizes</div>
                )}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* ---------------- bill ---------------- */}
      <div className="bg-white border border-wine-100 rounded-2xl p-4 h-fit xl:sticky xl:top-4">
        {billOpen ? (
          <>
            <div className="flex items-start justify-between mb-3">
              <div>
                <div className="text-sm font-semibold text-cocoa-900">{billOpen.orderNumber}</div>
                <div className="text-[11px] text-cocoa-400 capitalize">
                  {billOpen.orderType.replace("_", " ")} · {billOpen.status.replace("_", " ")}
                </div>
              </div>
              <Badge className={billOpen.payment?.status === "paid" ? "bg-emerald-50 text-emerald-700" : ""}>
                {billOpen.payment?.status || "pending"}
              </Badge>
            </div>

            <div className="space-y-1.5 mb-3 max-h-56 overflow-y-auto">
              {billOpen.items.map((item, index) => (
                <div key={index} className="flex justify-between text-sm">
                  <span className="text-cocoa-700">
                    {item.quantity} × {item.name}
                    {item.variantName ? ` (${item.variantName})` : ""}
                  </span>
                  <span className="text-cocoa-900">{inr(item.lineTotal)}</span>
                </div>
              ))}
            </div>

            <div className="border-t border-wine-50 pt-2 space-y-1 text-sm">
              <Row label="Subtotal" value={inr(billOpen.subtotal)} />
              {billOpen.discount > 0 && <Row label="Discount" value={`− ${inr(billOpen.discount)}`} />}
              {billOpen.taxTotal > 0 && <Row label="Tax" value={inr(billOpen.taxTotal)} />}
              <Row label="Total" value={inr(billOpen.grandTotal)} strong />
              {billOpen.amountPaid > 0 && <Row label="Paid" value={inr(billOpen.amountPaid)} />}
              <Row label="Balance" value={inr(Math.max(0, billOpen.grandTotal - billOpen.amountPaid))} strong />
            </div>

            {billOpen.billSplits?.length > 0 && (
              <div className="mt-3 text-[11px] text-cocoa-500 space-y-0.5">
                {billOpen.billSplits.map((split) => (
                  <div key={split.receiptNo} className="flex justify-between">
                    <span>{split.receiptNo} · {split.label}</span>
                    <span>{inr(split.amount)}</span>
                  </div>
                ))}
              </div>
            )}

            {kots.length > 0 && (
              <div className="mt-3 rounded-xl bg-wine-50/60 p-2.5">
                <div className="text-[11px] font-semibold text-cocoa-600 mb-1 flex items-center gap-1">
                  <ChefHat className="w-3.5 h-3.5" /> Tickets sent
                </div>
                {kots.map((kot) => (
                  <div key={kot._id} className="text-[11px] text-cocoa-500">
                    {kot.station}: {kot.lines.map((line) => `${line.quantity}× ${line.name}`).join(", ")}
                  </div>
                ))}
              </div>
            )}

            <div className="mt-4 space-y-2">
              <select className={inputCls} value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value)}>
                {PAYMENT_METHODS.map((method) => (
                  <option key={method.value} value={method.value}>{method.label}</option>
                ))}
              </select>
              <Button className="w-full" onClick={settle} disabled={busy}>
                <Check className="w-4 h-4" /> Settle {inr(Math.max(0, billOpen.grandTotal - billOpen.amountPaid))}
              </Button>
              <div className="grid grid-cols-2 gap-2">
                <Button variant="outline" onClick={() => setSplitOpen(true)} disabled={busy}>
                  <SplitSquareHorizontal className="w-4 h-4" /> Split
                </Button>
                <Button variant="ghost" onClick={resetBill}>
                  <X className="w-4 h-4" /> New bill
                </Button>
              </div>
            </div>
          </>
        ) : (
          <>
            <div className="grid grid-cols-3 gap-1 mb-3 p-1 bg-wine-50/70 rounded-xl">
              {ORDER_TYPES.map((type) => (
                <button
                  key={type.id}
                  onClick={() => setOrderType(type.id)}
                  className={`py-1.5 rounded-lg text-xs font-medium transition-colors ${
                    orderType === type.id ? "bg-white text-wine-800 shadow-sm" : "text-cocoa-500"
                  }`}
                >
                  {type.label}
                </button>
              ))}
            </div>

            {orderType === "dine_in" && (
              <div className="mb-3">
                <button
                  onClick={() => setTablePickerOpen(true)}
                  className="w-full text-left px-3 py-2 rounded-xl border border-wine-100 text-sm hover:border-wine-300"
                >
                  {selectedTables.length === 0 ? (
                    <span className="text-cocoa-400">Pick a table…</span>
                  ) : (
                    <span className="text-cocoa-900">
                      {selectedTables
                        .map((id) => tables.find((table) => table._id === id)?.name || "?")
                        .join(" + ")}
                    </span>
                  )}
                </button>
              </div>
            )}

            {orderType === "delivery" && (
              <div className="mb-3 space-y-2">
                <input
                  className={inputCls}
                  placeholder="Address"
                  value={address.line1}
                  onChange={(e) => setAddress((a) => ({ ...a, line1: e.target.value }))}
                />
                <div className="grid grid-cols-2 gap-2">
                  <input
                    className={inputCls}
                    placeholder="City"
                    value={address.city}
                    onChange={(e) => setAddress((a) => ({ ...a, city: e.target.value }))}
                  />
                  <input
                    className={inputCls}
                    placeholder="Pincode"
                    value={address.pincode}
                    onChange={(e) => setAddress((a) => ({ ...a, pincode: e.target.value }))}
                  />
                </div>
              </div>
            )}

            <div className="grid grid-cols-2 gap-2 mb-3">
              <Field label="Guests">
                <input
                  type="number"
                  min="0"
                  className={inputCls}
                  value={guests}
                  onChange={(e) => setGuests(e.target.value)}
                />
              </Field>
              <Field label="Captain">
                <select className={inputCls} value={captainId} onChange={(e) => setCaptainId(e.target.value)}>
                  <option value="">None</option>
                  {captains.filter((captain) => captain.active).map((captain) => (
                    <option key={captain._id} value={captain._id}>{captain.name}</option>
                  ))}
                </select>
              </Field>
            </div>

            <div className="border-t border-wine-50 pt-2 mb-2 max-h-64 overflow-y-auto">
              {cart.length === 0 ? (
                <p className="text-sm text-cocoa-400 py-6 text-center">Tap an item to start the bill</p>
              ) : (
                cart.map((line) => (
                  <div key={line.key} className="flex items-center gap-2 py-1.5">
                    <div className="flex-1 min-w-0">
                      <div className="text-sm text-cocoa-900 truncate">
                        {line.name}
                        {line.variantName ? ` · ${line.variantName}` : ""}
                      </div>
                      <div className="text-[11px] text-cocoa-400">{inr(line.unitPrice)}</div>
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        onClick={() => changeQty(line.key, -1)}
                        className="p-1 rounded-lg hover:bg-wine-50 text-cocoa-500"
                      >
                        <Minus className="w-3.5 h-3.5" />
                      </button>
                      <span className="w-6 text-center text-sm">{line.quantity}</span>
                      <button
                        onClick={() => changeQty(line.key, 1)}
                        className="p-1 rounded-lg hover:bg-wine-50 text-cocoa-500"
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <div className="w-16 text-right text-sm font-medium">
                      {inr(line.unitPrice * line.quantity)}
                    </div>
                  </div>
                ))
              )}
            </div>

            <div className="border-t border-wine-50 pt-2 space-y-1.5">
              <div className="flex items-center justify-between text-sm">
                <span className="text-cocoa-600">Discount</span>
                <input
                  type="number"
                  min="0"
                  className="w-24 text-right border border-wine-100 rounded-lg px-2 py-1 text-sm"
                  value={discount}
                  onChange={(e) => setDiscount(e.target.value)}
                  placeholder="0"
                />
              </div>
              <div className="flex justify-between text-sm text-cocoa-600">
                <span>Subtotal</span><span>{inr(preview.subtotal)}</span>
              </div>
              {preview.discount > 0 && (
                <div className="flex justify-between text-sm text-cocoa-600">
                  <span>Discount</span><span>− {inr(preview.discount)}</span>
                </div>
              )}
              {preview.taxTotal > 0 && (
                <div className="flex justify-between text-sm text-cocoa-600">
                  <span>
                    {settings?.tax?.label || "Tax"} ({preview.taxRate}%)
                    {settings?.tax?.inclusive ? " incl." : ""}
                  </span>
                  <span>{inr(preview.taxTotal)}</span>
                </div>
              )}
              <div className="flex justify-between text-base font-semibold text-cocoa-900 pt-1">
                <span>Total</span><span>{inr(preview.grandTotal)}</span>
              </div>
            </div>

            <Button className="w-full mt-3" onClick={submit} disabled={busy || cart.length === 0}>
              <ReceiptText className="w-4 h-4" /> {busy ? "Opening…" : "Open bill"}
            </Button>
          </>
        )}
      </div>

      {/* ---------------- variant picker ---------------- */}
      <Modal open={!!variantFor} onClose={() => setVariantFor(null)} title={variantFor?.name || ""}>
        <div className="space-y-2">
          {variantFor?.variants?.map((variant) => (
            <button
              key={variant.name}
              onClick={() => {
                addToCart(variantFor, variant.name, variant.price);
                setVariantFor(null);
              }}
              className="w-full flex justify-between items-center px-3 py-2.5 rounded-xl border border-wine-100 hover:border-wine-300 text-sm"
            >
              <span>{variant.name}</span>
              <span className="font-semibold text-wine-700">{inr(variant.price)}</span>
            </button>
          ))}
        </div>
      </Modal>

      {/* ---------------- table picker ---------------- */}
      <Modal open={tablePickerOpen} onClose={() => setTablePickerOpen(false)} title="Pick tables" wide>
        <p className="text-[12px] text-cocoa-400 mb-3">
          Select more than one table to join them onto a single bill.
        </p>
        <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
          {tables.map((table) => {
            const taken = table.status === "occupied";
            const picked = selectedTables.includes(table._id);
            return (
              <button
                key={table._id}
                disabled={taken}
                onClick={() =>
                  setSelectedTables((current) =>
                    current.includes(table._id)
                      ? current.filter((id) => id !== table._id)
                      : [...current, table._id]
                  )
                }
                className={`p-3 rounded-xl border text-left transition-colors ${
                  taken
                    ? "border-wine-50 bg-wine-50/40 text-cocoa-300 cursor-not-allowed"
                    : picked
                      ? "border-wine-700 bg-wine-50 text-wine-800"
                      : "border-wine-100 hover:border-wine-300"
                }`}
              >
                <div className="font-semibold text-sm">{table.name}</div>
                <div className="text-[10px] text-cocoa-400">
                  {table.area} · {table.seats} seats
                </div>
                {taken && <div className="text-[10px] text-rose-500 mt-1">Occupied</div>}
              </button>
            );
          })}
        </div>
        <div className="flex justify-end gap-2 mt-4">
          <Button variant="ghost" onClick={() => setSelectedTables([])}>Clear</Button>
          <Button onClick={() => setTablePickerOpen(false)}>Done</Button>
        </div>
      </Modal>

      {/* ---------------- split bill ---------------- */}
      <Modal open={splitOpen} onClose={() => setSplitOpen(false)} title="Split the bill">
        {billOpen && (
          <>
            <div className="text-sm text-cocoa-600 mb-3">
              Balance to split:{" "}
              <strong>{inr(Math.max(0, billOpen.grandTotal - billOpen.amountPaid))}</strong>
            </div>

            <div className="grid grid-cols-2 gap-1 p-1 bg-wine-50/70 rounded-xl mb-3">
              {["equal", "custom"].map((mode) => (
                <button
                  key={mode}
                  onClick={() => setSplitForm((form) => ({ ...form, mode }))}
                  className={`py-1.5 rounded-lg text-xs font-medium capitalize ${
                    splitForm.mode === mode ? "bg-white text-wine-800 shadow-sm" : "text-cocoa-500"
                  }`}
                >
                  {mode === "equal" ? "Equal shares" : "Custom amounts"}
                </button>
              ))}
            </div>

            {splitForm.mode === "equal" ? (
              <Field label="Number of guests">
                <input
                  type="number"
                  min="1"
                  className={inputCls}
                  value={splitForm.guests}
                  onChange={(e) => setSplitForm((form) => ({ ...form, guests: e.target.value }))}
                />
              </Field>
            ) : (
              <div className="space-y-2">
                {splitForm.parts.map((part, index) => (
                  <div key={index} className="flex gap-2">
                    <input
                      type="number"
                      min="0"
                      className={inputCls}
                      placeholder="Amount"
                      value={part.amount}
                      onChange={(e) =>
                        setSplitForm((form) => ({
                          ...form,
                          parts: form.parts.map((entry, i) =>
                            i === index ? { ...entry, amount: e.target.value } : entry
                          ),
                        }))
                      }
                    />
                    <select
                      className={inputCls}
                      value={part.method}
                      onChange={(e) =>
                        setSplitForm((form) => ({
                          ...form,
                          parts: form.parts.map((entry, i) =>
                            i === index ? { ...entry, method: e.target.value } : entry
                          ),
                        }))
                      }
                    >
                      {PAYMENT_METHODS.map((method) => (
                        <option key={method.value} value={method.value}>{method.label}</option>
                      ))}
                    </select>
                    <button
                      onClick={() =>
                        setSplitForm((form) => ({
                          ...form,
                          parts: form.parts.filter((_, i) => i !== index),
                        }))
                      }
                      className="p-2 text-rose-500"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                ))}
                <Button
                  variant="ghost"
                  onClick={() =>
                    setSplitForm((form) => ({
                      ...form,
                      parts: [...form.parts, { amount: "", method: "cash" }],
                    }))
                  }
                >
                  <Plus className="w-4 h-4" /> Add share
                </Button>
              </div>
            )}

            <div className="flex justify-end gap-2 mt-4">
              <Button variant="ghost" onClick={() => setSplitOpen(false)}>Cancel</Button>
              <Button onClick={applySplit} disabled={busy}>Record split</Button>
            </div>
          </>
        )}
      </Modal>
    </div>
    </div>
  );
}

const Row = ({ label, value, strong }) => (
  <div className={`flex justify-between ${strong ? "font-semibold text-cocoa-900" : "text-cocoa-600"}`}>
    <span>{label}</span><span>{value}</span>
  </div>
);
