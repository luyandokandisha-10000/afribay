import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

let testsPassed = 0;
let testsFailed = 0;

function assert(condition, message) {
  if (condition) {
    console.log(`  ✓ PASS: ${message}`);
    testsPassed++;
  } else {
    console.error(`  ✗ FAIL: ${message}`);
    testsFailed++;
  }
}

async function request(url, options = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const req = http.request({
      hostname: parsed.hostname,
      port: parsed.port,
      path: parsed.pathname + parsed.search,
      method: options.method || 'GET',
      headers: options.headers || {},
    }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        let json = null;
        try {
          json = JSON.parse(data);
        } catch (_) {}
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          body: data,
          json,
        });
      });
    });
    req.on('error', reject);
    if (options.body) {
      req.write(typeof options.body === 'string' ? options.body : JSON.stringify(options.body));
    }
    req.end();
  });
}

async function runTestSuite() {
  console.log('====================================================');
  console.log('   AFRIBAY PLATFORM & ESCROW AUTOMATED TEST SUITE   ');
  console.log('====================================================\n');

  // ----------------------------------------------------
  // TEST SECTION 1: HTML & DOM Integrity Checks
  // ----------------------------------------------------
  console.log('[SECTION 1] HTML DOM Integrity & Dual File Parity');
  
  const indexHtml = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  const prototypeHtml = fs.readFileSync(path.join(__dirname, 'afrothrift-prototype (2).html'), 'utf8');

  assert(indexHtml === prototypeHtml, 'index.html and afrothrift-prototype (2).html are identical');

  // Verify inline script syntax in index.html using vm.Script
  const vm = await import('vm');
  const scriptParts = indexHtml.split(/<\/script>/i);
  const mainScript = scriptParts[scriptParts.length - 2].split(/<script[^>]*>/i).pop();
  let jsValid = false;
  try {
    new vm.Script(mainScript);
    jsValid = true;
  } catch (syntaxErr) {
    console.error('Inline script SyntaxError:', syntaxErr);
  }
  assert(jsValid, 'index.html main inline <script> parses cleanly with zero SyntaxError');

  const requiredElementIds = [
    'shopName', 'shopMtnPhone', 'shopAirtelPhone', 'shopPayoutPreference', 'shopPhone', 'shopAddressInput', 'shopLat', 'shopLng', 'shopGpsLabel', 'shopSubmitBtn', 'shopError',
    'deliveryTabGps', 'deliveryTabAddress', 'deliveryGpsSection', 'deliveryAddressSection',
    'deliveryAddress', 'deliveryLat', 'deliveryLng', 'deliveryGpsLabel', 'checkoutTotal', 'checkoutError',
    'deliveryZoneSelect', 'deliveryCity', 'deliveryLandmark', 'deliveryPhone',
    'checkoutSubtotal', 'checkoutShippingFee', 'checkoutGrandTotal',
    'receiptTracking', 'receiptAmount', 'receiptPin', 'receiptPinSavedCheck', 'receiptCopyPinBtn', 'receiptDoneBtn', 'receiptGpsInfo', 'receiptMapsLink', 'receiptEscrowBadge', 'receiptMessageSellerBtn',
    'cartList', 'subtotal', 'delivery', 'total',
    'guideTabAll', 'guideTabBuyer', 'guideTabSeller', 'guideBuyerSection', 'guideSellerSection',
    'sellerProducts', 'sellerViews', 'sellerProductCount', 'sellerAdCount',
    'sellerAvailablePayout', 'sellerEscrowHeld', 'sellerOrdersCount', 'sellerFulfillmentList',
    'listingStock', 'detailStockBadge', 'sellerNewOrderAlert', 'liveSyncIndicator',
    'topStoreAdminBtn', 'resetStoreDataBtn',
    'cartTransactionFee', 'checkoutTransactionFee',
    'vendorSubCard', 'vendorSubTitle', 'vendorSubDetails',
    'subscriptionModal', 'subTierSelect', 'subPaymentLine', 'subTxRef', 'subSubmitBtn',
    'detailRatingSummary', 'productRatingSection',
    'topMessagesBtn', 'topMsgBadge', 'notifPermissionBanner', 'messagesModal',
    'chatThreadsList', 'chatMessagesStream', 'chatMessageInput', 'messageSellerBtn',
    'shopViewMessageBtn', 'settingsNotifBtn',
    'cardHolderName', 'cardNumber', 'cardExpiry', 'cardCvv'
  ];

  for (const id of requiredElementIds) {
    const hasElement = indexHtml.includes(`id="${id}"`);
    assert(hasElement, `DOM element id="${id}" exists in HTML`);
  }

  // Verify live multi-vendor sync & removal of obsolete manual sync/single-storefront cards
  assert(!indexHtml.includes('id="catalogSyncCard"'), 'Obsolete manual Cross-Device Sync card removed from Your Shop');
  assert(!indexHtml.includes('id="publisherDeviceLockBanner"'), 'Obsolete single-storefront lock banner removed');
  assert(!indexHtml.includes('window.isStoreOwner'), 'Obsolete isStoreOwner removed');
  assert(indexHtml.includes('window.dismissSellerOrderAlert'), 'dismissSellerOrderAlert exported to window');
  assert(indexHtml.includes('window.openSellerIncomingOrders'), 'openSellerIncomingOrders exported to window');
  assert(indexHtml.includes('window.BILA_CONFIG'), 'BILA_CONFIG exported to window');
  assert(indexHtml.includes('window.afriBayBila'), 'afriBayBila exported to window');
  assert(indexHtml.includes('window.switchGuideTab'), 'switchGuideTab exported to window');
  assert(indexHtml.includes('id="subscriptionModal"'), 'Subscription modal present in HTML (1-week trial, K20/wk, K100/mo)');
  assert(indexHtml.includes('window.openSubscriptionModal'), 'openSubscriptionModal exported to window');
  assert(!indexHtml.includes('id="tabRiderOrders"'), 'Obsolete courier rider portal tab removed from HTML');
  assert(!indexHtml.includes('markOrderInTransit'), 'Obsolete courier transit API call removed from frontend');
  assert(!indexHtml.includes('yango.com'), 'Yango delivery references removed from marketplace HTML');
  assert(!indexHtml.includes('flutterwave') && !indexHtml.includes('pawapay'), 'Unused Flutterwave & PawaPay integrations removed from index.html');
  assert(!indexHtml.includes('sandbox.usebila.com'), 'Zero sandbox links present in index.html');
  const bilaClientCode = fs.readFileSync(path.join(__dirname, 'src', 'bila.js'), 'utf8');
  assert(!bilaClientCode.includes('sandbox.usebila.com') && !bilaClientCode.includes('pk_test_'), 'src/bila.js targets Bila live production only (zero sandbox)');
  const pkgJson = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
  assert(!pkgJson.dependencies?.['flutterwave-react-v3'], 'Unused flutterwave-react-v3 removed from package.json');
  assert(indexHtml.includes('window.copyBuyerDeliveryAddress') && indexHtml.includes('window.markOrderDelivered'), 'Neutral delivery address & verification helpers exported to window');
  assert(indexHtml.includes('ONLY AFTER') && indexHtml.includes('NEVER give the PIN before delivery'), 'Explicit warning instructs buyer to share PIN only AFTER receiving product');
  assert(indexHtml.includes('window.calculateTransactionFee'), 'Tiered K5/K20 transaction fee helper exported to window');
  assert(indexHtml.includes('window.requestAppNotificationPermission') && indexHtml.includes('Notification.requestPermission'), 'Browser notification permission & push alerts wired');
  assert(indexHtml.includes('window.openMessagesModal') && indexHtml.includes('window.submitInAppChatMessage'), 'In-app buyer/seller chat helpers exported to window');
  assert(indexHtml.includes('window.submitDelivererPin') && indexHtml.includes('window.closeReceiptAfterPinSave') && indexHtml.includes('delivererPinInput_'), 'Mandatory PIN save and deliverer PIN payout release wired');
  assert(!indexHtml.includes('cash_collection'), 'Physical cash payout preference removed (100% cashless escrow)');
  assert(!indexHtml.includes('wa.me/'), 'External WhatsApp redirect links removed in favor of in-app chat');
  assert(indexHtml.includes('window.selectRatingStar') && indexHtml.includes('window.submitProductReview'), 'Product rating helpers exported to window');
  assert(indexHtml.includes('<meta name="description"') && indexHtml.includes('property="og:title"') && indexHtml.includes('application/ld+json'), 'SEO meta tags, Open Graph, and JSON-LD structured data present');
  assert(fs.existsSync(path.join(__dirname, 'robots.txt')) && fs.existsSync(path.join(__dirname, 'sitemap.xml')), 'robots.txt and sitemap.xml exist for SEO');
  assert(!indexHtml.includes('id="contactModal"'), 'Message Store Owner contact modal removed from HTML');
  assert(!indexHtml.includes('<div class="hero">'), 'Front page hero app description removed so products show immediately');
  assert(indexHtml.includes('More Details →'), 'Product cards include More Details button');
  assert(indexHtml.includes('subscribeToMarketplaceRealtime'), 'Real-time Firebase RTDB subscription wired in index.html');
  assert(indexHtml.includes('reserveAndDecrementStock'), 'Atomic stock reservation & decrement wired in index.html');
  assert(!indexHtml.includes('data-payment="pod"') && !indexHtml.includes('id="podFields"'), 'Pay on Delivery payment option removed from checkout');

  // Check Firebase Realtime Database & named "default" Firestore DB configuration
  const firebaseConfigCode = fs.readFileSync(path.join(__dirname, 'src', 'firebase.js'), 'utf8');
  assert(firebaseConfigCode.includes('https://afribay-default-rtdb.europe-west1.firebasedatabase.app'), 'Firebase Realtime Database URL configured in src/firebase.js');
  assert(firebaseConfigCode.includes('getFirestore(app, "default")'), 'Named Firestore database "default" fallback configured in src/firebase.js');

  // Check official subscription payment lines
  assert(indexHtml.includes('0760312951'), 'Official MTN subscription line 0760312951 exists in HTML');
  assert(indexHtml.includes('0778085670'), 'Official Airtel subscription line 0778085670 exists in HTML');

  // Verify personal social links removed from storefront
  const removedSocialLinks = [
    'facebook.com/groups/4159169450883484',
    'facebook.com/profile.php?id=61575486501290',
    'linkedin.com/in/nexgen-founder-18518240a',
    'reddit.com/user/next-gen-founder',
    'instagram.com/real_nextgen_founder'
  ];
  for (const link of removedSocialLinks) {
    assert(!indexHtml.includes(link), `Social link removed from storefront: ${link}`);
  }

  // Check database reset: zero hardcoded mock products
  assert(indexHtml.includes('const products = [];'), 'products array initialized empty with zero dummy data');
  assert(!indexHtml.includes("shopName: \"Mimi's Closet\""), 'No dummy Mimi\'s Closet listings in client code');

  // ----------------------------------------------------
  // TEST SECTION 2: Firestore & Firebase Exports
  // ----------------------------------------------------
  console.log('\n[SECTION 2] Firestore API & Schemas');
  const firestoreCode = fs.readFileSync(path.join(__dirname, 'src', 'firestore.js'), 'utf8');
  assert(firestoreCode.includes('export async function createShop'), 'src/firestore.js exports createShop');
  assert(firestoreCode.includes('shop_lat:') && firestoreCode.includes('shop_lng:'), 'createShop schema persists shop_lat & shop_lng');
  assert(firestoreCode.includes('export async function createOrder'), 'src/firestore.js exports createOrder');
  assert(firestoreCode.includes('delivery_lat:') && firestoreCode.includes('delivery_lng:'), 'createOrder schema persists delivery_lat & delivery_lng');
  assert(firestoreCode.includes('export async function createVideoAd'), 'src/firestore.js exports createVideoAd');
  assert(firestoreCode.includes('export async function loadAllShops'), 'src/firestore.js exports loadAllShops');
  assert(firestoreCode.includes('export async function submitProductRating'), 'src/firestore.js exports submitProductRating');
  assert(firestoreCode.includes('export async function sendInAppChatMessage') && firestoreCode.includes('export async function loadAllChatThreads'), 'src/firestore.js exports in-app chat messaging functions');
  assert(firestoreCode.includes('Shop owners cannot rate their own products.'), 'src/firestore.js blocks shop owners from rating their own products');
  assert(fs.existsSync(path.join(__dirname, 'src', 'bila.js')), 'src/bila.js Bila payment module exists');
  const bilaCode = fs.readFileSync(path.join(__dirname, 'src', 'bila.js'), 'utf8');
  assert(bilaCode.includes('export const BILA_CONFIG'), 'src/bila.js exports BILA_CONFIG');
  assert(bilaCode.includes('export async function initiateBilaMobileMoneyPayment'), 'src/bila.js exports initiateBilaMobileMoneyPayment');

  // ----------------------------------------------------
  // TEST SECTION 3: Flutter Module Structure & Classes
  // ----------------------------------------------------
  console.log('\n[SECTION 3] Flutter Location Module & Integration');
  const flutterFiles = [
    'flutter/pubspec.yaml',
    'flutter/README.md',
    'flutter/lib/models/location_result.dart',
    'flutter/lib/services/location_service.dart',
    'flutter/lib/widgets/location_picker_screen.dart',
    'flutter/lib/screens/checkout_screen.dart',
    'flutter/lib/screens/shop_setup_screen.dart',
    'flutter/android/app/src/main/AndroidManifest.xml',
    'flutter/ios/Runner/Info.plist',
  ];

  for (const f of flutterFiles) {
    const exists = fs.existsSync(path.join(__dirname, f));
    assert(exists, `Flutter file exists: ${f}`);
  }

  const pubspec = fs.readFileSync(path.join(__dirname, 'flutter/pubspec.yaml'), 'utf8');
  assert(pubspec.includes('google_maps_flutter:'), 'pubspec.yaml includes google_maps_flutter');
  assert(pubspec.includes('geolocator:'), 'pubspec.yaml includes geolocator');

  const locPicker = fs.readFileSync(path.join(__dirname, 'flutter/lib/widgets/location_picker_screen.dart'), 'utf8');
  assert(locPicker.includes('onCameraMove:'), 'LocationPickerScreen handles onCameraMove for dynamic center pin');
  assert(locPicker.includes('FloatingActionButton.extended'), 'LocationPickerScreen has "Use Current Location" FAB');
  assert(locPicker.includes('widget.confirmButtonText'), 'LocationPickerScreen has confirm location button');

  // ----------------------------------------------------
  // TEST SECTION 4: Live Server, Vercel Deployment & Escrow / GPS Endpoints
  // ----------------------------------------------------
  console.log('\n[SECTION 4] Backend Node.js Server, Vercel Serverless & Escrow API');

  assert(fs.existsSync(path.join(__dirname, 'api', 'index.js')), 'Vercel serverless entrypoint api/index.js exists');
  const vercelCfg = JSON.parse(fs.readFileSync(path.join(__dirname, 'vercel.json'), 'utf8'));
  assert(!vercelCfg.builds, 'vercel.json omits restrictive legacy builds so static /src & /icons deploy automatically');
  const hasApiRewrite = Array.isArray(vercelCfg.rewrites) && vercelCfg.rewrites.some(r => r.source === '/api/(.*)' && r.destination === '/api/index?__path=$1');
  assert(hasApiRewrite, 'vercel.json routes /api/(.*) cleanly to /api/index?__path=$1');
  const serverCode = fs.readFileSync(path.join(__dirname, 'server', 'app.js'), 'utf8');
  assert(serverCode.includes('export async function requestHandler') && serverCode.includes('readRequestJson') && serverCode.includes('if (!process.env.VERCEL)'), 'server/app.js exports requestHandler with Vercel body parser helper');

  // Set test port
  process.env.PORT = '5010';
  process.env.NODE_ENV = 'test';

  // Import app server dynamically
  const { default: server } = await import('./server/app.js');

  await new Promise(r => setTimeout(r, 1000));
  const testBaseUrl = 'http://localhost:5010';

  try {
    // 4.1 Health Check (Bila Production Readiness)
    const healthRes = await request(`${testBaseUrl}/api/health`);
    assert(healthRes.statusCode === 200 && healthRes.json?.status === 'ok', 'GET /api/health responds with status: ok');
    assert(healthRes.json?.gateway === 'bila' && healthRes.json?.environment === 'production', 'GET /api/health reports Bila production gateway');
    assert(healthRes.json?.bilaBaseUrl === 'https://api.usebila.com/api/v1', 'Bila base URL points strictly to https://api.usebila.com/api/v1');
    const rewriteHealthRes = await request(`${testBaseUrl}/api/index?__path=health`);
    assert(rewriteHealthRes.statusCode === 200 && rewriteHealthRes.json?.status === 'ok', 'GET /api/index?__path=health Vercel rewrite resolves cleanly');

    // 4.2 Checkout Initiation with GPS Coordinates (PENDING_PAYMENT)
    const mockOrderPayload = {
      customer: {
        name: 'Chanda Bwalya',
        email: 'chanda@afribay.test',
        phone: '+260977123456',
      },
      items: [
        { title: 'Vintage Leather Jacket', quantity: 1, priceZMW: 450, shopName: "Kofi's Thrift" }
      ],
      amount: 485,
      escrowStatus: 'PENDING_PAYMENT',
      paymentMethod: 'mobile_money_mtn',
      deliveryAddress: 'Plot 104, Woodlands, Lusaka',
      delivery_lat: -15.387521,
      delivery_lng: 28.322814,
    };

    const checkoutRes = await request(`${testBaseUrl}/api/checkout/initiate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: mockOrderPayload,
    });

    assert(checkoutRes.statusCode === 200, 'POST /api/checkout/initiate returns 200 OK');
    assert(checkoutRes.json?.gateway === 'bila', 'Checkout standardized on Bila gateway');
    assert(checkoutRes.json?.trackingId?.startsWith('AFB-'), `Returns valid tracking ID: ${checkoutRes.json?.trackingId}`);
    assert(checkoutRes.json?.deliveryPin?.length === 6, `Generated 6-digit drop-off PIN: ${checkoutRes.json?.deliveryPin}`);
    assert(checkoutRes.json?.escrowStatus === 'PENDING_PAYMENT', 'Initial escrow status supports "PENDING_PAYMENT"');
    assert(checkoutRes.json?.delivery_lat === -15.387521, 'Preserves delivery_lat in response');
    assert(checkoutRes.json?.delivery_lng === 28.322814, 'Preserves delivery_lng in response');
    assert(checkoutRes.json?.courierMapsUrl?.includes('google.com/maps?q=-15.387521,28.322814'), 'Generates navigation link courierMapsUrl');

    // 4.2b: Checkout with GPS Pin alone (no written address required)
    const gpsOnlyOrder = {
      customer: { name: 'Mutale Mwila', email: 'mutale@afribay.test' },
      items: [{ title: 'African Print Shirt', quantity: 1, priceZMW: 380, shopName: 'Naya Collective' }],
      amount: 415,
      delivery_lat: -15.4200,
      delivery_lng: 28.3100,
    };
    const gpsOnlyRes = await request(`${testBaseUrl}/api/checkout/initiate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: gpsOnlyOrder,
    });
    assert(gpsOnlyRes.statusCode === 200, 'POST /api/checkout/initiate succeeds with GPS Pin alone (no written address)');
    assert(gpsOnlyRes.json?.courierMapsUrl?.includes('-15.42,28.31'), 'GPS-only checkout produces valid courierMapsUrl');

    // 4.2c: Checkout with Written Address alone (no GPS pin required)
    const addressOnlyOrder = {
      customer: { name: 'Kabwe Tembo', email: 'kabwe@afribay.test' },
      items: [{ title: 'iPhone Case', quantity: 1, priceZMW: 120, shopName: 'SmartHub' }],
      amount: 155,
      deliveryAddress: 'House 12, Rhodes Park, Lusaka',
    };
    const addressOnlyRes = await request(`${testBaseUrl}/api/checkout/initiate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: addressOnlyOrder,
    });
    assert(addressOnlyRes.statusCode === 200, 'POST /api/checkout/initiate succeeds with Written Address alone (no GPS pin)');

    const trackingId = checkoutRes.json.trackingId;
    const deliveryPin = checkoutRes.json.deliveryPin;

    // 4.3 Check Order Status (PENDING_PAYMENT)
    const statusRes = await request(`${testBaseUrl}/api/escrow/status/${trackingId}`);
    assert(statusRes.statusCode === 200 && statusRes.json?.order?.escrowStatus === 'PENDING_PAYMENT', 'GET /api/escrow/status/:trackingId returns PENDING_PAYMENT order');

    // 4.4 Bila Webhook confirms collection -> PAID_IN_ESCROW
    const bilaWebhookPaidRes = await request(`${testBaseUrl}/api/webhooks/bila`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: { reference: trackingId, status: 'completed', amount: 485 },
    });
    assert(bilaWebhookPaidRes.statusCode === 200 && bilaWebhookPaidRes.json?.escrowStatus === 'PAID_IN_ESCROW', 'POST /api/webhooks/bila transitions PENDING_PAYMENT -> PAID_IN_ESCROW');

    // 4.4b Mark Order Delivered -> DELIVERED
    const deliveredRes = await request(`${testBaseUrl}/api/escrow/mark-delivered`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: { trackingId },
    });
    assert(deliveredRes.statusCode === 200 && deliveredRes.json?.escrowStatus === 'DELIVERED', 'POST /api/escrow/mark-delivered transitions PAID_IN_ESCROW -> DELIVERED');

    // 4.5 Attempt Release with Incorrect PIN (Security check)
    const badPinRes = await request(`${testBaseUrl}/api/escrow/release`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: { trackingId, deliveryPin: '000000' },
    });
    assert(badPinRes.statusCode === 400, 'POST /api/escrow/release rejects incorrect PIN with 400 Bad Request');

    // 4.6 Drop-off & Payout Release with Correct PIN -> RELEASED_TO_SELLER
    const goodPinRes = await request(`${testBaseUrl}/api/escrow/release`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: { trackingId, deliveryPin },
    });
    assert(goodPinRes.statusCode === 200 && goodPinRes.json?.escrowStatus === 'RELEASED_TO_SELLER', 'POST /api/escrow/release with correct PIN transitions to "RELEASED_TO_SELLER"');
    assert(goodPinRes.json?.payoutStatus === 'RELEASED_TO_SELLER', 'Vendor payout status is updated to "RELEASED_TO_SELLER"');
    assert(Boolean(goodPinRes.json?.payoutMode), 'Payout release records payoutMode (bila_transfer or manual_console)');

    // 4.7 Order Notification Email Endpoint & luyandokandisha@gmail.com Formatting
    const notifyRes = await request(`${testBaseUrl}/api/orders/notify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: {
        trackingId: 'AFB-TEST-NOTIFY-01',
        totalZMW: 320,
        deliveryAddress: 'Kalingalinga, Lusaka',
        delivery_lat: -15.4123,
        delivery_lng: 28.3456,
        items: [{ title: 'Nike Air Max', quantity: 1, priceZMW: 320, shopName: 'Lusaka Kicks' }],
      },
    });

    assert(notifyRes.statusCode === 200, 'POST /api/orders/notify responds 200 OK');
    assert(notifyRes.json?.recipient === 'luyandokandisha@gmail.com', 'Recipient is configured to luyandokandisha@gmail.com');
    assert(notifyRes.json?.courierMapsUrl?.includes('-15.4123,28.3456'), 'Notification payload includes Google Maps courier link');

    // 4.7b: Order Notification with Delivery Zone & Courier Fields
    const zoneNotifyRes = await request(`${testBaseUrl}/api/orders/notify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: {
        trackingId: 'AFB-TEST-ZONE-01',
        deliveryZone: 'lusaka_local',
        subtotal: 200,
        city: 'Lusaka',
        landmarkAddress: 'Woodlands, near Crossroads Mall',
        customerPhone: '0971234567',
        items: [{ title: 'Kitenge Shirt', quantity: 1, priceZMW: 200, shopName: 'AfriBay Store' }]
      }
    });
    assert(zoneNotifyRes.statusCode === 200, 'POST /api/orders/notify with delivery zone responds 200 OK');
    assert(zoneNotifyRes.json?.deliveryZone === 'lusaka_local', 'Order persists deliveryZone: "lusaka_local"');
    assert(zoneNotifyRes.json?.shippingFee === 45, 'Lusaka Local shipping fee correctly calculated as K45');
    assert(zoneNotifyRes.json?.transactionFee === 5, 'Platform transaction fee correctly applied as K5 for order <= K300');
    assert(zoneNotifyRes.json?.totalAmount === 250, 'Grand total correctly verified as K250 (200 + 45 + 5 fee)');
    assert(zoneNotifyRes.json?.city === 'Lusaka', 'Order persists courier City: "Lusaka"');
    assert(zoneNotifyRes.json?.landmarkAddress === 'Woodlands, near Crossroads Mall', 'Order persists courier Landmark');
    assert(zoneNotifyRes.json?.customerPhone === '0971234567', 'Order persists courier WhatsApp Phone');

    // 4.7c: Intercity Courier Zone Calculation (K80) + K5 transaction fee via Checkout (subtotal <= K300)
    const intercityCheckoutRes = await request(`${testBaseUrl}/api/checkout/initiate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: {
        deliveryZone: 'intercity',
        subtotal: 250,
        city: 'Ndola',
        landmarkAddress: 'Broadway, near Kansenshi',
        customerPhone: '0969998877',
        items: [{ title: 'Handmade Bag', quantity: 1, priceZMW: 250, shopName: 'AfriBay Store' }]
      }
    });
    assert(intercityCheckoutRes.statusCode === 200, 'POST /api/checkout/initiate for Intercity Courier responds 200 OK');
    assert(intercityCheckoutRes.json?.deliveryZone === 'intercity', 'Checkout persists deliveryZone: "intercity"');
    assert(intercityCheckoutRes.json?.shippingFee === 80, 'Intercity Courier shipping fee correctly calculated as K80');
    assert(intercityCheckoutRes.json?.transactionFee === 5, 'Checkout includes K5 transaction fee for subtotal <= K300');
    assert(intercityCheckoutRes.json?.amountZMW === 335, 'Grand total correctly verified as K335 (250 + 80 + 5 fee)');
    assert(intercityCheckoutRes.json?.city === 'Ndola', 'Checkout persists destination city: "Ndola"');

    // 4.7d: Free Delivery Automatically Applied for Orders >= K500 (+ K20 fee since > K300)
    const freeDeliveryRes = await request(`${testBaseUrl}/api/checkout/initiate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: {
        deliveryZone: 'lusaka_local',
        subtotal: 550,
        city: 'Lusaka',
        landmarkAddress: 'Plot 12, Rhodes Park',
        items: [{ title: 'Premium Suit', quantity: 1, priceZMW: 550, shopName: 'AfriBay Store' }]
      }
    });
    assert(freeDeliveryRes.statusCode === 200, 'POST /api/checkout/initiate for K500+ order responds 200 OK');
    assert(freeDeliveryRes.json?.shippingFee === 0, 'Free delivery automatically applied (shipping fee = K0)');
    assert(freeDeliveryRes.json?.transactionFee === 20, 'Checkout includes K20 transaction fee for subtotal > K300');
    assert(freeDeliveryRes.json?.amountZMW === 570, 'Grand total correctly verified as K570 (550 + 0 shipping + 20 fee)');

    // 4.7e: Self Pickup Option (K0 shipping + K5 transaction fee for subtotal <= K300)
    const pickupDeliveryRes = await request(`${testBaseUrl}/api/checkout/initiate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: {
        deliveryZone: 'pickup',
        subtotal: 150,
        items: [{ title: 'Sneakers', quantity: 1, priceZMW: 150, shopName: 'AfriBay Store' }]
      }
    });
    assert(pickupDeliveryRes.statusCode === 200, 'POST /api/checkout/initiate for pickup responds 200 OK');
    assert(pickupDeliveryRes.json?.shippingFee === 0, 'Self pickup shipping fee is K0');
    assert(pickupDeliveryRes.json?.amountZMW === 155, 'Grand total for pickup equals K155 (150 subtotal + 5 fee)');

    // 4.8 Escrow DISPUTED & REFUNDED Lifecycle Transitions
    const disputeRes = await request(`${testBaseUrl}/api/escrow/dispute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: { trackingId: 'AFB-DISPUTE-TEST', reason: 'Item did not arrive on time' },
    });
    assert(disputeRes.statusCode === 200 && disputeRes.json?.escrowStatus === 'DISPUTED', 'POST /api/escrow/dispute marks escrow order DISPUTED');

    const refundRes = await request(`${testBaseUrl}/api/escrow/refund`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: { trackingId: 'AFB-DISPUTE-TEST', reason: 'Buyer refunded' },
    });
    assert(refundRes.statusCode === 200 && refundRes.json?.escrowStatus === 'REFUNDED', 'POST /api/escrow/refund marks escrow order REFUNDED');

    // 4.9 Bila Safe Staging Fallback (Mobile Money & Card) & Zero Sandbox Validation (temp unset key in test memory so no live charge fires)
    const savedBilaSecret = process.env.BILA_SECRET_KEY;
    process.env.BILA_SECRET_KEY = '';
    const bilaFallbackRes = await request(`${testBaseUrl}/api/checkout/bila`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: { amount: 150, reference: 'AFB-BILA-STAGING-01', phone: '0971234567', operator: 'airtel', paymentMethod: 'mobile_money' },
    });
    assert(bilaFallbackRes.statusCode === 200 && bilaFallbackRes.json?.gateway === 'bila', 'POST /api/checkout/bila supports safe staging fallback when BILA_SECRET_KEY is unset in staging/test');
    assert(bilaFallbackRes.json?.escrowStatus === 'PAID_IN_ESCROW', 'Bila staging fallback locks order as PAID_IN_ESCROW');

    const badCardRes = await request(`${testBaseUrl}/api/checkout/bila`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: { amount: 150, reference: 'AFB-CARD-BAD-01', paymentMethod: 'card', cardNumber: '4242', expiryMonth: '12', expiryYear: '2028', cvv: '123' },
    });
    assert(badCardRes.statusCode === 400 && badCardRes.json?.code === 'INVALID_CARD_NUMBER', 'POST /api/checkout/bila rejects invalid card number with 400 INVALID_CARD_NUMBER');

    const cardFallbackRes = await request(`${testBaseUrl}/api/index?__path=checkout/bila`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: {
        amount: 250,
        reference: 'AFB-BILA-CARD-01',
        paymentMethod: 'card',
        cardHolderName: 'Luyando Kandisha',
        cardNumber: '4242424242421111',
        expiryMonth: '12',
        expiryYear: '2029',
        cvv: '321',
        email: 'shopper@afribay.test'
      },
    });
    if (savedBilaSecret) process.env.BILA_SECRET_KEY = savedBilaSecret;
    assert(cardFallbackRes.statusCode === 200 && cardFallbackRes.json?.gateway === 'bila', 'POST /api/checkout/bila (via Vercel __path rewrite) processes Bila Card checkout');
    assert(cardFallbackRes.json?.cardLast4 === '1111' && !cardFallbackRes.body.includes('4242424242421111') && !cardFallbackRes.body.includes('"cvv"'), 'Bila Card checkout returns masked cardLast4 only and never exposes full card number or CVV');
    assert(cardFallbackRes.json?.escrowStatus === 'PAID_IN_ESCROW', 'Bila Card checkout locks order as PAID_IN_ESCROW');

    // Verify unused legacy PawaPay & Flutterwave routes are gone
    const deadPawaRes = await request(`${testBaseUrl}/api/checkout`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: {} });
    assert(deadPawaRes.statusCode === 404, 'Legacy PawaPay route POST /api/checkout removed (404)');
    const deadFlwRes = await request(`${testBaseUrl}/api/auth/token`, { method: 'GET' });
    assert(deadFlwRes.statusCode === 404, 'Legacy Flutterwave route GET /api/auth/token removed (404)');
    assert(!serverCode.includes('sandbox') && !serverCode.includes('flutterwave') && !serverCode.includes('pawapay'), 'server/app.js has zero Flutterwave, PawaPay, or sandbox references');

    // 4.10 Vendor Shop Setup & Subscription System Tests
    // 4.10a: Create Shop requires MTN and Airtel mobile money lines
    const invalidShopRes = await request(`${testBaseUrl}/api/shops`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: { shopName: 'Test Shop Without Phones' },
    });
    assert(invalidShopRes.statusCode === 400, 'POST /api/shops rejects missing MTN/Airtel phone numbers with 400');

    // 4.10b: Successfully create shop with MTN, Airtel, and payout preference
    const validShopPayload = {
      userId: 'vendor-123',
      shopName: 'Zed Quality Thrift',
      mtnPhone: '0760312951',
      airtelPhone: '0778085670',
      payoutPreference: 'mobile_money',
      description: 'Authentic items in Lusaka'
    };
    const validShopRes = await request(`${testBaseUrl}/api/shops`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: validShopPayload,
    });
    assert(validShopRes.statusCode === 201, 'POST /api/shops creates shop with 201 Created');
    assert(validShopRes.json?.subscriptionStatus === 'trial', 'New shop starts with subscriptionStatus: "trial"');
    assert(validShopRes.json?.daysLeft === 7, 'New shop is allocated 1-week (7-day) free trial');
    assert(validShopRes.json?.mtnPhone === '0760312951', 'Shop persists MTN phone line');
    assert(validShopRes.json?.airtelPhone === '0778085670', 'Shop persists Airtel phone line');

    const testShopId = validShopRes.json.id;

    // 4.10c: Check Subscription Status endpoint
    const subStatusRes = await request(`${testBaseUrl}/api/vendor/subscription/status?shopId=${testShopId}`);
    assert(subStatusRes.statusCode === 200, 'GET /api/vendor/subscription/status responds 200 OK');
    assert(subStatusRes.json?.status === 'trial' && subStatusRes.json?.canList === true, 'Vendor can list products during active trial');
    assert(subStatusRes.json?.paymentLines?.mtn === '0760312951', 'Subscription returns official MTN destination: 0760312951');
    assert(subStatusRes.json?.paymentLines?.airtel === '0778085670', 'Subscription returns official Airtel destination: 0778085670');

    // 4.10d: Create Product during active trial
    const prodRes = await request(`${testBaseUrl}/api/products`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: {
        shopId: testShopId,
        title: 'Handmade Kitenge Bag',
        priceZMW: 250,
        category: 'new_goods',
        condition: 'new'
      }
    });
    assert(prodRes.statusCode === 201, 'POST /api/products succeeds during 5-day free trial');

    // 4.10e: Lock product creation when trial expires
    // Simulate expired shop
    const expiredShopRes = await request(`${testBaseUrl}/api/shops`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: {
        userId: 'vendor-expired',
        shopName: 'Expired Shop',
        mtnPhone: '0960000000',
        airtelPhone: '0970000000',
        payoutPreference: 'cash',
        trialEndsAt: Date.now() - 1000 // already expired
      }
    });
    const expiredShopId = expiredShopRes.json.id;

    const blockedProdRes = await request(`${testBaseUrl}/api/products`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: {
        shopId: expiredShopId,
        title: 'Locked Product',
        priceZMW: 100
      }
    });
    assert(blockedProdRes.statusCode === 403, 'POST /api/products returns 403 Forbidden when trial is expired');
    assert(blockedProdRes.json?.paymentLines?.mtn === '0760312951', 'Error response returns official subscription payment instructions');

    // 4.10f: Activate subscription (K20/weekly or K100/monthly) to unlock shop
    const activateSubRes = await request(`${testBaseUrl}/api/vendor/subscription/activate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: {
        shopId: expiredShopId,
        tier: 'weekly',
        transactionRef: 'MP260101-MOMOTEST'
      }
    });
    assert(activateSubRes.statusCode === 200, 'POST /api/vendor/subscription/activate responds 200 OK');
    assert(activateSubRes.json?.shop?.subscriptionStatus === 'active', 'Shop subscriptionStatus updated to "active"');
    assert(activateSubRes.json?.daysLeft === 7, 'Weekly tier adds 7 active days');

    // Verify unlocked product creation after activation
    const unblockedProdRes = await request(`${testBaseUrl}/api/products`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: {
        shopId: expiredShopId,
        title: 'Now Unlocked Product',
        priceZMW: 100
      }
    });
    assert(unblockedProdRes.statusCode === 201, 'POST /api/products succeeds once subscription is activated');

    // 4.11: Test Delete Product feature
    const createdProductId = unblockedProdRes.json?.product?.id;
    assert(Boolean(createdProductId), 'Unblocked product has valid ID');
    const deleteProdRes = await request(`${testBaseUrl}/api/products/${encodeURIComponent(createdProductId)}`, {
      method: 'DELETE'
    });
    assert(deleteProdRes.statusCode === 200, 'DELETE /api/products/:id succeeds with 200 OK');
    assert(deleteProdRes.json?.success === true, 'DELETE /api/products returns success: true');

    // 4.12: Test Delete Shop feature (and associated products)
    const deleteShopRes = await request(`${testBaseUrl}/api/shops/${encodeURIComponent(expiredShopId)}`, {
      method: 'DELETE'
    });
    assert(deleteShopRes.statusCode === 200, 'DELETE /api/shops/:id succeeds with 200 OK');
    assert(deleteShopRes.json?.success === true, 'DELETE /api/shops returns success: true');

    // 4.13: Test Customer Report: Product not arrived in > 2 days
    const reportDelayRes = await request(`${testBaseUrl}/api/orders/report-delay`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: {
        trackingId: 'AFB-TEST-DELAY-01',
        buyerPhone: '0971234567',
        reason: 'Product has not arrived in more than two days'
      }
    });
    assert(reportDelayRes.statusCode === 200, 'POST /api/orders/report-delay responds 200 OK');
    assert(reportDelayRes.json?.success === true, 'POST /api/orders/report-delay returns success: true');
    assert(reportDelayRes.json?.status === 'under_investigation', 'Reported order status is under_investigation');

    // 4.14: Test Customer Message / Inquiry routing directly to store owner email
    const messageRes = await request(`${testBaseUrl}/api/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: {
        name: 'Chileshe Mulenga',
        email: 'chileshe@example.com',
        phone: '0978889999',
        subject: 'Handmade Kitenge Bag Inquiry',
        message: 'Hello, is this item available for delivery in Woodlands today?'
      }
    });
    assert(messageRes.statusCode === 200, 'POST /api/messages responds 200 OK');
    assert(messageRes.json?.success === true, 'POST /api/messages returns success: true');
    assert(messageRes.json?.recipient === 'luyandokandisha@gmail.com', 'Customer message delivered to store owner email luyandokandisha@gmail.com');
  } catch (err) {
    console.error('API Test Error:', err);
    assert(false, `API tests threw exception: ${err.message}`);
  }

  // ----------------------------------------------------
  // TEST SUMMARY
  // ----------------------------------------------------
  console.log('\n====================================================');
  console.log(`TEST SUMMARY: ${testsPassed} PASSED, ${testsFailed} FAILED`);
  console.log('====================================================\n');

  if (server) {
    if (server.closeAllConnections) server.closeAllConnections();
    server.close();
  }
  setTimeout(() => {
    process.exit(testsFailed > 0 ? 1 : 0);
  }, 100);
}

runTestSuite().catch(err => {
  console.error('Fatal test error:', err);
  process.exit(1);
});
