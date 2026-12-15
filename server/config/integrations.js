// ---------------------------------------------------------------------------
// Third-party configuration, read once from the environment.
//
// Every integration reports `configured` so callers can degrade instead of
// throwing: an unconfigured SMS gateway must never break a bill. Nothing here
// logs a secret.
// ---------------------------------------------------------------------------

const str = (value, fallback = "") => String(value ?? fallback).trim();

export const dyno = () => {
  const baseUrl = str(process.env.DYNO_BASE_URL);
  const apiKey = str(process.env.DYNO_API_KEY);
  return {
    baseUrl,
    apiKey,
    storeId: str(process.env.DYNO_STORE_ID),
    webhookSecret: str(process.env.DYNO_WEBHOOK_SECRET),
    configured: Boolean(baseUrl && apiKey),
  };
};

export const sms = () => {
  const provider = str(process.env.SMS_PROVIDER, "log").toLowerCase();
  const config = {
    provider,
    senderId: str(process.env.SMS_SENDER_ID),
    apiKey: str(process.env.SMS_API_KEY),
    apiUrl: str(process.env.SMS_API_URL),
    msg91AuthKey: str(process.env.MSG91_AUTH_KEY),
    msg91TemplateId: str(process.env.MSG91_TEMPLATE_ID),
    twilioSid: str(process.env.TWILIO_ACCOUNT_SID),
    twilioToken: str(process.env.TWILIO_AUTH_TOKEN),
    twilioFrom: str(process.env.TWILIO_FROM),
  };

  const ready = {
    log: true,
    generic: Boolean(config.apiUrl),
    msg91: Boolean(config.msg91AuthKey && config.msg91TemplateId),
    twilio: Boolean(config.twilioSid && config.twilioToken && config.twilioFrom),
  };

  return { ...config, configured: ready[provider] ?? false };
};

export const whatsapp = () => {
  const provider = str(process.env.WA_PROVIDER, "log").toLowerCase();
  const config = {
    provider,
    phoneNumberId: str(process.env.WA_PHONE_NUMBER_ID),
    accessToken: str(process.env.WA_ACCESS_TOKEN),
    verifyToken: str(process.env.WA_VERIFY_TOKEN),
    apiUrl: str(process.env.WA_API_URL),
    apiKey: str(process.env.WA_API_KEY),
  };

  const ready = {
    log: true,
    meta: Boolean(config.phoneNumberId && config.accessToken),
    generic: Boolean(config.apiUrl),
  };

  return { ...config, configured: ready[provider] ?? false };
};

export const printer = () => {
  const bridgeUrl = str(process.env.PRINTER_BRIDGE_URL);
  return {
    bridgeUrl,
    token: str(process.env.PRINTER_BRIDGE_TOKEN),
    defaultTarget: str(process.env.PRINTER_DEFAULT_TARGET, "receipt"),
    widthMm: Number(process.env.PRINTER_WIDTH_MM) || 80,
    footer: str(process.env.RECEIPT_FOOTER, "Thank you!"),
    // Printing still works without a bridge: the server renders the ESC/POS
    // payload and the UI opens it in a print window.
    configured: Boolean(bridgeUrl),
  };
};

export const offline = () => ({
  queueTtlHours: Number(process.env.OFFLINE_QUEUE_TTL_HOURS) || 48,
});

// Safe summary for an admin screen: names and booleans only, never values.
export const integrationStatus = () => ({
  dyno: { configured: dyno().configured, baseUrl: dyno().baseUrl ? "set" : "missing" },
  sms: { provider: sms().provider, configured: sms().configured },
  whatsapp: { provider: whatsapp().provider, configured: whatsapp().configured },
  printer: { configured: printer().configured, widthMm: printer().widthMm },
  offline: offline(),
});
