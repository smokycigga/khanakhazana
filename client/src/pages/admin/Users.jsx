import { useEffect, useState } from "react";
import { Pencil, Plus } from "lucide-react";
import toast from "react-hot-toast";
import api, { errMsg } from "../../lib/api";
import { fmtDate, inr } from "../../lib/format";
import { ROLE_LABELS } from "../../lib/meta";
import { PageHeader, Spinner, Th, Td, TableWrap, Badge, Button, Field, inputCls, Modal } from "../../components/admin/ui";

const EMPTY_FORM = {
  name: "",
  email: "",
  password: "",
  role: "staff",
  monthlySalary: "",
  outlets: [],
  defaultOutlet: "",
};

export default function Users() {
  const [users, setUsers] = useState(null);
  const [outlets, setOutlets] = useState([]);
  const [addOpen, setAddOpen] = useState(false);
  const [editUser, setEditUser] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);

  const load = () => api.get("/users").then((r) => setUsers(r.data.users)).catch(() => setUsers([]));
  useEffect(() => {
    load();
    api.get("/outlets").then((r) => setOutlets(r.data.outlets || [])).catch(() => {});
  }, []);

  const toggleOutlet = (outletId) =>
    setForm((prev) => {
      const exists = prev.outlets.includes(outletId);
      const nextOutlets = exists
        ? prev.outlets.filter((id) => id !== outletId)
        : [...prev.outlets, outletId];
      const nextDefault =
        nextOutlets.length > 0 && prev.defaultOutlet && !nextOutlets.includes(prev.defaultOutlet)
          ? ""
          : prev.defaultOutlet;
      return { ...prev, outlets: nextOutlets, defaultOutlet: nextDefault };
    });

  const create = async (e) => {
    e.preventDefault();
    try {
      await api.post("/users", {
        name: form.name,
        email: form.email,
        password: form.password,
        role: form.role,
        monthlySalary: form.monthlySalary === "" ? 0 : Number(form.monthlySalary),
        ...(outlets.length > 0
          ? {
              outlets: form.outlets,
              defaultOutlet: form.defaultOutlet || null,
            }
          : {}),
      });
      toast.success("User created");
      setAddOpen(false);
      setForm(EMPTY_FORM);
      load();
    } catch (err) {
      toast.error(errMsg(err));
    }
  };

  const openEdit = (u) => {
    setEditUser(u);
    setForm({
      name: u.name || "",
      email: u.email || "",
      password: "",
      role: u.role || "staff",
      monthlySalary: u.monthlySalary != null ? String(u.monthlySalary) : "",
      outlets: (u.outlets || []).map(String),
      defaultOutlet: u.defaultOutlet ? String(u.defaultOutlet) : "",
    });
  };

  const saveEdit = async (e) => {
    e.preventDefault();
    if (!editUser) return;
    try {
      await api.put(`/users/${editUser._id}`, {
        name: form.name,
        ...(editUser.role !== "owner" ? { role: form.role } : {}),
        ...(form.password ? { password: form.password } : {}),
        monthlySalary: form.monthlySalary === "" ? 0 : Number(form.monthlySalary),
        ...(outlets.length > 0
          ? {
              outlets: form.outlets,
              defaultOutlet: form.defaultOutlet || null,
            }
          : {}),
      });
      toast.success("User updated");
      setEditUser(null);
      setForm(EMPTY_FORM);
      load();
    } catch (err) {
      toast.error(errMsg(err));
    }
  };

  const updateUser = async (id, patch) => {
    try {
      await api.put(`/users/${id}`, patch);
      load();
    } catch (err) {
      toast.error(errMsg(err));
    }
  };

  const defaultOutletOptions = form.outlets.length > 0
    ? outlets.filter((o) => form.outlets.includes(o._id))
    : outlets;

  return (
    <div>
      <PageHeader
        title="Users & Roles"
        subtitle="Owner has full access. Roles are enforced by the server."
        actions={<Button onClick={() => { setForm(EMPTY_FORM); setAddOpen(true); }}><Plus className="w-4 h-4" /> Add User</Button>}
      />

      {!users ? (
        <Spinner />
      ) : (
        <TableWrap>
          <thead>
            <tr>
              <Th>User</Th>
              <Th>Role</Th>
              <Th>Salary</Th>
              <Th>Status</Th>
              <Th>Joined</Th>
              <Th></Th>
            </tr>
          </thead>
          <tbody>
            {users.map((u) => (
              <tr key={u._id} className="hover:bg-wine-50/50">
                <Td label="User">
                  <div className="font-medium text-cocoa-800">{u.name}</div>
                  <div className="text-xs text-cocoa-400">{u.email}</div>
                </Td>
                <Td label="Role">
                  <select
                    value={u.role}
                    disabled={u.role === "owner"}
                    onChange={(e) => updateUser(u._id, { role: e.target.value })}
                    className="border border-wine-100 rounded-lg px-2 py-1 text-sm bg-white disabled:opacity-60"
                  >
                    {Object.entries(ROLE_LABELS).map(([k, v]) => (
                      <option key={k} value={k}>{v}</option>
                    ))}
                  </select>
                </Td>
                <Td className="text-sm text-cocoa-600" label="Salary">
                  {u.monthlySalary > 0 ? inr(u.monthlySalary) : "—"}
                </Td>
                <Td label="Status">
                  <Badge className={u.active ? "bg-emerald-100 text-emerald-800" : "bg-gray-200 text-gray-600"}>
                    {u.active ? "Active" : "Deactivated"}
                  </Badge>
                </Td>
                <Td className="text-xs text-cocoa-400" label="Joined">{fmtDate(u.createdAt)}</Td>
                <Td label="Actions">
                  <div className="flex items-center gap-3">
                    <button
                      onClick={() => openEdit(u)}
                      className="inline-flex items-center gap-1 text-xs text-cocoa-500 hover:text-wine-700"
                    >
                      <Pencil className="w-3.5 h-3.5" /> Edit
                    </button>
                    {u.role !== "owner" && (
                      <button
                        onClick={() => updateUser(u._id, { active: !u.active })}
                        className="text-xs text-wine-600 hover:underline"
                      >
                        {u.active ? "Deactivate" : "Reactivate"}
                      </button>
                    )}
                  </div>
                </Td>
              </tr>
            ))}
          </tbody>
        </TableWrap>
      )}

      <div className="bg-white rounded-2xl border border-wine-100 p-5 mt-6 max-w-2xl">
        <h3 className="text-sm font-semibold text-cocoa-900 mb-3">What each role can do</h3>
        <div className="grid sm:grid-cols-2 gap-x-6 gap-y-2 text-sm text-cocoa-500">
          <div><span className="font-medium text-cocoa-800">Owner</span> — everything: settings, users, audit log, finances.</div>
          <div><span className="font-medium text-cocoa-800">Manager</span> — catalog, menu, orders, customers, invoices, analytics.</div>
          <div><span className="font-medium text-cocoa-800">Staff</span> — order processing, status updates, customer lookup.</div>
          <div><span className="font-medium text-cocoa-800">Accounts</span> — invoices, payments, expenses, exports, reports.</div>
        </div>
      </div>

      <Modal open={addOpen} onClose={() => setAddOpen(false)} title="Add user">
        <form onSubmit={create} className="space-y-4">
          <Field label="Name *">
            <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className={inputCls} required autoFocus />
          </Field>
          <Field label="Email *">
            <input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} className={inputCls} required />
          </Field>
          <Field label="Password *" hint="Minimum 8 characters — share it securely, they can change it after login.">
            <input type="text" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} className={inputCls} required minLength={8} />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Role *">
              <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })} className={inputCls}>
                {Object.entries(ROLE_LABELS).filter(([k]) => k !== "owner").map(([k, v]) => (
                  <option key={k} value={k}>{v}</option>
                ))}
              </select>
            </Field>
            <Field label="Monthly salary (₹)">
              <input type="number" min="0" step="1" value={form.monthlySalary} onChange={(e) => setForm({ ...form, monthlySalary: e.target.value })} placeholder="0" className={inputCls} />
            </Field>
          </div>
          {outlets.length > 0 && (
            <>
              <Field label="Allowed outlets" hint="Leave all unchecked for access to every outlet.">
                <div className="grid grid-cols-2 gap-2 pt-1">
                  {outlets.map((o) => (
                    <label key={o._id} className="flex items-center gap-2 text-sm text-cocoa-700">
                      <input
                        type="checkbox"
                        checked={form.outlets.includes(o._id)}
                        onChange={() => toggleOutlet(o._id)}
                        className="accent-wine-600"
                      />
                      {o.name}
                    </label>
                  ))}
                </div>
              </Field>
              <Field label="Default outlet">
                <select value={form.defaultOutlet} onChange={(e) => setForm({ ...form, defaultOutlet: e.target.value })} className={inputCls}>
                  <option value="">None (use store default)</option>
                  {defaultOutletOptions.map((o) => (
                    <option key={o._id} value={o._id}>{o.name}</option>
                  ))}
                </select>
              </Field>
            </>
          )}
          <Button type="submit" className="w-full">Create User</Button>
        </form>
      </Modal>

      <Modal open={!!editUser} onClose={() => setEditUser(null)} title={`Edit user — ${editUser?.name || ""}`}>
        <form onSubmit={saveEdit} className="space-y-4">
          <Field label="Name *">
            <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className={inputCls} required />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Role">
              <select value={form.role} disabled={editUser?.role === "owner"} onChange={(e) => setForm({ ...form, role: e.target.value })} className={inputCls}>
                {Object.entries(ROLE_LABELS).map(([k, v]) => (
                  <option key={k} value={k}>{v}</option>
                ))}
              </select>
            </Field>
            <Field label="Monthly salary (₹)">
              <input type="number" min="0" step="1" value={form.monthlySalary} onChange={(e) => setForm({ ...form, monthlySalary: e.target.value })} placeholder="0" className={inputCls} />
            </Field>
          </div>
          <Field label="Reset password" hint="Leave blank to keep the existing password.">
            <input type="text" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} minLength={8} className={inputCls} />
          </Field>
          {outlets.length > 0 && (
            <>
              <Field label="Allowed outlets" hint="Leave all unchecked for access to every outlet.">
                <div className="grid grid-cols-2 gap-2 pt-1">
                  {outlets.map((o) => (
                    <label key={o._id} className="flex items-center gap-2 text-sm text-cocoa-700">
                      <input
                        type="checkbox"
                        checked={form.outlets.includes(o._id)}
                        onChange={() => toggleOutlet(o._id)}
                        className="accent-wine-600"
                      />
                      {o.name}
                    </label>
                  ))}
                </div>
              </Field>
              <Field label="Default outlet">
                <select value={form.defaultOutlet} onChange={(e) => setForm({ ...form, defaultOutlet: e.target.value })} className={inputCls}>
                  <option value="">None (use store default)</option>
                  {defaultOutletOptions.map((o) => (
                    <option key={o._id} value={o._id}>{o.name}</option>
                  ))}
                </select>
              </Field>
            </>
          )}
          <Button type="submit" className="w-full">Save Changes</Button>
        </form>
      </Modal>
    </div>
  );
}
