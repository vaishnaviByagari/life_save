// ============================================================
//  auth/login.js
//  Universal login — no role tabs.
//  Signs in → reads role from Firestore → redirects to dashboard.
//  Admin accounts are created directly in Firebase by a developer.
// ============================================================

import { auth, db }
  from "../shared/firebase.js";
import { signInWithEmailAndPassword, onAuthStateChanged, sendPasswordResetEmail, signOut }
  from "https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js";
import { doc, getDoc }
  from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";
import { showToast }
  from "../shared/utils.js";

// ── DOM refs ──────────────────────────────────────────────────
const emailInput         = document.getElementById("emailInput");
const passInput          = document.getElementById("passwordInput");
const loginBtn           = document.getElementById("loginBtn");
const loginForm          = document.getElementById("loginForm");
const alertBox           = document.getElementById("loginAlert");
const redirectIndicator  = document.getElementById("redirectIndicator");
const redirectMsg        = document.getElementById("redirectMsg");


// ── If already logged in → only redirect if fully approved ───
onAuthStateChanged(auth, async (user) => {
  if (!user) return;
  try {
    const snap = await getDoc(doc(db, "users", user.uid));
    if (snap.exists()) {
      const d      = snap.data();
      const status = d.status ?? "approved";
      // Do NOT redirect if registration is incomplete or pending approval
      if (status === "pending_setup" || status === "pending_approval" || status === "rejected") return;
      redirectByRole(d.role ?? d.accountType);
    }
  } catch { /* stay on page */ }
});


// ── Login button ──────────────────────────────────────────────
loginBtn.addEventListener("click", handleLogin);
passInput.addEventListener("keydown", (e) => { if (e.key === "Enter") handleLogin(); });


async function handleLogin() {
  const email    = emailInput.value.trim();
  const password = passInput.value;

  hideAlert();

  if (!email || !password) {
    showAlert("Please enter your email and password.");
    return;
  }
  if (!isValidEmail(email)) {
    showAlert("Please enter a valid email address.");
    return;
  }

  setLoading(true);

  try {
    // Step 1 — Firebase Authentication
    const cred = await signInWithEmailAndPassword(auth, email, password);
    const user  = cred.user;

    // Step 2 — Read Firestore profile
    const snap = await getDoc(doc(db, "users", user.uid));

    if (!snap.exists()) {
      await signOut(auth);
      showAlert("Account profile not found. Please contact support.");
      setLoading(false);
      return;
    }

    const { role, status = "approved" } = snap.data();

    // Step 3 — Check approval status (admins bypass this — they're manually created)

    // TASK 1: Block login if registration is incomplete (user didn't finish all steps)
    if (role !== "admin" && status === "pending_setup") {
      await signOut(auth);
      showAlert("⚠️ Your registration is incomplete. Please complete all steps in the sign-up form before logging in.");
      setLoading(false);
      return;
    }

    if (role !== "admin" && status === "pending_approval") {
      await signOut(auth);
      showAlert("⏳ Your account is pending admin approval. You'll be notified once it's approved.");
      setLoading(false);
      return;
    }

    if (role !== "admin" && status === "rejected") {
      await signOut(auth);
      showAlert("❌ Your registration was not approved. Please contact support.");
      setLoading(false);
      return;
    }

    // Step 4 — All good: show redirect indicator then navigate
    showRedirectIndicator(role);
    setTimeout(() => redirectByRole(role), 900);

  } catch (err) {
    showAlert(friendlyError(err.code));
    setLoading(false);
  }
}


// ── Forgot password ───────────────────────────────────────────
document.getElementById("forgotLink").addEventListener("click", async (e) => {
  e.preventDefault();
  const email = emailInput.value.trim();
  if (!email) {
    showAlert("Enter your email address above, then click Forgot Password.");
    return;
  }
  try {
    await sendPasswordResetEmail(auth, email);
    showToast("Password reset email sent! Check your inbox.", "success");
  } catch {
    showToast("Could not send reset email — check the address.", "error");
  }
});


// ── Redirect ──────────────────────────────────────────────────
function redirectByRole(role) {
  const routes = {
    individual: "../dashboards/individual-donor.html",
    hospital:   "../dashboards/hospital-dashboard.html",
    bloodbank:  "../dashboards/bloodbank-admin.html",
    society:    "../dashboards/ngo_dashboard.html",
    admin:      "../dashboards/admin.html"
  };
  window.location.href = routes[role] ?? "../index.html";
}


// ── UI helpers ────────────────────────────────────────────────
function showRedirectIndicator(role) {
  const labels = {
    individual: "Donor Dashboard",
    hospital:   "Hospital Dashboard",
    bloodbank:  "Blood Bank Dashboard",
    society:    "NGO Dashboard",
    admin:      "Admin Panel"
  };
  loginForm.style.opacity     = "0.4";
  loginForm.style.pointerEvents = "none";
  redirectMsg.textContent     = `Taking you to ${labels[role] ?? "your dashboard"}…`;
  redirectIndicator.classList.add("show");
}

function setLoading(on) {
  loginBtn.disabled    = on;
  loginBtn.textContent = on ? "Signing in…" : "Sign In →";
}

function showAlert(msg) {
  alertBox.textContent   = msg;
  alertBox.style.display = "flex";
}

function hideAlert() {
  alertBox.style.display = "none";
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function friendlyError(code) {
  const map = {
    "auth/user-not-found":         "No account found with this email.",
    "auth/wrong-password":         "Incorrect password.",
    "auth/invalid-credential":     "Invalid email or password.",
    "auth/invalid-email":          "Please enter a valid email address.",
    "auth/too-many-requests":      "Too many attempts — please try again later.",
    "auth/network-request-failed": "Network error. Check your connection.",
    "auth/user-disabled":          "This account has been disabled."
  };
  return map[code] ?? "Login failed. Please try again.";
}