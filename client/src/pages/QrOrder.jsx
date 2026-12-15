import { useEffect, useMemo, useState } from "react";
import { useParams } from "react-router-dom";
import { Minus, Plus, ShoppingBag, CheckCircle2, ArrowLeft } from "lucide-react";
import toast from "react-hot-toast";

import api, { errMsg } from "../lib/api";
import { inr } from "../lib/format";
import { orderTotalsPreview } from "../lib/invoiceTotals";

// Public page. A guest scans the code on the table and lands here — no login,
// no app install. Deliberately plain: it has to work on a cheap phone on
// restaurant wifi.
export default function QrOrder() {
  const { token } = useParams();
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [cart, setCart] = useState([]);
  const [details, setDetails] = useState({ name: "", phone: "", guests: "2", notes: "" });
  const [placing, setPlacing] = useState(false);
  const [placed, setPlaced] = useState(null);
  const [variantFor, setVariantFor] = useState(null);

  useEffect(() => {
    api.get(`/qr/${token}`)
      .then((res) => setData(res.data))
      .catch((err) => setError(errMsg(err)));
  }, [token]);

  const categories = useMemo(() => {
    if (!data) return [];
    return [...new Set(data.menu.map((item) => item.category))];
  }, [data]);

  const add = (item, variantName = "", price = item.price) => {
    const key = `${item._id}::${variantName}`;
    setCart((current) => {
      const found = current.find((line) => line.key === key);
      if (found) {
        return current.map((line) => (line.key === key ? { ...line, qty: line.qty + 1 } : line));
      }
      return [...current, { key, productId: item._id, name: item.name, variantName, price, qty: 1 }];
    });
  };

  const change = (key, delta) =>
    setCart((current) =>
      current
        .map((line) => (line.key === key ? { ...line, qty: line.qty + delta } : line))
        .filter((line) => line.qty > 0)
    );

  const subtotal = cart.reduce((sum, line) => sum + line.price * line.qty, 0);
  const tax = data?.tax;
  const preview = tax?.enabled
    ? orderTotalsPreview({ subtotal, taxRate: tax.rate, taxInclusive: Boolean(tax.inclusive) })
    : { subtotal, taxTotal: 0, grandTotal: subtotal };

  const place = async () => {
    if (cart.length === 0) return toast.error("Add something first");
    setPlacing(true);
    try {
      const res = await api.post(`/qr/${token}/order`, {
        items: cart.map((line) => ({
          productId: line.productId,
          variantName: line.variantName || undefined,
          quantity: line.qty,
        })),
        guests: Number(details.guests) || 1,
        name: details.name || undefined,
        phone: details.phone || undefined,
        notes: details.notes || undefined,
      });
      setPlaced(res.data.order);
      setCart([]);
    } catch (err) {
      toast.error(errMsg(err));
    } finally {
      setPlacing(false);
    }
  };

  if (error) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-cream-100 px-6">
        <div className="text-center max-w-sm">
          <div className="text-4xl mb-3">😕</div>
          <h1 className="font-display text-xl text-cocoa-900 mb-2">This QR code isn't working</h1>
          <p className="text-sm text-cocoa-500">{error}</p>
        </div>
      </div>
    );
  }

  if (!data) {
    return <div className="min-h-screen flex items-center justify-center text-cocoa-400">Loading the menu…</div>;
  }

  if (placed) {
    return (
      <div className="min-h-screen bg-cream-100 flex items-center justify-center px-6">
        <div className="text-center max-w-sm">
          <CheckCircle2 className="w-14 h-14 text-emerald-600 mx-auto mb-4" />
          <h1 className="font-display text-2xl text-cocoa-900 mb-1">Order sent!</h1>
          <p className="text-sm text-cocoa-500 mb-1">Order {placed.orderNumber}</p>
          <p className="text-lg font-semibold text-cocoa-900 mb-4">{inr(placed.grandTotal)}</p>
          <p className="text-sm text-cocoa-500 mb-6">
            The kitchen has your order. Pay at the counter when you're done.
          </p>
          <button
            onClick={() => setPlaced(null)}
            className="text-sm text-wine-700 font-medium inline-flex items-center gap-1"
          >
            <ArrowLeft className="w-4 h-4" /> Order something else
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-cream-100 pb-32">
      <header className="bg-wine-900 text-white px-5 py-5">
        <div className="text-[11px] uppercase tracking-wide text-blush-200/70">{data.store.name}</div>
        <h1 className="font-display text-xl mt-1">Table {data.table.name}</h1>
        <div className="text-[12px] text-blush-200/70">
          {data.table.area} · {data.table.seats} seats
          {data.openTab ? " · an order is already open on this table" : ""}
        </div>
      </header>

      <main className="px-4 py-4 max-w-lg mx-auto">
        {categories.map((category) => (
          <section key={category} className="mb-6">
            <h2 className="text-xs font-semibold uppercase tracking-wide text-cocoa-400 mb-2">{category}</h2>
            <div className="space-y-2">
              {data.menu.filter((item) => item.category === category).map((item) => (
                <button
                  key={item._id}
                  onClick={() => (item.variants.length ? setVariantFor(item) : add(item))}
                  className="w-full bg-white rounded-xl border border-wine-100 px-4 py-3 text-left flex items-center justify-between hover:border-wine-300"
                >
                  <div>
                    <div className="text-sm font-medium text-cocoa-900">{item.name}</div>
                    {item.variants.length > 0 && (
                      <div className="text-[11px] text-cocoa-400">{item.variants.length} sizes</div>
                    )}
                  </div>
                  <div className="text-sm font-semibold text-wine-700">{inr(item.price)}</div>
                </button>
              ))}
            </div>
          </section>
        ))}
      </main>

      {variantFor && (
        <div className="fixed inset-0 z-40 bg-cocoa-900/40 flex items-end" onClick={() => setVariantFor(null)}>
          <div className="bg-white w-full rounded-t-2xl p-4" onClick={(e) => e.stopPropagation()}>
            <h3 className="font-medium text-cocoa-900 mb-3">{variantFor.name}</h3>
            <div className="space-y-2">
              {variantFor.variants.map((variant) => (
                <button
                  key={variant.name}
                  onClick={() => {
                    add(variantFor, variant.name, variant.price);
                    setVariantFor(null);
                  }}
                  className="w-full flex justify-between px-3 py-2.5 rounded-xl border border-wine-100 text-sm"
                >
                  <span>{variant.name}</span>
                  <span className="font-semibold text-wine-700">{inr(variant.price)}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {cart.length > 0 && (
        <div className="fixed bottom-0 inset-x-0 bg-white border-t border-wine-100 p-4 max-w-lg mx-auto">
          <div className="space-y-1.5 mb-3 max-h-40 overflow-y-auto">
            {cart.map((line) => (
              <div key={line.key} className="flex items-center gap-2 text-sm">
                <span className="flex-1 truncate text-cocoa-700">
                  {line.name}{line.variantName ? ` · ${line.variantName}` : ""}
                </span>
                <button onClick={() => change(line.key, -1)} className="p-1 text-cocoa-500"><Minus className="w-3.5 h-3.5" /></button>
                <span className="w-5 text-center">{line.qty}</span>
                <button onClick={() => change(line.key, 1)} className="p-1 text-cocoa-500"><Plus className="w-3.5 h-3.5" /></button>
                <span className="w-16 text-right font-medium">{inr(line.price * line.qty)}</span>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-2 gap-2 mb-2">
            <input
              className="border border-wine-100 rounded-xl px-3 py-2 text-sm"
              placeholder="Your name"
              value={details.name}
              onChange={(e) => setDetails((d) => ({ ...d, name: e.target.value }))}
            />
            <input
              className="border border-wine-100 rounded-xl px-3 py-2 text-sm"
              placeholder="Phone (optional)"
              value={details.phone}
              onChange={(e) => setDetails((d) => ({ ...d, phone: e.target.value }))}
            />
          </div>

          {tax?.enabled ? (
            <div className="space-y-0.5 text-xs text-cocoa-500 mb-2">
              <div className="flex justify-between">
                <span>Subtotal</span>
                <span>{inr(preview.subtotal)}</span>
              </div>
              <div className="flex justify-between">
                <span>{tax.label || "Tax"} ({tax.rate}%){tax.inclusive ? " incl." : ""}</span>
                <span>{inr(preview.taxTotal)}</span>
              </div>
            </div>
          ) : (
            <p className="text-[11px] text-cocoa-400 text-center mb-2">
              Applicable taxes (if any) will be included on your final bill.
            </p>
          )}

          <button
            onClick={place}
            disabled={placing}
            className="w-full bg-wine-700 text-white rounded-xl py-3 font-medium text-sm flex items-center justify-center gap-2 disabled:opacity-60"
          >
            <ShoppingBag className="w-4 h-4" />
            {placing ? "Sending…" : `Send order · ${inr(preview.grandTotal)}`}
          </button>
        </div>
      )}
    </div>
  );
}
