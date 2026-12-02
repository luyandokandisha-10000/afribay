// ─────────────────────────────────────────────────────────────
// AfriBay — Firebase Production Configuration
// Connected to Project: afribay (Firebase Auth, Firestore, Storage, RTDB)
// ─────────────────────────────────────────────────────────────
import { initializeApp } from "firebase/app";
import { getAuth, GoogleAuthProvider } from "firebase/auth";
import { getFirestore } from "firebase/firestore";
import { getDatabase } from "firebase/database";
import { getStorage } from "firebase/storage";

const FIREBASE_CONFIG = {
  apiKey:            "AIzaSyCh8XNHynIuakXv_x-aU-KTQMliqkcKuUA",
  appId:             "1:628778999151:web:58f486ebd2a765a8bfdc9a",
  messagingSenderId: "628778999151",
  authDomain:        "afribay.firebaseapp.com",
  projectId:         "afribay",
  storageBucket:     "afribay.firebasestorage.app",
  databaseURL:       "https://afribay-default-rtdb.europe-west1.firebasedatabase.app",
};

const CONFIGURED = true;

let app, auth, db, dbNamedDefault, rtdb, storage;

try {
  app     = initializeApp(FIREBASE_CONFIG);
  auth    = getAuth(app);
  db      = CONFIGURED ? getFirestore(app) : null;
  rtdb    = CONFIGURED ? getDatabase(app) : null;
  try {
    dbNamedDefault = CONFIGURED ? getFirestore(app, "default") : null;
  } catch (namedErr) {
    dbNamedDefault = null;
  }
  storage = CONFIGURED ? getStorage(app)   : null;
} catch (err) {
  console.error("[AfriBay] Firebase initialisation failed:", err.message);
  app = auth = db = dbNamedDefault = rtdb = storage = null;
}

export const googleProvider = new GoogleAuthProvider();
export { app, auth, db, dbNamedDefault, rtdb, storage, FIREBASE_CONFIG };
export default app;
