// ============================================================
//  shared/utils.js
//  Reusable helpers used across the entire project.
//  Import what you need in any file.
// ============================================================

import { auth, db } from "./firebase.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js";
import { doc, getDoc }        from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";


// ── 1. TOAST NOTIFICATIONS ───────────────────────────────────
// Usage: showToast("Saved!", "success")
// Types: "success" | "error" | "info" | "warning"

export function showToast(message, type = "info") {
  // Remove any existing toast
  document.querySelectorAll(".lso-toast").forEach(t => t.remove());

  const colors = {
    success: "#1A7A4A",
    error:   "#C8102E",
    info:    "#2962FF",
    warning: "#B85C00"
  };

  const icons = {
    success: "✅",
    error:   "❌",
    info:    "ℹ️",
    warning: "⚠️"
  };

  const toast = document.createElement("div");
  toast.className = "lso-toast";
  toast.innerHTML = `<span>${icons[type]}</span> ${message}`;
  toast.style.cssText = `
    position: fixed;
    bottom: 28px;
    right: 28px;
    background: ${colors[type] || colors.info};
    color: #fff;
    padding: 14px 20px;
    border-radius: 10px;
    font-family: 'DM Sans', sans-serif;
    font-size: 0.9rem;
    font-weight: 500;
    box-shadow: 0 6px 24px rgba(0,0,0,0.18);
    z-index: 99999;
    display: flex;
    align-items: center;
    gap: 8px;
    max-width: 340px;
    animation: lsoSlideIn 0.3s ease;
  `;

  // Inject keyframes once
  if (!document.getElementById("lso-toast-style")) {
    const style = document.createElement("style");
    style.id = "lso-toast-style";
    style.textContent = `
      @keyframes lsoSlideIn  { from { opacity:0; transform:translateY(12px); } to { opacity:1; transform:translateY(0); } }
      @keyframes lsoSlideOut { from { opacity:1; transform:translateY(0); }    to { opacity:0; transform:translateY(12px); } }
    `;
    document.head.appendChild(style);
  }

  document.body.appendChild(toast);

  setTimeout(() => {
    toast.style.animation = "lsoSlideOut 0.3s ease forwards";
    setTimeout(() => toast.remove(), 300);
  }, 3500);
}


// ── 2. AUTH GUARD ────────────────────────────────────────────
// Protects a page — redirects to login if not signed in.
// Usage: requireAuth()  →  redirects to /index.html if not logged in
// Usage: requireAuth("admin")  →  also checks role

export function requireAuth(requiredRole = null) {
  return new Promise((resolve, reject) => {
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      unsubscribe();

      if (!user) {
        window.location.href = "/index.html";
        return reject("Not authenticated");
      }

      if (requiredRole) {
        try {
          const snap = await getDoc(doc(db, "users", user.uid));
          const data = snap.exists() ? snap.data() : null;
          const role = data?.role ?? data?.accountType ?? null;

          if (role !== requiredRole) {
            showToast("Access denied. Wrong role.", "error");
            setTimeout(() => window.location.href = "/index.html", 1500);
            return reject("Wrong role");
          }
        } catch (err) {
          console.error("requireAuth error:", err);
          return reject(err);
        }
      }

      resolve(user);
    });
  });
}


// ── 3. GET CURRENT USER DATA FROM FIRESTORE ──────────────────
// Returns the Firestore user document for the logged-in user.
// Usage: const userData = await getCurrentUserData();

export async function getCurrentUserData() {
  return new Promise((resolve) => {
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      unsubscribe();
      if (!user) return resolve(null);

      try {
        const snap = await getDoc(doc(db, "users", user.uid));
        if (snap.exists()) {
          resolve({ uid: user.uid, ...snap.data() });
        } else {
          resolve({ uid: user.uid, email: user.email });
        }
      } catch {
        resolve({ uid: user.uid, email: user.email });
      }
    });
  });
}


// ── 4. BLOOD GROUP COMPATIBILITY ─────────────────────────────
// Core "optimizer" logic — who can donate to whom.

const COMPATIBILITY = {
  "A+":  ["A+", "AB+"],
  "A-":  ["A+", "A-", "AB+", "AB-"],
  "B+":  ["B+", "AB+"],
  "B-":  ["B+", "B-", "AB+", "AB-"],
  "O+":  ["A+", "B+", "O+", "AB+"],
  "O-":  ["A+", "A-", "B+", "B-", "O+", "O-", "AB+", "AB-"],  // Universal donor
  "AB+": ["AB+"],
  "AB-": ["AB+", "AB-"]
};

// Who can receive from whom (reverse map)
const CAN_RECEIVE_FROM = {
  "A+":  ["A+", "A-", "O+", "O-"],
  "A-":  ["A-", "O-"],
  "B+":  ["B+", "B-", "O+", "O-"],
  "B-":  ["B-", "O-"],
  "O+":  ["O+", "O-"],
  "O-":  ["O-"],
  "AB+": ["A+", "A-", "B+", "B-", "O+", "O-", "AB+", "AB-"],  // Universal receiver
  "AB-": ["A-", "B-", "O-", "AB-"]
};

