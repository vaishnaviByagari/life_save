// ============================================================
//  pages/request.js
//  Blood request submission — handles form, validation,
//  Firestore save, compatibility hint, priority scoring
// ============================================================

import { auth, db }                                        from "../shared/firebase.js";
import { onAuthStateChanged, signOut }                      from "https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js";
import { addDoc, collection, doc, getDoc }                  from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";
import { showToast, getCompatibleDonors,
         getPriorityScore, geocodeAddress }                 from "../shared/utils.js";
import { handleEmergencyRequest, getNearestBanksForRequest } from "../shared/optimizer.js";

// ── State ──────────────────────────────────────────────────────
let currentUser   = null;
let selectedGroup = null;     // chosen blood group
let selectedUrgency = null;   // chosen urgency level


// ── Auth state — page works for guests too ─────────────────────
onAuthStateChanged(auth, async (user) => {
  currentUser = user;

  if (user) {
    // Show user chip, hide login link
    document.getElementById("userChip").textContent    = user.email.split("@")[0];
    document.getElementById("userChip").style.display  = "inline-flex";
    document.getElementById("loginLink").style.display = "none";
    document.getElementById("logoutBtn").style.display = "inline-flex";

    // Pre-fill hospital name if user is a hospital
    try {
      const snap = await getDoc(doc(db, "users", user.uid));
      if (snap.exists()) {
        const data = snap.data();
        if ((data.role === "hospital" || data.accountType === "hospital") && data.fullName) {
          document.getElementById("hospitalName").value = data.fullName;
        }
        if (data.city)     document.getElementById("reqCity").value     = data.city;
        if (data.district) document.getElementById("reqDistrict").value = data.district;
        if (data.state)    document.getElementById("reqState").value    = data.state;
        if (data.phone) document.getElementById("contactNumber").value = data.phone;
      }
    } catch { /* not critical */ }

  } else {
    document.getElementById("userChip").style.display  = "none";
    document.getElementById("loginLink").style.display = "inline-flex";
    document.getElementById("logoutBtn").style.display = "none";
  }
});


// ── Blood group selection ──────────────────────────────────────
window.selectBloodGroup = function (el) {
  document.querySelectorAll(".bg-option").forEach(o => o.classList.remove("selected"));
  el.classList.add("selected");
  selectedGroup = el.dataset.group;

  // Show compatibility hint
  showCompatHint(selectedGroup);
};

function showCompatHint(group) {
  const hint     = document.getElementById("compatHint");
  const donors   = getCompatibleDonors(group);

  hint.style.display = "block";
  hint.innerHTML = `
    💡 <strong>${group}</strong> can receive blood from:
    <strong>${donors.join(", ")}</strong>.
    ${group === "O-" ? " Note: O− is the universal donor and can only receive O−." : ""}
    ${group === "AB+" ? " AB+ is the universal receiver." : ""}
  `;
}


// ── Urgency selection ──────────────────────────────────────────
window.selectUrgency = function (el) {
  document.querySelectorAll(".urg-option").forEach(o => {
    o.className = "urg-option"; // reset
  });

  const urgency = el.dataset.urgency;
  el.classList.add(`selected-${urgency}`);
  selectedUrgency = urgency;

  // Show live priority score
  updatePriorityPanel(urgency);
};


