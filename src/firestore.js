// ─────────────────────────────────────────────────────────────
// AfriBay — Firestore, Realtime DB & Storage helpers
// ─────────────────────────────────────────────────────────────
import {
  collection, doc, addDoc, setDoc, getDocs, getDoc, updateDoc, deleteDoc,
  query, where, orderBy, limit, serverTimestamp,
  writeBatch
} from "firebase/firestore";
import { ref as dbRef, onValue, runTransaction } from "firebase/database";
import { ref, uploadBytes, getDownloadURL } from "firebase/storage";
import { auth, db, dbNamedDefault, rtdb, storage, FIREBASE_CONFIG } from "./firebase.js";

const PROJECT_ID = FIREBASE_CONFIG.projectId || "afribay";
const API_KEY = FIREBASE_CONFIG.apiKey || "";
const RTDB_URL = (FIREBASE_CONFIG.databaseURL || "").replace(/\/$/, "");

let resolvedDbInstance = null;
let resolvedDbName = "(default)";
let resolveDbPromise = null;

function withTimeout(promise, ms = 4500) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`Operation timed out after ${ms}ms`)), ms))
  ]);
}

async function probeFirestoreDbId(dbId) {
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 2500) : null;
  try {
    const url = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/${encodeURIComponent(dbId)}/documents/products?pageSize=1&key=${API_KEY}`;
    const res = await fetch(url, { signal: controller ? controller.signal : undefined });
    return { dbId, status: res.status, exists: res.status !== 404 };
  } catch (e) {
    return { dbId, status: 0, exists: false, error: e.message };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function resolveActiveDb() {
  if (resolvedDbInstance) return resolvedDbInstance;
  if (resolveDbPromise) return resolveDbPromise;

  resolveDbPromise = (async () => {
    try {
      const [parensProbe, namedDefaultProbe] = await Promise.all([
        probeFirestoreDbId("(default)"),
        probeFirestoreDbId("default")
      ]);
      if (parensProbe.exists && db) {
        resolvedDbInstance = db;
        resolvedDbName = "(default)";
      } else if (namedDefaultProbe.exists && dbNamedDefault) {
        resolvedDbInstance = dbNamedDefault;
        resolvedDbName = "default";
      } else {
        resolvedDbInstance = db || dbNamedDefault;
        resolvedDbName = db ? "(default)" : "default";
      }
    } catch (_) {
      resolvedDbInstance = db || dbNamedDefault;
    }
    return resolvedDbInstance;
  })();

  return resolveDbPromise;
}

// ── Guard ─────────────────────────────────────────────────────
function requireDb() {
  const target = resolvedDbInstance || db || dbNamedDefault;
  if (!target) throw new Error("Firestore is not available. Complete the Firebase config in src/firebase.js.");
  return target;
}
function requireStorage() {
  if (!storage) throw new Error("Firebase Storage is not available. Complete the Firebase config in src/firebase.js.");
  return storage;
}

async function getIdTokenSafe() {
  try {
    if (auth && auth.currentUser) {
      return await withTimeout(auth.currentUser.getIdToken(), 2500);
    }
  } catch (_) {}
  return "";
}

async function rtdbRequest(path, method = "GET", body = null, token = "") {
  if (!RTDB_URL) return null;
  const params = [];
  if (token) params.push(`auth=${encodeURIComponent(token)}`);
  if (method === "GET") params.push(`_t=${Date.now()}`);
  const authQuery = params.length ? `?${params.join("&")}` : "";
  const res = await withTimeout(fetch(`${RTDB_URL}/${path}.json${authQuery}`, {
    method,
    cache: method === "GET" ? "no-store" : "default",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined
  }), 4500);
  if (!res.ok) {
    const errText = await res.text().catch(() => String(res.status));
    throw new Error(`RTDB ${res.status}: ${errText}`);
  }
  return res.json();
}

export async function checkCloudConnectionStatus() {
  const [parensProbe, namedProbe] = await Promise.all([
    probeFirestoreDbId("(default)"),
    probeFirestoreDbId("default")
  ]);

  let rtdbStatus = { status: 0, ok: false };
  if (RTDB_URL) {
    try {
      const token = await getIdTokenSafe();
      const authQ = token ? `?auth=${encodeURIComponent(token)}` : "";
      const r = await withTimeout(fetch(`${RTDB_URL}/products.json${authQ}`), 2500);
      rtdbStatus = { status: r.status, ok: r.ok };
    } catch (e) {
      rtdbStatus = { status: 0, ok: false, error: e.message };
    }
  }

  const activeProbe = parensProbe.exists ? parensProbe : (namedProbe.exists ? namedProbe : parensProbe);
  if (activeProbe.exists && activeProbe.status === 200) {
    return { ok: true, backend: "firestore", databaseId: activeProbe.dbId, status: 200, message: `Cloud Firestore (${activeProbe.dbId}) connected & public!` };
  }
  if (rtdbStatus.ok) {
    return { ok: true, backend: "rtdb", databaseId: "realtime-db", status: 200, message: "Firebase Realtime Database connected & live!" };
  }
  if (namedProbe.exists && namedProbe.status === 403) {
    return {
      ok: false,
      backend: "firestore",
      databaseId: "default",
      status: 403,
      reason: "PERMISSION_DENIED",
      message: "Database 'default' exists, but its Security Rules currently block reading products (403 PERMISSION_DENIED)."
    };
  }
  if (parensProbe.exists && parensProbe.status === 403) {
    return {
      ok: false,
      backend: "firestore",
      databaseId: "(default)",
      status: 403,
      reason: "PERMISSION_DENIED",
      message: "Database '(default)' exists, but its Security Rules currently block reading products (403 PERMISSION_DENIED)."
    };
  }
  return {
    ok: false,
    backend: "none",
    databaseId: "(default)",
    status: 404,
    reason: "NOT_FOUND",
    message: "Cloud Firestore database is not activated yet in Firebase Console."
  };
}

// ── User profile ──────────────────────────────────────────────
export async function upsertUserProfile(user) {
  const firestore = await resolveActiveDb();
  if (!firestore) return;
  await setDoc(
    doc(firestore, "users", user.uid),
    {
      displayName: user.displayName || "",
      email:       user.email       || "",
      photoURL:    user.photoURL    || "",
      lastSeen:    serverTimestamp(),
      updatedAt:   serverTimestamp(),
    },
    { merge: true }
  );
}

function sanitizeRtdbKey(rawId, prefix = "item") {
  const str = String(rawId || "").trim();
  if (!str) return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  return str.replace(/[.#$\[\]\/]/g, "_");
}

export async function createShop(uid, { id, shopId, userEmail, shopName, mtnPhone, airtelPhone, contactPhone, payoutPreference, description, logoUrl, shop_lat, shop_lng, physicalAddress, trialEndsAt, subscriptionStatus, subscriptionTier, subscriptionEndsAt, createdAt }) {
  const now = Date.now();
  const createdMs = Number(createdAt || now);
  const trialExpiry = Number(trialEndsAt || (createdMs + 7 * 24 * 60 * 60 * 1000)); // 1-week (7-day) free trial default
  const safeShopId = sanitizeRtdbKey(id || shopId, `shop_${now}`);
  const token = await getIdTokenSafe();

  const shopRecord = {
    id:                 safeShopId,
    userId:             uid,
    userEmail:          userEmail          || "",
    shopName:           shopName           || "",
    mtnPhone:           mtnPhone           || "",
    airtelPhone:        airtelPhone        || "",
    contactPhone:       contactPhone       || mtnPhone || airtelPhone || "",
    payoutPreference:   payoutPreference   || "mobile_money", // 'mobile_money' | 'cash_collection'
    description:        description        || "",
    logoUrl:            logoUrl            || "",
    shop_lat:           shop_lat != null ? Number(shop_lat) : null,
    shop_lng:           shop_lng != null ? Number(shop_lng) : null,
    physicalAddress:    physicalAddress    || "",
    createdAtMs:        createdMs,
    trialEndsAt:        trialExpiry,
    subscriptionStatus: subscriptionStatus || "trial", // 'trial' | 'active' | 'expired'
    subscriptionTier:   subscriptionTier   || null,
    subscriptionEndsAt: subscriptionEndsAt || null,
    status:             "active",
  };

  const fsTask = (async () => {
    const firestore = await resolveActiveDb();
    return withTimeout(setDoc(doc(firestore, "shops", safeShopId), {
      ...shopRecord,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }, { merge: true }), 3500);
  })();

  const rtdbTask = (async () => {
    if (!token) {
      throw new Error("RTDB 401: Please sign out and sign back in to sync your shop to the cloud.");
    }
    await rtdbRequest(`shops/${safeShopId}`, "PUT", shopRecord, token);
    return { id: safeShopId, backend: "rtdb", shop: shopRecord };
  })();

  const [fsOutcome, rtdbOutcome] = await Promise.allSettled([fsTask, rtdbTask]);
  if (rtdbOutcome.status === "fulfilled") {
    return rtdbOutcome.value;
  }
  if (fsOutcome.status === "fulfilled") {
    return { id: safeShopId, backend: "firestore", shop: shopRecord };
  }
  const errMsg = rtdbOutcome.reason?.message || fsOutcome.reason?.message || "Could not save shop to cloud database.";
  throw new Error(errMsg);
}

export async function loadAllShops() {
  const merged = new Map();
  const demoShops = ["Lusaka Motors", "Mimi's Closet", "SmartHub Zambia", "Second Lap", "Home Tech ZA", "Naya Collective"];

  const rtdbTask = (async () => {
    const token = await getIdTokenSafe();
    const data = await rtdbRequest("shops", "GET", null, token);
    const list = [];
    if (data && typeof data === "object") {
      Object.entries(data).forEach(([key, val]) => {
        if (val && typeof val === "object" && val.shopName && !demoShops.includes(val.shopName)) {
          list.push({ ...val, id: val.id || key });
        }
      });
    }
    return list;
  })();

  const fsTask = (async () => {
    const firestore = await resolveActiveDb();
    const snap = await withTimeout(getDocs(collection(firestore, "shops")), 3500);
    return snap.docs
      .map(d => ({ id: d.id, ...d.data() }))
      .filter(s => s.shopName && !demoShops.includes(s.shopName));
  })();

  const [rtdbRes, fsRes] = await Promise.allSettled([rtdbTask, fsTask]);
  if (rtdbRes.status === "fulfilled") {
    rtdbRes.value.forEach(s => merged.set(String(s.id), s));
  }
  if (fsRes.status === "fulfilled") {
    fsRes.value.forEach(s => {
      if (!merged.has(String(s.id))) merged.set(String(s.id), s);
    });
  }

  if (merged.size > 0) {
    return Array.from(merged.values());
  }
  if (rtdbRes.status === "rejected" && fsRes.status === "rejected") {
    throw rtdbRes.reason || fsRes.reason;
  }
  return [];
}

export async function loadUserShop(uid, email = "") {
  const cleanEmail = String(email || "").trim().toLowerCase();
  try {
    const allShops = await loadAllShops();
    const match = allShops.find(s =>
      (uid && s.userId === uid) ||
      (cleanEmail && s.userEmail && String(s.userEmail).toLowerCase() === cleanEmail) ||
      (cleanEmail && s.userId && String(s.userId).toLowerCase() === cleanEmail)
    );
    if (match) return match;
  } catch (_) {}

  try {
    const firestore = await resolveActiveDb();
    const snap = await withTimeout(
      getDocs(query(collection(firestore, "shops"), where("userId", "==", uid), limit(1))),
      3000
    );
    if (!snap.empty) {
      const d = snap.docs[0];
      return { id: d.id, ...d.data() };
    }
  } catch (_) {}
  return null;
}

export async function deleteShop(uid, shopId) {
  const token = await getIdTokenSafe();
  if (shopId) {
    try {
      const safeShopId = sanitizeRtdbKey(shopId);
      await rtdbRequest(`shops/${safeShopId}`, "DELETE", null, token);
    } catch (_) {}
    try {
      const firestore = await resolveActiveDb();
      await deleteDoc(doc(firestore, "shops", shopId));
    } catch (_) {}
  }

  // Delete all products belonging to this shop/owner from RTDB
  try {
    const allProds = await loadProducts();
    const owned = allProds.filter(p => (shopId && String(p.shopId) === String(shopId)) || (uid && p.ownerId === uid));
    await Promise.allSettled(owned.map(p => rtdbRequest(`products/${sanitizeRtdbKey(p.id)}`, "DELETE", null, token)));
  } catch (_) {}

  // Delete from Firestore
  try {
    const firestore = await resolveActiveDb();
    const snap = await getDocs(
      query(collection(firestore, "products"), where("ownerId", "==", uid))
    );
    if (!snap.empty) {
      const batch = writeBatch(firestore);
      snap.docs.forEach(d => batch.delete(d.ref));
      await batch.commit();
    }
  } catch (_) {}
  return { success: true };
}

// ── Products ──────────────────────────────────────────────────
export async function createProduct(uid, productData) {
  const safeId = sanitizeRtdbKey(productData.id, `prod_${Date.now()}`);
  const payload = {
    ...productData,
    id:          safeId,
    ownerId:     uid,
    ownerEmail:  productData.ownerEmail || "",
    isFeatured:  Boolean(productData.isFeatured || false),
    viewCount:   Number(productData.viewCount || 0),
    createdAtMs: Number(productData.createdAt || Date.now()),
  };

  const token = await getIdTokenSafe();

  const fsPromise = (async () => {
    const firestore = await resolveActiveDb();
    return withTimeout(setDoc(doc(firestore, "products", safeId), {
      ...payload,
      createdAt: serverTimestamp(),
    }, { merge: true }), 3500).then(() => ({ id: safeId, backend: "firestore" }));
  })();

  const rtdbPromise = (async () => {
    if (!token) {
      throw new Error("RTDB 401: Please sign out and sign back in (with Email/Password or Google) so your listing syncs to all buyers.");
    }
    await rtdbRequest(`products/${safeId}`, "PUT", payload, token);
    return { id: safeId, backend: "rtdb" };
  })();

  const [fsOutcome, rtdbOutcome] = await Promise.allSettled([fsPromise, rtdbPromise]);

  if (rtdbOutcome.status === "fulfilled") {
    return rtdbOutcome.value;
  }
  if (fsOutcome.status === "fulfilled") {
    return fsOutcome.value;
  }

  const errMsg = rtdbOutcome.reason?.message || fsOutcome.reason?.message || "Could not save product to Cloud Database.";
  console.warn("[AfriBay Cloud createProduct error]:", errMsg);
  throw new Error(errMsg);
}

export async function deleteProduct(uid, productId) {
  if (!productId) throw new Error("Missing productId");
  const safeId = sanitizeRtdbKey(productId);
  const token = await getIdTokenSafe();

  const rtdbDel = (async () => {
    await rtdbRequest(`products/${safeId}`, "DELETE", null, token);
  })();

  const fsDel = (async () => {
    const firestore = await resolveActiveDb();
    const prodRef = doc(firestore, "products", String(productId));
    await deleteDoc(prodRef);
  })();

  await Promise.allSettled([rtdbDel, fsDel]);
  return { success: true };
}

export async function reportOrderDelayed(uid, trackingId, reason = "Product has not arrived in more than two days") {
  const firestore = await resolveActiveDb();
  if (!trackingId) throw new Error("Missing trackingId");
  return addDoc(collection(firestore, "delivery_reports"), {
    buyerUid: uid,
    trackingId,
    reason,
    status: "investigating",
    createdAt: serverTimestamp()
  });
}

export async function loadProducts() {
  const merged = new Map();

  const fsTask = (async () => {
    const firestore = await resolveActiveDb();
    let snap;
    try {
      snap = await withTimeout(
        getDocs(query(collection(firestore, "products"), orderBy("createdAt", "desc"), limit(80))),
        3500
      );
    } catch (_) {
      snap = await withTimeout(getDocs(collection(firestore, "products")), 3500);
    }
    return snap.docs
      .map(d => ({ id: d.id, ...d.data() }))
      .filter(p => p.ownerId !== "demo" && p.ownerEmail !== "demo@afribay.com");
  })();

  const rtdbTask = (async () => {
    const token = await getIdTokenSafe();
    const rtdbData = await rtdbRequest("products", "GET", null, token);
    const list = [];
    if (rtdbData && typeof rtdbData === "object") {
      Object.entries(rtdbData).forEach(([key, val]) => {
        if (val && typeof val === "object" && val.ownerId !== "demo" && val.ownerEmail !== "demo@afribay.com") {
          list.push({ ...val, id: val.id || key });
        }
      });
    }
    return list;
  })();

  const [fsRes, rtdbRes] = await Promise.allSettled([fsTask, rtdbTask]);

  if (rtdbRes.status === "fulfilled") {
    rtdbRes.value.forEach(p => merged.set(String(p.id), p));
  }
  if (fsRes.status === "fulfilled") {
    fsRes.value.forEach(p => {
      if (!merged.has(String(p.id))) merged.set(String(p.id), p);
    });
  }

  if (merged.size > 0) {
    return Array.from(merged.values()).sort((a, b) => {
      const tA = a.createdAt?.toMillis?.() || Number(a.createdAtMs || a.createdAt || 0);
      const tB = b.createdAt?.toMillis?.() || Number(b.createdAtMs || b.createdAt || 0);
      return tB - tA;
    });
  }

  if (rtdbRes.status === "rejected" && fsRes.status === "rejected") {
    throw rtdbRes.reason || fsRes.reason;
  }
  return [];
}

export async function loadUserProducts(uid, email = "") {
  try {
    const cleanEmail = String(email || "").trim().toLowerCase();
    const all = await loadProducts();
    return all.filter(p =>
      (uid && p.ownerId === uid) ||
      (cleanEmail && p.ownerEmail && String(p.ownerEmail).toLowerCase() === cleanEmail) ||
      (cleanEmail && p.ownerId && String(p.ownerId).toLowerCase() === cleanEmail)
    );
  } catch (_) {
    return [];
  }
}

// ── Video Ads ─────────────────────────────────────────────────
export async function createVideoAd(uid, { shopId, productId, videoUrl, caption, priceZMW, isPaid, duration }) {
  const firestore = await resolveActiveDb();
  return withTimeout(addDoc(collection(firestore, "video_ads"), {
    shopId,
    productId,
    videoUrl,
    caption:   caption   || "",
    priceZMW:  priceZMW  || 0,
    isPaid:    true,
    duration:  duration  || "daily",
    createdBy: uid,
    createdAt: serverTimestamp(),
  }), 5000);
}

export async function loadActiveAds() {
  const firestore = await resolveActiveDb();
  const snap = await getDocs(
    query(collection(firestore, "video_ads"), where("isPaid", "==", true), limit(20))
  );
  return snap.docs
    .map(d => ({ id: d.id, ...d.data() }))
    .filter(ad => ad.createdBy !== "demo");
}

// ── Cart ──────────────────────────────────────────────────────
export async function loadCart(uid) {
  const firestore = await resolveActiveDb();
  const snap = await getDocs(collection(firestore, "carts", uid, "items"));
  return snap.docs.map(d => ({ ...d.data() }));
}

export async function saveCart(uid, items) {
  const firestore = await resolveActiveDb();
  const itemsCol = collection(firestore, "carts", uid, "items");

  const existing = await withTimeout(getDocs(itemsCol), 2500);
  if (!existing.empty) {
    const deleteBatch = writeBatch(firestore);
    existing.docs.forEach(d => deleteBatch.delete(d.ref));
    await deleteBatch.commit();
  }

  if (items.length > 0) {
    const writeBatchInst = writeBatch(firestore);
    items.forEach(item => {
      const itemRef = doc(itemsCol, String(item.productId));
      writeBatchInst.set(itemRef, {
        productId: String(item.productId),
        quantity:  Number(item.quantity  || 1),
        priceZMW:  Number(item.priceZMW  || 0),
      });
    });
    await withTimeout(writeBatchInst.commit(), 2500);
  }
}

// ── Orders & Escrow ──────────────────────────────────────────
export async function reserveAndDecrementStock(items = []) {
  const token = await getIdTokenSafe();
  const reserved = [];

  for (const item of items) {
    const safeId = sanitizeRtdbKey(item.productId || item.id);
    const reqQty = Math.max(1, Number(item.quantity || item.qty || 1));

    if (rtdb) {
      let txStatus = { ok: false, available: 0, title: item.title || "Product" };
      const prodRef = dbRef(rtdb, `products/${safeId}`);
      const txResult = await withTimeout(
        runTransaction(prodRef, (current) => {
          if (!current || typeof current !== "object") {
            txStatus = { ok: false, available: 0, notFound: true, title: item.title || "Product" };
            return; // abort
          }
          const currentStock = current.stock != null ? Math.max(0, Number(current.stock)) : 1;
          if (currentStock < reqQty) {
            txStatus = { ok: false, available: currentStock, title: current.title || item.title || "Product" };
            return; // abort
          }
          txStatus = { ok: true, available: currentStock - reqQty, title: current.title || item.title || "Product" };
          return {
            ...current,
            stock: currentStock - reqQty,
            updatedAtMs: Date.now()
          };
        }),
        6000
      );

      if (!txResult.committed || !txStatus.ok) {
        // Roll back previously reserved items in this checkout
        for (const prev of reserved) {
          try {
            await runTransaction(dbRef(rtdb, `products/${prev.safeId}`), (curr) => {
              if (!curr || typeof curr !== "object") return curr;
              const s = curr.stock != null ? Number(curr.stock) : 0;
              return { ...curr, stock: s + prev.qty, updatedAtMs: Date.now() };
            });
          } catch (_) {}
        }
        return {
          ok: false,
          failedProductId: safeId,
          failedTitle: txStatus.title,
          available: txStatus.available
        };
      }
      reserved.push({ safeId, qty: reqQty, newStock: txStatus.available });
    } else if (RTDB_URL) {
      // REST fallback
      const current = await rtdbRequest(`products/${safeId}`, "GET", null, token);
      const currentStock = current && current.stock != null ? Math.max(0, Number(current.stock)) : 1;
      if (!current || currentStock < reqQty) {
        for (const prev of reserved) {
          try {
            const pCur = await rtdbRequest(`products/${prev.safeId}`, "GET", null, token);
            if (pCur) {
              await rtdbRequest(`products/${prev.safeId}/stock`, "PUT", Number(pCur.stock || 0) + prev.qty, token);
            }
          } catch (_) {}
        }
        return {
          ok: false,
          failedProductId: safeId,
          failedTitle: current?.title || item.title || "Product",
          available: currentStock
        };
      }
      await rtdbRequest(`products/${safeId}/stock`, "PUT", currentStock - reqQty, token);
      reserved.push({ safeId, qty: reqQty, newStock: currentStock - reqQty });
    }
  }

  return { ok: true, reserved };
}

export async function createOrder(uid, order) {
  const deliveryPin = order.deliveryPin || String(Math.floor(100000 + Math.random() * 900000));
  const escrowStatus = order.escrowStatus || "escrow_held";
  const payoutStatus = order.payoutStatus || "held_in_escrow";
  const deliveryStatus = order.deliveryStatus || "processing";
  const delivery_lat = order.delivery_lat != null ? Number(order.delivery_lat) : (order.deliveryLat != null ? Number(order.deliveryLat) : null);
  const delivery_lng = order.delivery_lng != null ? Number(order.delivery_lng) : (order.deliveryLng != null ? Number(order.deliveryLng) : null);
  const deliveryZone = order.deliveryZone || "lusaka_local";
  const shippingFee = order.shippingFee != null ? Number(order.shippingFee) : (order.deliveryFee != null ? Number(order.deliveryFee) : 45);
  const city = order.city || order.deliveryCity || "Lusaka";
  const landmarkAddress = order.landmarkAddress || order.deliveryLandmark || order.deliveryAddress || "";
  const customerPhone = order.customerPhone || order.deliveryPhone || order.phoneNumber || order.customer?.phone || "";
  const totalAmount = order.totalAmount != null ? Number(order.totalAmount) : Number(order.totalZMW || order.amount || 0);
  const nowMs = Date.now();
  const safeOrderId = sanitizeRtdbKey(order.trackingId || `order_${nowMs}`);

  const sellerEmails = Array.from(new Set((order.items || []).map(it => String(it.ownerEmail || "").trim().toLowerCase()).filter(Boolean)));
  const sellerIds = Array.from(new Set((order.items || []).map(it => String(it.ownerId || "").trim()).filter(Boolean)));
  const sellerShopIds = Array.from(new Set((order.items || []).map(it => String(it.shopId || "").trim()).filter(Boolean)));

  const rtdbOrderRecord = {
    ...order,
    id: safeOrderId,
    trackingId: order.trackingId || safeOrderId,
    buyerUid: uid || "",
    buyerEmail: order.customer?.email || "",
    sellerEmails,
    sellerIds,
    sellerShopIds,
    deliveryPin,
    deliveryZone,
    shippingFee,
    city,
    landmarkAddress,
    customerPhone,
    totalAmount,
    totalZMW: totalAmount,
    delivery_lat: delivery_lat,
    delivery_lng: delivery_lng,
    escrowStatus,
    payoutStatus,
    deliveryStatus,
    createdAtMs: nowMs,
    createdAt: order.createdAt || new Date(nowMs).toISOString(),
    updatedAt: new Date(nowMs).toISOString()
  };

  // 1. Save to Firebase Realtime Database so sellers & buyers receive live updates immediately
  const token = await getIdTokenSafe();
  const rtdbTask = (async () => {
    if (!RTDB_URL) return null;
    await rtdbRequest(`orders/${safeOrderId}`, "PUT", rtdbOrderRecord, token);
    return { id: safeOrderId, backend: "rtdb", ...rtdbOrderRecord };
  })();

  // 2. Also save to Firestore if configured
  const fsTask = (async () => {
    const firestore = await resolveActiveDb();
    if (!firestore) return null;
    const fsRecord = {
      ...rtdbOrderRecord,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    const docRef = await withTimeout(
      addDoc(collection(firestore, "orders", uid, "history"), fsRecord),
      2500
    );
    if (order.trackingId) {
      try {
        await withTimeout(
          setDoc(doc(firestore, "escrow_registry", order.trackingId), {
            ...fsRecord,
            buyerUid: uid,
            orderDocId: docRef?.id || order.trackingId
          }),
          2000
        );
      } catch (_) {}
    }
    return { id: docRef?.id || order.trackingId, ...rtdbOrderRecord };
  })();

  const [rtdbRes, fsRes] = await Promise.allSettled([rtdbTask, fsTask]);
  if (rtdbRes.status === "fulfilled" && rtdbRes.value) {
    return rtdbRes.value;
  }
  if (fsRes.status === "fulfilled" && fsRes.value) {
    return fsRes.value;
  }
  const errMsg = rtdbRes.reason?.message || fsRes.reason?.message || "Saved locally (offline)";
  console.warn("[AfriBay createOrder notice]:", errMsg);
  return rtdbOrderRecord;
}

export async function loadAllOrders() {
  if (!RTDB_URL) return [];
  const token = await getIdTokenSafe();
  const data = await rtdbRequest("orders", "GET", null, token);
  const list = [];
  if (data && typeof data === "object") {
    Object.entries(data).forEach(([key, val]) => {
      if (val && typeof val === "object" && (val.trackingId || val.items)) {
        list.push({ ...val, id: val.id || key, trackingId: val.trackingId || key });
      }
    });
  }
  return list.sort((a, b) => Number(b.createdAtMs || 0) - Number(a.createdAtMs || 0));
}

export async function updateOrderInRtdb(trackingId, patch = {}) {
  if (!RTDB_URL || !trackingId) return null;
  const safeId = sanitizeRtdbKey(trackingId);
  const token = await getIdTokenSafe();
  return rtdbRequest(`orders/${safeId}`, "PATCH", {
    ...patch,
    updatedAt: new Date().toISOString()
  }, token);
}

export async function updateShopSubscriptionInRtdb(shopId, patch = {}) {
  if (!RTDB_URL || !shopId) return null;
  const safeId = sanitizeRtdbKey(shopId);
  const token = await getIdTokenSafe();
  return rtdbRequest(`shops/${safeId}`, "PATCH", {
    ...patch,
    updatedAtMs: Date.now()
  }, token);
}

export async function loadAllRatings() {
  if (!RTDB_URL) return {};
  const token = await getIdTokenSafe();
  const data = await rtdbRequest("ratings", "GET", null, token);
  return (data && typeof data === "object") ? data : {};
}

export async function submitProductRating(productId, uid, { rating, comment = "", reviewerName = "", reviewerEmail = "", product = null, shopId = "" } = {}) {
  if (!productId || !uid) throw new Error("Sign in to rate this product.");
  const score = Number(rating);
  if (isNaN(score) || score < 1 || score > 5) throw new Error("Rating must be between 1 and 5 stars.");

  const emailLower = String(reviewerEmail || "").trim().toLowerCase();
  if (product) {
    const prodOwnerUid = String(product.ownerId || "").trim();
    const prodOwnerEmail = String(product.ownerEmail || "").trim().toLowerCase();
    const prodShopId = String(product.shopId || "").trim();
    if (
      (prodOwnerUid && prodOwnerUid === String(uid)) ||
      (emailLower && prodOwnerEmail && prodOwnerEmail === emailLower) ||
      (shopId && prodShopId && prodShopId === String(shopId))
    ) {
      throw new Error("Shop owners cannot rate their own products.");
    }
  }

  const safeProdId = sanitizeRtdbKey(productId);
  const safeUid = sanitizeRtdbKey(uid);
  const token = await getIdTokenSafe();
  const record = {
    productId: safeProdId,
    uid: String(uid),
    reviewerEmail: emailLower,
    reviewerName: String(reviewerName || "AfriBay Shopper").trim() || "AfriBay Shopper",
    rating: score,
    comment: String(comment || "").trim().slice(0, 300),
    createdAtMs: Date.now()
  };

  if (RTDB_URL) {
    await rtdbRequest(`ratings/${safeProdId}/${safeUid}`, "PUT", record, token);
  }
  return record;
}

export async function loadAllChatThreads() {
  if (!RTDB_URL) return {};
  const token = await getIdTokenSafe();
  const data = await rtdbRequest("chatThreads", "GET", null, token);
  return (data && typeof data === "object") ? data : {};
}

export async function sendInAppChatMessage(threadId, {
  senderUid = "",
  senderEmail = "",
  senderName = "",
  recipientUid = "",
  recipientEmail = "",
  recipientName = "",
  shopId = "",
  shopName = "",
  productId = "",
  productTitle = "",
  orderId = "",
  text = ""
} = {}) {
  const cleanText = String(text || "").trim();
  if (!cleanText) throw new Error("Message cannot be empty.");
  if (!threadId || !senderUid) throw new Error("Sign in to send an in-app message.");

  const safeThreadId = sanitizeRtdbKey(threadId);
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const msgId = `msg_${nowMs}_${Math.random().toString(36).slice(2, 7)}`;
  const token = await getIdTokenSafe();

  const existing = RTDB_URL ? await rtdbRequest(`chatThreads/${safeThreadId}`, "GET", null, token).catch(() => null) : null;
  const msgRecord = {
    id: msgId,
    senderUid: String(senderUid),
    senderEmail: String(senderEmail || "").trim().toLowerCase(),
    senderName: String(senderName || "AfriBay User").trim(),
    text: cleanText.slice(0, 1000),
    createdAtMs: nowMs,
    createdAt: nowIso
  };

  const prevMessages = (existing && existing.messages && typeof existing.messages === "object") ? existing.messages : {};
  const nextThread = {
    threadId: safeThreadId,
    buyerUid: existing?.buyerUid || String(senderUid),
    buyerEmail: existing?.buyerEmail || String(senderEmail || "").trim().toLowerCase(),
    buyerName: existing?.buyerName || String(senderName || "Shopper").trim(),
    sellerUid: existing?.sellerUid || String(recipientUid || ""),
    sellerEmail: existing?.sellerEmail || String(recipientEmail || "").trim().toLowerCase(),
    sellerName: existing?.sellerName || String(recipientName || shopName || "Seller").trim(),
    shopId: existing?.shopId || String(shopId || ""),
    shopName: existing?.shopName || String(shopName || ""),
    productId: String(productId || existing?.productId || ""),
    productTitle: String(productTitle || existing?.productTitle || ""),
    orderId: String(orderId || existing?.orderId || ""),
    lastMessage: cleanText.slice(0, 180),
    lastSenderUid: String(senderUid),
    lastSenderEmail: String(senderEmail || "").trim().toLowerCase(),
    lastSenderName: String(senderName || "AfriBay User").trim(),
    updatedAtMs: nowMs,
    updatedAt: nowIso,
    messages: {
      ...prevMessages,
      [msgId]: msgRecord
    }
  };

  if (RTDB_URL) {
    await rtdbRequest(`chatThreads/${safeThreadId}`, "PUT", nextThread, token);
  }
  return { thread: nextThread, message: msgRecord };
}

export function subscribeToMarketplaceRealtime({ onProducts, onShops, onOrders, onRatings, onChatThreads } = {}) {
  if (!rtdb) return () => {};
  const unsubs = [];
  const demoShops = ["Lusaka Motors", "Mimi's Closet", "SmartHub Zambia", "Second Lap", "Home Tech ZA", "Naya Collective"];

  if (typeof onProducts === "function") {
    const unsubProd = onValue(dbRef(rtdb, "products"), (snap) => {
      const val = snap.val();
      const list = [];
      if (val && typeof val === "object") {
        Object.entries(val).forEach(([key, item]) => {
          if (item && typeof item === "object" && item.title && item.ownerId !== "demo" && item.ownerEmail !== "demo@afribay.com" && !demoShops.includes(item.shopName)) {
            list.push({ ...item, id: item.id || key });
          }
        });
      }
      list.sort((a, b) => Number(b.createdAtMs || b.createdAt || 0) - Number(a.createdAtMs || a.createdAt || 0));
      onProducts(list);
    }, (err) => {
      console.warn("[RTDB products stream notice]:", err?.message || err);
    });
    unsubs.push(unsubProd);
  }

  if (typeof onShops === "function") {
    const unsubShop = onValue(dbRef(rtdb, "shops"), (snap) => {
      const val = snap.val();
      const list = [];
      if (val && typeof val === "object") {
        Object.entries(val).forEach(([key, item]) => {
          if (item && typeof item === "object" && item.shopName && !demoShops.includes(item.shopName)) {
            list.push({ ...item, id: item.id || key });
          }
        });
      }
      onShops(list);
    }, (err) => {
      console.warn("[RTDB shops stream notice]:", err?.message || err);
    });
    unsubs.push(unsubShop);
  }

  if (typeof onOrders === "function") {
    const unsubOrd = onValue(dbRef(rtdb, "orders"), (snap) => {
      const val = snap.val();
      const list = [];
      if (val && typeof val === "object") {
        Object.entries(val).forEach(([key, item]) => {
          if (item && typeof item === "object" && (item.trackingId || item.items)) {
            list.push({ ...item, id: item.id || key, trackingId: item.trackingId || key });
          }
        });
      }
      list.sort((a, b) => Number(b.createdAtMs || 0) - Number(a.createdAtMs || 0));
      onOrders(list);
    }, (err) => {
      console.warn("[RTDB orders stream notice]:", err?.message || err);
    });
    unsubs.push(unsubOrd);
  }

  if (typeof onRatings === "function") {
    const unsubRat = onValue(dbRef(rtdb, "ratings"), (snap) => {
      const val = snap.val();
      onRatings((val && typeof val === "object") ? val : {});
    }, (err) => {
      console.warn("[RTDB ratings stream notice]:", err?.message || err);
    });
    unsubs.push(unsubRat);
  }

  if (typeof onChatThreads === "function") {
    const unsubChat = onValue(dbRef(rtdb, "chatThreads"), (snap) => {
      const val = snap.val();
      onChatThreads((val && typeof val === "object") ? val : {});
    }, (err) => {
      console.warn("[RTDB chatThreads stream notice]:", err?.message || err);
    });
    unsubs.push(unsubChat);
  }

  return () => {
    unsubs.forEach(fn => { try { fn(); } catch (_) {} });
  };
}

export async function assignOrderTransit(uid, orderDocId, riderInfo = {}) {
  const firestore = await resolveActiveDb();
  const orderRef = doc(firestore, "orders", uid, "history", orderDocId);
  await updateDoc(orderRef, {
    escrowStatus: "in_transit",
    deliveryStatus: "in_transit",
    riderAssigned: riderInfo.riderName || "AfriBay Courier",
    riderPhone: riderInfo.riderPhone || "+260 97 000000",
    dispatchedAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
}

export async function verifyDeliveryAndReleaseEscrow(uid, orderDocId, inputPin, verifiedBy = "rider") {
  const firestore = await resolveActiveDb();
  const orderRef = doc(firestore, "orders", uid, "history", orderDocId);
  const snap = await getDoc(orderRef);
  if (!snap.exists()) {
    throw new Error("Order not found");
  }
  const data = snap.data();
  if (String(data.deliveryPin || "").trim() !== String(inputPin || "").trim()) {
    throw new Error("Invalid delivery confirmation PIN. Escrow remains held.");
  }
  await updateDoc(orderRef, {
    escrowStatus: "completed",
    deliveryStatus: "delivered",
    payoutStatus: "released",
    verifiedBy,
    releasedAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  return { success: true, released: true };
}

export async function loadOrders(uid) {
  const firestore = await resolveActiveDb();
  const snap = await getDocs(
    query(collection(firestore, "orders", uid, "history"), orderBy("createdAt", "desc"), limit(50))
  );
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
}

export async function seedMarketplace() {
  return;
}

export async function wipeDummyDataFromFirestore() {
  try {
    const firestore = await resolveActiveDb();
    if (!firestore) return;
    const dummyOwners = ["demo", "demo@afribay.com"];
    const dummyShops = ["Lusaka Motors", "Mimi's Closet", "SmartHub Zambia", "Second Lap", "Home Tech ZA", "Naya Collective"];

    const prodSnap = await withTimeout(getDocs(collection(firestore, "products")), 3000);
    const deleteBatch = writeBatch(firestore);
    let count = 0;
    prodSnap.docs.forEach(docSnap => {
      const data = docSnap.data();
      if (dummyOwners.includes(data.ownerId) || dummyOwners.includes(data.ownerEmail) || dummyShops.includes(data.shopName)) {
        deleteBatch.delete(docSnap.ref);
        count++;
      }
    });

    if (count > 0) {
      await deleteBatch.commit();
      console.log(`[AfriBay] Successfully purged ${count} legacy demo documents from Cloud Firestore.`);
    }
  } catch (err) {
    console.warn("[AfriBay] Firestore cleanup notice:", err.message);
  }
}

// ── Storage ───────────────────────────────────────────────────
export async function uploadUserMedia(uid, file, folder) {
  const stor = requireStorage();
  const filename = `${folder}/${uid}/${Date.now()}-${file.name}`;
  const storageRef = ref(stor, filename);
  const doUpload = async () => {
    const snapshot = await uploadBytes(storageRef, file);
    return getDownloadURL(snapshot.ref);
  };
  return withTimeout(doUpload(), 6000);
}
