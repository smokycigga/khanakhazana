import { useEffect, useMemo, useRef, useState } from "react";
import { Plus, Minus, Trash2, CheckCircle2 } from "lucide-react";
import toast from "react-hot-toast";

import api, { errMsg } from "../../lib/api";
import { inr } from "../../lib/format";
import { orderTotalsPreview } from "../../lib/invoiceTotals";
import { Modal, PageHeader, Spinner } from "../../components/admin/ui";
import { useSettings } from "../../store/SettingsContext";

// Self-service kiosk. Big targets, no menus, no navigation — a customer walks
// up, taps, and pays at the counter. It reuses the counter API, so an order
// placed here is an ordinary takeaway bill.
export default function Kiosk() {
  const settings = useSettings();
  const [menu, setMenu] = useState(null);
  const [category, setCategory] = useState("");
  const [cart, setCart] = useState([]);
  const [variantFor, setVariantFor] = useState(null);
  const [busy, setBusy] = useState(false);
  const [placed, setPlaced] = useState(null);
  const resetTimer = useRef(null);

  useEffect(() => {
    api.get("/pos/menu")
      .then((res) => setMenu(res.data.products || []))
      .catch((err) => {
        toast.error(errMsg(err));
        setMenu([]);
      });
    return () => {
      if (resetTimer.current) clearTimeout(resetTimer.current);
    };
  }, []);

  const categories = useMemo(() => {
    if (!menu) return [];
    return [...new Set(menu.map((item) => item.category))];
  }, [menu]);

  const visible = category ? menu?.filter((item) => item.category === category) : menu;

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

  const chooseItem = (item) => {
    if (item.variants?.length > 0) {
      setVariantFor(item);
      return;
    }
    add(item);
  };

  const change = (key, delta) =>
    setCart((current) =>
      current
        .map((line) => (line.key === key ? { ...line, qty: line.qty + delta } : line))
        .filter((line) => line.qty > 0)
    );

  const subtotal = cart.reduce((sum, line) => sum + line.price * line.qty, 0);
  const preview = orderTotalsPreview({
    subtotal,
    taxRate: settings?.tax?.enabled ? settings.tax.rate : 0,
    taxInclusive: Boolean(settings?.tax?.inclusive),
  });

  const submit = async () => {
    if (cart.length === 0) return;
    setBusy(true);
    try {
      const res = await api.post("/pos/orders", {
        orderType: "takeaway",
        items: cart.map((line) => ({
          productId: line.productId,
          variantName: line.variantName || undefined,
          quantity: line.qty,
        })),
      });
      setPlaced(res.data.order);
      setCart([]);
      // Back to the menu by itself, so the next customer is not blocked.
      if (resetTimer.current) clearTimeout(resetTimer.current);
      resetTimer.current = setTimeout(() => setPlaced(null), 12000);
    } catch (err) {
      toast.error(errMsg(err));
    } finally {
      setBusy(false);
    }
  };

  if (menu === null) return <Spinner />;

  if (placed) {
    return (
      <div className="min-h-[70vh] flex items-center justify-center">
        <div className="text-center">
          <CheckCircle2 className="w-20 h-20 text-emerald-600 mx-auto mb-4" />
          <h2 className="font-display text-3xl text-cocoa-900">Order placed</h2>
          <p className="text-lg text-cocoa-500 mt-1">{placed.orderNumber}</p>
          <p className="text-3xl font-semibold text-cocoa-900 mt-3">{inr(placed.grandTotal)}</p>
          <p className="text-sm text-cocoa-500 mt-4">Please pay at the counter. Your token number is on the screen.</p>
        </div>
      </div>
    );
  }

  return (
    <div>
      <PageHeader title="Self order" subtitle="Kiosk mode — tap to order, pay at the counter." />

      <div className="grid grid-cols-1 lg:grid-cols-[1fr_360px] gap-4">
        <div>
          <div className="flex gap-2 overflow-x-auto mb-3">
            <button
              onClick={() => setCategory("")}
              className={`px-4 py-2.5 rounded-xl text-sm whitespace-nowrap ${category === "" ? "bg-wine-700 text-white" : "bg-white border border-wine-100"}`}
            >
              All
            </button>
            {categories.map((name) => (
              <button
                key={name}
                onClick={() => setCategory(name)}
                className={`px-4 py-2.5 rounded-xl text-sm whitespace-nowrap ${category === name ? "bg-wine-700 text-white" : "bg-white border border-wine-100"}`}
              >
                {name}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            {visible?.map((item) => (
              <button
                key={item._id}
                onClick={() => chooseItem(item)}
                className="bg-white border border-wine-100 rounded-2xl p-4 text-left hover:border-wine-300 active:scale-[0.99] transition-transform"
              >
                <div className="text-base font-medium text-cocoa-900 line-clamp-2">{item.name}</div>
                <div className="text-lg font-semibold text-wine-700 mt-2">{inr(item.price)}</div>
                {item.variants?.length > 0 && (
                  <div className="text-xs text-cocoa-400 mt-1">{item.variants.length} sizes</div>
                )}
              </button>
            ))}
          </div>
        </div>

        <div className="bg-white border border-wine-100 rounded-2xl p-4 h-fit lg:sticky lg:top-4">
          <h3 className="text-sm font-semibold text-cocoa-900 mb-3">Your order</h3>

          {cart.length === 0 ? (
            <p className="text-sm text-cocoa-400 py-8 text-center">Tap an item to start</p>
          ) : (
            <div className="space-y-2 mb-3">
              {cart.map((line) => (
                <div key={line.key} className="flex items-center gap-2">
                  <span className="flex-1 text-sm text-cocoa-800 truncate">
                    {line.name}{line.variantName ? ` · ${line.variantName}` : ""}
                  </span>
                  <button onClick={() => change(line.key, -1)} className="p-1.5 rounded-lg bg-wine-50 text-cocoa-600">
                    <Minus className="w-4 h-4" />
                  </button>
                  <span className="w-6 text-center text-sm font-medium">{line.qty}</span>
                  <button onClick={() => change(line.key, 1)} className="p-1.5 rounded-lg bg-wine-50 text-cocoa-600">
                    <Plus className="w-4 h-4" />
                  </button>
                  <span className="w-16 text-right text-sm">{inr(line.price * line.qty)}</span>
                  <button onClick={() => change(line.key, -line.qty)} className="p-1 text-rose-500">
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="border-t border-wine-50 pt-3 space-y-1">
            {preview.taxTotal > 0 && (
              <>
                <div className="flex justify-between text-sm text-cocoa-600">
                  <span>Subtotal</span><span>{inr(preview.subtotal)}</span>
                </div>
                <div className="flex justify-between text-sm text-cocoa-600">
                  <span>
                    {settings?.tax?.label || "Tax"} ({preview.taxRate}%)
                    {settings?.tax?.inclusive ? " incl." : ""}
                  </span>
                  <span>{inr(preview.taxTotal)}</span>
                </div>
              </>
            )}
            <div className="flex justify-between text-lg font-semibold text-cocoa-900">
              <span>Total</span><span>{inr(preview.grandTotal)}</span>
            </div>
          </div>

          <button
            onClick={submit}
            disabled={busy || cart.length === 0}
            className="w-full mt-3 bg-wine-700 text-white rounded-xl py-3.5 font-medium disabled:opacity-50"
          >
            {busy ? "Placing…" : "Place order"}
          </button>
        </div>
      </div>

      <Modal open={!!variantFor} onClose={() => setVariantFor(null)} title={variantFor?.name || ""}>
        <div className="space-y-2">
          {variantFor?.variants?.map((variant) => (
            <button
              key={variant.name}
              onClick={() => {
                add(variantFor, variant.name, variant.price);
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
    </div>
  );
}