// Returns array of blood groups this donor CAN donate TO
export function getCompatibleRecipients(donorGroup) {
  return COMPATIBILITY[donorGroup] || [];
}

// Returns array of blood groups this patient CAN RECEIVE FROM
export function getCompatibleDonors(patientGroup) {
  return CAN_RECEIVE_FROM[patientGroup] || [];
}

// Simple yes/no check
export function isCompatible(donorGroup, recipientGroup) {
  return (COMPATIBILITY[donorGroup] || []).includes(recipientGroup);
}


// ── 5. FORMAT DATE ───────────────────────────────────────────
// Usage: formatDate("2024-01-15T10:30:00.000Z") → "15 Jan 2024"

export function formatDate(isoString) {
  if (!isoString) return "—";
  return new Date(isoString).toLocaleDateString("en-IN", {
    day:   "numeric",
    month: "short",
    year:  "numeric"
  });
}


// ── 6. GEOCODE ADDRESS → COORDINATES (OpenStreetMap) ─────────
// Converts a text address to lat/lng using free Nominatim API.
// Usage: const coords = await geocodeAddress("Apollo Hospital, Hyderabad");
// Returns: { lat, lon, displayName } or null

export async function geocodeAddress(address) {
  try {
    const url = `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(address)}&limit=1&countrycodes=in`;
    const res  = await fetch(url, {
      headers: { "Accept-Language": "en", "User-Agent": "LifeSaveOptimizer/1.0" }
    });
    const data = await res.json();

    if (data && data.length > 0) {
      return {
        lat:         parseFloat(data[0].lat),
        lon:         parseFloat(data[0].lon),
        displayName: data[0].display_name
      };
    }
    return null;
  } catch (err) {
    console.error("Geocoding failed:", err);
    return null;
  }
}


// ── 7. CALCULATE DISTANCE BETWEEN TWO COORDINATES ────────────
// Uses Haversine formula. Returns distance in kilometres.
// Usage: const km = getDistanceKm(lat1, lon1, lat2, lon2);

export function getDistanceKm(lat1, lon1, lat2, lon2) {
  const R    = 6371; // Earth radius in km
  const dLat = deg2rad(lat2 - lat1);
  const dLon = deg2rad(lon2 - lon1);
  const a    =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(deg2rad(lat1)) * Math.cos(deg2rad(lat2)) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function deg2rad(deg) {
  return deg * (Math.PI / 180);
}


// ── 8. PRIORITY SCORE FOR BLOOD REQUESTS ─────────────────────
// Higher score = more urgent. Used for sorting requests.
// urgency: "critical" | "urgent" | "routine"

export function getPriorityScore(urgency, requestedAt) {
  const urgencyScore = { critical: 1000, urgent: 500, routine: 100 };
  const ageHours     = (Date.now() - new Date(requestedAt).getTime()) / 3600000;
  return (urgencyScore[urgency] || 100) + ageHours; // older requests also rank higher
}


// ── 9. DONOR ELIGIBILITY (90-DAY RULE) ────────────────────────
// Returns { eligible, daysLeft, nextDate, reason }
// Enforces 90-day cooldown between donations.

const DONOR_COOLDOWN_DAYS = 90;

export function checkDonorEligibility(lastDonation) {
  if (!lastDonation) {
    return { eligible: true, daysLeft: 0, nextDate: null, reason: "No prior donation — eligible now." };
  }
  const last      = new Date(lastDonation);
  const today     = new Date();
  const daysSince = Math.floor((today - last) / 86400000);
  if (daysSince < DONOR_COOLDOWN_DAYS) {
    const daysLeft  = DONOR_COOLDOWN_DAYS - daysSince;
    const nextDate  = new Date(last);
    nextDate.setDate(nextDate.getDate() + DONOR_COOLDOWN_DAYS);
    return {
      eligible:  false,
      daysLeft,
      nextDate,
      reason: `Last donated ${daysSince} day(s) ago. Wait ${daysLeft} more day(s).`
    };
  }
  return { eligible: true, daysLeft: 0, nextDate: null, reason: `${daysSince} days since last donation — eligible.` };
}


// ── 10. BLOOD EXPIRY LABEL ─────────────────────────────────────
// Given a collection date, return status label + CSS class
// Whole blood expires in 42 days.

export function getExpiryLabel(collectionDate) {
  if (!collectionDate) return { label: "No date", cls: "muted" };
  const EXPIRY_DAYS = 42;
  const collected   = new Date(collectionDate);
  const expiryDate  = new Date(collected);
  expiryDate.setDate(expiryDate.getDate() + EXPIRY_DAYS);
  const daysLeft    = Math.floor((expiryDate - new Date()) / 86400000);
  if (daysLeft <= 0)  return { label: "Expired",       cls: "critical", daysLeft };
  if (daysLeft <= 7)  return { label: `Expires in ${daysLeft}d`, cls: "warning",  daysLeft };
  if (daysLeft <= 14) return { label: `Expires in ${daysLeft}d`, cls: "low",      daysLeft };
  return               { label: `${daysLeft}d remaining`, cls: "ok",  daysLeft };
}