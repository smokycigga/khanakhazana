import { useEffect, useState } from "react";
import { NavLink, Outlet, useNavigate } from "react-router-dom";
import {
  LayoutDashboard, ShoppingBag, Cake, LayoutGrid, Users, MessageSquareHeart,
  Receipt, Wallet, FileBarChart, Settings, ShieldCheck, LogOut, Menu as MenuIcon, X,
  ContactRound, ClipboardCheck, Megaphone, Handshake, Boxes,
  Calculator, Armchair, ChefHat, BadgeIndianRupee, Plug, Store, MonitorPlay, ClipboardList,
  TicketPercent, WalletCards, HandCoins,
} from "lucide-react";
import api from "../../lib/api";
import { useAuth } from "../../store/AuthContext";

const NAV = [
  { to: "/admin", label: "Dashboard", icon: LayoutDashboard, end: true, perm: "analytics:read" },
  { to: "/admin/pos", label: "Counter", icon: Calculator, perm: "pos:operate" },
  { to: "/admin/floor", label: "Floor", icon: Armchair, perm: "pos:operate" },
  { to: "/admin/outlets", label: "Outlets", icon: Store, perm: "outlets:read" },
  { to: "/admin/kiosk", label: "Kiosk", icon: MonitorPlay, perm: "pos:operate" },
  { to: "/admin/operations", label: "Operations", icon: ClipboardList, perm: "analytics:read" },
  { to: "/admin/coupons", label: "Coupons", icon: TicketPercent, perm: "finance:read" },
  { to: "/admin/wallet", label: "Wallet", icon: WalletCards, perm: "finance:read" },
  { to: "/admin/payroll", label: "Payroll", icon: HandCoins, perm: "finance:read" },
  { to: "/admin/kitchen", label: "Kitchen", icon: ChefHat, perm: "pos:operate" },
  { to: "/admin/orders", label: "Orders", icon: ShoppingBag, perm: "orders:read" },
  { to: "/admin/products", label: "Products", icon: Cake, perm: "catalog:read" },
  { to: "/admin/inventory", label: "Inventory", icon: Boxes, perm: "inventory:read" },
  { to: "/admin/b2b", label: "B2B catalogue", icon: Handshake, perm: "catalog:read" },
  { to: "/admin/menu", label: "Menu", icon: LayoutGrid, perm: "catalog:read" },
  { to: "/admin/customers", label: "Customers", icon: Users, perm: "customers:read" },
  { to: "/admin/crm", label: "CRM", icon: ContactRound, perm: "customers:read" },
  { to: "/admin/tasks", label: "Tasks", icon: ClipboardCheck, perm: "customers:read" },
  { to: "/admin/campaigns", label: "Campaigns", icon: Megaphone, perm: "analytics:read" },
  { to: "/admin/enquiries", label: "Enquiries", icon: MessageSquareHeart, perm: "enquiries:read" },
  { to: "/admin/invoices", label: "Invoices", icon: Receipt, perm: "finance:read" },
  { to: "/admin/expenses", label: "Expenses", icon: Wallet, perm: "expenses:read" },
  { to: "/admin/reports", label: "Reports", icon: FileBarChart, perm: "analytics:read" },
  { to: "/admin/captains", label: "Captains", icon: BadgeIndianRupee, perm: "captains:read" },
  { to: "/admin/aggregator", label: "Zomato & Swiggy", icon: Plug, perm: "aggregator:write" },
  { to: "/admin/settings", label: "Settings", icon: Settings, perm: "settings:read" },
];

