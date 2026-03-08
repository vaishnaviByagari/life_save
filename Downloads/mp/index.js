// ============================================================
//  index.js  —  Landing page: auth, modal login, routing
//
//  ONE login modal handles ALL roles:
//    individual  → Donor Dashboard
//    hospital    → Hospital Dashboard (request) OR Donor Dashboard (donate)
//    bloodbank   → Blood Bank Dashboard
//    society     → Blood Bank Dashboard (same UI)
//    admin       → Admin Dashboard
//
//  Admin accounts are set up directly in Firebase
//  (Auth + Firestore role:"admin"). No second login page.
// ============================================================

import { auth, db }
  from "./shared/firebase.js";
import { onAuthStateChanged, signInWithEmailAndPassword, signOut }
  from "https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js";
import { doc, getDoc }
  from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";
import { showToast }
  from "./shared/utils.js";

// ── DOM refs ─────────────────────────────────────────────────
const loginBtn   = document.getElementById("loginBtn");
const signupBtn  = document.getElementById("signupBtn");
const logoutBtn  = document.getElementById("logoutBtn");
const userChip   = document.getElementById("userChip");
const loginModal = document.getElementById("loginModal");
const loginAlert = document.getElementById("loginAlert");
const loginHint  = document.getElementById("loginHint");

let currentUser   = null;
let currentRole   = null;
let pendingAction = null;   // action to run after login


// ── Auth state ───────────────────────────────────────────────
// We track a "roleReady" promise that resolves only after BOTH
// currentUser and currentRole are fully set on every auth change.
let _roleReadyResolve = null;
let roleReadyPromise  = new Promise(r => { _roleReadyResolve = r; });

function resetRoleReady() {
  roleReadyPromise  = new Promise(r => { _roleReadyResolve = r; });
}

onAuthStateChanged(auth, async (user) => {
  // Reset the promise so any concurrent handleAction calls will wait
  resetRoleReady();

  currentUser = user;
  currentRole = null;

  if (user) {
    try {
      const snap  = await getDoc(doc(db, "users", user.uid));
      const data  = snap.exists() ? snap.data() : null;
      currentRole = data?.role ?? data?.accountType ?? null;
    } catch (e) {
      console.error("Role fetch failed:", e);
      currentRole = null;
    }

    userChip.textContent    = user.email.split("@")[0];
    userChip.style.display  = "inline-flex";
    loginBtn.style.display  = "none";
    signupBtn.style.display = "none";
    logoutBtn.style.display = "inline-flex";

  } else {
    userChip.style.display  = "none";
    loginBtn.style.display  = "inline-flex";
    signupBtn.style.display = "inline-flex";
    logoutBtn.style.display = "none";
  }

  // Resolve — both currentUser and currentRole are now final
  _roleReadyResolve();
});


// ── Action card clicks ────────────────────────────────────────
window.handleAction = async function (action) {
  // Wait until auth state + role fetch are both complete
  await roleReadyPromise;

  if (!currentUser) {
    openModal(action);
    return;
  }

  if (!currentRole) {
    // Role is missing from this account's Firestore document
    showToast("Account role not found. Please contact support.", "error");
    console.error("UID:", currentUser.uid, "— no role in Firestore users document");
    return;
  }

  routeAction(action, currentRole);
};


