import { Suspense } from "react";
import { Routes, Route, Navigate, useLocation } from "react-router-dom";

import ChunkErrorBoundary from "./components/ChunkErrorBoundary";
import { lazyRoute } from "./lib/lazyRoute";

import Home from "./pages/Home";
import Menu from "./pages/Menu";

// Only the two browsing pages are in the first bundle. Everything else — the
// checkout form, the framer-motion about page, the QR share sheet, the invoice
// PDF tooling — is split into its own chunk and fetched when it is opened, so a
// visitor reading the home page on a phone no longer downloads the whole shop.
//
// lazyRoute, not lazy: a tab left open across a deploy asks for a chunk hash
// that no longer exists, and the plain import rejects and blanks the screen.
// lazyRoute reloads once to pick up the new hashes (see lib/lazyRoute.js).
const ProductDetail = lazyRoute(() => import("./pages/ProductDetail"));
const CustomCakes = lazyRoute(() => import("./pages/CustomCakes"));
const About = lazyRoute(() => import("./pages/About"));
const Contact = lazyRoute(() => import("./pages/Contact"));
const Cart = lazyRoute(() => import("./pages/Cart"));
const Checkout = lazyRoute(() => import("./pages/Checkout"));
const OrderConfirmation = lazyRoute(() => import("./pages/OrderConfirmation"));
const Track = lazyRoute(() => import("./pages/Track"));

// The admin section is code-split so public storefront visitors never pay for
// the admin pages on first load. Each admin route loads its chunk on demand.
const AdminLogin = lazyRoute(() => import("./pages/admin/Login"));
const AdminLayout = lazyRoute(() => import("./components/admin/Layout"));
const Dashboard = lazyRoute(() => import("./pages/admin/Dashboard"));
const Orders = lazyRoute(() => import("./pages/admin/Orders"));
const OrderDetail = lazyRoute(() => import("./pages/admin/OrderDetail"));
const ManualOrder = lazyRoute(() => import("./pages/admin/ManualOrder"));
const Products = lazyRoute(() => import("./pages/admin/Products"));
const ProductForm = lazyRoute(() => import("./pages/admin/ProductForm"));
const B2BCatalogue = lazyRoute(() => import("./pages/admin/B2BCatalogue"));
const MenuManager = lazyRoute(() => import("./pages/admin/MenuManager"));
const Customers = lazyRoute(() => import("./pages/admin/Customers"));
const CustomerDetail = lazyRoute(() => import("./pages/admin/CustomerDetail"));
const CRM = lazyRoute(() => import("./pages/admin/CRM"));
const Tasks = lazyRoute(() => import("./pages/admin/Tasks"));
const Campaigns = lazyRoute(() => import("./pages/admin/Campaigns"));
const Enquiries = lazyRoute(() => import("./pages/admin/Enquiries"));
const Invoices = lazyRoute(() => import("./pages/admin/Invoices"));
const InvoiceDetail = lazyRoute(() => import("./pages/admin/InvoiceDetail"));
const Expenses = lazyRoute(() => import("./pages/admin/Expenses"));
const Inventory = lazyRoute(() => import("./pages/admin/Inventory"));
const Pos = lazyRoute(() => import("./pages/admin/Pos"));
const Floor = lazyRoute(() => import("./pages/admin/Floor"));
const Kitchen = lazyRoute(() => import("./pages/admin/Kitchen"));
const Captains = lazyRoute(() => import("./pages/admin/Captains"));
const Aggregator = lazyRoute(() => import("./pages/admin/Aggregator"));
const Outlets = lazyRoute(() => import("./pages/admin/Outlets"));
const Kiosk = lazyRoute(() => import("./pages/admin/Kiosk"));
const Operations = lazyRoute(() => import("./pages/admin/Operations"));
const Coupons = lazyRoute(() => import("./pages/admin/Coupons"));
const Wallet = lazyRoute(() => import("./pages/admin/Wallet"));
const Payroll = lazyRoute(() => import("./pages/admin/Payroll"));
const QrOrder = lazyRoute(() => import("./pages/QrOrder"));
const Reports = lazyRoute(() => import("./pages/admin/Reports"));
const Settings = lazyRoute(() => import("./pages/admin/Settings"));
const Users = lazyRoute(() => import("./pages/admin/Users"));
const AuditLog = lazyRoute(() => import("./pages/admin/AuditLog"));