// ── Live priority score panel ───────────────────────────────────
function updatePriorityPanel(urgency) {
  const panel    = document.getElementById("priorityPanel");
  const numEl    = document.getElementById("psNum");
  const titleEl  = document.getElementById("psTitle");
  const descEl   = document.getElementById("psDesc");
  const barEl    = document.getElementById("psBarFill");

  if (!panel) return;

  const baseScores = { critical: 1000, urgent: 500, routine: 100 };
  const baseScore  = baseScores[urgency] || 100;

  // Score at time of submission (age = 0 hrs)
  const displayScore = baseScore;

  // Bar width as % of max (1000)
  const pct = Math.round((displayScore / 1000) * 100);

  const labels = {
    critical: {
      title: "🔴 Critical Priority — Score: " + displayScore,
      desc:  "This request will appear at the TOP of the queue for all blood banks and donors. Immediate action expected."
    },
    urgent: {
      title: "🟠 Urgent Priority — Score: " + displayScore,
      desc:  "High priority. Shown near the top of the queue. Blood banks will respond within a few hours."
    },
    routine: {
      title: "🟢 Routine Priority — Score: " + displayScore,
      desc:  "Standard priority for scheduled procedures. Score increases over time if the request remains open."
    }
  };

  const info = labels[urgency];

  // Update elements
  numEl.textContent   = displayScore;
  titleEl.textContent = info.title;
  descEl.textContent  = info.desc;
  barEl.style.width   = pct + "%";

  // Apply colour class
  panel.className = `priority-panel show ${urgency}`;
}


// ── Form submission ────────────────────────────────────────────
window.submitRequest = async function () {
  // ── Must be logged in ──
  if (!currentUser) {
    showToast("Please log in to submit a blood request.", "error");
    window.location.href = "../index.html";
    return;
  }

  // ── Collect values ──
  const patientName    = document.getElementById("patientName").value.trim();
  const patientAge     = document.getElementById("patientAge").value;
  const patientGender  = document.getElementById("patientGender").value;
  const medicalReason  = document.getElementById("medicalReason").value.trim();
  const unitsRequired  = parseInt(document.getElementById("unitsRequired").value) || 1;
  const requiredBy     = document.getElementById("requiredBy").value;
  const requiredByTime = document.getElementById("requiredByTime").value;
  const hospitalName   = document.getElementById("hospitalName").value.trim();
  const contactNumber  = document.getElementById("contactNumber").value.trim();
  const city           = document.getElementById("reqCity").value.trim();
  const district       = document.getElementById("reqDistrict").value.trim();
  const state          = document.getElementById("reqState").value.trim();
  const notes          = document.getElementById("additionalNotes").value.trim();

  // ── Validation ──
  if (!patientName) {
    showToast("Please enter the patient's name.", "error"); return;
  }
  if (!selectedGroup) {
    showToast("Please select a blood group.", "error"); return;
  }
  if (!selectedUrgency) {
    showToast("Please select an urgency level.", "error"); return;
  }
  if (!hospitalName) {
    showToast("Please enter the hospital name.", "error"); return;
  }
  if (!contactNumber) {
    showToast("Please enter a contact number.", "error"); return;
  }
  if (!city) {
    showToast("Please enter the city.", "error"); return;
  }
  if (!medicalReason) {
    showToast("Please enter the medical reason.", "error"); return;
  }
  const bloodComponent = document.getElementById("bloodComponent").value;
  if (!bloodComponent) {
    showToast("Please select a component type.", "error"); return;
  }
  const ward = document.getElementById("ward").value;
  if (!ward) {
    showToast("Please select a department.", "error"); return;
  }

  const btn = document.getElementById("submitBtn");
  btn.disabled    = true;
  btn.textContent = "Submitting…";

  try {
    const now = new Date().toISOString();

    // Geocode city for map display later
    let latitude  = null;
    let longitude = null;

    const coords = await geocodeAddress(`${city}, ${state || ""}, India`);
    if (coords) {
      latitude  = coords.lat;
      longitude = coords.lon;
    }

    // Build request document
    const requestData = {
      // Patient — real name stored privately, masked ref shown publicly
      patientName,                              // kept for hospital's own records only
      patientAge:     patientAge ? parseInt(patientAge) : null,
      patientGender,
      medicalReason,

      // Blood
      bloodGroup:     selectedGroup,
      unitsRequired,
      bloodComponent,
      requiredBy:     requiredBy || null,
      requiredByTime: requiredByTime || null,

      // Urgency & priority
      urgency:        selectedUrgency,
      priorityScore:  getPriorityScore(selectedUrgency, now),

      // Hospital
      hospitalName,
      ward,
      contactNumber,
      city,
      district,
      state,
      latitude,
      longitude,

      // Notes & meta
      notes,
      status:         "open",
      requestedBy:    currentUser.uid,
      requestedAt:    now,
      updatedAt:      now
    };

    // Save to Firestore
    const docRef = await addDoc(collection(db, "bloodRequests"), requestData);

    // Log activity
    await addDoc(collection(db, "activity"), {
      type:      "blood_request_submitted",
      requestId: docRef.id,
      userId:    currentUser ? currentUser.uid : "guest",
      message:   `Blood request submitted: ${unitsRequired} unit(s) of ${selectedGroup} — ${capitalize(selectedUrgency)} — ${hospitalName}`,
      timestamp: now
    });

    // ── EMERGENCY PRIORITY HANDLER ────────────────────────────
    // For critical requests: immediately find the nearest source
    // and create an emergencyAllocations doc for staff to act on.
    const requestWithId = { ...requestData, id: docRef.id };
    if (selectedUrgency === "critical") {
      try {
        const emergResult = await handleEmergencyRequest(requestWithId);
        if (emergResult?.bestSource) {
          const src = emergResult.bestSource;
          showToast(
            `🚨 Emergency triggered! Nearest source: ${src.sourceName} (${src.distanceKm?.toFixed(1) ?? "?"}km)`,
            "error"
          );
        }
      } catch (e) {
        console.warn("Emergency handler error:", e);
      }
    }

    // ── AUTO MATCH: Find nearest banks with stock ──────────────
    // Show suggestions immediately in the success screen
    let nearestBanks = [];
    try {
      nearestBanks = await getNearestBanksForRequest(requestWithId);
    } catch (e) {
      console.warn("Nearest banks error:", e);
    }

    // Show success
    showSuccess(docRef.id, selectedGroup, selectedUrgency, nearestBanks);

  } catch (err) {
    console.error("Submit error:", err);
    showToast("Failed to submit request. Please try again.", "error");
    btn.disabled    = false;
    btn.textContent = "🚑 Submit Blood Request";
  }
};