// ── Core routing logic ────────────────────────────────────────
function routeAction(action, role) {

  if (role === "admin") {
    window.location.href = "dashboards/admin.html"; return;
  }

  // ── DONATE / Get Started ──────────────────────────────────
  if (action === "donate") {
    if      (role === "hospital")                    window.location.href = "dashboards/hospital-dashboard.html?section=inventory";
    else if (role === "bloodbank" || role === "society") window.location.href = "dashboards/bloodbank-admin.html";
    else if (role === "individual")                  window.location.href = "dashboards/individual-donor.html";
    else                                             window.location.href = "auth/signup.html";
    return;
  }

  // ── REQUEST / Request Now ─────────────────────────────────
  if (action === "request") {
    if (role === "hospital") {
      window.location.href = "dashboards/hospital-dashboard.html"; return;
    }
    // Non-hospital: show a brief info notice then take them to their dashboard
    const dest = {
      individual: "dashboards/individual-donor.html",
      bloodbank:  "dashboards/bloodbank-admin.html",
      society:    "dashboards/ngo_dashboard.html"
    }[role] || "auth/signup.html";
    const msg = {
      individual: "As a donor, you can respond to existing requests from your dashboard.",
      bloodbank:  "Your Blood Bank dashboard lets you fulfil hospital requests.",
      society:    "Your NGO dashboard lets you coordinate with hospitals."
    }[role] || "";
    showRoleAlert("Taking you to your dashboard",
      `Only hospitals can submit new blood requests. ${msg}`);
    setTimeout(() => { window.location.href = dest; }, 2200);
    return;
  }

  // ── REGISTER-ORG / Find Banks ─────────────────────────────
  const defaultDest = {
    individual: "dashboards/individual-donor.html",
    hospital:   "dashboards/hospital-dashboard.html",
    bloodbank:  "dashboards/bloodbank-admin.html",
    society:    "dashboards/ngo_dashboard.html"
  }[role] || "auth/signup.html";
  window.location.href = defaultDest;
}


// ── Open / close modal ────────────────────────────────────────
window.openLoginModal = function (action = null) { openModal(action); };

function openModal(action) {
  pendingAction = action;
  clearModal();

  // Contextual hint for request action — shown only to guests
  if (action === "request") {
    loginHint.innerHTML     = "⚕️ Sign in with your <strong>hospital account</strong> to submit blood requests.";
    loginHint.style.display = "flex";
  }

  loginModal.classList.add("open");
  document.body.style.overflow = "hidden";
  setTimeout(() => document.getElementById("loginEmail")?.focus(), 120);
}

window.closeLoginModal = function () {
  loginModal.classList.remove("open");
  document.body.style.overflow = "";
  clearModal();
};

function clearModal() {
  loginAlert.style.display     = "none";
  loginHint.style.display      = "none";
  const email = document.getElementById("loginEmail");
  const pass  = document.getElementById("loginPassword");
  const btn   = document.getElementById("loginSubmit");
  if (email) email.value       = "";
  if (pass)  pass.value        = "";
  if (btn) { btn.disabled = false; btn.textContent = "Sign In"; }
}

// Navbar login button
loginBtn.addEventListener("click", () => openModal(null));

// Close on backdrop click
loginModal.addEventListener("click", (e) => {
  if (e.target === loginModal) window.closeLoginModal();
});

// Close on Escape
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && loginModal.classList.contains("open")) {
    window.closeLoginModal();
  }
});


// ── Login form submit ─────────────────────────────────────────
window.submitLogin = async function () {
  const email    = document.getElementById("loginEmail").value.trim();
  const password = document.getElementById("loginPassword").value;
  const btn      = document.getElementById("loginSubmit");

  loginAlert.style.display = "none";

  if (!email || !password) { showModalAlert("Please fill in both fields."); return; }
  if (!isValidEmail(email))  { showModalAlert("Please enter a valid email address."); return; }

  btn.disabled    = true;
  btn.textContent = "Signing in…";

  try {
    // 1 — Firebase Auth
    const cred = await signInWithEmailAndPassword(auth, email, password);
    const uid   = cred.user.uid;

    // 2 — Read role from Firestore
    const snap     = await getDoc(doc(db, "users", uid));
    const userData = snap.exists() ? snap.data() : null;

    if (!userData) {
      await signOut(auth);
      showModalAlert("Account profile not found. Please contact support.");
      resetBtn(btn); return;
    }

    const role   = userData.role ?? userData.accountType;
    const status = userData.status ?? "approved";

    // 3 — Block orgs pending approval (admins are always approved)
    if (role !== "admin" && status === "pending_approval") {
      await signOut(auth);
      showModalAlert("⏳ Your account is pending admin approval. You'll be notified once approved.");
      resetBtn(btn); return;
    }

    if (role !== "admin" && status === "rejected") {
      await signOut(auth);
      showModalAlert("❌ Your registration was not approved. Please contact support.");
      resetBtn(btn); return;
    }

    // 4 — Success
    currentUser = cred.user;
    currentRole = role;
    showToast("Login successful!", "success");
    window.closeLoginModal();

    // Short delay so toast is visible, then route
    setTimeout(() => {
      if (pendingAction) {
        routeAction(pendingAction, role);
      } else {
        redirectByRole(role);
      }
    }, 500);

  } catch (err) {
    showModalAlert(friendlyError(err.code));
    resetBtn(btn);
  }
};

