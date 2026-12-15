import { useEffect, useMemo, useState } from "react";
import { Plus, Pencil, Trash2, DoorOpen } from "lucide-react";
import toast from "react-hot-toast";

import api, { errMsg } from "../../lib/api";
import { inr } from "../../lib/format";
import {
  Badge, Button, ConfirmButton, EmptyState, Field, inputCls, Modal, PageHeader, Spinner,
} from "../../components/admin/ui";

const EMPTY = { name: "", area: "Main", seats: 4, note: "" };

const STATUS_STYLE = {
  free: "border-emerald-200 bg-emerald-50/60",
  occupied: "border-amber-200 bg-amber-50/60",
  reserved: "border-sky-200 bg-sky-50/60",
  cleaning: "border-wine-100 bg-wine-50/40",
};

const STATUS_LABEL = {
  free: "Free",
  occupied: "Occupied",
  reserved: "Reserved",
  cleaning: "Cleaning",
};

export default function Floor() {
  const [tables, setTables] = useState(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [editId, setEditId] = useState(null);
  const [form, setForm] = useState(EMPTY);
  const [saving, setSaving] = useState(false);

  const load = () => {
    api.get("/pos/tables")
      .then((res) => setTables(res.data.tables || []))
      .catch((err) => {
        toast.error(errMsg(err));
        setTables([]);
      });
  };

  useEffect(() => {
    load();
  }, []);

  const areas = useMemo(() => {
    if (!tables) return [];
    const grouped = {};
    for (const table of tables) {
      (grouped[table.area] ||= []).push(table);
    }
    return Object.entries(grouped);
  }, [tables]);

  const openCreate = () => {
    setEditId(null);
    setForm(EMPTY);
    setModalOpen(true);
  };

  const openEdit = (table) => {
    setEditId(table._id);
    setForm({ name: table.name, area: table.area || "Main", seats: table.seats || 4, note: table.note || "" });
    setModalOpen(true);
  };

  const save = async (event) => {
    event.preventDefault();
    setSaving(true);
    try {
      const payload = { ...form, seats: Number(form.seats) || 1 };
      if (editId) await api.put(`/pos/tables/${editId}`, payload);
      else await api.post("/pos/tables", payload);
      toast.success(editId ? "Table updated" : "Table added");
      setModalOpen(false);
      load();
    } catch (err) {
      toast.error(errMsg(err));
    } finally {
      setSaving(false);
    }
  };

  const release = async (table) => {
    try {
      await api.post(`/pos/tables/${table._id}/release`);
      toast.success(`${table.name} released`);
      load();
    } catch (err) {
      toast.error(errMsg(err));
    }
  };

  const remove = async (table) => {
    try {
      await api.delete(`/pos/tables/${table._id}`);
      toast.success("Table deleted");
      load();
    } catch (err) {
      toast.error(errMsg(err));
    }
  };

  if (tables === null) return <Spinner />;

  return (
    <div>
      <PageHeader
        title="Floor"
        subtitle="Tables, their status, and what is currently sitting on them."
        actions={<Button onClick={openCreate}><Plus className="w-4 h-4" /> Add table</Button>}
      />

      {tables.length === 0 ? (
        <EmptyState
          icon="🪑"
          title="No tables yet"
          hint="Add your tables to start opening dine-in bills and joining tables onto one tab."
        />
      ) : (
        areas.map(([area, list]) => (
          <div key={area} className="mb-7">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-cocoa-400 mb-2">{area}</h3>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2">
              {list.map((table) => (
                <div
                  key={table._id}
                  className={`rounded-xl border p-3 ${STATUS_STYLE[table.status] || "border-wine-100"}`}
                >
                  <div className="flex items-start justify-between">
                    <div className="font-semibold text-cocoa-900">{table.name}</div>
                    <Badge>{STATUS_LABEL[table.status] || table.status}</Badge>
                  </div>
                  <div className="text-[11px] text-cocoa-400 mt-0.5">{table.seats} seats</div>

                  {table.currentOrder ? (
                    <div className="mt-2 text-[11px] text-cocoa-600">
                      <div className="font-medium">{table.currentOrder.orderNumber}</div>
                      <div>{inr(table.currentOrder.grandTotal || 0)}</div>
                      {table.currentOrder.dining?.guests > 0 && (
                        <div>{table.currentOrder.dining.guests} guests</div>
                      )}
                      {table.currentOrder.dining?.captain?.name && (
                        <div className="text-cocoa-400">{table.currentOrder.dining.captain.name}</div>
                      )}
                    </div>
                  ) : (
                    <div className="mt-2 text-[11px] text-cocoa-400">No open bill</div>
                  )}

                  <div className="flex items-center gap-1 mt-2.5">
                    <button
                      onClick={() => openEdit(table)}
                      className="p-1.5 rounded-lg hover:bg-white/70 text-cocoa-500"
                      title="Edit"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                    {table.status !== "free" && (
                      <button
                        onClick={() => release(table)}
                        className="p-1.5 rounded-lg hover:bg-white/70 text-cocoa-500"
                        title="Mark free"
                      >
                        <DoorOpen className="w-3.5 h-3.5" />
                      </button>
                    )}
                    {!table.currentOrder && (
                      <ConfirmButton
                        onConfirm={() => remove(table)}
                        confirmLabel="Delete?"
                        className="p-1.5 rounded-lg hover:bg-white/70 text-rose-500"
                        title="Delete"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </ConfirmButton>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))
      )}

      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title={editId ? "Edit table" : "Add table"}>
        <form onSubmit={save} className="grid grid-cols-2 gap-3">
          <Field label="Name">
            <input className={inputCls} value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} required placeholder="T1" />
          </Field>
          <Field label="Area">
            <input className={inputCls} value={form.area} onChange={(e) => setForm((f) => ({ ...f, area: e.target.value }))} placeholder="Main" />
          </Field>
          <Field label="Seats">
            <input type="number" min="1" className={inputCls} value={form.seats} onChange={(e) => setForm((f) => ({ ...f, seats: e.target.value }))} />
          </Field>
          <Field label="Note">
            <input className={inputCls} value={form.note} onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))} placeholder="Optional" />
          </Field>
          <div className="col-span-2 flex justify-end gap-2 pt-2">
            <Button variant="ghost" onClick={() => setModalOpen(false)}>Cancel</Button>
            <Button type="submit" disabled={saving}>{saving ? "Saving…" : "Save"}</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
