// Central enum definitions shared across models, API validation and the client.

export const ROLES = ["owner", "manager", "staff", "accounts"];

export const PRODUCT_AVAILABILITY = ["active", "paused", "sold_out"];
export const PRODUCT_ORDERABILITY = ["online", "browse_only"];
export const PRODUCT_STATUS = ["draft", "published", "scheduled", "archived"];

export const ORDER_SOURCES = [
  "website",
  "instagram",
  "whatsapp",
  "phone",
  "walk_in",
  "repeat",
  "bni",
  "jbn",
  "other",
];

export const ORDER_STATUSES = [
  "pending_payment",
  "confirmed",
  "in_preparation",
  "ready",
  "out_for_delivery",
  "completed",
  "cancelled",
  "refunded",
  "partially_refunded",
];

export const PAYMENT_METHODS = [
  "razorpay",
  "upi",
  "cash",
  "bank_transfer",
  "card",
  "other",
];

export const PAYMENT_STATUS = ["pending", "partial", "paid", "failed", "refunded", "partially_refunded"];

export const ENQUIRY_STATUSES = [
  "new",
  "contacted",
  "quote_sent",
  "awaiting_confirmation",
  "confirmed",
  "completed",
  "lost",
];

export const INVOICE_STATUSES = ["draft", "issued", "partially_paid", "paid", "overdue", "cancelled"];

export const EXPENSE_CATEGORIES = [
  "ingredients",
  "packaging",
  "rent",
  "utilities",
  "salaries",
  "delivery",
  "marketing",
  "equipment",
  "repairs",
  "software",
  "other",
];

export const TIMEZONE = "Asia/Kolkata";
export const CURRENCY = "INR";

// --- Inventory -------------------------------------------------------------

// Base units only. "kg" is a convenience unit that stores as-is; conversions
// between g/kg and ml/l are the caller's responsibility, not the ledger's.
export const INGREDIENT_UNITS = ["g", "kg", "ml", "l", "pcs"];

// Every ledger row carries one of these. Consumption and wastage are the two
// that cost money; the rest exist so a balance can always be explained.
export const STOCK_REASONS = [
  "opening",
  "purchase",
  "consumption",
  "wastage",
  "adjustment",
  "return",
];

// Reasons a manual adjustment is allowed to use. Consumption is written by the
// order pipeline, not by a person, so it is excluded here.
export const MANUAL_STOCK_REASONS = ["opening", "purchase", "wastage", "adjustment", "return"];

// --- Dining room -----------------------------------------------------------

export const TABLE_STATUSES = ["free", "occupied", "reserved", "cleaning"];

// How the sale reached us. Distinct from ORDER_SOURCES, which records the
// marketing origin ("instagram", "bni") — a walk-in can still be dine-in.
export const ORDER_CHANNELS = ["website", "counter", "dine_in", "aggregator", "phone"];

// Where a ticket is cooked. Products route to a station; a KOT is printed per
// station so the bakery and the finishing bench each get their own chit.
export const KITCHEN_STATIONS = ["Kitchen", "Bakery", "Bar", "Dessert", "Packaging"];

export const KOT_STATUSES = ["pending", "preparing", "ready", "served"];

// --- Captains --------------------------------------------------------------

export const INCENTIVE_STATUSES = ["accrued", "paid"];

// --- Aggregators -----------------------------------------------------------

export const AGGREGATORS = ["zomato", "swiggy", "other"];

export const SETTLEMENT_STATUSES = ["unmatched", "matched", "disputed"];




// --- GST -------------------------------------------------------------------

// Intra-state supply splits into CGST + SGST; inter-state is a single IGST.
export const GST_SUPPLY_TYPES = ["intra", "inter"];

// --- Coupons ---------------------------------------------------------------

export const COUPON_TYPES = ["percent", "flat"];
export const COUPON_APPLIES_TO = ["all", "dine_in", "takeaway", "delivery"];

// --- Wallet ----------------------------------------------------------------

export const WALLET_TX_TYPES = ["topup", "spend", "refund", "adjustment", "expiry"];

// --- Feedback --------------------------------------------------------------

export const FEEDBACK_CHANNELS = ["qr", "sms", "whatsapp", "email", "counter"];
export const FEEDBACK_SENTIMENT = ["promoter", "passive", "detractor"];

// --- Reservations ----------------------------------------------------------

export const RESERVATION_STATUSES = ["booked", "seated", "completed", "cancelled", "no_show"];