import Navbar from "./components/public/Navbar";
import Footer from "./components/public/Footer";
import { useAuth } from "./store/AuthContext";
import { hasPermission } from "./lib/permissions";

const AdminFallback = () => (
  <div className="flex min-h-screen items-center justify-center bg-cream-50">
    <div className="flex items-center gap-3 text-wine-600">
      <span className="h-5 w-5 animate-spin rounded-full border-2 border-wine-300 border-t-wine-700" />
      <span className="text-sm font-medium">Loading…</span>
    </div>
  </div>
);

const PublicFallback = () => (
  <div className="flex min-h-[60vh] items-center justify-center">
    <span className="h-6 w-6 animate-spin rounded-full border-2 border-wine-200 border-t-wine-700" />
  </div>
);

const PublicShell = ({ children, hideFooter = false }) => (
  <div className="min-h-screen flex flex-col">
    <Navbar />
    <main className="flex-1">
      {/* Navbar and footer render immediately; only the page body waits for its
          chunk, so a lazy route never blanks the whole screen. */}
      <Suspense fallback={<PublicFallback />}>{children}</Suspense>
    </main>
    {!hideFooter && <Footer />}
  </div>
);

const defaultAdminRoute = (role) => {
  if (hasPermission(role, "analytics:read")) return "/admin";
  if (hasPermission(role, "pos:operate")) return "/admin/pos";
  if (hasPermission(role, "finance:read")) return "/admin/invoices";
  if (hasPermission(role, "orders:read")) return "/admin/orders";
  return "/admin/settings";
};

const AdminGuard = ({ perm, children }) => {
  const { user, can } = useAuth();
  const location = useLocation();
  if (!user) return <Navigate to="/admin/login" state={{ from: location }} replace />;
  if (perm && !can(perm)) {
    const fallback = defaultAdminRoute(user.role);
    if (location.pathname !== fallback) {
      return <Navigate to={fallback} replace />;
    }
    return (
      <div className="rounded-2xl border border-rose-200 bg-white p-8 text-center">
        <h2 className="font-display text-xl font-semibold text-wine-800">Access denied</h2>
        <p className="mt-2 text-sm text-cocoa-500">Your role does not have permission to view this page.</p>
      </div>
    );
  }
  return children;
};

