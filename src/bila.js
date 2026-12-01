// ─────────────────────────────────────────────────────────────
// AfriBay — Bila Pay (usebila.com) Live Configuration & Checkout
// ─────────────────────────────────────────────────────────────
// WHERE TO ADD YOUR LIVE BILA PUBLIC KEY:
// Paste your live Publishable / Public Key from your Bila Dashboard
// (Settings -> API Keys) inside the quotes on the `publicKey` line below.
// Example:
//   publicKey: "pk_live_abc1234567890...",
// ─────────────────────────────────────────────────────────────

export const BILA_CONFIG = {
  // 👇 TYPE / PASTE YOUR LIVE BILA PUBLIC KEY BETWEEN THE QUOTES BELOW:
  publicKey: "pk_live_lTs2_NhBknsPzIg5PsvGTsfhcaGRAi_m",

  // 👇 OPTIONAL: Paste your Bila Wallet ID if you received one in your dashboard:
  walletId: "cmx1v5o5g0022qowk56uof0jr",

  // Set to "live" for real production payments, or "sandbox" for testing (pk_test_...)
  environment: "live"
};

export function getBilaBaseUrl(env = BILA_CONFIG.environment, publicKey = BILA_CONFIG.publicKey) {
  const key = String(publicKey || "").trim();
  if (key.startsWith("pk_test_") || env === "sandbox") {
    return "https://sandbox.usebila.com/api/v1";
  }
  return "https://api.usebila.com/api/v1";
}

export function hasBilaPublicKey() {
  const key = String(BILA_CONFIG.publicKey || "").trim();
  return Boolean(key && (key.startsWith("pk_") || key.length >= 12) && !key.includes("PASTE_"));
}

export function normalizeBilaOperator(network = "mtn", phone = "") {
  const cleaned = String(phone).replace(/[^\d]/g, "");
  if (cleaned.startsWith("26097") || cleaned.startsWith("26077") || cleaned.startsWith("097") || cleaned.startsWith("077")) {
    return "airtel";
  }
  if (cleaned.startsWith("26096") || cleaned.startsWith("26076") || cleaned.startsWith("096") || cleaned.startsWith("076")) {
    return "mtn";
  }
  if (cleaned.startsWith("26095") || cleaned.startsWith("26075") || cleaned.startsWith("095") || cleaned.startsWith("075")) {
    return "zamtel";
  }
  const lower = String(network).toLowerCase();
  if (lower.includes("airtel")) return "airtel";
  if (lower.includes("zamtel")) return "zamtel";
  return "mtn";
}

export async function initiateBilaMobileMoneyPayment({
  amount,
  reference,
  phone,
  operator,
  walletId = BILA_CONFIG.walletId,
  publicKey = BILA_CONFIG.publicKey
}) {
  const key = String(publicKey || "").trim();
  if (!key) {
    throw new Error("Bila Public Key is not configured in src/bila.js");
  }

  const baseUrl = getBilaBaseUrl(BILA_CONFIG.environment, key);
  const resolvedOperator = normalizeBilaOperator(operator, phone);

  const payload = {
    amount: Number(Number(amount || 0).toFixed(2)),
    reference: String(reference || `AFB-${Date.now()}`),
    phone: String(phone || "").trim(),
    operator: resolvedOperator,
    country: "zm",
    bearer: "customer"
  };

  if (walletId && String(walletId).trim()) {
    payload.walletId = String(walletId).trim();
  }

  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 5000) : null;

  try {
    const response = await fetch(`${baseUrl}/bila/collections/mobile-money`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-publishable-key": key
      },
      body: JSON.stringify(payload),
      signal: controller ? controller.signal : undefined
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(data.message || data.error || `Bila API returned HTTP ${response.status}`);
    }

    return {
      success: true,
      gateway: "bila",
      reference: payload.reference,
      operator: resolvedOperator,
      transactionId: data.id || data.transactionId || data.reference || payload.reference,
      status: data.status || "pending",
      data
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
