import { useEffect, useMemo, useState } from "react";
import { Plus, Trash2, Save, FlaskConical } from "lucide-react";
import toast from "react-hot-toast";

import api, { errMsg } from "../../lib/api";
import { inr } from "../../lib/format";
import { Button, Field, inputCls, Spinner } from "./ui";

/**
 * Recipe editor — what one sellable unit consumes.
 *
 * Scoped per variant because a 500g cake and a 1kg cake do not use the same
 * amount of flour. The empty variant ("Base") is the fallback: a variant with
 * no recipe of its own inherits it, so a product with five sizes does not need
 * five near-identical recipes.
 *
 * The editable draft is derived from the saved recipe at the moment a variant
 * is chosen (or a save completes) rather than mirrored into state by an effect
 * — an effect that copies props into state renders twice and can clobber what
 * the user is typing.
 */
export default function RecipeEditor({ productId, variants = [] }) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [ingredients, setIngredients] = useState([]);
  const [recipes, setRecipes] = useState([]);
  const [variant, setVariant] = useState("");
  const [lines, setLines] = useState([]);
  const [yieldQty, setYieldQty] = useState("1");

  const variantOptions = useMemo(
    () => [
      { value: "", label: "Base (default for all sizes)" },
      ...variants.filter((v) => v?.name).map((v) => ({ value: v.name, label: v.name })),
    ],
    [variants]
  );

  const ingredientById = useMemo(
    () => Object.fromEntries(ingredients.map((i) => [String(i._id), i])),
    [ingredients]
  );

  const unitCost = useMemo(() => {
    const produced = Number(yieldQty) || 1;
    const total = lines.reduce((sum, line) => {
      const ing = ingredientById[line.ingredient];
      return sum + (Number(ing?.costPerUnit) || 0) * (Number(line.qty) || 0);
    }, 0);
    return Math.round((total / produced) * 100) / 100;
  }, [lines, ingredientById, yieldQty]);

  const draftFrom = (list, forVariant) => {
    const saved = list.find((r) => (r.variantName || "") === forVariant);
    if (!saved) {
      setLines([]);
      setYieldQty("1");
      return;
    }
    setLines(
      (saved.lines || []).map((line) => ({
        ingredient: String(line.ingredient?._id || line.ingredient),
        qty: String(line.qty ?? ""),
      }))
    );
    setYieldQty(String(saved.yieldQty ?? 1));
  };

  // Every setState here happens after an await, so the effect never renders
  // twice in a row.
  useEffect(() => {
    if (!productId) return;

    let alive = true;
    (async () => {
      try {
        const [recipeRes, ingRes] = await Promise.all([
          api.get(`/inventory/recipes/${productId}`),
          api.get("/inventory/ingredients", { params: { active: "1" } }),
        ]);
        if (!alive) return;

        const list = recipeRes.data.recipes || [];
        setRecipes(list);
        setIngredients(ingRes.data.ingredients || []);
        draftFrom(list, "");
      } catch {
        if (!alive) return;
        setRecipes([]);
        setIngredients([]);
      } finally {
        if (alive) setLoading(false);
      }
    })();

    return () => {
      alive = false;
    };
  }, [productId]);

  const chooseVariant = (next) => {
    setVariant(next);
    draftFrom(recipes, next);
  };

  const reload = async (forVariant) => {
    const [recipeRes, ingRes] = await Promise.all([
      api.get(`/inventory/recipes/${productId}`),
      api.get("/inventory/ingredients", { params: { active: "1" } }),
    ]);
    const list = recipeRes.data.recipes || [];
    setRecipes(list);
    setIngredients(ingRes.data.ingredients || []);
    draftFrom(list, forVariant);
  };

  const addLine = () => setLines((l) => [...l, { ingredient: "", qty: "" }]);
  const removeLine = (index) => setLines((l) => l.filter((_, i) => i !== index));
  const setLine = (index, key, value) =>
    setLines((l) => l.map((line, i) => (i === index ? { ...line, [key]: value } : line)));

  const save = async () => {
    const clean = lines
      .filter((line) => line.ingredient && Number(line.qty) > 0)
      .map((line) => ({ ingredient: line.ingredient, qty: Number(line.qty) }));

    setSaving(true);
    try {
      await api.put(`/inventory/recipes/${productId}`, {
        variantName: variant,
        lines: clean,
        yieldQty: Number(yieldQty) || 1,
      });
      toast.success(clean.length ? "Recipe saved" : "Recipe cleared");
      await reload(variant);
    } catch (err) {
      toast.error(errMsg(err));
    } finally {
      setSaving(false);
    }
  };

  if (loading) return <Spinner />;

  if (ingredients.length === 0) {
    return (
      <div className="rounded-xl border border-wine-100 bg-wine-50/40 px-4 py-3 text-sm text-cocoa-600">
        Add ingredients on the <strong>Inventory</strong> page first, then you can attach a recipe here.
      </div>
    );
  }

  const hasSavedRecipe = recipes.some((r) => (r.variantName || "") === variant && (r.lines || []).length > 0);

  return (
    <div>
      <div className="flex flex-wrap items-end gap-3 mb-4">
        <Field label="Recipe for">
          <select
            className={`${inputCls} min-w-[220px]`}
            value={variant}
            onChange={(e) => chooseVariant(e.target.value)}
          >
            {variantOptions.map((option) => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </select>
        </Field>
        <Field label="Batch yields" hint="How many units one run makes">
          <input
            type="number"
            min="0.001"
            step="1"
            className={`${inputCls} w-28`}
            value={yieldQty}
            onChange={(e) => setYieldQty(e.target.value)}
          />
        </Field>
        <div className="pb-1.5">
          <div className="text-[11px] font-medium text-cocoa-600">Cost per unit</div>
          <div className="text-lg font-semibold text-cocoa-900">{inr(unitCost)}</div>
        </div>
      </div>

      {lines.length === 0 ? (
        <div className="rounded-xl border border-dashed border-wine-200 px-4 py-6 text-center">
          <FlaskConical className="w-5 h-5 mx-auto text-cocoa-300 mb-2" />
          <p className="text-sm text-cocoa-500 mb-3">
            No recipe for this {variant ? "size" : "product"} yet — orders won&apos;t draw stock down.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <Button variant="outline" onClick={addLine}>
              <Plus className="w-4 h-4" /> Add ingredient
            </Button>
            {hasSavedRecipe && (
              <Button onClick={save} disabled={saving}>
                <Save className="w-4 h-4" /> {saving ? "Saving…" : "Save recipe"}
              </Button>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          {lines.map((line, index) => {
            const ing = ingredientById[line.ingredient];
            return (
              <div key={index} className="flex items-center gap-2">
                <select
                  className={`${inputCls} flex-1`}
                  value={line.ingredient}
                  onChange={(e) => setLine(index, "ingredient", e.target.value)}
                >
                  <option value="">Select ingredient…</option>
                  {ingredients.map((option) => (
                    <option key={option._id} value={option._id}>
                      {option.name} ({option.unit})
                    </option>
                  ))}
                </select>
                <input
                  type="number"
                  min="0"
                  step="0.001"
                  className={`${inputCls} w-28`}
                  placeholder="Qty"
                  value={line.qty}
                  onChange={(e) => setLine(index, "qty", e.target.value)}
                />
                <span className="text-xs text-cocoa-400 w-8">{ing?.unit || ""}</span>
                <button
                  type="button"
                  onClick={() => removeLine(index)}
                  className="p-2 rounded-lg hover:bg-rose-50 text-rose-500"
                  aria-label="Remove line"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            );
          })}
          <div className="flex items-center justify-between pt-1">
            <Button variant="ghost" onClick={addLine}>
              <Plus className="w-4 h-4" /> Add line
            </Button>
            <Button onClick={save} disabled={saving}>
              <Save className="w-4 h-4" /> {saving ? "Saving…" : "Save recipe"}
            </Button>
          </div>
        </div>
      )}

      {variant === "" && variantOptions.length > 1 && (
        <p className="text-[11px] text-cocoa-400 mt-3">
          Sizes without their own recipe inherit this base recipe.
        </p>
      )}
    </div>
  );
}
