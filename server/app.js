import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import cors from 'cors';

function generateEscrowVerificationCredentials() {
  const qrToken = crypto.randomBytes(24).toString('hex');
  const codeSuffix = crypto.randomBytes(3).toString('hex').toUpperCase().slice(0, 4);
  return {
    qrToken,
    backupCode: `AFB-${codeSuffix}`,
    qrVerified: false,
    backupCodeAttempts: 0
  };
}

async function confirmOrderEscrow(order) {
  if (!order) return null;
  order.escrowStatus = ESCROW_STATES.PAID_IN_ESCROW;
  order.paymentStatus = 'PAID';
  if (!order.qrToken && !order.qrVerified) {
    Object.assign(order, generateEscrowVerificationCredentials());
  }
  order.updatedAt = new Date().toISOString();
  if (order.trackingId) {
    escrowOrders.set(order.trackingId, order);
  }
  if (!order.sellerPaidNotified && typeof sendOrderNotificationEmail === 'function') {
    order.sellerPaidNotified = true;
    try {
      await sendOrderNotificationEmail(order);
    } catch (notifyErr) {
      console.warn('[Escrow Confirm Seller Notify Note]:', notifyErr.message);
    }
  }
  return order;
}

const ALLOWED_CORS_ORIGINS = [
  'https://afribay-amber.vercel.app'
];

const corsMiddleware = cors({
  origin(origin, callback) {
    if (
      !origin ||
      ALLOWED_CORS_ORIGINS.includes(origin) ||
      /^https:\/\/[a-z0-9-]+\.vercel\.app$/i.test(origin) ||
      /^http:\/\/localhost(:\d+)?$/.test(origin)
    ) {
      return callback(null, true);
    }
    return callback(new Error('Not allowed by CORS'));
  },
  methods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
  optionsSuccessStatus: 204
});

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