export default function App() {
  return (
    <ChunkErrorBoundary>
      <Routes>
        {/* Public website */}
        <Route path="/" element={<PublicShell hideFooter><Home /></PublicShell>} />
        <Route path="/menu" element={<PublicShell><Menu /></PublicShell>} />
        <Route path="/menu/product/:slug" element={<PublicShell><ProductDetail /></PublicShell>} />
        <Route path="/custom-cakes" element={<PublicShell><CustomCakes /></PublicShell>} />
        <Route path="/about" element={<PublicShell><About /></PublicShell>} />
        <Route path="/contact" element={<PublicShell><Contact /></PublicShell>} />
        <Route path="/cart" element={<PublicShell><Cart /></PublicShell>} />
        <Route path="/checkout" element={<PublicShell><Checkout /></PublicShell>} />
        <Route path="/order-confirmed/:orderNumber" element={<PublicShell><OrderConfirmation /></PublicShell>} />
        <Route path="/qr/:token" element={<QrOrder />} />
      <Route path="/track" element={<PublicShell><Track /></PublicShell>} />

        {/* Admin */}
        <Route path="/admin/login" element={<Suspense fallback={<AdminFallback />}><AdminLogin /></Suspense>} />
        <Route
          path="/admin"
          element={
            <AdminGuard>
              <Suspense fallback={<AdminFallback />}>
                <AdminLayout />
              </Suspense>
            </AdminGuard>
          }
        >
          <Route index element={<AdminGuard perm="analytics:read"><Dashboard /></AdminGuard>} />
          <Route path="orders" element={<AdminGuard perm="orders:read"><Orders /></AdminGuard>} />
          <Route path="orders/new" element={<AdminGuard perm="orders:write"><ManualOrder /></AdminGuard>} />
          <Route path="orders/:id" element={<AdminGuard perm="orders:read"><OrderDetail /></AdminGuard>} />
          <Route path="products" element={<AdminGuard perm="catalog:read"><Products /></AdminGuard>} />
          <Route path="products/new" element={<AdminGuard perm="catalog:write"><ProductForm /></AdminGuard>} />
          <Route path="products/:id" element={<AdminGuard perm="catalog:read"><ProductForm /></AdminGuard>} />
          <Route path="b2b" element={<AdminGuard perm="catalog:read"><B2BCatalogue /></AdminGuard>} />
          <Route path="menu" element={<AdminGuard perm="catalog:read"><MenuManager /></AdminGuard>} />
          <Route path="customers" element={<AdminGuard perm="customers:read"><Customers /></AdminGuard>} />
          <Route path="customers/:id" element={<AdminGuard perm="customers:read"><CustomerDetail /></AdminGuard>} />
          <Route path="crm" element={<AdminGuard perm="customers:read"><CRM /></AdminGuard>} />
          <Route path="tasks" element={<AdminGuard perm="customers:read"><Tasks /></AdminGuard>} />
          <Route path="campaigns" element={<AdminGuard perm="analytics:read"><Campaigns /></AdminGuard>} />
          <Route path="enquiries" element={<AdminGuard perm="enquiries:read"><Enquiries /></AdminGuard>} />
          <Route path="invoices" element={<AdminGuard perm="finance:read"><Invoices /></AdminGuard>} />
          <Route path="invoices/:id" element={<AdminGuard perm="finance:read"><InvoiceDetail /></AdminGuard>} />
          <Route path="expenses" element={<AdminGuard perm="expenses:read"><Expenses /></AdminGuard>} />
          <Route path="inventory" element={<AdminGuard perm="inventory:read"><Inventory /></AdminGuard>} />
          <Route path="pos" element={<AdminGuard perm="pos:operate"><Pos /></AdminGuard>} />
          <Route path="floor" element={<AdminGuard perm="pos:operate"><Floor /></AdminGuard>} />
          <Route path="kitchen" element={<AdminGuard perm="pos:operate"><Kitchen /></AdminGuard>} />
          <Route path="captains" element={<AdminGuard perm="captains:read"><Captains /></AdminGuard>} />
          <Route path="aggregator" element={<AdminGuard perm="aggregator:write"><Aggregator /></AdminGuard>} />
          <Route path="outlets" element={<AdminGuard perm="outlets:read"><Outlets /></AdminGuard>} />
          <Route path="kiosk" element={<AdminGuard perm="pos:operate"><Kiosk /></AdminGuard>} />
          <Route path="operations" element={<AdminGuard perm="analytics:read"><Operations /></AdminGuard>} />
          <Route path="coupons" element={<AdminGuard perm="finance:read"><Coupons /></AdminGuard>} />
          <Route path="wallet" element={<AdminGuard perm="finance:read"><Wallet /></AdminGuard>} />
          <Route path="payroll" element={<AdminGuard perm="finance:read"><Payroll /></AdminGuard>} />
          <Route path="reports" element={<AdminGuard perm="analytics:read"><Reports /></AdminGuard>} />
          <Route path="settings" element={<AdminGuard perm="settings:read"><Settings /></AdminGuard>} />
          <Route path="users" element={<AdminGuard perm="users:manage"><Users /></AdminGuard>} />
          <Route path="audit" element={<AdminGuard perm="audit:read"><AuditLog /></AdminGuard>} />
        </Route>

        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </ChunkErrorBoundary>
  );
}