// Enter key in password field
document.getElementById("loginPassword")
  ?.addEventListener("keydown", (e) => { if (e.key === "Enter") window.submitLogin(); });


// ── Logout ────────────────────────────────────────────────────
logoutBtn.addEventListener("click", async () => {
  await signOut(auth);
  showToast("Logged out.", "success");
  setTimeout(() => { window.location.href = window.location.href.split("?")[0]; }, 500);
});


// ── Role-mismatch alert overlay ───────────────────────────────
function showRoleAlert(title, message) {
  document.getElementById("roleAlertOverlay")?.remove();

  const overlay = document.createElement("div");
  overlay.id = "roleAlertOverlay";
  overlay.style.cssText = `
    position:fixed;inset:0;background:rgba(0,0,0,0.45);
    display:flex;align-items:center;justify-content:center;
    z-index:2000;padding:16px;opacity:0;transition:opacity 0.25s;`;
  overlay.innerHTML = `
    <div id="roleAlertBox" style="
      background:#fff;border-radius:20px;padding:36px 28px;
      max-width:420px;width:100%;box-shadow:0 8px 40px rgba(0,0,0,0.18);
      transform:translateY(10px);transition:transform 0.25s;text-align:center;">
      <div style="font-size:2.4rem;margin-bottom:12px;">🚫</div>
      <h3 style="font-size:1.1rem;margin-bottom:10px;color:#1A1A1A;">${title}</h3>
      <p style="font-size:0.88rem;color:#555;line-height:1.7;margin-bottom:24px;">${message}</p>
      <button onclick="document.getElementById('roleAlertOverlay').remove()"
        style="background:#C8102E;color:#fff;border:none;border-radius:10px;
        padding:10px 28px;font-size:0.9rem;font-weight:600;cursor:pointer;">
        Got It
      </button>
    </div>`;
  document.body.appendChild(overlay);
  requestAnimationFrame(() => {
    overlay.style.opacity = "1";
    overlay.querySelector("#roleAlertBox").style.transform = "translateY(0)";
  });
  overlay.addEventListener("click", (e) => { if (e.target === overlay) overlay.remove(); });
}


// ── Helpers ───────────────────────────────────────────────────
function redirectByRole(role) {
  const routes = {
    individual: "dashboards/individual-donor.html",
    hospital:   "dashboards/hospital-dashboard.html",
    bloodbank:  "dashboards/bloodbank-admin.html",
    society:    "dashboards/ngo_dashboard.html",
    admin:      "dashboards/admin.html"
  };
  window.location.href = routes[role] ?? "dashboards/individual-donor.html";
}

function showModalAlert(msg) {
  loginAlert.textContent   = msg;
  loginAlert.style.display = "flex";
}

function resetBtn(btn) {
  btn.disabled    = false;
  btn.textContent = "Sign In";
}

function isValidEmail(e) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
}

function friendlyError(code) {
  return ({
    "auth/user-not-found":         "No account found with this email.",
    "auth/wrong-password":         "Incorrect password.",
    "auth/invalid-credential":     "Invalid email or password.",
    "auth/invalid-email":          "Please enter a valid email address.",
    "auth/too-many-requests":      "Too many attempts — try again later.",
    "auth/network-request-failed": "Network error. Check your connection.",
    "auth/user-disabled":          "This account has been disabled."
  })[code] ?? "Login failed. Please try again.";
}


// ── Scroll animation (How It Works cards) ────────────────────
const hiwCards = document.querySelectorAll(".hiw-card");
const hiwObs   = new IntersectionObserver(
  (entries) => entries.forEach(e => { if (e.isIntersecting) e.target.classList.add("visible"); }),
  { threshold: 0.12 }
);
hiwCards.forEach(c => hiwObs.observe(c));