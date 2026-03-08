// ============================================================
//  auth/signup.js — All 4 tasks implemented
// ============================================================

import { auth, db }
  from "../shared/firebase.js";
import { createUserWithEmailAndPassword, updateProfile, onAuthStateChanged }
  from "https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js";
import { doc, setDoc, addDoc, collection, getDoc }
  from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";
import { showToast, geocodeAddress }
  from "../shared/utils.js";

// ── State ─────────────────────────────────────────────────────
let currentStep  = 1;
let accountType  = "";
let createdUid   = null;
let formData     = {};

const STEPS = [
  { name: "Account Type",  sub: "Who are you?",          hint: "Select your account type to get started." },
  { name: "Credentials",   sub: "Create login details",  hint: "Your password is encrypted — we never see it." },
  { name: "Profile",       sub: "Tell us about yourself",hint: "All information is kept private and secure." },
  { name: "Location",      sub: "Where are you?",        hint: "Location helps match you with nearby donors or requests." }
];

// ── TASK 1: Only redirect if registration is fully complete ───
onAuthStateChanged(auth, async (user) => {
  if (sessionStorage.getItem("registering")) return;
  if (!user) return;
  try {
    const snap = await getDoc(doc(db, "users", user.uid));
    if (snap.exists()) {
      const d = snap.data();
      if (d.status !== "pending_setup") {
        redirectByRole(d.role ?? d.accountType);
      }
    }
  } catch { /* stay */ }
});

// ── Build sidebar ─────────────────────────────────────────────
function buildSidebar() {
  const list = document.getElementById("stepList");
  list.innerHTML = "";
  STEPS.forEach((s, i) => {
    const n     = i + 1;
    const state = n < currentStep ? "done" : n === currentStep ? "active" : "upcoming";
    list.innerHTML += `
      <div class="step-row ${state}">
        <div class="step-circle">${state === "done" ? "✓" : n}</div>
        <div class="step-info">
          <div class="step-name">${s.name}</div>
          <div class="step-sub">${s.sub}</div>
        </div>
      </div>`;
  });
  document.getElementById("sidebarHint").textContent = STEPS[currentStep - 1].hint;
  document.getElementById("progressFill").style.width = `${(currentStep / 4) * 100}%`;
}

// ── Step navigation ───────────────────────────────────────────
window.goStep = function (n) {
  if (n < 1 || n > 4) return;
  // TASK 1: Block access to step 3/4 unless account is created
  if (n >= 3 && !createdUid) {
    showToast("Please complete your account credentials first.", "error");
    goStep(2);
    return;
  }
  document.querySelectorAll(".step-panel").forEach(p => p.classList.remove("active"));
  document.getElementById(`panel-${n}`).classList.add("active");
  currentStep = n;
  if (n === 3) loadStep3Form();
  buildSidebar();
  window.scrollTo({ top: 0, behavior: "smooth" });
};

// ── STEP 1 ────────────────────────────────────────────────────
window.selectType = function (card) {
  document.querySelectorAll(".type-card").forEach(c => c.classList.remove("selected"));
  card.classList.add("selected");
  accountType = card.dataset.type;
  document.getElementById("nextBtn1").disabled = false;
};

// ── STEP 2 ────────────────────────────────────────────────────
window.handleStep2 = async function () {
  const fullName  = document.getElementById("fullName").value.trim();
  const email     = document.getElementById("email").value.trim();
  const phone     = document.getElementById("phone").value.trim();
  const password  = document.getElementById("password").value;
  const confirmPw = document.getElementById("confirmPassword").value;
  const btn       = document.getElementById("nextBtn2");

  if (!fullName || !email || !phone || !password || !confirmPw) {
    showToast("Please fill in all fields.", "error"); return;
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    showToast("Please enter a valid email address.", "error"); return;
  }
  if (password.length < 8) {
    showToast("Password must be at least 8 characters.", "error"); return;
  }
  if (password !== confirmPw) {
    showToast("Passwords do not match.", "error"); return;
  }

  btn.disabled    = true;
  btn.textContent = "Creating account…";
  sessionStorage.setItem("registering", "true");

  try {
    const cred = await createUserWithEmailAndPassword(auth, email, password);
    await updateProfile(cred.user, { displayName: fullName });
    createdUid = cred.user.uid;

    // TASK 1: status = "pending_setup" — login is blocked until step 4 completes
    await setDoc(doc(db, "users", createdUid), {
      fullName, email, phone,
      role: accountType, accountType,
      status:    "pending_setup",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    });

    formData = { fullName, email, phone };
    showToast("Account created! Continue with your profile.", "success");
    goStep(3);

  } catch (err) {
    const msgs = {
      "auth/email-already-in-use":   "This email is already registered. Please login instead.",
      "auth/invalid-email":          "Invalid email address.",
      "auth/weak-password":          "Password too weak. Use 8+ characters.",
      "auth/network-request-failed": "Network error. Check your connection."
    };
    showToast(msgs[err.code] || "Registration failed. Please try again.", "error");
    sessionStorage.removeItem("registering");
    createdUid = null;
  } finally {
    btn.disabled    = false;
    btn.textContent = "Create Account →";
  }
};