// Simple native .env loader without third-party dependencies
function loadEnv() {
  const envFiles = ['.env.local', '.env'];
  for (const file of envFiles) {
    const fullPath = path.join(rootDir, file);
    if (fs.existsSync(fullPath)) {
      const content = fs.readFileSync(fullPath, 'utf8');
      content.split('\n').forEach(line => {
        const trimmed = line.trim();
        if (trimmed && !trimmed.startsWith('#') && trimmed.includes('=')) {
          const [key, ...vals] = trimmed.split('=');
          const val = vals.join('=').trim().replace(/^["']|["']$/g, '');
          if (!process.env[key.trim()]) {
            process.env[key.trim()] = val;
          }
        }
      });
    }
  }
}

loadEnv();

const PORT = process.env.PORT || 5000;
const BILA_BASE_URL = 'https://api.usebila.com/api/v1';
const OWNER_EMAIL = process.env.OWNER_EMAIL || process.env.ADMIN_NOTIFICATION_EMAIL || 'luyandokandisha@gmail.com';
const ADMIN_NOTIFICATION_EMAIL = OWNER_EMAIL;

export const ESCROW_STATES = {
  PENDING_PAYMENT: 'PENDING_PAYMENT',
  PAID_IN_ESCROW: 'PAID_IN_ESCROW',
  DELIVERED: 'DELIVERED',
  RELEASED_TO_SELLER: 'RELEASED_TO_SELLER',
  DISPUTED: 'DISPUTED',
  REFUNDED: 'REFUNDED'
};

export function formatBilaPhone(phone = '') {
  const digits = String(phone || '').replace(/[^\d]/g, '');
  if (digits.startsWith('260') && digits.length === 12) {
    return '0' + digits.slice(3);
  }
  if (digits.length === 9 && (digits.startsWith('9') || digits.startsWith('7'))) {
    return '0' + digits;
  }
  return digits;
}

export function normalizeBilaOperator(network = 'mtn', phone = '') {
  const cleaned = formatBilaPhone(phone);
  if (cleaned.startsWith('097') || cleaned.startsWith('077')) return 'airtel';
  if (cleaned.startsWith('096') || cleaned.startsWith('076')) return 'mtn';
  if (cleaned.startsWith('095') || cleaned.startsWith('075')) return 'zamtel';
  const lower = String(network || '').toLowerCase();
  if (lower.includes('airtel')) return 'airtel';
  if (lower.includes('zamtel')) return 'zamtel';
  return 'mtn';
}

// In-memory Registries (Escrow, Clean Shops & Clean Products)
const escrowOrders = new Map();
const shops = new Map();
const productsMap = new Map();

/**
 * Validates vendor subscription & 1-week (7-day) trial status.
 * - First 7 days (1 week) of selling are 100% free.
 * - After 7 days, vendor must pay K20/week or K100/month.
 * - Destination numbers: MTN: 0760312951 | Airtel: 0778085670.
 */
export function checkVendorSubscription(shop) {
  const paymentLines = { mtn: '0760312951', airtel: '0778085670' };
  const pricingTiers = { weekly: 'K20/week', monthly: 'K100/month' };
  if (!shop) return { canList: false, status: 'no_shop', message: 'Shop profile not found', paymentLines, pricingTiers };
  const now = Date.now();
  const createdAt = shop.createdAt ? new Date(shop.createdAt).getTime() : now;
  const trialEndsAt = shop.trialEndsAt ? new Date(shop.trialEndsAt).getTime() : (createdAt + 7 * 24 * 60 * 60 * 1000);
  const subscriptionEndsAt = shop.subscriptionEndsAt ? new Date(shop.subscriptionEndsAt).getTime() : 0;

  // Active paid subscription
  if (shop.subscriptionStatus === 'active' && subscriptionEndsAt > now) {
    const daysLeft = Math.ceil((subscriptionEndsAt - now) / (24 * 60 * 60 * 1000));
    return {
      canList: true,
      status: 'active',
      tier: shop.subscriptionTier || 'weekly',
      daysLeft,
      subscriptionEndsAt: new Date(subscriptionEndsAt).toISOString(),
      paymentLines,
      pricingTiers
    };
  }

  // Active 1-week (7-day) free trial
  if (now <= trialEndsAt) {
    const daysLeft = Math.max(1, Math.ceil((trialEndsAt - now) / (24 * 60 * 60 * 1000)));
    return {
      canList: true,
      status: 'trial',
      daysLeft,
      trialEndsAt: new Date(trialEndsAt).toISOString(),
      paymentLines,
      pricingTiers
    };
  }

  // Trial expired & no active subscription
  return {
    canList: false,
    status: 'expired',
    message: 'Your 1-week (7-day) free trial has expired. Subscribe for K20/week or K100/month to keep store active and post listings.',
    pricingTiers,
    paymentLines
  };
}

let mailTransporter = null;

/**
 * Initializes and retrieves the Nodemailer mail transporter.
 * Supports SMTP credentials if provided in env, with graceful mock/JSON fallback.
 */
export async function getMailTransporter() {
  if (mailTransporter) return mailTransporter;
  try {
    const nodemailer = (await import('nodemailer')).default;
    if (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS) {
      mailTransporter = nodemailer.createTransport({
        host: process.env.SMTP_HOST,
        port: Number(process.env.SMTP_PORT || 587),
        secure: Number(process.env.SMTP_PORT) === 465,
        auth: {
          user: process.env.SMTP_USER,
          pass: process.env.SMTP_PASS
        }
      });
      console.log(`[Nodemailer] SMTP transport configured for ${process.env.SMTP_HOST}:${process.env.SMTP_PORT || 587}`);
    } else {
      mailTransporter = nodemailer.createTransport({
        jsonTransport: true
      });
      console.log('[Nodemailer] Active (JSON logging mode). Set SMTP_HOST, SMTP_USER, SMTP_PASS for live SMTP relay.');
    }
  } catch (err) {
    console.warn('[Nodemailer Init Warning]:', err.message);
  }
  return mailTransporter;
}

/**
 * Calculates delivery fee, grand total, and delivery zone details.
 * - Lusaka Local Delivery (Same-Day Moto/Courier) — K45
 * - Intercity Courier / Bus Parcel (Kabwe, Copperbelt & Provincial Towns) — K80
 * - Free Delivery (orders K500+ or pickup) — K0
 */
export function calculateDeliveryAndTotal({ items = [], deliveryZone = 'lusaka_local', subtotal = null, requestedAmount = null }) {
  const calcSubtotal = subtotal != null 
    ? Number(subtotal)
    : items.reduce((sum, it) => sum + (Number(it.priceZMW || it.price || 0) * Number(it.quantity || it.qty || 1)), 0);

  let zone = String(deliveryZone || '').toLowerCase().trim();
  let fee = 45;
  let zoneLabel = 'Lusaka Local Delivery (Same-Day Moto/Courier)';

  // If subtotal is K500 or more, Free Delivery is unlocked automatically
  if (calcSubtotal >= 500) {
    fee = 0;
    zone = zone || 'free';
    zoneLabel = `${zone === 'intercity' ? 'Intercity Courier' : 'Lusaka Local'} (Free Delivery — Orders K500+)`;
  } else if (zone === 'free') {
    fee = 0;
    zoneLabel = 'Free Delivery (Promotional)';
  } else if (zone === 'pickup') {
    fee = 0;
    zoneLabel = 'Self Pickup (Lusaka Hub) — Free (K0)';
  } else if (zone === 'intercity') {
    fee = 80;
    zoneLabel = 'Intercity Courier / Bus Parcel (Kabwe, Copperbelt & Provincial Towns) — K80';
  } else {
    // Default to Lusaka Local
    zone = 'lusaka_local';
    fee = 45;
    zoneLabel = 'Lusaka Local Delivery (Same-Day Moto/Courier) — K45';
  }

  const transactionFee = calcSubtotal > 300 ? 20 : (calcSubtotal > 0 ? 5 : 0);

  // Gracefully handle legacy tests/requests that passed an explicit amount without deliveryZone
  if (!deliveryZone && requestedAmount != null && Number(requestedAmount) > 0) {
    const legacyTotal = Number(requestedAmount);
    const legacyFee = Math.max(0, legacyTotal - calcSubtotal);
    return {
      subtotal: calcSubtotal,
      shippingFee: legacyFee,
      transactionFee: 0,
      deliveryZone: 'lusaka_local',
      deliveryZoneLabel: 'Lusaka Local Delivery (Same-Day Moto/Courier)',
      totalAmount: legacyTotal,
      isFreeDelivery: legacyFee === 0
    };
  }

  return {
    subtotal: calcSubtotal,
    shippingFee: fee,
    transactionFee,
    deliveryZone: zone,
    deliveryZoneLabel: zoneLabel,
    totalAmount: calcSubtotal + fee + transactionFee,
    isFreeDelivery: fee === 0
  };
}

/**
 * Sends an email notification to luyandokandisha@gmail.com when an order is placed.
 * Highlights:
 * - Selected Delivery Zone & Shipping Fee
 * - Customer's City, Area / Landmark, and WhatsApp Phone Number
 * - Itemized products, Grand Total (ZMW), and Payment Method / Status
 */
export async function sendOrderNotificationEmail(orderData) {
  const recipient = OWNER_EMAIL || ADMIN_NOTIFICATION_EMAIL || 'luyandokandisha@gmail.com';
  const items = Array.isArray(orderData.items) ? orderData.items : [];
  const trackingId = orderData.trackingId || orderData.txRef || 'N/A';
  
  const city = orderData.city || orderData.deliveryCity || 'Lusaka';
  const landmark = orderData.landmarkAddress || orderData.deliveryLandmark || orderData.deliveryAddress || 'Not specified';
  const deliveryAddress = orderData.deliveryAddress || `${city}, ${landmark}`;
  const deliveryZone = orderData.deliveryZoneLabel || orderData.deliveryZone || 'Lusaka Local Delivery (Same-Day Moto/Courier)';
  const shippingFee = Number(orderData.shippingFee ?? 45).toLocaleString('en-ZM', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  
  const totalAmountVal = Number(orderData.totalAmount || orderData.totalZMW || orderData.amount || 0);
  const totalZMW = totalAmountVal.toLocaleString('en-ZM', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  
  const paymentMethod = orderData.paymentMethod || 'Bila Mobile Money / Card';
  const paymentStatus = orderData.paymentStatus || 'PAID_IN_ESCROW';
  const customerPhone = orderData.customerPhone || orderData.paymentPhone || orderData.phoneNumber || orderData.customer?.phone || 'N/A';
  const customerName = orderData.customer?.name || orderData.customerName || 'Customer';
  const customerEmail = orderData.customer?.email || orderData.customerEmail || 'N/A';
  const deliveryPin = orderData.deliveryPin || 'N/A';
  const escrowStatus = orderData.escrowStatus || 'PAID_IN_ESCROW';

  const itemsSummaryText = items.length ? items.map((it, idx) => {
    const shop = it.shopName || it.seller || orderData.shopName || 'AfriBay Store';
    const title = it.title || it.name || 'Product item';
    const qty = it.quantity || it.qty || 1;
    const price = Number(it.priceZMW || it.price || 0).toLocaleString('en-ZM', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return `  ${idx + 1}. Shop: ${shop}\n     Product: ${title}\n     Quantity: ${qty}\n     Price each: ZMW ${price}`;
  }).join('\n\n') : '  No item details provided';

  const deliveryLat = orderData.delivery_lat ?? orderData.deliveryLat ?? null;
  const deliveryLng = orderData.delivery_lng ?? orderData.deliveryLng ?? null;
  const gpsInfo = (deliveryLat != null && deliveryLng != null)
    ? `\nGPS Coordinates:          ${deliveryLat}, ${deliveryLng}\nCourier Google Maps Pin:  https://www.google.com/maps?q=${deliveryLat},${deliveryLng}`
    : '\nGPS Coordinates:          Not pinned (Text address only)';

  const emailSubject = `[AfriBay Order Alert] New Order ${trackingId} - ZMW ${totalZMW} (${paymentMethod})`;
  const emailBody = `
======================================================
      AFRIBAY NEW ORDER NOTIFICATION (ZAMBIA)
======================================================

An order has been placed on your AfriBay storefront!

ORDER & PAYMENT SUMMARY:
------------------------------------------------------
Tracking ID:              ${trackingId}
Grand Total:              ZMW ${totalZMW}
Shipping Fee:             ZMW ${shippingFee}
Delivery Zone:            📦 ${deliveryZone}
Payment Method:           💳 ${paymentMethod}
Payment / Escrow Status:  🛡️ ${paymentStatus} (${escrowStatus})
Delivery Drop-off PIN:    🔑 [ ${deliveryPin} ]

COURIER-READY DELIVERY DESTINATION:
------------------------------------------------------
City / Town:              📍 ${city}
Area / Street & Landmark: 🏠 ${landmark}
Full Address:             ${deliveryAddress}${gpsInfo}

CUSTOMER & RIDER CONTACT:
------------------------------------------------------
Customer Name:            ${customerName}
WhatsApp / Active Phone:  📱 ${customerPhone}
Email:                    ✉️ ${customerEmail}

ITEMIZED PRODUCTS:
------------------------------------------------------
${itemsSummaryText}

======================================================
Timestamp: ${new Date().toISOString()}
Delivered to Store Owner: ${recipient}
======================================================
`;

  console.log(`\n📧 [ORDER NOTIFICATION DISPATCHED] -> To: ${recipient}`);
  console.log(emailBody);

  // Nodemailer transport dispatch
  try {
    const transporter = await getMailTransporter();
    if (transporter) {
      await transporter.sendMail({
        from: process.env.SMTP_FROM || `"AfriBay Store" <${recipient}>`,
        to: recipient,
        subject: emailSubject,
        text: emailBody
      });
      console.log(`[Nodemailer Dispatch] Order notification email successfully processed for ${recipient}`);
    }
  } catch (nmErr) {
    console.warn(`[Nodemailer Send Note]: ${nmErr.message}`);
  }

  const emailWebhookUrl = process.env.ORDER_EMAIL_WEBHOOK_URL;
  if (emailWebhookUrl) {
    try {
      await fetch(emailWebhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          to: recipient,
          subject: emailSubject,
          text: emailBody,
          order: orderData
        })
      });
      console.log(`[EMAIL NOTIFICATION] Forwarded to external email service: ${emailWebhookUrl}`);
    } catch (err) {
      console.warn(`[EMAIL NOTIFICATION] Webhook forward error: ${err.message}`);
    }
  }

  return { success: true, recipient, emailSubject };
}

/**
 * Sends an email notification to luyandokandisha@gmail.com when delivery drop-off is confirmed,
 * the PIN is verified, and escrow payout is released to the vendor.
 */
export async function sendEscrowReleaseNotificationEmail(orderData, releaseDetails = {}) {
  const recipient = ADMIN_NOTIFICATION_EMAIL;
  const trackingId = orderData.trackingId || orderData.txRef || 'N/A';
  const totalZMW = Number(orderData.totalZMW || orderData.amount || 0).toLocaleString('en-ZM', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const deliveryAddress = orderData.deliveryAddress || orderData.deliveryLocation || 'Not specified';
  const verifiedBy = releaseDetails.verifiedBy || 'Delivery Rider / Logistics System';
  const vendorPayoutZMW = Number(orderData.vendorPayoutZMW || Math.max(0, (orderData.totalZMW || orderData.amount || 0) - 35)).toLocaleString('en-ZM', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const items = Array.isArray(orderData.items) ? orderData.items : [];
  const primaryShop = items[0]?.shopName || orderData.shopName || 'AfriBay Vendor';

  const emailSubject = `[AfriBay Payout Released] Delivery Completed for Order ${trackingId} - ZMW ${vendorPayoutZMW} to ${primaryShop}`;
  const emailBody = `
======================================================
     AFRIBAY ESCROW PAYOUT RELEASED (ZAMBIA)
======================================================

The delivery for Order ${trackingId} has been successfully verified!
The platform escrow has unlocked and funds are now RELEASED to the vendor.

ESCROW RELEASE DETAILS:
------------------------------------------------------
Tracking ID:              ${trackingId}
Escrow Lifecycle:         ✅ COMPLETED & RELEASED
Verified By:              ${verifiedBy}
Verification PIN:         Valid Match Verified
Total Order Value:        ZMW ${totalZMW}
Vendor Payable Released:  💰 ZMW ${vendorPayoutZMW}
Recipient Shop:           ${primaryShop}
Delivered To:             ${deliveryAddress}

======================================================
Completion Timestamp: ${new Date().toISOString()}
Notification sent to: ${recipient}
======================================================
`;

  console.log(`\n🎉 [ESCROW RELEASED EMAIL DISPATCHED] -> To: ${recipient}`);
  console.log(emailBody);

  const emailWebhookUrl = process.env.ORDER_EMAIL_WEBHOOK_URL;
  if (emailWebhookUrl) {
    try {
      await fetch(emailWebhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          to: recipient,
          subject: emailSubject,
          text: emailBody,
          order: orderData,
          releaseDetails
        })
      });
    } catch (err) {
      console.warn(`[ESCROW RELEASE NOTIFICATION] Webhook note: ${err.message}`);
    }
  }

  return { success: true, recipient, emailSubject };
}

/**
 * Sends customer message / inquiry directly to store owner email (luyandokandisha@gmail.com)
 */
export async function sendCustomerMessageEmail(messageData) {
  const recipient = OWNER_EMAIL;
  const senderName = messageData.name || messageData.customerName || 'AfriBay Customer';
  const senderContact = messageData.email || messageData.phone || 'N/A';
  const senderPhone = messageData.phone || 'N/A';
  const productTitle = messageData.productTitle || messageData.subject || 'Store Inquiry';
  const messageText = messageData.message || messageData.body || 'No message content';

  const emailSubject = `[AfriBay Message] New Customer Inquiry from ${senderName}: ${productTitle}`;
  const emailBody = `
======================================================
     AFRIBAY CUSTOMER INQUIRY / MESSAGE NOTIFICATION
======================================================

A customer has sent an inquiry through your AfriBay storefront:

CUSTOMER DETAILS:
------------------------------------------------------
Customer Name:    ${senderName}
Contact Email:    ${senderContact}
Contact Phone:    ${senderPhone}
Subject/Product:  ${productTitle}

MESSAGE / INQUIRY:
------------------------------------------------------
${messageText}

======================================================
Timestamp:        ${new Date().toISOString()}
Delivered to Owner: ${recipient}
======================================================
`;

  console.log(`\n💬 [CUSTOMER MESSAGE EMAIL DISPATCHED] -> To: ${recipient}`);
  console.log(emailBody);

  const emailWebhookUrl = process.env.ORDER_EMAIL_WEBHOOK_URL;
  if (emailWebhookUrl) {
    try {
      await fetch(emailWebhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          to: recipient,
          subject: emailSubject,
          text: emailBody,
          messageData
        })
      });
    } catch (err) {
      console.warn(`[CUSTOMER MESSAGE NOTIFICATION] Webhook note: ${err.message}`);
    }
  }

  return { success: true, recipient, emailSubject };
}

