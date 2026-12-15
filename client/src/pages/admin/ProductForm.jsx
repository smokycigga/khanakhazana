import { useEffect, useState } from "react";
import { useParams, useNavigate, Link } from "react-router-dom";
import { ArrowLeft, Plus, Trash2, X, Loader2 } from "lucide-react";
import toast from "react-hot-toast";
import api, { errMsg } from "../../lib/api";
import { compressImage } from "../../lib/imageCompress";
import { PageHeader, Button, Field, Modal, Spinner, inputCls } from "../../components/admin/ui";
import RecipeEditor from "../../components/admin/RecipeEditor";

// Sentinel for the "create one now" entry in the category select. It never
// reaches form.category — choosing it opens the modal instead.
const NEW_CATEGORY = "__new__";

const EMPTY = {
  name: "",
  sku: "",
  category: "",
  shortDescription: "",
  description: "",
  images: [],
  basePrice: "",
  variants: [],
  addOns: [],
  availability: "active",
  orderability: "online",
  featured: false,
  tags: [],
  prepTimeHours: 24,
  taxRate: "",
  costPrice: "",
  b2bPrice: "",
  internalNotes: "",
  status: "draft",
  publishAt: "",
};

export default function ProductForm() {
  const { id } = useParams();
  const navigate = useNavigate();
  const isNew = !id;
  const [form, setForm] = useState(EMPTY);
  const [categories, setCategories] = useState([]);
  const [loading, setLoading] = useState(!isNew);
  const [loadError, setLoadError] = useState("");
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [tagInput, setTagInput] = useState("");
  const [variantDraft, setVariantDraft] = useState({ name: "", price: "", b2bPrice: "" });
  const [addOnDraft, setAddOnDraft] = useState({ name: "", price: "" });
  const [categoryOpen, setCategoryOpen] = useState(false);
  const [creatingCategory, setCreatingCategory] = useState(false);
  const [newCategory, setNewCategory] = useState({ name: "", description: "", image: "" });

  useEffect(() => {
    api
      .get("/categories?all=1")
      .then((r) => setCategories(r.data.categories))
      .catch((err) => toast.error(errMsg(err)));
    if (!isNew) {
      api
        .get(`/products/admin/${id}`)
        .then((r) => {
          const p = r.data.product;
          setForm({
            ...EMPTY,
            ...p,
            category: p.category?._id || p.category,
            basePrice: String(p.basePrice),
            taxRate: p.taxRate == null ? "" : String(p.taxRate),
            costPrice: p.costPrice == null ? "" : String(p.costPrice),
            b2bPrice: p.b2bPrice == null ? "" : String(p.b2bPrice),
            prepTimeHours: p.prepTimeHours ?? 24,
            publishAt: p.publishAt ? String(p.publishAt).slice(0, 10) : "",
          });
          setLoadError("");
        })
        .catch((err) => setLoadError(errMsg(err)))
        .finally(() => setLoading(false));
    }
  }, [id, isNew]);

  const set = (k) => (e) => {
    const v = e?.target ? (e.target.type === "checkbox" ? e.target.checked : e.target.value) : e;
    setForm((f) => ({ ...f, [k]: v }));
  };

  // Variants and add-ons are edited in place. They used to render as read-only
  // text with only a delete button, so changing a price meant deleting the row
  // and retyping it — which is exactly what the shop was doing.
  const setRowField = (listKey, index, field, value) =>
    setForm((f) => ({
      ...f,
      [listKey]: f[listKey].map((row, i) => (i === index ? { ...row, [field]: value } : row)),
    }));

  // A store with no categories yet had no way forward from this screen: the
  // select was empty and Category is required, so the product could never be
  // saved. Choosing "Add new category…" creates one here and selects it.
  const onCategoryChange = (e) => {
    if (e.target.value !== NEW_CATEGORY) {
      return setForm((f) => ({ ...f, category: e.target.value }));
    }
    setNewCategory({ name: "", description: "", image: "" });
    setCategoryOpen(true);
  };

  const createCategory = async (e) => {
    e.preventDefault();
    setCreatingCategory(true);
    try {
      const { data } = await api.post("/categories", newCategory);
      setCategories((list) => [...list, data.category]);
      setForm((f) => ({ ...f, category: data.category._id }));
      toast.success(`Category "${data.category.name}" added`);
      setCategoryOpen(false);
    } catch (err) {
      toast.error(errMsg(err));
    } finally {
      setCreatingCategory(false);
    }
  };

  const uploadImage = async (file) => {
    setUploading(true);
    try {
      const dataUrl = await compressImage(file);
      const { data } = await api.post("/media", { dataUrl, alt: form.name });
      setForm((f) => ({ ...f, images: [...f.images, data.url] }));
      toast.success("Image uploaded");
    } catch (err) {
      toast.error(errMsg(err));
    } finally {
      setUploading(false);
    }
  };

  const save = async (e) => {
    e.preventDefault();
    if (!form.name || !form.category || !form.description) {
      return toast.error("Name, category and description are required");
    }
    if (Number(form.basePrice) < 0 || form.basePrice === "") {
      return toast.error("Enter a valid base price");
    }

    // The rows are editable now, so an emptied field is reachable. Without this
    // a cleared price would be saved as ₹0 and a cleared name as a blank size.
    const blankRow = [
      ...form.variants.map((v) => ({ kind: "size", name: v.name, price: v.price })),
      ...form.addOns.map((a) => ({ kind: "add-on", name: a.name, price: a.price })),
    ].find((row) => !String(row.name || "").trim() || row.price === "" || row.price == null);

    if (blankRow) {
      return toast.error(`Every ${blankRow.kind} needs a name and a price`);
    }

    const body = {
      name: form.name,
      sku: form.sku,
      category: form.category,
      shortDescription: form.shortDescription,
      description: form.description,
      images: form.images,
      basePrice: Number(form.basePrice),
      variants: form.variants.map((v) => ({ name: v.name, price: Number(v.price), b2bPrice: v.b2bPrice === "" || v.b2bPrice == null ? null : Number(v.b2bPrice) })),
      addOns: form.addOns.map((a) => ({ name: a.name, price: Number(a.price) })),
      availability: form.availability,
      orderability: form.orderability,
      featured: form.featured,
      tags: form.tags,
      prepTimeHours: Number(form.prepTimeHours) || 0,
      taxRate: form.taxRate === "" ? null : Number(form.taxRate),
      costPrice: form.costPrice === "" ? null : Number(form.costPrice),
      b2bPrice: form.b2bPrice === "" ? null : Number(form.b2bPrice),
      internalNotes: form.internalNotes,
      status: form.status,
      publishAt: form.status === "scheduled" && form.publishAt ? new Date(form.publishAt).toISOString() : null,
    };

    setSaving(true);
    try {
      if (isNew) {
        const { data } = await api.post("/products", body);
        toast.success("Product created");
        navigate(`/admin/products/${data.product._id}`);
      } else {
        await api.put(`/products/${id}`, body);
        toast.success("Saved");
      }
    } catch (err) {
      toast.error(errMsg(err));
    } finally {
      setSaving(false);
    }
  };

  if (loading) return <Spinner />;
  if (loadError) {
    return (
      <div className="space-y-4">
        <Link to="/admin/products" className="inline-flex items-center gap-1 text-sm text-cocoa-400 hover:text-wine-700">
          <ArrowLeft className="w-4 h-4" /> All products
        </Link>
        <div className="rounded-2xl border border-rose-200 bg-rose-50 p-6 text-sm text-rose-700">
          {loadError}
        </div>
      </div>
    );
  }

  return (
    <div>
      <Link to="/admin/products" className="inline-flex items-center gap-1 text-sm text-cocoa-400 hover:text-wine-700 mb-4">
        <ArrowLeft className="w-4 h-4" /> All products
      </Link>
      <PageHeader title={isNew ? "Add Product" : `Edit: ${form.name || ""}`} />

      <form onSubmit={save} className="space-y-5 max-w-4xl">
        {/* Basics */}
        <section className="bg-white rounded-2xl border border-wine-100 p-5 grid sm:grid-cols-2 gap-3">
          <Field label="Product name *">
            <input value={form.name} onChange={set("name")} className={inputCls} required />
          </Field>
          <Field label="SKU / internal code">
            <input value={form.sku} onChange={set("sku")} className={inputCls} />
          </Field>
          <Field label="Category *" hint={categories.length === 0 ? "No categories yet — choose “＋ Add new category…” below to make your first one." : "Renaming, hiding and reordering categories happens under Menu."}>
            <select value={form.category} onChange={onCategoryChange} className={inputCls} required>
              <option value="">Select category…</option>
              {categories.map((c) => (
                <option key={c._id} value={c._id}>{c.name}</option>
              ))}
              <option value={NEW_CATEGORY}>＋ Add new category…</option>
            </select>
          </Field>
          <Field label="Base price (₹) *">
            <input type="number" min="0" step="0.01" value={form.basePrice} onChange={set("basePrice")} className={inputCls} required />
          </Field>
          <Field label="Short description" span={2} hint="One line shown on menu cards">
            <input value={form.shortDescription} onChange={set("shortDescription")} className={inputCls} />
          </Field>
          <Field label="Full description *" span={2}>
            <textarea value={form.description} onChange={set("description")} rows={3} className={inputCls} required />
          </Field>
        </section>

        {/* Images */}
        <section className="bg-white rounded-2xl border border-wine-100 p-5">
          <h3 className="text-sm font-semibold text-cocoa-900 mb-3">Images</h3>
          <div className="flex flex-wrap gap-3">
            {form.images.map((url, i) => (
              <div key={i} className="relative w-24 h-24 group">
                <img src={url} alt="" className="w-24 h-24 rounded-xl object-cover border border-wine-100" />
                <button
                  type="button"
                  onClick={() => setForm((f) => ({ ...f, images: f.images.filter((_, idx) => idx !== i) }))}
                  className="absolute -top-1.5 -right-1.5 w-6 h-6 rounded-full bg-rose-600 text-white flex items-center justify-center shadow"
                  aria-label="Remove image"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
            <label className="w-24 h-24 rounded-xl border-2 border-dashed border-wine-200 flex flex-col items-center justify-center cursor-pointer hover:border-wine-400 text-cocoa-400">
              {uploading ? <Loader2 className="w-5 h-5 animate-spin" /> : <Plus className="w-5 h-5" />}
              <span className="text-[10px] mt-1">Upload</span>
              <input
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => e.target.files?.[0] && uploadImage(e.target.files[0])}
              />
            </label>
          </div>
          <p className="text-[11px] text-cocoa-400 mt-2">Images are compressed automatically and stored in the database — no external service needed.</p>
        </section>

        {/* Variants & add-ons */}
        <section className="bg-white rounded-2xl border border-wine-100 p-5 grid sm:grid-cols-2 gap-6">
          <div>
            <h3 className="text-sm font-semibold text-cocoa-900 mb-3">Variants / sizes</h3>
            <div className="space-y-2 mb-3">
              {form.variants.map((v, i) => (
                <div key={i} className="flex flex-wrap items-center gap-2">
                  <input
                    value={v.name}
                    onChange={(e) => setRowField("variants", i, "name", e.target.value)}
                    placeholder="e.g. 1 kg"
                    aria-label={`Size ${i + 1} name`}
                    className={`${inputCls} flex-1 min-w-[8rem]`}
                  />
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={v.price}
                    onChange={(e) => setRowField("variants", i, "price", e.target.value)}
                    placeholder="₹ Retail"
                    aria-label={`Size ${i + 1} retail price`}
                    className={`${inputCls} w-24`}
                  />
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={v.b2bPrice ?? ""}
                    onChange={(e) => setRowField("variants", i, "b2bPrice", e.target.value)}
                    placeholder="₹ B2B"
                    title="B2B wholesale price (optional)"
                    aria-label={`Size ${i + 1} B2B price`}
                    className={`${inputCls} w-24`}
                  />
                  <button
                    type="button"
                    onClick={() => setForm((f) => ({ ...f, variants: f.variants.filter((_, idx) => idx !== i) }))}
                    className="p-1.5 text-cocoa-400 hover:text-rose-600 shrink-0"
                    aria-label={`Remove size ${v.name || i + 1}`}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
            <div className="flex gap-2">
              <input placeholder="e.g. 1 kg" value={variantDraft.name} onChange={(e) => setVariantDraft({ ...variantDraft, name: e.target.value })} className={inputCls} />
              <input placeholder="₹ Retail" type="number" min="0" value={variantDraft.price} onChange={(e) => setVariantDraft({ ...variantDraft, price: e.target.value })} className={`${inputCls} w-24`} />
              <input placeholder="₹ B2B" type="number" min="0" value={variantDraft.b2bPrice} onChange={(e) => setVariantDraft({ ...variantDraft, b2bPrice: e.target.value })} className={`${inputCls} w-24`} title="B2B wholesale price (optional)" />
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  if (!variantDraft.name || variantDraft.price === "") return;
                  setForm((f) => ({ ...f, variants: [...f.variants, { name: variantDraft.name, price: variantDraft.price, b2bPrice: variantDraft.b2bPrice || "" }] }));
                  setVariantDraft({ name: "", price: "", b2bPrice: "" });
                }}
              >
                <Plus className="w-4 h-4" />
              </Button>
            </div>
          </div>

          <div>
            <h3 className="text-sm font-semibold text-cocoa-900 mb-3">Add-ons</h3>
            <div className="space-y-2 mb-3">
              {form.addOns.map((a, i) => (
                <div key={i} className="flex flex-wrap items-center gap-2">
                  <input
                    value={a.name}
                    onChange={(e) => setRowField("addOns", i, "name", e.target.value)}
                    placeholder="e.g. candles"
                    aria-label={`Add-on ${i + 1} name`}
                    className={`${inputCls} flex-1 min-w-[8rem]`}
                  />
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={a.price}
                    onChange={(e) => setRowField("addOns", i, "price", e.target.value)}
                    placeholder="₹"
                    aria-label={`Add-on ${i + 1} price`}
                    className={`${inputCls} w-24`}
                  />
                  <button
                    type="button"
                    onClick={() => setForm((f) => ({ ...f, addOns: f.addOns.filter((_, idx) => idx !== i) }))}
                    className="p-1.5 text-cocoa-400 hover:text-rose-600 shrink-0"
                    aria-label={`Remove add-on ${a.name || i + 1}`}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
            <div className="flex gap-2">
              <input placeholder="e.g. candles" value={addOnDraft.name} onChange={(e) => setAddOnDraft({ ...addOnDraft, name: e.target.value })} className={inputCls} />
              <input placeholder="₹" type="number" min="0" value={addOnDraft.price} onChange={(e) => setAddOnDraft({ ...addOnDraft, price: e.target.value })} className={`${inputCls} w-24`} />
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  if (!addOnDraft.name || addOnDraft.price === "") return;
                  setForm((f) => ({ ...f, addOns: [...f.addOns, { name: addOnDraft.name, price: addOnDraft.price }] }));
                  setAddOnDraft({ name: "", price: "" });
                }}
              >
                <Plus className="w-4 h-4" />
              </Button>
            </div>
          </div>
        </section>

        {/* Shop rules */}
        <section className="bg-white rounded-2xl border border-wine-100 p-5 grid sm:grid-cols-3 gap-3">
          <Field label="Availability">
            <select value={form.availability} onChange={set("availability")} className={inputCls}>
              <option value="active">Active</option>
              <option value="paused">Paused (back soon)</option>
              <option value="sold_out">Sold out</option>
            </select>
          </Field>
          <Field label="Orderability">
            <select value={form.orderability} onChange={set("orderability")} className={inputCls}>
              <option value="online">Orderable online</option>
              <option value="browse_only">Browse only (enquire)</option>
            </select>
          </Field>
          <Field label="Publishing status">
            <select value={form.status} onChange={set("status")} className={inputCls}>
              <option value="draft">Draft</option>
              <option value="published">Published</option>
              <option value="scheduled">Scheduled</option>
              <option value="archived">Archived</option>
            </select>
          </Field>
          {form.status === "scheduled" && (
            <Field label="Publish date">
              <input type="date" value={form.publishAt} onChange={set("publishAt")} className={inputCls} />
            </Field>
          )}
          <Field label="Prep time (hours notice)">
            <input type="number" min="0" value={form.prepTimeHours} onChange={set("prepTimeHours")} className={inputCls} />
          </Field>
          <Field label="Tax rate % (blank = store default)">
            <input type="number" min="0" max="100" step="0.01" value={form.taxRate} onChange={set("taxRate")} className={inputCls} />
          </Field>
          <Field label="Cost price ₹ (optional, for margin)">
            <input type="number" min="0" step="0.01" value={form.costPrice} onChange={set("costPrice")} className={inputCls} />
          </Field>
          <Field label="B2B price ₹ (wholesale)" hint="Internal only — never shown to customers">
            <input type="number" min="0" step="0.01" value={form.b2bPrice} onChange={set("b2bPrice")} className={inputCls} />
          </Field>
          <div className="flex items-end pb-1.5">
            <label className="flex items-center gap-2 text-sm text-cocoa-700 cursor-pointer">
              <input type="checkbox" checked={form.featured} onChange={set("featured")} className="accent-wine-600 w-4 h-4" />
              Featured on homepage
            </label>
          </div>
        </section>

        {/* Tags */}
        <section className="bg-white rounded-2xl border border-wine-100 p-5">
          <h3 className="text-sm font-semibold text-cocoa-900 mb-3">Tags / badges</h3>
          <div className="flex flex-wrap gap-2 mb-3">
            {form.tags.map((t) => (
              <span key={t} className="inline-flex items-center gap-1.5 bg-wine-50 border border-wine-100 text-wine-700 rounded-full px-3 py-1 text-xs font-medium">
                {t}
                <button type="button" onClick={() => setForm((f) => ({ ...f, tags: f.tags.filter((x) => x !== t) }))}>
                  <X className="w-3 h-3" />
                </button>
              </span>
            ))}
          </div>
          <div className="flex gap-2 flex-wrap">
            {["bestseller", "new", "eggless", "seasonal"].map((preset) => (
              <button
                type="button"
                key={preset}
                onClick={() => !form.tags.includes(preset) && setForm((f) => ({ ...f, tags: [...f.tags, preset] }))}
                className="text-xs border border-wine-100 rounded-full px-3 py-1 text-cocoa-500 hover:border-wine-300"
              >
                + {preset}
              </button>
            ))}
            <div className="flex gap-1">
              <input value={tagInput} onChange={(e) => setTagInput(e.target.value)} placeholder="custom tag" className={`${inputCls} !w-36`} />
              <Button type="button" variant="outline" onClick={() => {
                if (tagInput.trim() && !form.tags.includes(tagInput.trim())) {
                  setForm((f) => ({ ...f, tags: [...f.tags, tagInput.trim()] }));
                }
                setTagInput("");
              }}><Plus className="w-4 h-4" /></Button>
            </div>
          </div>
        </section>

        {/* Recipe — what one unit consumes, so orders draw stock down */}
        {!isNew && (
          <section className="bg-white rounded-2xl border border-wine-100 p-5">
            <h3 className="text-sm font-semibold text-cocoa-900 mb-1">Recipe</h3>
            <p className="text-[12px] text-cocoa-400 mb-4">
              Ingredients used per unit. Confirming an order deducts these from stock.
            </p>
            <RecipeEditor productId={id} variants={form.variants || []} />
          </section>
        )}

        {/* Internal */}
        <section className="bg-white rounded-2xl border border-wine-100 p-5">
          <h3 className="text-sm font-semibold text-cocoa-900 mb-3">Internal notes <span className="text-cocoa-400 font-normal">(never shown to customers)</span></h3>
          <textarea value={form.internalNotes} onChange={set("internalNotes")} rows={2} className={inputCls} />
        </section>

        <div className="flex items-center gap-3 pb-8">
          <Button type="submit" disabled={saving || uploading} className="px-8">
            {saving && <Loader2 className="w-4 h-4 animate-spin" />} {isNew ? "Create Product" : "Save Changes"}
          </Button>
          <Link to="/admin/products" className="text-sm text-cocoa-400 hover:text-wine-700">Cancel</Link>
        </div>
      </form>

      <Modal open={categoryOpen} onClose={() => setCategoryOpen(false)} title="New category">
        <form onSubmit={createCategory} className="space-y-4">
          <Field label="Name *">
            <input
              value={newCategory.name}
              onChange={(e) => setNewCategory({ ...newCategory, name: e.target.value })}
              className={inputCls}
              required
              autoFocus
            />
          </Field>
          <Field label="Description" hint="One line, shown under the category heading">
            <input
              value={newCategory.description}
              onChange={(e) => setNewCategory({ ...newCategory, description: e.target.value })}
              className={inputCls}
            />
          </Field>
          <Field label="Image URL" hint="Optional — a /images/… path or any public image link">
            <input
              value={newCategory.image}
              onChange={(e) => setNewCategory({ ...newCategory, image: e.target.value })}
              placeholder="/images/menu-items/…"
              className={inputCls}
            />
          </Field>
          <Button type="submit" disabled={creatingCategory} className="w-full">
            {creatingCategory && <Loader2 className="w-4 h-4 animate-spin" />} Add category & select it
          </Button>
        </form>
      </Modal>
    </div>
  );
}