// ── STEP 3: Dynamic form ──────────────────────────────────────
function loadStep3Form() {
  const container = document.getElementById("step3FormContainer");
  const titles = {
    individual: ["Your Details",         "Tell us about yourself as a donor"],
    hospital:   ["Hospital Details",     "Information about your hospital"],
    bloodbank:  ["Blood Bank Details",   "Information about your blood bank"],
    society:    ["Organisation Details", "Information about your NGO / society"]
  };
  const [title, desc] = titles[accountType] || ["Your Details", ""];
  document.getElementById("step3Title").textContent = title;
  document.getElementById("step3Desc").textContent  = desc;

  const bloodGroups = ["A+","A-","B+","B-","O+","O-","AB+","AB-"];
  const invGrid = (prefix) => bloodGroups.map(g => `
    <div class="inv-item">
      <label>${g}</label>
      <input type="number" id="${prefix}_${g.replace("+","pos").replace("-","neg")}" placeholder="0" min="0" value="0" />
    </div>`).join("");

  const forms = {

    individual: `
      <div class="form-grid">
        <div class="form-group">
          <label class="form-label">Age</label>
          <input type="number" id="age" class="form-input" placeholder="25" min="18" max="65" />
        </div>
        <div class="form-group">
          <label class="form-label">Gender</label>
          <select id="gender" class="form-select">
            <option value="Male">Male</option>
            <option value="Female">Female</option>
            <option value="Other">Other</option>
          </select>
        </div>
        <div class="form-group">
          <label class="form-label">Blood Group *</label>
          <select id="bloodGroup" class="form-select">
            ${bloodGroups.map(g => `<option>${g}</option>`).join("")}
          </select>
        </div>
        <div class="form-group">
          <label class="form-label">Donor Eligibility</label>
          <select id="eligibility" class="form-select">
            <option value="eligible">Eligible</option>
            <option value="deferred">Temporarily Deferred</option>
            <option value="ineligible">Ineligible</option>
          </select>
        </div>
        <div class="form-group">
          <label class="form-label">Last Donation Date</label>
          <input type="date" id="lastDonation" class="form-input" />
        </div>
        <div class="form-group">
          <label class="form-label">Available to Donate?</label>
          <select id="available" class="form-select">
            <option value="yes">Yes, I am available</option>
            <option value="no">Not right now</option>
          </select>
        </div>
      </div>`,

    // TASK 3: No "No. of Beds". "Has Inventory?" replaces "Has Blood Bank?".
    //         When yes → show inventory fields inline on same page.
    hospital: `
      <div class="form-grid">
        <div class="form-group span-2">
          <label class="form-label">Hospital Name *</label>
          <input type="text" id="hospitalName" class="form-input" placeholder="e.g. Apollo Hospitals" />
        </div>
        <div class="form-group">
          <label class="form-label">Hospital Licence No.</label>
          <input type="text" id="hospitalLicence" class="form-input" placeholder="LIC-XXXXX" />
        </div>
        <div class="form-group">
          <label class="form-label">Hospital Type</label>
          <select id="hospitalType" class="form-select">
            <option value="Private">Private</option>
            <option value="Government">Government</option>
            <option value="Multi-specialty">Multi-specialty</option>
            <option value="Community">Community</option>
          </select>
        </div>
        <div class="form-group span-2">
          <label class="form-label">Has Inventory?</label>
          <select id="hasInventory" class="form-select" onchange="toggleHospitalInventory(this.value)">
            <option value="no">No</option>
            <option value="yes">Yes</option>
          </select>
        </div>
      </div>

      <div id="hospitalInventorySection" style="display:none; margin-top:var(--gap-lg); padding-top:var(--gap-lg); border-top:1px solid var(--border);">
        <div style="font-size:0.9rem; font-weight:700; margin-bottom:var(--gap-md); color:var(--ink);">Inventory Details</div>
        <div class="form-grid" style="margin-bottom:var(--gap-md);">
          <div class="form-group">
            <label class="form-label">Inventory Licence No.</label>
            <input type="text" id="invLicence" class="form-input" placeholder="LIC-XXXXX" />
          </div>
          <div class="form-group">
            <label class="form-label">Storage Capacity (units)</label>
            <input type="number" id="invCapacity" class="form-input" placeholder="500" min="0" />
          </div>
          <div class="form-group span-2">
            <label class="form-label">24-Hour Service?</label>
            <select id="invService24" class="form-select">
              <option value="yes">Yes</option>
              <option value="no">No</option>
            </select>
          </div>
        </div>
        <div class="form-label" style="margin-bottom:var(--gap-sm);">Current Blood Stock (units)</div>
        <div class="inventory-grid">${invGrid("hinv")}</div>
      </div>`,

    // TASK 2: No "Total Storage Capacity (units)" for blood bank.
    bloodbank: `
      <div class="form-grid">
        <div class="form-group span-2">
          <label class="form-label">Blood Bank Name *</label>
          <input type="text" id="bankName" class="form-input" placeholder="e.g. City Blood Bank" />
        </div>
        <div class="form-group">
          <label class="form-label">Licence Number *</label>
          <input type="text" id="bankLicence" class="form-input" placeholder="LIC-XXXXX" />
        </div>
        <div class="form-group">
          <label class="form-label">Type</label>
          <select id="bankType" class="form-select">
            <option value="Government">Government</option>
            <option value="Private">Private</option>
            <option value="Hospital Attached">Hospital Attached</option>
          </select>
        </div>
        <div class="form-group span-2">
          <label class="form-label">24-Hour Service?</label>
          <select id="service24" class="form-select">
            <option value="yes">Yes</option>
            <option value="no">No</option>
          </select>
        </div>
      </div>
      <div style="margin-top:var(--gap-lg);">
        <div class="form-label" style="margin-bottom:var(--gap-md);">Initial Blood Inventory (units)</div>
        <div class="inventory-grid">${invGrid("inv")}</div>
      </div>`,

    society: `
      <div class="form-grid">
        <div class="form-group span-2">
          <label class="form-label">Organisation Name *</label>
          <input type="text" id="orgName" class="form-input" placeholder="e.g. Red Cross Society" />
        </div>
        <div class="form-group">
          <label class="form-label">Registration Number</label>
          <input type="text" id="orgReg" class="form-input" placeholder="REG-XXXXX" />
        </div>
        <div class="form-group">
          <label class="form-label">Contact Person</label>
          <input type="text" id="contactPerson" class="form-input" placeholder="Full Name" />
        </div>
        <div class="form-group">
          <label class="form-label">Organisation Type</label>
          <select id="orgType" class="form-select">
            <option value="NGO">NGO</option>
            <option value="Trust">Trust</option>
            <option value="Society">Society</option>
            <option value="Club">Club</option>
          </select>
        </div>
        <div class="form-group">
          <label class="form-label">Primary Blood Group Needed</label>
          <select id="primaryBloodGroup" class="form-select">
            ${["A+","A-","B+","B-","O+","O-","AB+","AB-"].map(g => `<option>${g}</option>`).join("")}
          </select>
        </div>
      </div>`
  };

  container.innerHTML = forms[accountType] || "";
}