export default function AdminLayout() {
  const { user, logout, can } = useAuth();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [outlets, setOutlets] = useState([]);
  const [outletId, setOutletId] = useState(() => localStorage.getItem("cs_outlet") || "");

  useEffect(() => {
    if (!can("outlets:read")) return;
    const loadOutlets = (retried = false) => {
      api.get("/outlets").then((res) => {
        const list = res.data.outlets || [];
        setOutlets(list);
        const stored = localStorage.getItem("cs_outlet");
        const stillValid = stored && list.some((outlet) => outlet._id === stored);
        const pick = stillValid ? stored : res.data.current || list.find((o) => o.isDefault)?._id || list[0]?._id || "";
        if (pick) {
          localStorage.setItem("cs_outlet", pick);
          setOutletId(pick);
        } else {
          localStorage.removeItem("cs_outlet");
          setOutletId("");
        }
      }).catch((err) => {
        // A stale cs_outlet from another user/tenant causes 403; clear it and retry once.
        if (!retried && err?.response?.status === 403 && localStorage.getItem("cs_outlet")) {
          localStorage.removeItem("cs_outlet");
          setOutletId("");
          loadOutlets(true);
        }
      });
    };
    loadOutlets();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const navItems = NAV.filter((n) => (n.perm ? can(n.perm) : true));

  return (
    <div className="min-h-screen bg-cream-100 flex">
      {/* Sidebar */}
      <aside
        className={`fixed lg:sticky top-0 z-40 h-screen w-64 bg-wine-900 text-blush-100 flex flex-col shrink-0 transition-transform ${
          open ? "translate-x-0" : "-translate-x-full lg:translate-x-0"
        }`}
      >
        <div className="px-5 py-5 border-b border-wine-800 flex items-center justify-between">
          <div>
            <div className="font-display text-xl font-semibold text-white">Demo</div>
            <div className="text-[10px] tracking-[0.2em] uppercase text-blush-300/60">Admin Studio</div>
          </div>
          <button className="lg:hidden p-1" onClick={() => setOpen(false)} aria-label="Close sidebar">
            <X className="w-5 h-5" />
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto py-4 px-3 space-y-0.5">
          {navItems.map(({ to, label, icon: Icon, end }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              onClick={() => setOpen(false)}
              className={({ isActive }) =>
                `flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition-colors ${
                  isActive ? "bg-wine-700 text-white" : "text-blush-200/80 hover:bg-wine-800 hover:text-white"
                }`
              }
            >
              <Icon className="w-4 h-4 shrink-0" /> {label}
            </NavLink>
          ))}

          {can("users:manage") && (
            <NavLink
              to="/admin/users"
              onClick={() => setOpen(false)}
              className={({ isActive }) =>
                `flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition-colors ${
                  isActive ? "bg-wine-700 text-white" : "text-blush-200/80 hover:bg-wine-800 hover:text-white"
                }`
              }
            >
              <ShieldCheck className="w-4 h-4" /> Users
            </NavLink>
          )}

          {can("audit:read") && (
            <NavLink
              to="/admin/audit"
              onClick={() => setOpen(false)}
              className={({ isActive }) =>
                `flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition-colors ${
                  isActive ? "bg-wine-700 text-white" : "text-blush-200/80 hover:bg-wine-800 hover:text-white"
                }`
              }
            >
              <ShieldCheck className="w-4 h-4" /> Audit Log
            </NavLink>
          )}
        </nav>

        <div className="px-4 py-4 border-t border-wine-800">
          {outlets.length > 0 && (
            <label className="block mb-3">
              <span className="text-[10px] uppercase tracking-wide text-blush-300/50">Working in</span>
              <select
                value={outletId}
                onChange={(event) => {
                  localStorage.setItem("cs_outlet", event.target.value);
                  // A full reload is deliberate: every cached list on screen
                  // belongs to the outlet we are leaving.
                  window.location.reload();
                }}
                className="mt-1 w-full bg-wine-800 text-white text-sm rounded-xl px-3 py-2 border border-wine-700 focus:outline-none"
              >
                {outlets.map((outlet) => (
                  <option key={outlet._id} value={outlet._id}>{outlet.name}</option>
                ))}
              </select>
            </label>
          )}
          <div className="flex items-center gap-3 mb-3">
            <div className="w-9 h-9 rounded-full bg-wine-700 flex items-center justify-center text-sm font-semibold text-white">
              {user?.name?.[0]?.toUpperCase() || "A"}
            </div>
            <div className="min-w-0">
              <div className="text-sm font-medium text-white truncate">{user?.name}</div>
              <div className="text-[11px] text-blush-300/60 capitalize">{user?.role}</div>
            </div>
          </div>
          <button
            onClick={() => {
              logout();
              navigate("/admin/login");
            }}
            className="w-full flex items-center gap-2 px-3 py-2 rounded-xl text-sm text-blush-200/80 hover:bg-wine-800 hover:text-white transition-colors"
          >
            <LogOut className="w-4 h-4" /> Sign out
          </button>
        </div>
      </aside>

      {open && <div className="fixed inset-0 z-30 bg-cocoa-900/40 lg:hidden" onClick={() => setOpen(false)} />}

      {/* Content */}
      <div className="flex-1 min-w-0">
        <div className="lg:hidden sticky top-0 z-20 bg-wine-900 text-white px-4 py-3 flex items-center justify-between">
          <div className="font-display font-semibold">Demo Admin</div>
          <button onClick={() => setOpen(true)} aria-label="Open sidebar">
            <MenuIcon className="w-5 h-5" />
          </button>
        </div>
        <main className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