// Read JSON body safely across Node HTTP server and Vercel serverless runtime
async function readRequestJson(req) {
  if (req && req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
      return req.body;
    }
    const raw = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : String(req.body);
    return raw.trim() ? JSON.parse(raw) : {};
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', chunk => { chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)); });
    req.on('end', () => {
      try {
        const rawBuf = Buffer.concat(chunks);
        req.rawBody = rawBuf;
        const bodyData = rawBuf.toString('utf8');
        resolve(bodyData.trim() ? JSON.parse(bodyData) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

// Request handler shared by Node HTTP server and Vercel serverless (/api/index.js)
export async function requestHandler(req, res) {
  try {
    await new Promise((resolve, reject) => {
      corsMiddleware(req, res, err => (err ? reject(err) : resolve()));
    });
  } catch (corsErr) {
    res.writeHead(403, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: false, error: corsErr.message }));
    return;
  }

  if (res.writableEnded) {
    return;
  }

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  try {

  const rawUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const rewrittenPath = rawUrl.searchParams.get('__path');
  if (rewrittenPath !== null) {
    rawUrl.searchParams.delete('__path');
    const cleanSubPath = rewrittenPath.replace(/^\/+/, '');
    const normalizedPath = cleanSubPath ? `/api/${cleanSubPath}` : '/api';
    const remainingQs = rawUrl.searchParams.toString();
    req.url = remainingQs ? `${normalizedPath}?${remainingQs}` : normalizedPath;
  }
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

  // Endpoint: Outbound IP Diagnostic (for Bila IP whitelisting)
  if (url.pathname === '/api/outbound-ip' && req.method === 'GET') {
    res.setHeader('Content-Type', 'application/json');
    try {
      const ipRes = await fetch('https://api.ipify.org?format=json');
      const ipJson = await ipRes.json().catch(() => ({}));
      console.log('[Outbound IP]', ipJson);
      res.writeHead(ipRes.ok ? 200 : 502);
      res.end(JSON.stringify({
        success: ipRes.ok,
        outboundIp: ipJson.ip || null,
        raw: ipJson
      }));
    } catch (err) {
      res.writeHead(502);
      res.end(JSON.stringify({ success: false, error: err.message }));
    }
    return;
  }

  // Endpoint: Health & Diagnostic (Bila Production)
  if (url.pathname === '/api/health' && req.method === 'GET') {
    res.setHeader('Content-Type', 'application/json');
    const secretKey = String(process.env.BILA_SECRET_KEY || '').trim().replace(/^['"]|['"]$/g, '');
    const publicKey = String(process.env.BILA_PUBLIC_KEY || '').trim().replace(/^['"]|['"]$/g, '');
    const walletId = String(process.env.BILA_WALLET_ID || '').trim().replace(/^['"]|['"]$/g, '');

    res.writeHead(200);
    res.end(JSON.stringify({
      status: 'ok',
      service: 'AfriBay Bila Escrow & Marketplace API',
      gateway: 'bila',
      environment: 'production',
      bilaBaseUrl: BILA_BASE_URL,
      bilaConfigured: Boolean(secretKey),
      bilaKeyPrefix: secretKey ? `${secretKey.slice(0, 8)}... (len ${secretKey.length})` : null,
      bilaPublicKeyConfigured: Boolean(publicKey),
      bilaWalletConfigured: Boolean(walletId),
      escrowActive: true,
      escrowStates: Object.values(ESCROW_STATES),
      totalEscrowOrders: escrowOrders.size
    }, null, 2));
    return;
  }

  // Endpoint: Poll Payment Status (queries Bila transaction verification and transitions PENDING_PAYMENT -> PAID_IN_ESCROW or payment_failed)
  if (url.pathname.startsWith('/api/orders/') && url.pathname.endsWith('/payment-status') && req.method === 'GET') {
    res.setHeader('Content-Type', 'application/json');
    const parts = url.pathname.split('/').filter(Boolean);
    const orderId = parts[2];
    const order = orderId ? escrowOrders.get(orderId) : null;

    if (!order) {
      res.writeHead(404);
      res.end(JSON.stringify({ success: false, status: 'not_found', message: 'Order not found' }));
      return;
    }

    if (order.escrowStatus === ESCROW_STATES.PAID_IN_ESCROW || order.escrowStatus === ESCROW_STATES.RELEASED_TO_SELLER) {
      res.writeHead(200);
      res.end(JSON.stringify({
        success: true,
        orderId,
        status: 'escrow_held',
        escrowStatus: order.escrowStatus,
        qrToken: order.qrToken || null,
        backupCode: order.backupCode || null,
        qrVerified: Boolean(order.qrVerified)
      }));
      return;
    }

    if (order.paymentStatus === 'payment_failed' || order.paymentStatus === 'FAILED') {
      res.writeHead(200);
      res.end(JSON.stringify({
        success: true,
        orderId,
        status: 'payment_failed',
        escrowStatus: order.escrowStatus,
        failureReason: order.failureReason || 'Mobile money payment failed or was declined.'
      }));
      return;
    }

    const secretKey = String(process.env.BILA_SECRET_KEY || '').trim().replace(/^['"]|['"]$/g, '');
    const bilaBase = secretKey.startsWith('sk_test_') ? 'https://sandbox.usebila.com/api/v1' : BILA_BASE_URL;
    if (secretKey && order.bilaTransactionId) {
      try {
        let verifyRes = await fetch(`${bilaBase}/bila/collections/${encodeURIComponent(order.bilaTransactionId)}`, {
          method: 'GET',
          headers: { 'x-api-key': secretKey }
        });
        if (verifyRes.status === 404) {
          verifyRes = await fetch(`${bilaBase}/bila/transactions/${encodeURIComponent(order.bilaTransactionId)}`, {
            method: 'GET',
            headers: { 'x-api-key': secretKey }
          });
        }
        const verifyJson = await verifyRes.json().catch(() => ({}));
        console.log('[Bila Collection Status]', { orderId, collectionId: order.bilaTransactionId, status: verifyRes.status, raw: verifyJson });
        const txData = verifyJson.data || verifyJson;
        const txStatus = String(txData.status || '').toLowerCase();

        if (['processed', 'completed', 'success', 'succeeded', 'successful', 'paid'].includes(txStatus)) {
          order.escrowStatus = ESCROW_STATES.PAID_IN_ESCROW;
          order.paymentStatus = 'PAID';
          if (!order.qrToken && !order.qrVerified) {
            Object.assign(order, generateEscrowVerificationCredentials());
          }
          order.updatedAt = new Date().toISOString();
          escrowOrders.set(orderId, order);

          res.writeHead(200);
          res.end(JSON.stringify({
            success: true,
            orderId,
            status: 'escrow_held',
            escrowStatus: order.escrowStatus,
            qrToken: order.qrToken,
            backupCode: order.backupCode,
            qrVerified: false
          }));
          return;
        }

        if (['failed', 'declined', 'cancelled', 'rejected'].includes(txStatus)) {
          order.escrowStatus = ESCROW_STATES.DISPUTED;
          order.paymentStatus = 'payment_failed';
          order.failureReason = txData.message || txData.reason || verifyJson.message || 'Payment was declined or failed.';
          order.updatedAt = new Date().toISOString();
          escrowOrders.set(orderId, order);

          res.writeHead(200);
          res.end(JSON.stringify({
            success: true,
            orderId,
            status: 'payment_failed',
            escrowStatus: order.escrowStatus,
            failureReason: order.failureReason
          }));
          return;
        }
      } catch (err) {
        console.warn('[Bila Status Poll Note]:', err.message);
      }
    }

    res.writeHead(200);
    res.end(JSON.stringify({
      success: true,
      orderId,
      status: 'pending_payment',
      escrowStatus: order.escrowStatus || ESCROW_STATES.PENDING_PAYMENT
    }));
    return;
  }

  // Endpoint: Bila Webhook Handler (PENDING_PAYMENT -> PAID_IN_ESCROW / DISPUTED / REFUNDED)
  if (url.pathname === '/api/webhooks/bila' && req.method === 'POST') {
    res.setHeader('Content-Type', 'application/json');
    try {
      const event = await readRequestJson(req);
      const webhookSecret = String(process.env.BILA_WEBHOOK_SECRET || '').trim();
      const sigHeader = String(req.headers['x-bila-signature'] || req.headers['x-webhook-signature'] || req.headers['x-signature'] || '').trim();
      const rawBodyForHmac = req.rawBody ? req.rawBody : Buffer.from(JSON.stringify(event), 'utf8');
      const payloadData = event.data || event;
      const candidateRefs = [
        event.reference,
        event.data?.reference,
        event.txRef,
        event.data?.txRef,
        event.orderId,
        event.data?.orderId
      ].filter(Boolean).map(String);
      const candidateIds = [
        event.id,
        event.transactionId,
        event.collectionId,
        event.data?.id,
        event.data?.transactionId,
        event.data?.collectionId
      ].filter(Boolean).map(String);
      const ref = candidateRefs[0] || '';
      const txId = candidateIds[0] || '';
      const eventName = String(event.event || event.type || '').toLowerCase();
      const rawStatus = String(event.status || event.data?.status || '').toLowerCase();

      console.log('[Bila Webhook Received]', {
        eventName,
        rawStatus,
        ref,
        txId,
        hasSignature: Boolean(sigHeader),
        rawBody: rawBodyForHmac.toString('utf8').slice(0, 500)
      });

      if (webhookSecret && sigHeader) {
        const expectedSig = crypto.createHmac('sha256', webhookSecret).update(rawBodyForHmac).digest('hex');
        if (sigHeader !== expectedSig && sigHeader !== `sha256=${expectedSig}`) {
          res.writeHead(401);
          res.end(JSON.stringify({ success: false, message: 'Invalid webhook signature' }));
          return;
        }
      }

      if (!candidateRefs.length && !candidateIds.length) {
        res.writeHead(400);
        res.end(JSON.stringify({ success: false, message: 'Missing reference or collection ID in Bila webhook payload' }));
        return;
      }

      let existing = null;
      for (const r of candidateRefs) {
        const stripped = r.replace(/^payout-/i, '');
        if (escrowOrders.has(r)) { existing = escrowOrders.get(r); break; }
        if (escrowOrders.has(stripped)) { existing = escrowOrders.get(stripped); break; }
      }
      if (!existing) {
        existing = Array.from(escrowOrders.values()).find(o =>
          candidateRefs.includes(String(o.bilaReference || '')) ||
          candidateRefs.includes(String(o.trackingId || '')) ||
          candidateIds.includes(String(o.bilaTransactionId || '')) ||
          candidateIds.includes(String(o.bilaCollectionId || '')) ||
          candidateIds.includes(String(o.bilaPayoutId || ''))
        );
      }

      if (!existing) {
        console.warn('[Bila Webhook Unmatched]', { rawStatus, candidateRefs, candidateIds });
        res.writeHead(200);
        res.end(JSON.stringify({ received: true, warning: 'Order not found', reference: ref || txId }));
        return;
      }

      if (['processing', 'awaiting funds', 'pending'].includes(rawStatus)) {
        console.log('[Bila Webhook Processing]', { orderId: existing.trackingId, rawStatus });
        res.writeHead(200);
        res.end(JSON.stringify({ received: true, status: rawStatus, reference: existing.trackingId }));
        return;
      }

      if (eventName === 'transfer.completed') {
        existing.payoutStatus = 'paid';
        existing.escrowStatus = ESCROW_STATES.RELEASED_TO_SELLER;
      } else if (eventName === 'transfer.failed') {
        existing.payoutStatus = 'failed';
        existing.payoutError = payloadData.message || payloadData.reason || 'Transfer failed';
      } else if (
        ['processed', 'completed', 'success', 'succeeded', 'successful', 'paid'].includes(rawStatus) ||
        ['payment.completed', 'collection.completed'].includes(eventName)
      ) {
        await confirmOrderEscrow(existing);
        console.log(`[Escrow Confirmed] orderId=${existing.trackingId} reference=${existing.bilaReference || ref}`);
      } else if (['refunded', 'reversed'].includes(rawStatus)) {
        existing.escrowStatus = ESCROW_STATES.REFUNDED;
        existing.paymentStatus = 'REFUNDED';
      } else if (['failed', 'cancelled', 'rejected'].includes(rawStatus)) {
        existing.escrowStatus = ESCROW_STATES.DISPUTED;
        existing.paymentStatus = 'FAILED';
      }
      existing.bilaWebhookStatus = rawStatus || 'received';
      existing.updatedAt = new Date().toISOString();
      escrowOrders.set(ref, existing);

      res.writeHead(200);
      res.end(JSON.stringify({
        success: true,
        reference: ref,
        escrowStatus: existing.escrowStatus,
        paymentStatus: existing.paymentStatus
      }));
    } catch (err) {
      res.writeHead(500);
      res.end(JSON.stringify({ success: false, error: err.message }));
    }
    return;
  }

  // Endpoint: Bila Live Production Collection (Mobile Money / Card / Escrow Staging Fallback)
  if (url.pathname === '/api/checkout/bila' && req.method === 'POST') {
    res.setHeader('Content-Type', 'application/json');
    try {
      const payload = await readRequestJson(req);
      const secretKey = String(process.env.BILA_SECRET_KEY || '').trim().replace(/^['"]|['"]$/g, '');
      const walletId = String(process.env.BILA_WALLET_ID || payload.walletId || '').trim().replace(/^['"]|['"]$/g, '');
      const paymentMethod = String(payload.paymentMethod || 'mobile_money').toLowerCase();
      const allowMock = process.env.ALLOW_BILA_MOCK === 'true' || process.env.NODE_ENV === 'test';
      const reference = String(payload.reference || payload.orderId || `AFB-${Date.now()}`);
      const amount = Number(Number(payload.amount || 0).toFixed(2));
      const formattedPhone = formatBilaPhone(payload.phone || payload.phoneNumber || '');
      const operator = normalizeBilaOperator(payload.operator || payload.network || 'mtn', formattedPhone);

      if (!amount || amount <= 0) {
        res.writeHead(400);
        res.end(JSON.stringify({ success: false, message: 'Valid ZMW amount is required' }));
        return;
      }

      let cardPayload = null;
      let cardLast4 = null;
      let cardHolderName = String(payload.cardHolderName || payload.card?.name || payload.name || payload.customer?.name || 'AfriBay Shopper').trim();

      if (paymentMethod === 'card') {
        const rawCardNumber = String(payload.cardNumber || payload.card?.number || '').replace(/\D/g, '');
        const expMonthDigits = String(payload.expiryMonth || payload.card?.exp_month || '').replace(/\D/g, '');
        const expYearDigits = String(payload.expiryYear || payload.card?.exp_year || '').replace(/\D/g, '');
        const cvvDigits = String(payload.cvv || payload.cvc || payload.card?.cvc || '').replace(/\D/g, '');
        const expMonthNum = Number(expMonthDigits);

        if (rawCardNumber.length < 12 || rawCardNumber.length > 19) {
          res.writeHead(400);
          res.end(JSON.stringify({ success: false, code: 'INVALID_CARD_NUMBER', message: 'Valid card number (12-19 digits) is required.' }));
          return;
        }
        if (!expMonthDigits || expMonthNum < 1 || expMonthNum > 12 || expYearDigits.length < 2) {
          res.writeHead(400);
          res.end(JSON.stringify({ success: false, code: 'INVALID_CARD_EXPIRY', message: 'Valid card expiry month and year (MM/YY) are required.' }));
          return;
        }
        if (cvvDigits.length < 3 || cvvDigits.length > 4) {
          res.writeHead(400);
          res.end(JSON.stringify({ success: false, code: 'INVALID_CARD_CVV', message: 'Valid 3 or 4 digit CVV/CVC is required.' }));
          return;
        }
        if (!cardHolderName) {
          cardHolderName = 'AfriBay Shopper';
        }

        const normalizedMonth = String(expMonthNum).padStart(2, '0');
        const normalizedYear = expYearDigits.length === 2 ? `20${expYearDigits}` : expYearDigits.slice(-4);
        cardLast4 = rawCardNumber.slice(-4);
        cardPayload = {
          number: rawCardNumber,
          exp_month: normalizedMonth,
          exp_year: normalizedYear,
          cvc: cvvDigits,
          name: cardHolderName
        };
      }

      // Safe staging/development fallback when ALLOW_BILA_MOCK=true and no live secret key is configured
      if (!secretKey) {
        if (allowMock) {
          const mockTxId = `BILA-STAGING-${Date.now().toString(36).toUpperCase()}`;
          const orderRecord = escrowOrders.get(reference) || { trackingId: reference };
          orderRecord.bilaTransactionId = mockTxId;
          orderRecord.bilaReference = reference;
          orderRecord.paymentMethod = paymentMethod;
          if (cardLast4) orderRecord.cardLast4 = cardLast4;
          orderRecord.escrowStatus = ESCROW_STATES.PAID_IN_ESCROW;
          orderRecord.paymentStatus = 'PAID_IN_ESCROW';
          if (!orderRecord.qrToken && !orderRecord.qrVerified) {
            Object.assign(orderRecord, generateEscrowVerificationCredentials());
          }
          orderRecord.updatedAt = new Date().toISOString();
          escrowOrders.set(reference, orderRecord);

          res.writeHead(200);
          res.end(JSON.stringify({
            success: true,
            gateway: 'bila',
            mode: 'staging_fallback',
            reference,
            transactionId: mockTxId,
            ...(cardLast4 ? { cardLast4 } : {}),
            status: ESCROW_STATES.PAID_IN_ESCROW,
            escrowStatus: ESCROW_STATES.PAID_IN_ESCROW,
            qrToken: orderRecord.qrToken,
            backupCode: orderRecord.backupCode,
            qrVerified: false
          }));
          return;
        }

        res.writeHead(400);
        res.end(JSON.stringify({
          success: false,
          code: 'BILA_SECRET_KEY_MISSING',
          message: 'BILA_SECRET_KEY is not configured in server environment variables.'
        }));
        return;
      }

      // Card or Mobile Money collection route via Bila API (auto-select live vs sandbox by key prefix)
      const bilaBase = secretKey.startsWith('sk_test_')
        ? 'https://sandbox.usebila.com/api/v1'
        : BILA_BASE_URL;
      const endpointPath = paymentMethod === 'card'
        ? `${bilaBase}/bila/collections/card`
        : `${bilaBase}/bila/collections/mobile-money`;

      const reqBody = paymentMethod === 'card'
        ? {
            amount,
            reference,
            country: 'zm',
            currency: 'ZMW',
            email: payload.email || payload.customer?.email || 'shopper@afribay.com',
            name: cardHolderName,
            ...(formattedPhone ? { phone: formattedPhone } : {}),
            card: cardPayload,
            ...(walletId ? { walletId } : {})
          }
        : {
            amount,
            reference,
            phone: formattedPhone,
            operator,
            country: 'zm',
            bearer: 'customer',
            ...(walletId ? { walletId } : {})
          };

      const bilaRes = await fetch(endpointPath, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': secretKey
        },
        body: JSON.stringify(reqBody)
      });
      const rawText = await bilaRes.text();
      let bilaJson = {};
      try {
        bilaJson = rawText ? JSON.parse(rawText) : {};
      } catch (_) {
        bilaJson = { rawBody: rawText };
      }
      if (!bilaRes.ok) {
        const upstreamMsg = bilaJson.message || bilaJson.error || rawText || `Bila API returned HTTP ${bilaRes.status}`;
        console.error('[Bila Upstream Error]', {
          endpoint: endpointPath,
          status: bilaRes.status,
          paymentMethod,
          message: upstreamMsg,
          rawBody: rawText
        });
        res.writeHead(bilaRes.status || 502);
        res.end(JSON.stringify({
          success: false,
          code: 'BILA_API_ERROR',
          upstreamStatus: bilaRes.status,
          endpoint: endpointPath,
          message: `Bila HTTP ${bilaRes.status}: ${upstreamMsg}`,
          rawBody: rawText,
          details: bilaJson
        }));
        return;
      }

      const rawStatus = String(bilaJson.status || 'pending').toLowerCase();
      const escrowStatus = (paymentMethod !== 'mobile_money' && ['completed', 'processed', 'paid', 'success', 'succeeded'].includes(rawStatus))
        ? ESCROW_STATES.PAID_IN_ESCROW
        : ESCROW_STATES.PENDING_PAYMENT;
      const txId = bilaJson.id || bilaJson.transactionId || bilaJson.reference || reference;

      const existing = escrowOrders.get(reference) || { trackingId: reference };
      existing.bilaTransactionId = txId;
      existing.bilaReference = reference;
      existing.escrowStatus = escrowStatus;
      existing.paymentMethod = paymentMethod === 'card' ? 'card' : `mobile_money_${operator}`;
      if (cardLast4) existing.cardLast4 = cardLast4;
      if (escrowStatus === ESCROW_STATES.PAID_IN_ESCROW && !existing.qrToken && !existing.qrVerified) {
        Object.assign(existing, generateEscrowVerificationCredentials());
      }
      existing.updatedAt = new Date().toISOString();
      escrowOrders.set(reference, existing);

      res.writeHead(200);
      res.end(JSON.stringify({
        success: true,
        gateway: 'bila',
        mode: 'live_production',
        reference,
        transactionId: txId,
        ...(cardLast4 ? { cardLast4 } : {}),
        status: bilaJson.status || 'pending',
        escrowStatus,
        ...(escrowStatus === ESCROW_STATES.PAID_IN_ESCROW ? {
          qrToken: existing.qrToken,
          backupCode: existing.backupCode,
          qrVerified: false
        } : {}),
        checkoutUrl: bilaJson.checkoutUrl || bilaJson.authorization_url || bilaJson.url || null,
        data: bilaJson
      }));
    } catch (error) {
      console.error('Error initiating Bila collection:', error);
      res.writeHead(500);
      res.end(JSON.stringify({ success: false, error: error.message }));
    }
    return;
  }

  // Endpoint: Initiate Checkout & Register Escrow
  if (url.pathname === '/api/checkout/initiate' && req.method === 'POST') {
    res.setHeader('Content-Type', 'application/json');
    try {
      const payload = await readRequestJson(req);
        const txRef = payload.txRef || payload.trackingId || `AFB-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
        const deliveryPin = payload.deliveryPin || String(Math.floor(100000 + Math.random() * 900000));

        const calc = calculateDeliveryAndTotal({
          items: Array.isArray(payload.items) ? payload.items : [],
          deliveryZone: payload.deliveryZone,
          subtotal: payload.subtotal,
          requestedAmount: payload.amount || payload.totalZMW || payload.totalAmount
        });

        const totalAmount = calc.totalAmount;
        const shippingFee = calc.shippingFee;
        const transactionFee = calc.transactionFee || 0;
        const deliveryZone = calc.deliveryZone;
        const deliveryZoneLabel = calc.deliveryZoneLabel;
        const subtotal = calc.subtotal;

        const city = payload.city || payload.deliveryCity || 'Lusaka';
        const landmarkAddress = payload.landmarkAddress || payload.deliveryLandmark || payload.deliveryAddress || '';
        const customerPhone = payload.customerPhone || payload.deliveryPhone || payload.phoneNumber || payload.customer?.phone || '';
        const vendorPayoutAmount = Math.max(0, subtotal);

        const delivery_lat = payload.delivery_lat != null ? Number(payload.delivery_lat) : (payload.deliveryLat != null ? Number(payload.deliveryLat) : null);
        const delivery_lng = payload.delivery_lng != null ? Number(payload.delivery_lng) : (payload.deliveryLng != null ? Number(payload.deliveryLng) : null);

        const requestedState = payload.escrowStatus && ESCROW_STATES[payload.escrowStatus] ? payload.escrowStatus : ESCROW_STATES.PAID_IN_ESCROW;

        const orderRecord = {
          ...payload,
          trackingId: txRef,
          txRef,
          gateway: 'bila',
          subtotal,
          shippingFee,
          transactionFee,
          deliveryZone,
          deliveryZoneLabel,
          city,
          landmarkAddress,
          customerPhone,
          totalAmount,
          totalZMW: totalAmount,
          vendorPayoutZMW: vendorPayoutAmount,
          deliveryPin,
          delivery_lat,
          delivery_lng,
          escrowStatus: requestedState,
          deliveryStatus: 'PENDING',
          payoutStatus: 'HELD_IN_ESCROW',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        };

        escrowOrders.set(txRef, orderRecord);

        // Send email alert to OWNER_EMAIL with Escrow details
        try {
          await sendOrderNotificationEmail(orderRecord);
        } catch (emailErr) {
          console.warn('[Checkout Alert] Email notify note:', emailErr.message);
        }

        res.writeHead(200);
        res.end(JSON.stringify({
          success: true,
          gateway: 'bila',
          message: 'Checkout initiated via Bila and order placed in Escrow.',
          txRef,
          trackingId: txRef,
          deliveryPin,
          delivery_lat,
          delivery_lng,
          courierMapsUrl: (delivery_lat != null && delivery_lng != null) ? `https://www.google.com/maps?q=${delivery_lat},${delivery_lng}` : null,
          escrowStatus: orderRecord.escrowStatus,
          payoutStatus: orderRecord.payoutStatus,
          amountZMW: totalAmount,
          vendorPayoutZMW: vendorPayoutAmount,
          deliveryZone,
          shippingFee,
          transactionFee,
          city,
          landmarkAddress,
          customerPhone,
          notified: ADMIN_NOTIFICATION_EMAIL
        }));
    } catch (err) {
      res.writeHead(400);
      res.end(JSON.stringify({ success: false, error: err.message }));
    }
    return;
  }

  // Endpoint: Dedicated Order Notification & Escrow Registration
  if (url.pathname === '/api/orders/notify' && req.method === 'POST') {
    res.setHeader('Content-Type', 'application/json');
    try {
      const orderData = await readRequestJson(req);
        const trackingId = orderData.trackingId || orderData.txRef || `AFB-${Date.now().toString(36).toUpperCase()}`;
        const deliveryPin = orderData.deliveryPin || String(Math.floor(100000 + Math.random() * 900000));

        const calc = calculateDeliveryAndTotal({
          items: Array.isArray(orderData.items) ? orderData.items : [],
          deliveryZone: orderData.deliveryZone,
          subtotal: orderData.subtotal,
          requestedAmount: orderData.totalZMW || orderData.amount || orderData.totalAmount
        });

        const totalAmount = calc.totalAmount;
        const shippingFee = calc.shippingFee;
        const transactionFee = calc.transactionFee || 0;
        const deliveryZone = calc.deliveryZone;
        const deliveryZoneLabel = calc.deliveryZoneLabel;
        const subtotal = calc.subtotal;

        const city = orderData.city || orderData.deliveryCity || 'Lusaka';
        const landmarkAddress = orderData.landmarkAddress || orderData.deliveryLandmark || orderData.deliveryAddress || '';
        const customerPhone = orderData.customerPhone || orderData.deliveryPhone || orderData.phoneNumber || orderData.customer?.phone || '';

        const delivery_lat = orderData.delivery_lat != null ? Number(orderData.delivery_lat) : (orderData.deliveryLat != null ? Number(orderData.deliveryLat) : null);
        const delivery_lng = orderData.delivery_lng != null ? Number(orderData.delivery_lng) : (orderData.deliveryLng != null ? Number(orderData.deliveryLng) : null);

        const orderRecord = {
          ...orderData,
          trackingId,
          deliveryPin,
          subtotal,
          shippingFee,
          transactionFee,
          deliveryZone,
          deliveryZoneLabel,
          city,
          landmarkAddress,
          customerPhone,
          totalAmount,
          totalZMW: totalAmount,
          delivery_lat,
          delivery_lng,
          escrowStatus: orderData.escrowStatus || 'escrow_held',
          deliveryStatus: orderData.deliveryStatus || 'processing',
          payoutStatus: orderData.payoutStatus || 'held_in_escrow',
          vendorPayoutZMW: orderData.vendorPayoutZMW || Math.max(0, totalAmount - (shippingFee || 35)),
          updatedAt: new Date().toISOString()
        };

        escrowOrders.set(trackingId, orderRecord);

        const result = await sendOrderNotificationEmail(orderRecord);
        res.writeHead(200);
        res.end(JSON.stringify({
          success: true,
          recipient: result.recipient,
          message: `Escrow order notification delivered to ${result.recipient}`,
          trackingId,
          deliveryPin,
          delivery_lat,
          delivery_lng,
          deliveryZone,
          shippingFee,
          transactionFee,
          city,
          landmarkAddress,
          customerPhone,
          totalAmount,
          courierMapsUrl: (delivery_lat != null && delivery_lng != null) ? `https://www.google.com/maps?q=${delivery_lat},${delivery_lng}` : null,
          escrowStatus: orderRecord.escrowStatus,
          emailSubject: result.emailSubject
        }));
    } catch (err) {
      res.writeHead(500);
      res.end(JSON.stringify({ success: false, error: err.message }));
    }
    return;
  }

  // Endpoint: Customer Messages & Inquiries Router -> routes to OWNER_EMAIL (luyandokandisha@gmail.com)
  if ((url.pathname === '/api/messages' || url.pathname === '/api/contact') && req.method === 'POST') {
    res.setHeader('Content-Type', 'application/json');
    try {
      const messageData = await readRequestJson(req);
        const name = messageData.name || messageData.customerName || 'AfriBay Customer';
        const contact = messageData.email || messageData.phone || '';
        const bodyText = messageData.message || messageData.body || messageData.text || '';

        if (!bodyText.trim()) {
          res.writeHead(400);
          res.end(JSON.stringify({ success: false, error: 'Message body is required' }));
          return;
        }

        const emailResult = await sendCustomerMessageEmail({
          name,
          email: messageData.email || '',
          phone: messageData.phone || '',
          productTitle: messageData.productTitle || messageData.subject || 'Customer Store Inquiry',
          message: bodyText
        });

        res.writeHead(200);
        res.end(JSON.stringify({
          success: true,
          message: 'Inquiry routed to store owner email',
          recipient: emailResult.recipient,
          deliveredAt: new Date().toISOString()
        }));
    } catch (err) {
      res.writeHead(400);
      res.end(JSON.stringify({ success: false, error: err.message }));
    }
    return;
  }

  // Endpoint: Mark Order Delivered (DELIVERED — awaiting buyer's 6-digit PIN for RELEASED_TO_SELLER)
  if ((url.pathname === '/api/escrow/mark-delivered' || url.pathname === '/api/escrow/deliver') && req.method === 'POST') {
    res.setHeader('Content-Type', 'application/json');
    try {
      const payload = await readRequestJson(req);
        const trackingId = payload.trackingId || payload.txRef;
        if (!trackingId) {
          res.writeHead(400);
          res.end(JSON.stringify({ success: false, message: 'trackingId is required' }));
          return;
        }
        let order = escrowOrders.get(trackingId) || payload.orderData || { trackingId };
        order.escrowStatus = ESCROW_STATES.DELIVERED;
        order.deliveryStatus = ESCROW_STATES.DELIVERED;
        order.deliveredAt = new Date().toISOString();
        order.updatedAt = new Date().toISOString();
        escrowOrders.set(trackingId, order);

        res.writeHead(200);
        res.end(JSON.stringify({
          success: true,
          message: 'Order marked DELIVERED. Awaiting buyer PIN confirmation to release funds to seller.',
          trackingId,
          escrowStatus: ESCROW_STATES.DELIVERED,
          deliveryStatus: ESCROW_STATES.DELIVERED,
          order
        }));
    } catch (err) {
      res.writeHead(500);
      res.end(JSON.stringify({ success: false, error: err.message }));
    }
    return;
  }

  // Endpoint: Unified QR Code & Backup Code Delivery Verification (PAID_IN_ESCROW / DELIVERED -> RELEASED_TO_SELLER)
  if ((url.pathname === '/api/orders/verify-delivery' || url.pathname === '/api/escrow/verify-delivery' || url.pathname === '/api/escrow/release') && req.method === 'POST') {
    res.setHeader('Content-Type', 'application/json');
    try {
      const payload = await readRequestJson(req);
      const trackingId = payload.orderId || payload.trackingId || payload.txRef;
      const sellerId = payload.sellerId ? String(payload.sellerId).trim() : '';
      const qrToken = payload.qrToken ? String(payload.qrToken).trim() : '';
      const backupCode = payload.backupCode ? String(payload.backupCode).trim().toUpperCase() : '';
      const inputPin = String(payload.deliveryPin || payload.pin || '').trim();
      const verifiedBy = payload.verifiedBy || (qrToken ? 'Seller QR Scan' : 'Seller Backup Code');

      if (!trackingId || (!qrToken && !backupCode && !inputPin)) {
        res.writeHead(400);
        res.end(JSON.stringify({ success: false, message: 'orderId and either qrToken or backupCode are required.' }));
        return;
      }

      let order = escrowOrders.get(trackingId) || payload.orderData;

      if (!order) {
        res.writeHead(404);
        res.end(JSON.stringify({ success: false, message: 'Escrow order not found in registry.' }));
        return;
      }

      if (sellerId && order.sellerId && String(order.sellerId) !== sellerId) {
        res.writeHead(403);
        res.end(JSON.stringify({ success: false, message: 'Unauthorized: order does not belong to this seller.' }));
        return;
      }

      if (order.qrVerified === true || order.payoutStatus === 'paid' || order.escrowStatus === ESCROW_STATES.RELEASED_TO_SELLER) {
        res.writeHead(409);
        res.end(JSON.stringify({ success: false, message: 'Escrow has already been released and paid out for this order.' }));
        return;
      }

      if (![ESCROW_STATES.PAID_IN_ESCROW, ESCROW_STATES.DELIVERED, 'escrow_held', 'paid'].includes(order.escrowStatus)) {
        res.writeHead(400);
        res.end(JSON.stringify({ success: false, message: `Order is not in escrow_held state (current: ${order.escrowStatus}).` }));
        return;
      }

      const expectedQr = String(order.qrToken || '').trim();
      const expectedBackup = String(order.backupCode || '').trim().toUpperCase();
      const expectedPin = String(order.deliveryPin || '').trim();

      if (backupCode) {
        order.backupCodeAttempts = Number(order.backupCodeAttempts || 0);
        if (order.backupCodeAttempts >= 5) {
          res.writeHead(429);
          res.end(JSON.stringify({ success: false, message: 'Too many invalid backup code attempts. Use QR scan or contact support.' }));
          return;
        }
      }

      const qrMatched = Boolean(qrToken && expectedQr && qrToken === expectedQr);
      const backupMatched = Boolean(backupCode && expectedBackup && backupCode === expectedBackup);
      const legacyPinMatched = Boolean(inputPin && expectedPin && inputPin === expectedPin);

      if (!qrMatched && !backupMatched && !legacyPinMatched) {
        if (backupCode) {
          order.backupCodeAttempts = Number(order.backupCodeAttempts || 0) + 1;
          escrowOrders.set(trackingId, order);
        }
        res.writeHead(400);
        res.end(JSON.stringify({
          success: false,
          message: 'Invalid QR token or backup code. Escrow funds remain securely held.'
        }));
        return;
      }

      // Single-use atomic lock before calling Bila Transfers API (prevents double payout)
      order.qrVerified = true;
      order.qrToken = null;
      order.backupCode = null;
      order.payoutStatus = 'processing';
      order.updatedAt = new Date().toISOString();
      escrowOrders.set(trackingId, order);

      const netSellerAmount = Number(Number(order.vendorPayoutZMW ?? order.subtotal ?? 0).toFixed(2));
      const rawSellerPhone = payload.payoutPhone || order.vendorDetails?.payoutPhone || order.vendorDetails?.mtnPhone || order.vendorDetails?.airtelPhone || '';
      const sellerPhone = formatBilaPhone(rawSellerPhone);
      const sellerOperator = normalizeBilaOperator(payload.payoutOperator || order.vendorDetails?.payoutOperator || 'mtn', sellerPhone);
      const sellerName = String(order.vendorDetails?.shopName || 'AfriBay Seller').trim();
      const secretKey = String(process.env.BILA_SECRET_KEY || '').trim().replace(/^['"]|['"]$/g, '');
      const walletId = String(process.env.BILA_WALLET_ID || '').trim().replace(/^['"]|['"]$/g, '');
      const bilaBase = secretKey.startsWith('sk_test_') ? 'https://sandbox.usebila.com/api/v1' : BILA_BASE_URL;
      let payoutMode = 'manual_console';
      let bilaPayoutId = null;
      let bilaPayoutReference = `payout-${trackingId}`;

      if (secretKey && sellerPhone && netSellerAmount > 0 && process.env.NODE_ENV !== 'test' && process.env.BILA_AUTO_PAYOUT !== 'false') {
        try {
          const transferRes = await fetch(`${bilaBase}/bila/transfers/mobile-money`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-api-key': secretKey
            },
            body: JSON.stringify({
              amount: netSellerAmount,
              reference: bilaPayoutReference,
              phone: sellerPhone,
              operator: sellerOperator,
              country: 'zm',
              narration: `AfriBay order payout #${trackingId}`,
              recipientName: sellerName,
              ...(walletId ? { walletId } : {})
            })
          });
          const transferJson = await transferRes.json().catch(() => ({}));
          console.log('[Bila Transfer Response]', { trackingId, status: transferRes.status, raw: transferJson });
          const tStatus = String(transferJson.status || '').toLowerCase();
          if (transferRes.ok && (transferJson.status === true || ['processed', 'completed', 'successful', 'succeeded', 'paid', 'pending'].includes(tStatus))) {
            payoutMode = 'bila_transfer';
            bilaPayoutId = transferJson.id || transferJson.transactionId || bilaPayoutReference;
            bilaPayoutReference = transferJson.reference || bilaPayoutReference;
            order.payoutStatus = ['processed', 'completed', 'successful', 'succeeded', 'paid'].includes(tStatus) || transferJson.status === true ? 'paid' : 'processing';
          } else {
            order.payoutStatus = 'failed';
            order.payoutError = transferJson.message || transferJson.error || `HTTP ${transferRes.status}`;
            console.warn('[Bila Payout Failed]:', order.payoutError);
          }
        } catch (payoutErr) {
          order.payoutStatus = 'failed';
          order.payoutError = payoutErr.message;
          console.warn('[Bila Payout Network Note]:', payoutErr.message);
        }
      } else {
        order.payoutStatus = ESCROW_STATES.RELEASED_TO_SELLER;
      }

      order.escrowStatus = order.payoutStatus === 'failed' ? ESCROW_STATES.DELIVERED : ESCROW_STATES.RELEASED_TO_SELLER;
      order.deliveryStatus = ESCROW_STATES.DELIVERED;
      order.payoutMode = payoutMode;
      if (bilaPayoutId) order.bilaPayoutId = bilaPayoutId;
      order.bilaPayoutReference = bilaPayoutReference;
      order.completedAt = new Date().toISOString();
      order.releasedAt = new Date().toISOString();
      order.verifiedBy = verifiedBy;
      order.updatedAt = new Date().toISOString();

      escrowOrders.set(trackingId, order);

        // Send release notification email to OWNER_EMAIL
        try {
          await sendEscrowReleaseNotificationEmail(order, { verifiedBy });
        } catch (emailErr) {
          console.warn('[Escrow Release Alert] Email notify note:', emailErr.message);
        }

        if (order.payoutStatus === 'failed') {
          res.writeHead(502);
          res.end(JSON.stringify({
            success: false,
            message: `Payout failed: ${order.payoutError || 'Bila transfer could not be completed.'}`,
            trackingId,
            escrowStatus: order.escrowStatus,
            deliveryStatus: order.deliveryStatus,
            payoutStatus: 'failed',
            payoutError: order.payoutError,
            order
          }));
          return;
        }

        res.writeHead(200);
        res.end(JSON.stringify({
          success: true,
          message: 'Delivery confirmed! Escrow funds released and paid out to seller.',
          trackingId,
          escrowStatus: ESCROW_STATES.RELEASED_TO_SELLER,
          deliveryStatus: ESCROW_STATES.DELIVERED,
          payoutStatus: order.payoutStatus,
          payoutMode,
          bilaPayoutId,
          vendorPayoutZMW: order.vendorPayoutZMW,
          order
        }));
    } catch (err) {
      res.writeHead(500);
      res.end(JSON.stringify({ success: false, error: err.message }));
    }
    return;
  }

  // Endpoint: Dispute / Refund Escrow Order (DISPUTED / REFUNDED)
  if ((url.pathname === '/api/escrow/dispute' || url.pathname === '/api/escrow/refund') && req.method === 'POST') {
    res.setHeader('Content-Type', 'application/json');
    try {
      const payload = await readRequestJson(req);
        const trackingId = payload.trackingId || payload.txRef;
        if (!trackingId) {
          res.writeHead(400);
          res.end(JSON.stringify({ success: false, message: 'trackingId is required' }));
          return;
        }
        const targetState = url.pathname === '/api/escrow/refund' ? ESCROW_STATES.REFUNDED : ESCROW_STATES.DISPUTED;
        const order = escrowOrders.get(trackingId) || { trackingId };
        order.escrowStatus = targetState;
        order.payoutStatus = targetState;
        order.disputeReason = payload.reason || (targetState === ESCROW_STATES.REFUNDED ? 'Order refunded' : 'Dispute opened');
        order.updatedAt = new Date().toISOString();
        escrowOrders.set(trackingId, order);

        res.writeHead(200);
        res.end(JSON.stringify({
          success: true,
          trackingId,
          escrowStatus: targetState,
          payoutStatus: targetState,
          order
        }));
    } catch (err) {
      res.writeHead(500);
      res.end(JSON.stringify({ success: false, error: err.message }));
    }
    return;
  }

  // Endpoint: Query Escrow Orders Registry
  if (url.pathname === '/api/escrow/orders' && req.method === 'GET') {
    res.setHeader('Content-Type', 'application/json');
    const ordersList = Array.from(escrowOrders.values());
    res.writeHead(200);
    res.end(JSON.stringify({
      success: true,
      count: ordersList.length,
      orders: ordersList
    }));
    return;
  }

  // Endpoint: Query Single Order Status (Supports query param or path param e.g. /api/escrow/status/:id)
  if ((url.pathname === '/api/escrow/order' || url.pathname.startsWith('/api/escrow/status/') || url.pathname.startsWith('/api/escrow/order/')) && req.method === 'GET') {
    res.setHeader('Content-Type', 'application/json');
    let trackingId = url.searchParams.get('trackingId');
    if (!trackingId) {
      const parts = url.pathname.split('/');
      trackingId = parts[parts.length - 1];
    }
    if (!trackingId || !escrowOrders.has(trackingId)) {
      res.writeHead(404);
      res.end(JSON.stringify({ success: false, message: 'Order not found in escrow registry' }));
      return;
    }
    res.writeHead(200);
    res.end(JSON.stringify({
      success: true,
      order: escrowOrders.get(trackingId)
    }));
    return;
  }

  // Endpoint: Create or Register Shop
  if (url.pathname === '/api/shops' && req.method === 'POST') {
    res.setHeader('Content-Type', 'application/json');
    try {
      const payload = await readRequestJson(req);
        const { shopName, mtnPhone, airtelPhone, payoutPreference, contactPhone, description, physicalAddress, shop_lat, shop_lng, userId } = payload;

        if (!shopName || !shopName.trim()) {
          res.writeHead(400);
          res.end(JSON.stringify({ success: false, error: 'Shop name is required' }));
          return;
        }

        if (!mtnPhone || !mtnPhone.trim()) {
          res.writeHead(400);
          res.end(JSON.stringify({ success: false, error: 'MTN Mobile Money phone number is required' }));
          return;
        }

        if (!airtelPhone || !airtelPhone.trim()) {
          res.writeHead(400);
          res.end(JSON.stringify({ success: false, error: 'Airtel Mobile Money phone number is required' }));
          return;
        }

        const shopId = payload.shopId || payload.id || `shop_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
        const now = Date.now();
        const trialDays = 7;
        const trialEndsAt = payload.trialEndsAt ? Number(payload.trialEndsAt) : (now + (trialDays * 24 * 60 * 60 * 1000));

        const shopRecord = {
          id: shopId,
          shopId,
          userId: userId || 'anonymous_vendor',
          shopName: shopName.trim(),
          mtnPhone: mtnPhone.trim(),
          airtelPhone: airtelPhone.trim(),
          contactPhone: contactPhone ? contactPhone.trim() : mtnPhone.trim(),
          payoutPreference: (payoutPreference === 'cash_collection') ? 'cash_collection' : 'mobile_money',
          description: description ? description.trim() : '',
          physicalAddress: physicalAddress ? physicalAddress.trim() : '',
          shop_lat: shop_lat != null ? Number(shop_lat) : null,
          shop_lng: shop_lng != null ? Number(shop_lng) : null,
          createdAt: new Date().toISOString(),
          trialEndsAt: new Date(trialEndsAt).toISOString(),
          subscriptionStatus: 'trial',
          subscriptionTier: null,
          subscriptionEndsAt: null,
          status: 'active'
        };

        shops.set(shopId, shopRecord);

        res.writeHead(201);
        res.end(JSON.stringify({
          success: true,
          message: 'Shop successfully created with 1-week (7-day) free trial',
          id: shopId,
          shopId,
          ...shopRecord,
          shop: shopRecord,
          subscription: checkVendorSubscription(shopRecord),
          ...checkVendorSubscription(shopRecord)
        }));
    } catch (err) {
      res.writeHead(400);
      res.end(JSON.stringify({ success: false, error: err.message }));
    }
    return;
  }

  // Endpoint: Query Shops
  if (url.pathname === '/api/shops' && req.method === 'GET') {
    res.setHeader('Content-Type', 'application/json');
    const shopId = url.searchParams.get('shopId');
    const userId = url.searchParams.get('userId');

    if (shopId && shops.has(shopId)) {
      const shop = shops.get(shopId);
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, shop, subscription: checkVendorSubscription(shop) }));
      return;
    }

    if (userId) {
      const userShop = Array.from(shops.values()).find(s => s.userId === userId);
      if (userShop) {
        res.writeHead(200);
        res.end(JSON.stringify({ success: true, shop: userShop, subscription: checkVendorSubscription(userShop) }));
        return;
      }
    }

    const allShops = Array.from(shops.values());
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, count: allShops.length, shops: allShops }));
    return;
  }

  // Endpoint: Vendor Subscription Status
  if (url.pathname === '/api/vendor/subscription/status' && req.method === 'GET') {
    res.setHeader('Content-Type', 'application/json');
    const shopId = url.searchParams.get('shopId');
    const shop = shopId ? shops.get(shopId) : Array.from(shops.values())[0];

    if (!shop) {
      res.writeHead(404);
      res.end(JSON.stringify({ success: false, error: 'Shop not found' }));
      return;
    }

    res.writeHead(200);
    res.end(JSON.stringify({
      success: true,
      shopId: shop.id,
      shopName: shop.shopName,
      subscription: checkVendorSubscription(shop),
      ...checkVendorSubscription(shop)
    }));
    return;
  }

  // Endpoint: Vendor Subscription Payment Activation
  if (url.pathname === '/api/vendor/subscription/activate' && req.method === 'POST') {
    res.setHeader('Content-Type', 'application/json');
    try {
      const payload = await readRequestJson(req);
        const { shopId, tier, txRef, paymentLine } = payload; // tier: 'weekly' (K20) or 'monthly' (K100)

        const shop = shops.get(shopId) || Array.from(shops.values()).find(s => s.id === shopId || s.shopName === payload.shopName);
        if (!shop) {
          res.writeHead(404);
          res.end(JSON.stringify({ success: false, error: 'Shop not found to activate subscription' }));
          return;
        }

        const now = Date.now();
        const days = (tier === 'monthly') ? 30 : 7;
        const currentEndsAt = (shop.subscriptionEndsAt && new Date(shop.subscriptionEndsAt).getTime() > now)
          ? new Date(shop.subscriptionEndsAt).getTime()
          : now;
        const newEndsAt = currentEndsAt + (days * 24 * 60 * 60 * 1000);

        shop.subscriptionStatus = 'active';
        shop.subscriptionTier = (tier === 'monthly') ? 'monthly' : 'weekly';
        shop.subscriptionEndsAt = new Date(newEndsAt).toISOString();
        shop.lastPaymentTxRef = txRef || `SUB-${Date.now().toString(36).toUpperCase()}`;
        shop.paymentDestination = paymentLine || 'MTN: 0760312951 / Airtel: 0778085670';
        shop.updatedAt = new Date().toISOString();

        shops.set(shop.id, shop);

        res.writeHead(200);
        res.end(JSON.stringify({
          success: true,
          message: `Subscription successfully activated for ${days} days (${shop.subscriptionTier})`,
          shop,
          subscription: checkVendorSubscription(shop),
          ...checkVendorSubscription(shop)
        }));
    } catch (err) {
      res.writeHead(400);
      res.end(JSON.stringify({ success: false, error: err.message }));
    }
    return;
  }

  // Endpoint: Create Product (Enforcing Vendor 5-day Trial & Subscription Middleware)
  if (url.pathname === '/api/products' && req.method === 'POST') {
    res.setHeader('Content-Type', 'application/json');
    try {
      const payload = await readRequestJson(req);
        const { title, priceZMW, category, condition, shopId, description, imageUrls } = payload;

        if (!title || !title.trim()) {
          res.writeHead(400);
          res.end(JSON.stringify({ success: false, error: 'Product title is required' }));
          return;
        }

        if (!priceZMW || Number(priceZMW) <= 0) {
          res.writeHead(400);
          res.end(JSON.stringify({ success: false, error: 'Valid product price is required' }));
          return;
        }

        // Middleware Check: Validate vendor subscription
        const shop = shopId ? shops.get(shopId) : null;
        if (shop) {
          const subCheck = checkVendorSubscription(shop);
          if (!subCheck.canList) {
            res.writeHead(403);
            res.end(JSON.stringify({
              success: false,
              locked: true,
              error: 'Vendor 5-day free trial has expired. Active subscription required to list products.',
              subscriptionCheck: subCheck,
              paymentLines: { mtn: '0760312951', airtel: '0778085670' },
              pricingTiers: { weekly: 'K20/week', monthly: 'K100/month' },
              instructions: 'Please send K20 (weekly) or K100 (monthly) to official accounts: MTN: 0760312951 or Airtel: 0778085670.'
            }));
            return;
          }
        }

        const productId = payload.productId || payload.id || `prod_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
        const productRecord = {
          id: productId,
          productId,
          title: title.trim(),
          description: description ? description.trim() : '',
          priceZMW: Number(priceZMW),
          category: category || 'clothes',
          condition: condition || 'used_good',
          shopId: shopId || (shop ? shop.id : ''),
          shopName: shop ? shop.shopName : (payload.shopName || 'AfriBay Seller'),
          mtnPhone: shop ? shop.mtnPhone : (payload.mtnPhone || ''),
          airtelPhone: shop ? shop.airtelPhone : (payload.airtelPhone || ''),
          payoutPreference: shop ? shop.payoutPreference : (payload.payoutPreference || 'mobile_money'),
          imageUrls: Array.isArray(imageUrls) ? imageUrls : [],
          createdAt: new Date().toISOString()
        };

        productsMap.set(productId, productRecord);

        res.writeHead(201);
        res.end(JSON.stringify({
          success: true,
          message: 'Product listing published cleanly',
          product: productRecord
        }));
    } catch (err) {
      res.writeHead(400);
      res.end(JSON.stringify({ success: false, error: err.message }));
    }
    return;
  }

  // Endpoint: Query Clean Marketplace Products
  if (url.pathname === '/api/products' && req.method === 'GET') {
    res.setHeader('Content-Type', 'application/json');
    const allProducts = Array.from(productsMap.values());
    res.writeHead(200);
    res.end(JSON.stringify({
      success: true,
      count: allProducts.length,
      products: allProducts
    }));
    return;
  }

  // Endpoint: Delete Product
  if (url.pathname.startsWith('/api/products/') && req.method === 'DELETE') {
    res.setHeader('Content-Type', 'application/json');
    const productId = url.pathname.replace('/api/products/', '');
    if (!productId) {
      res.writeHead(400);
      res.end(JSON.stringify({ success: false, error: 'Product ID required' }));
      return;
    }
    productsMap.delete(productId);
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, message: `Product ${productId} deleted successfully` }));
    return;
  }

  // Endpoint: Delete Shop
  if (url.pathname.startsWith('/api/shops/') && req.method === 'DELETE') {
    res.setHeader('Content-Type', 'application/json');
    const shopId = url.pathname.replace('/api/shops/', '');
    if (!shopId) {
      res.writeHead(400);
      res.end(JSON.stringify({ success: false, error: 'Shop ID required' }));
      return;
    }
    shops.delete(shopId);
    // Also remove any products owned by this shop
    for (const [pId, p] of productsMap.entries()) {
      if (p.shopId === shopId) {
        productsMap.delete(pId);
      }
    }
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, message: `Shop ${shopId} and associated listings deleted successfully` }));
    return;
  }

  // Endpoint: Customer Report - Product Not Arrived in > 2 Days
  if (url.pathname === '/api/orders/report-delay' && req.method === 'POST') {
    res.setHeader('Content-Type', 'application/json');
    try {
      const payload = await readRequestJson(req);
        const trackingId = payload.trackingId;
        const buyerPhone = payload.buyerPhone || payload.phone || 'N/A';
        const reason = payload.reason || 'Product has not arrived in more than two days (48+ hours)';

        if (!trackingId) {
          res.writeHead(400);
          res.end(JSON.stringify({ success: false, error: 'Tracking ID is required' }));
          return;
        }

        console.log(`\n🚨 [DELIVERY DELAY REPORT] Order ${trackingId} flagged by customer: "${reason}"`);

        if (escrowOrders.has(trackingId)) {
          const flagged = escrowOrders.get(trackingId);
          flagged.escrowStatus = ESCROW_STATES.DISPUTED;
          flagged.disputeReason = reason;
          flagged.updatedAt = new Date().toISOString();
          escrowOrders.set(trackingId, flagged);
        }

        // Send alert to admin email
        const adminEmail = ADMIN_NOTIFICATION_EMAIL;
        const subject = `[AfriBay Alert] Delivery Overdue (>2 Days) - Order ${trackingId}`;
        const emailBody = `
======================================================
      AFRIBAY CUSTOMER DELIVERY DELAY REPORT
======================================================

A customer has officially reported an overdue order that has NOT
arrived in more than two days (48 hours).

REPORT DETAILS:
------------------------------------------------------
Tracking ID:      ${trackingId}
Customer Contact: ${buyerPhone}
Reason:           ${reason}
Reported At:      ${new Date().toISOString()}
Notification to:  ${adminEmail}

Logistics and vendor review required immediately.
======================================================
`;
        console.log(emailBody);

        res.writeHead(200);
        res.end(JSON.stringify({
          success: true,
          message: 'Delivery delay report submitted. Support team alerted.',
          trackingId,
          status: 'under_investigation'
        }));
    } catch (err) {
      res.writeHead(400);
      res.end(JSON.stringify({ success: false, error: err.message }));
    }
    return;
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Endpoint not found' }));
  } catch (unhandledErr) {
    console.error('[Server Unhandled Error]', unhandledErr);
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
    }
    res.end(JSON.stringify({ success: false, message: unhandledErr.message || 'Internal server error' }));
  }
}

const server = http.createServer(requestHandler);

async function reconcilePendingBilaOrders() {
  const secretKey = String(process.env.BILA_SECRET_KEY || '').trim().replace(/^['"]|['"]$/g, '');
  if (!secretKey) return;
  const bilaBase = secretKey.startsWith('sk_test_') ? 'https://sandbox.usebila.com/api/v1' : BILA_BASE_URL;
  const cutoffMs = Date.now() - 24 * 60 * 60 * 1000;

  for (const [orderId, order] of escrowOrders.entries()) {
    if (order.escrowStatus !== ESCROW_STATES.PENDING_PAYMENT || !order.bilaTransactionId) continue;
    const createdMs = order.createdAt ? new Date(order.createdAt).getTime() : Date.now();
    if (createdMs < cutoffMs) continue;
    try {
      const res = await fetch(`${bilaBase}/bila/collections/${encodeURIComponent(order.bilaTransactionId)}`, {
        method: 'GET',
        headers: { 'x-api-key': secretKey }
      });
      if (!res.ok) continue;
      const json = await res.json().catch(() => ({}));
      const txStatus = String((json.data || json).status || '').toLowerCase();
      if (['processed', 'completed', 'success', 'succeeded', 'successful', 'paid'].includes(txStatus)) {
        await confirmOrderEscrow(order);
        console.log(`[Bila Reconcile] Confirmed order ${orderId} -> PAID_IN_ESCROW`);
      }
    } catch (_) {}
  }
}

if (!process.env.VERCEL) {
  server.listen(PORT, () => {
    const startupKey = String(process.env.BILA_SECRET_KEY || '').trim().replace(/^['"]|['"]$/g, '');
    const keyStatus = startupKey ? `${startupKey.slice(0, 8)}... (len ${startupKey.length})` : 'missing';
    console.log(`\n======================================================`);
    console.log(` AfriBay Zambian Mobile Money Escrow Server active on port ${PORT}`);
    console.log(` BILA_SECRET_KEY: ${keyStatus}`);
    console.log(` Diagnostics: http://localhost:${PORT}/api/health`);
    console.log(` Escrow Registry: http://localhost:${PORT}/api/escrow/orders`);
    console.log(`======================================================\n`);
    if (process.env.NODE_ENV !== 'test') {
      reconcilePendingBilaOrders().catch(() => {});
      setInterval(() => reconcilePendingBilaOrders().catch(() => {}), 30000);
    }
  });
}

export default server;