// ── TASK 3: Toggle hospital inventory section ─────────────────
window.toggleHospitalInventory = function (v) {
  const s = document.getElementById("hospitalInventorySection");
  if (s) s.style.display = v === "yes" ? "block" : "none";
};

// ── STEP 4: Final submit ──────────────────────────────────────
window.submitForm = async function () {
  if (!createdUid) {
    showToast("Please complete account creation first.", "error");
    goStep(2);
    return;
  }

  const city     = document.getElementById("city").value.trim();
  const state    = document.getElementById("state").value.trim();
  const district = document.getElementById("district").value.trim(); // TASK 4

  if (!city || !state) {
    showToast("Please enter at least your city and state.", "error");
    return;
  }

  const btn = document.getElementById("submitBtn");
  btn.disabled    = true;
  btn.textContent = "Saving…";

  try {
    const fullAddress = document.getElementById("fullAddress").value.trim();
    const pincode     = document.getElementById("pincode").value.trim();
    const country     = document.getElementById("country").value.trim() || "India";
    // TASK 4: district included in location string
    const locationStr = [fullAddress, city, district, state, pincode, country].filter(Boolean).join(", ");

    let lat = null, lng = null;
    const geoStatus = document.getElementById("geoStatus");
    geoStatus.textContent = "📍 Finding your location…";
    const coords = await geocodeAddress(`${city}, ${state}, ${country}`);
    if (coords) {
      lat = coords.lat; lng = coords.lon;
      geoStatus.textContent = "✅ Location found!";
    } else {
      geoStatus.textContent = "⚠️ Location not found — you can update it from your dashboard.";
    }

    // TASK 1: Set final real status — this unlocks login
    const finalStatus = accountType === "individual" ? "approved" : "pending_approval";

    await setDoc(doc(db, "users", createdUid), {
      location: locationStr,
      city, district, state, pincode, country,
      latitude: lat, longitude: lng,
      status:   finalStatus,        // TASK 1: replaces "pending_setup"
      registrationComplete: true,
      updatedAt: new Date().toISOString()
    }, { merge: true });

    await saveRoleData(createdUid, locationStr, city, district, state, pincode, lat, lng);

    await addDoc(collection(db, "activity"), {
      type:      `${accountType}_registered`,
      userId:    createdUid,
      message:   `New ${accountType} registered: ${formData.fullName}`,
      timestamp: new Date().toISOString()
    });

    sessionStorage.removeItem("registering");
    await showSuccessScreen();

  } catch (err) {
    console.error("Submit error:", err);
    showToast("Error saving your details: " + err.message, "error");
    btn.disabled    = false;
    btn.textContent = "Complete Registration ✓";
  }
};