// ── Show success screen ────────────────────────────────────────
function showSuccess(docId, bloodGroup, urgency, nearestBanks = []) {
  const formLayout = document.getElementById("formLayout");
  const success    = document.getElementById("successScreen");

  // Swap form for success inside the layout first col
  document.getElementById("requestFormCard").style.display = "none";
  success.classList.add("show");

  // Generate readable request ID
  const shortId = docId.substring(0, 6).toUpperCase();
  document.getElementById("requestIdBox").textContent = `REQ-${shortId}`;

  // Show priority badge on success if element exists
  const badge = document.getElementById("successPriorityBadge");
  if (badge) {
    const colours = { critical: "var(--red)", urgent: "var(--orange)", routine: "var(--green)" };
    const scores  = { critical: 1000, urgent: 500, routine: 100 };
    badge.innerHTML = `
      <span style="
        display:inline-flex;align-items:center;gap:8px;
        background:${colours[urgency] || "#888"};color:#fff;
        padding:6px 16px;border-radius:20px;font-size:0.82rem;font-weight:700;
      ">
        ⚡ Priority Score: ${scores[urgency] || 100} pts — ${urgency.charAt(0).toUpperCase()+urgency.slice(1)}
      </span>`;
  }

  // ── Auto-matched nearest blood banks ──────────────────────
  const banksBox = document.getElementById("nearestBanksBox");
  if (banksBox) {
    if (nearestBanks.length === 0) {
      banksBox.innerHTML = `
        <div style="font-size:0.82rem;color:var(--muted);margin-top:12px;">
          No blood banks with matching stock found nearby.
          <a href="../pages/nearest-banks.html" style="color:var(--red);">Search manually →</a>
        </div>`;
    } else {
      banksBox.innerHTML = `
        <div style="margin-top:16px;">
          <div style="font-weight:700;font-size:0.88rem;margin-bottom:8px;">
            🧠 Auto-Matched Sources (by optimizer score)
          </div>
          ${nearestBanks.slice(0, 3).map((s, i) => `
            <div style="display:flex;align-items:center;gap:10px;padding:10px;margin-bottom:6px;
              background:${i===0?'#f0faf5':'#fafafa'};border:1px solid ${i===0?'#a8d5b5':'var(--border)'};
              border-radius:8px;font-size:0.82rem;">
              <span style="font-weight:800;color:${i===0?'#1A7A4A':'#888'};width:18px;">${i+1}</span>
              <div style="flex:1;">
                <div style="font-weight:600;">${s.sourceName}</div>
                <div style="color:var(--muted);">
                  ${s.bloodGroup} · ${s.availableUnits}u · 📍 ${s.distanceKm?.toFixed(1)??'?'}km
                  ${s.phone ? ` · 📞 ${s.phone}` : ''}
                </div>
              </div>
              <span style="font-size:0.75rem;font-weight:700;color:${i===0?'#1A7A4A':'#888'};">
                ${Math.round(s.score * 100)}%
              </span>
            </div>`).join('')}
          <a href="../pages/nearest-banks.html" class="btn btn-outline btn-sm"
            style="margin-top:6px;text-decoration:none;display:inline-block;">
            🗺️ View all blood banks
          </a>
        </div>`;
    }
  }

  showToast(
    urgency === "critical"
      ? "🔴 Critical request submitted — blood banks notified immediately!"
      : "✅ Blood request submitted successfully.",
    urgency === "critical" ? "error" : "success"
  );
}


