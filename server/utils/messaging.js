import { sms as smsConfig, whatsapp as waConfig } from "../config/integrations.js";
import NotificationLog from "../models/NotificationLog.js";

// ---------------------------------------------------------------------------
// Customer messaging.
//
// Two rules shape this file:
//   1. Sending never throws into the caller. A bill must not fail because an
//      SMS gateway is down, so every failure is logged and swallowed.
//   2. With no provider configured the default is `log`, which records the
//      message and sends nothing. A fresh install cannot accidentally text a
//      customer, and a demo still shows what would have gone out.
// ---------------------------------------------------------------------------

const TIMEOUT_MS = 8000;

const withTimeout = (promise, label) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  return promise(controller.signal)
    .finally(() => clearTimeout(timer))
    .catch((err) => {
      throw new Error(`${label}: ${err.name === "AbortError" ? "timed out" : err.message}`);
    });
};

const postJson = (url, body, headers = {}) =>
  withTimeout(
    (signal) =>
      fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify(body),
        signal,
      }),
    url
  );

// ---------------------------------------------------------------------------
// SMS
// ---------------------------------------------------------------------------

const sendSms = async (config, { to, message }) => {
  switch (config.provider) {
    case "msg91": {
      const response = await postJson(
        "https://control.msg91.com/api/v5/flow/",
        {
          template_id: config.msg91TemplateId,
          short_url: "0",
          recipients: [{ mobiles: to.replace(/^\+/, ""), message }],
        },
        { authkey: config.msg91AuthKey }
      );
      const json = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(`MSG91 ${response.status}: ${json.message || ""}`);
      return { id: json.request_id || "" };
    }

    case "twilio": {
      const body = new URLSearchParams({ To: to, From: config.twilioFrom, Body: message });
      const response = await withTimeout(
        (signal) =>
          fetch(`https://api.twilio.com/2010-04-01/Accounts/${config.twilioSid}/Messages.json`, {
            method: "POST",
            headers: {
              Authorization: `Basic ${Buffer.from(`${config.twilioSid}:${config.twilioToken}`).toString("base64")}`,
              "Content-Type": "application/x-www-form-urlencoded",
            },
            body,
            signal,
          }),
        "twilio"
      );
      const json = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(`Twilio ${response.status}: ${json.message || ""}`);
      return { id: json.sid || "" };
    }

    case "generic": {
      const response = await postJson(config.apiUrl, {
        to,
        message,
        sender: config.senderId,
      }, config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {});
      if (!response.ok) throw new Error(`SMS gateway ${response.status}`);
      return { id: "" };
    }

    case "log":
    default:
      return { id: "", skipped: true };
  }
};

// ---------------------------------------------------------------------------
// WhatsApp (Meta Cloud API or a generic provider)
// ---------------------------------------------------------------------------

const sendWhatsApp = async (config, { to, message }) => {
  switch (config.provider) {
    case "meta": {
      const response = await postJson(
        `https://graph.facebook.com/v20.0/${config.phoneNumberId}/messages`,
        {
          messaging_product: "whatsapp",
          to: to.replace(/^\+/, ""),
          type: "text",
          text: { body: message },
        },
        { Authorization: `Bearer ${config.accessToken}` }
      );
      const json = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(`WhatsApp ${response.status}: ${json.error?.message || ""}`);
      }
      return { id: json.messages?.[0]?.id || "" };
    }

    case "generic": {
      const response = await postJson(
        config.apiUrl,
        { to, message },
        config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}
      );
      if (!response.ok) throw new Error(`WhatsApp gateway ${response.status}`);
      return { id: "" };
    }

    case "log":
    default:
      return { id: "", skipped: true };
  }
};

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Send one message and always resolve.
 * @returns {Promise<{ ok: boolean, status: string, id?: string, error?: string }>}
 */
export const sendMessage = async ({ channel, to, message, template = "", order = null, orderNumber = "", customer = null }) => {
  if (!to) return { ok: false, status: "skipped", error: "no recipient" };

  const config = channel === "whatsapp" ? waConfig() : smsConfig();
  const provider = config.provider;

  // Only persist when connected: mongoose would otherwise buffer for 10s and a
  // notification call must never hang that long.
  const canLog = NotificationLog.db?.readyState === 1;
  const log = !canLog ? null : await NotificationLog.create({
    channel,
    provider,
    to,
    template,
    body: message,
    status: "queued",
    order,
    orderNumber,
    customer,
  }).catch(() => null);

  if (!config.configured) {
    if (log) {
      log.status = "skipped";
      log.error = `${provider} is not configured`;
      await log.save().catch(() => {});
    }
    return { ok: false, status: "skipped", error: `${provider} is not configured` };
  }

  try {
    const result = channel === "whatsapp" ? await sendWhatsApp(config, { to, message }) : await sendSms(config, { to, message });

    if (log) {
      log.status = result.skipped ? "skipped" : "sent";
      log.providerMessageId = result.id || "";
      await log.save().catch(() => {});
    }

    // ok means "the customer received it", so a log-provider send is not ok.
    return { ok: !result.skipped, status: result.skipped ? "skipped" : "sent", id: result.id };
  } catch (err) {
    if (log) {
      log.status = "failed";
      log.error = err.message;
      await log.save().catch(() => {});
    }
    // Never rethrow: a messaging failure must not fail the sale.
    console.error(`[${channel}] send failed:`, err.message);
    return { ok: false, status: "failed", error: err.message };
  }
};

// ---------------------------------------------------------------------------
// Templates. Kept here so wording lives with the code that sends it, and so a
// test can assert what a customer actually receives.
// ---------------------------------------------------------------------------

export const templates = {
  orderConfirmed: ({ orderNumber, total, storeName }) =>
    `${storeName}: Order ${orderNumber} confirmed. Total ₹${total}. We will message you when it is ready.`,

  orderReady: ({ orderNumber, storeName }) =>
    `${storeName}: Order ${orderNumber} is ready for pickup.`,

  orderOutForDelivery: ({ orderNumber, storeName }) =>
    `${storeName}: Order ${orderNumber} is out for delivery.`,

  feedbackRequest: ({ orderNumber, storeName, link }) =>
    `${storeName}: How was order ${orderNumber}? Rate us in 10 seconds: ${link}`,

  walletTopup: ({ amount, balance, storeName }) =>
    `${storeName}: ₹${amount} added to your wallet. Balance ₹${balance}.`,

  reservationConfirmed: ({ name, date, time, guests, storeName }) =>
    `${storeName}: Table booked for ${name} on ${date} at ${time} for ${guests} guests. See you soon!`,
};

/** Fire-and-forget helper used by the order pipeline. */
export const notifyCustomer = async (channel, templateName, data, context = {}) => {
  const builder = templates[templateName];
  if (!builder) return { ok: false, status: "skipped", error: `unknown template ${templateName}` };

  return sendMessage({
    channel,
    to: context.to,
    template: templateName,
    message: builder(data),
    order: context.order || null,
    orderNumber: context.orderNumber || "",
    customer: context.customer || null,
  });
};