// ── Save role-specific data ───────────────────────────────────
async function saveRoleData(uid, locationStr, city, district, state, pincode, lat, lng) {
  const base = {
    userId: uid,
    email: formData.email,
    phone: formData.phone,
    location: locationStr,
    city, district, state, pincode, // TASK 4
    latitude: lat, longitude: lng,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };

  const bloodGroups = ["A+","A-","B+","B-","O+","O-","AB+","AB-"];

  if (accountType === "individual") {
    await addDoc(collection(db, "donors"), {
      ...base,
      name:         formData.fullName,
      bloodGroup:   val("bloodGroup"),
      age:          intVal("age"),
      gender:       val("gender"),
      eligibility:  val("eligibility"),
      lastDonation: val("lastDonation") || null,
      available:    val("available") === "yes"
    });

  } else if (accountType === "hospital") {
    const hasInventory = val("hasInventory") === "yes";
    const hospitalDoc = {
      ...base,
      hospitalName:  val("hospitalName"),
      licenceNo:     val("hospitalLicence"),
      hospitalType:  val("hospitalType"),
      hasInventory,                           // TASK 3: renamed field
      contactPerson: formData.fullName
      // beds removed — TASK 3
    };
    if (hasInventory) {
      const inv = {};
      bloodGroups.forEach(g => { inv[g] = intVal(`hinv_${g.replace("+","pos").replace("-","neg")}`); });
      hospitalDoc.inventory    = inv;
      hospitalDoc.invLicence   = val("invLicence");
      hospitalDoc.invCapacity  = intVal("invCapacity");
      hospitalDoc.invService24 = val("invService24") === "yes";
    }
    await addDoc(collection(db, "hospitals"), hospitalDoc);

  } else if (accountType === "bloodbank") {
    // TASK 2: no storageCapacity — auto-calculated in dashboard
    const inv = {};
    bloodGroups.forEach(g => { inv[g] = intVal(`inv_${g.replace("+","pos").replace("-","neg")}`); });
    await addDoc(collection(db, "bloodBanks"), {
      ...base,
      bankName:  val("bankName"),
      licenceNo: val("bankLicence"),
      bankType:  val("bankType"),
      service24: val("service24") === "yes",
      inventory: inv
    });

  } else if (accountType === "society") {
    await addDoc(collection(db, "organizations"), {
      ...base,
      orgName:           val("orgName"),
      regNumber:         val("orgReg"),
      contactPerson:     val("contactPerson") || formData.fullName,
      orgType:           val("orgType"),
      primaryBloodGroup: val("primaryBloodGroup")
    });
  }
}