// ── Submit another ─────────────────────────────────────────────
window.submitAnother = function () {
  // Reset form state
  selectedGroup   = null;
  selectedUrgency = null;

  document.querySelectorAll(".bg-option").forEach(o => o.classList.remove("selected"));
  document.querySelectorAll(".urg-option").forEach(o => o.className = "urg-option");
  document.getElementById("compatHint").style.display = "none";

  // Reset priority panel
  const pp = document.getElementById("priorityPanel");
  if (pp) pp.className = "priority-panel";

  // Clear all inputs
  const inputs = document.querySelectorAll(
    "#requestFormCard input, #requestFormCard select, #requestFormCard textarea"
  );
  inputs.forEach(i => { i.value = ""; });
  document.getElementById("unitsRequired").value = "1";

  // Show form, hide success
  document.getElementById("requestFormCard").style.display = "block";
  document.getElementById("successScreen").classList.remove("show");

  const btn = document.getElementById("submitBtn");
  btn.disabled    = false;
  btn.textContent = "🚑 Submit Blood Request";

  window.scrollTo({ top: 0, behavior: "smooth" });
};


// ── Set minimum date to today ──────────────────────────────────
document.getElementById("requiredBy").min = new Date().toISOString().split("T")[0];


// ── Logout ─────────────────────────────────────────────────────
document.getElementById("logoutBtn").addEventListener("click", async () => {
  await signOut(auth);
  document.getElementById("userChip").style.display  = "none";
  document.getElementById("loginLink").style.display = "inline-flex";
  document.getElementById("logoutBtn").style.display = "none";
  showToast("Logged out.", "info");
});


// ── Helper ────────────────────────────────────────────────────
function capitalize(str) {
  return str ? str.charAt(0).toUpperCase() + str.slice(1) : "";
}

// ── Back to Dashboard / Home ───────────────────────────────────
window.goBackHome = async function () {
  if (!currentUser) { window.location.href = "../index.html"; return; }
  try {
    const snap = await getDoc(doc(db, "users", currentUser.uid));
    const data = snap.exists() ? snap.data() : null;
    const role = data?.role ?? data?.accountType;
    const routes = {
      hospital:   "../dashboards/hospital-dashboard.html",
      individual: "../dashboards/individual-donor.html",
      bloodbank:  "../dashboards/bloodbank-admin.html",
      society:    "../dashboards/ngo_dashboard.html",
      admin:      "../dashboards/admin.html"
    };
    window.location.href = routes[role] ?? "../index.html";
  } catch {
    window.location.href = "../index.html";
  }
};