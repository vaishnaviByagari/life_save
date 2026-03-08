// ============================================================
//  shared/firebase.js
//  Single Firebase initialization for the entire project.
//  Every other file imports from here — never copy-paste config again.
// ============================================================

import { initializeApp } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-app.js";
import { getAuth }        from "https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js";
import { getFirestore }   from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";

// ── Your Firebase project credentials ──────────────────────
const firebaseConfig = {
  apiKey:            "AIzaSyA1XsqAgQqoLbxRIHoa8pl-oGGY6Ws331s",
  authDomain:        "blood-1f0c6.firebaseapp.com",
  projectId:         "blood-1f0c6",
  storageBucket:     "blood-1f0c6.firebasestorage.app",
  messagingSenderId: "578659546174",
  appId:             "1:578659546174:web:8940c5277d3d4a50428d6f",
  measurementId:     "G-8SF0CSEB24"
};

// ── Initialize once ─────────────────────────────────────────
const app  = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db   = getFirestore(app);

// ── Export so every file can import what it needs ───────────
export { auth, db };