// ── Success screen ────────────────────────────────────────────
async function showSuccessScreen() {
  document.getElementById("formCard").style.display = "none";
  const s = document.getElementById("successScreen");
  s.classList.add("show");

  // Get sequential count from the role-specific collection
  const collectionMap = {
    individual: "donors",
    hospital:   "hospitals",
    bloodbank:  "bloodBanks",
    society:    "organizations"
  };
  let seqId = "#--";
  try {
    const { getCountFromServer, collection: col } = await import("https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js");
    const snap = await getCountFromServer(col(db, collectionMap[accountType]));
    seqId = `#${snap.data().count}`;
  } catch { /* fallback — leave as is */ }

  const config = {
    individual: { icon: "🩸", title: "You're a Donor!",          id: seqId, msg: "Thank you for registering as a blood donor. Your single donation can save up to 3 lives." },
    hospital:   { icon: "🏥", title: "Hospital Registered!",     id: seqId, msg: "Your hospital is now part of the LifeSave network. Awaiting admin approval — you'll be notified once approved." },
    bloodbank:  { icon: "🩸", title: "Blood Bank Registered!",   id: seqId, msg: "Your blood bank is registered. Awaiting admin approval — you'll be notified once approved." },
    society:    { icon: "🤝", title: "Organisation Registered!", id: seqId, msg: "Your organisation is registered. Awaiting admin approval — you'll be notified once approved." }
  };
  const c = config[accountType] || config.individual;
  document.getElementById("successIcon").textContent  = c.icon;
  document.getElementById("successTitle").textContent = c.title;
  document.getElementById("successMsg").textContent   = c.msg;
  document.getElementById("successId").textContent    = c.id;
}

window.goToDashboard = function () {
  // TASK 1: Non-individual types need admin approval before dashboard access
  if (accountType !== "individual") {
    window.location.href = "../index.html";
  } else {
    redirectByRole(accountType);
  }
};

// ── Password strength ─────────────────────────────────────────
document.getElementById("password").addEventListener("input", function () {
  const pw = this.value;
  const fill = document.getElementById("pwFill");
  const hint = document.getElementById("pwHint");
  let score = 0;
  if (pw.length >= 8)  score++;
  if (pw.length >= 12) score++;
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) score++;
  if (/\d/.test(pw))   score++;
  if (/[^a-zA-Z\d]/.test(pw)) score++;
  const colors = ["#ef4444","#f59e0b","#eab308","#84cc16","#22c55e"];
  const labels = ["Weak","Fair","Good","Strong","Very Strong"];
  fill.style.width      = `${Math.max(score * 20, pw.length > 0 ? 10 : 0)}%`;
  fill.style.background = colors[score - 1] || "#ef4444";
  hint.textContent      = pw.length >= 8 ? `✓ ${labels[score - 1] || "Weak"}` : "At least 8 characters";
  hint.style.color      = pw.length >= 8 ? colors[score - 1] : "var(--muted)";
});

function val(id)    { return document.getElementById(id)?.value || ""; }
function intVal(id) { return parseInt(document.getElementById(id)?.value) || 0; }
function redirectByRole(role) {
  const routes = {
    individual: "../dashboards/individual-donor.html",
    hospital:   "../dashboards/hospital-dashboard.html",
    bloodbank:  "../dashboards/bloodbank-admin.html",
    society:    "../dashboards/ngo_dashboard.html",
    admin:      "../dashboards/admin.html"
  };
  window.location.href = routes[role] || "../index.html";
}

buildSidebar();