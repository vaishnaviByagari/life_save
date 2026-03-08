// ============================================================
//  dashboards/bloodbank-admin.js
//  Blood Bank & NGO/Society dashboard.
//  Sections: Overview · Inventory · Nearby Requests · Donors · Profile
// ============================================================

import { auth, db } from "../shared/firebase.js";
import { signOut, onAuthStateChanged }
  from "https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js";
import { doc, getDoc, getDocs, addDoc, updateDoc,
         collection, query, where, limit }
  from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";
import { showToast, formatDate, getDistanceKm,
         getCompatibleDonors, getPriorityScore,
         checkDonorEligibility, getExpiryLabel }
  from "../shared/utils.js";
import { runAllocationOptimizer, deductInventory,
         scanAndRemoveExpiredUnits, getExpiryStatus }
  from "../shared/optimizer.js";
import { renderHorizBar, renderLineChart, renderAreaChart,
         renderStackedBar, buildTimeSeries, buildMonthlySeries }
  from "../shared/charts.js";
import { classifyInventoryExpiry }
  from "../shared/matching_engine.js";

// ── State ─────────────────────────────────────────────────────
let currentUser   = null;
let userData      = null;
let bankDocId     = null;
let bankData      = null;
let pendingFulfil = null;

const BLOOD_GROUPS = ["A+","A-","B+","B-","O+","O-","AB+","AB-"];
const NEARBY_KM    = 50;

// ── Auth Guard ─────────────────────────────────────────────────
onAuthStateChanged(auth, async (user) => {
  if (!user) { window.location.href = "../index.html"; return; }
  currentUser = user;
  try {
    const snap = await getDoc(doc(db, "users", user.uid));
    if (!snap.exists()) { window.location.href = "../index.html"; return; }
    userData = snap.data();
    const role   = userData.role ?? userData.accountType;
    const status = userData.status ?? "approved";

    if (role !== "bloodbank" && role !== "society") {
      redirectByRole(role); return;
    }

    // Block access if registration incomplete or not yet approved by admin
    if (status === "pending_setup") {
      window.location.href = "../auth/signup.html";
      return;
    }
    if (status === "pending_approval" || status === "rejected") {
      await signOut(auth);
      window.location.href = "../index.html";
      return;
    }

    userData.role = role;
    initDashboard();
  } catch { window.location.href = "../index.html"; }
});

// ── Init ───────────────────────────────────────────────────────
async function initDashboard() {
  document.getElementById("loadingScreen").style.display   = "none";
  document.getElementById("dashboardLayout").style.display = "grid";

  const name = userData.fullName || currentUser.email.split("@")[0];
  document.getElementById("sidebarName").textContent   = name;
  document.getElementById("sidebarAvatar").textContent = name.charAt(0).toUpperCase();

  if (userData.role === "society") {
    const label = document.getElementById("sidebarRoleLabel");
    if (label) label.textContent = "🤝 NGO / Society";
  }

  await loadBankRecord();
  await loadStats();
  await loadOverviewInventory();
  await loadOverviewRequests();
}

// ── Load bank/org record ────────────────────────────────────────
async function loadBankRecord() {
  try {
    const colName = userData.role === "society" ? "organizations" : "bloodBanks";
    const q    = query(collection(db, colName), where("userId","==",currentUser.uid), limit(1));
    const snap = await getDocs(q);
    if (!snap.empty) { bankDocId = snap.docs[0].id; bankData = snap.docs[0].data(); }
  } catch(err) { console.error("Bank record error:", err); }
}

// ── Stats ──────────────────────────────────────────────────────
async function loadStats() {
  try {
    const inv = bankData?.inventory || {};
    const totalUnits     = Object.values(inv).reduce((s,v) => s+(v||0), 0);
    const criticalGroups = BLOOD_GROUPS.filter(g => (inv[g]||0) <= 5).length;

    const reqSnap = await getDocs(
      query(collection(db,"bloodRequests"), where("status","==","open"), limit(200))
    );
    const myLat = bankData?.latitude || userData?.latitude;
    const myLng = bankData?.longitude || userData?.longitude;
    let openNearby = 0;
    reqSnap.docs.forEach(d => {
      const r = d.data();
      if (!myLat || !myLng) { openNearby++; return; }
      const dist = (r.latitude && r.longitude)
        ? getDistanceKm(myLat, myLng, r.latitude, r.longitude) : 0;
      if (dist <= NEARBY_KM) openNearby++;
    });

    const today = new Date().toISOString().split("T")[0];
    const fulSnap = await getDocs(
      query(collection(db,"bloodRequests"), where("fulfilledBy","==",currentUser.uid), limit(100))
    );
    const fulfilledToday = fulSnap.docs.filter(d =>
      (d.data().fulfilledAt||"").startsWith(today)
    ).length;

    document.getElementById("statTotalUnits").textContent = totalUnits;
    document.getElementById("statCritical").textContent   = criticalGroups;
    document.getElementById("statOpenReqs").textContent   = openNearby;
    document.getElementById("statFulfilled").textContent  = fulfilledToday;
  } catch(err) { console.error("Stats error:", err); }
}

// ══ INVENTORY ══════════════════════════════════════════════════

async function loadOverviewInventory() {
  const container = document.getElementById("overviewInventory");
  if (!container) return;
  renderInventoryCards(container, bankData?.inventory || {}, true);
  renderInventoryChart("overviewChart", bankData?.inventory || {});

  // ── Horizontal bar chart for full inventory view ──
  const horizEl = document.getElementById("invHorizBar");
  if (horizEl) {
    const inv = bankData?.inventory || {};
    renderHorizBar(horizEl,
      ["A+","A-","B+","B-","O+","O-","AB+","AB-"].map(g=>({ label:g, value:inv[g]||0 }))
    );
  }

  // ── Incoming vs Outgoing area chart ──
  await _renderFlowChart();

  // ── Expiry stacked bar ──
  _renderExpiryChart();
}

async function _renderFlowChart() {
  const el = document.getElementById("bbFlowChart");
  if (!el) return;
  try {
    // Fulfilled requests (outgoing blood)
    const outSnap = await getDocs(
      query(collection(db,"bloodRequests"), where("fulfilledBy","==",currentUser.uid), limit(200))
    );
    const incoming = buildTimeSeries(
      (bankData?.donations || []).map(d=>({createdAt:d})), "createdAt", 14
    );
    const outgoing = buildTimeSeries(outSnap.docs.map(d=>d.data()), "fulfilledAt", 14);

    renderLineChart(el, [
      { label:"Units In (donations)", color:"#1A7A4A", points: incoming },
      { label:"Units Out (fulfilled)", color:"#C8102E", points: outgoing }
    ], { height:160 });
  } catch(e) {
    el.innerHTML = `<div style="font-size:0.8rem;color:#bbb;text-align:center;padding:20px;">No flow data yet</div>`;
  }
}

function _renderExpiryChart() {
  const el = document.getElementById("bbExpiryChart");
  if (!el) return;
  const inv   = bankData?.inventory || {};
  const dates = bankData?.collectionDates || {};

  // Use matching_engine for proper expiry classification
  const classified = classifyInventoryExpiry(inv, dates);

  if (!classified.length) {
    el.innerHTML = `<div style="font-size:0.8rem;color:#bbb;text-align:center;padding:12px;">
      Set collection dates per blood group to enable expiry tracking.
    </div>`;
    return;
  }

  // Show expiry status bars
  el.innerHTML = classified.map(item=>{
    const color = item.status==="expired"?"#666":item.status==="critical"?"#C8102E":item.status==="warning"?"#B85C00":"#1A7A4A";
    const label = item.status==="expired"?"Expired":item.daysLeft<=3?`${item.daysLeft}d left`:item.daysLeft<=7?`${item.daysLeft}d left`:">7 days";
    return `<div style="display:flex;align-items:center;gap:8px;margin-bottom:8px;">
      <span style="font-size:0.77rem;font-weight:700;color:${color};width:30px;text-align:right;">${item.group}</span>
      <div style="flex:1;background:#f0f0f0;border-radius:20px;height:12px;position:relative;overflow:hidden;">
        <div style="height:100%;width:${Math.min((item.units/Math.max(...classified.map(c=>c.units),1))*100,100)}%;background:${color};border-radius:20px;"></div>
      </div>
      <span style="font-size:0.75rem;width:28px;text-align:right;font-weight:700;color:${color};">${item.units}</span>
      <span style="font-size:0.7rem;color:${color};min-width:52px;text-align:right;font-weight:600;">${label}</span>
    </div>`;
  }).join("") +
  `<div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:8px;font-size:0.71rem;">
    <span style="color:#C8102E;">⬤ &lt;3 days</span>
    <span style="color:#B85C00;">⬤ &lt;7 days</span>
    <span style="color:#1A7A4A;">⬤ &gt;7 days</span>
    <span style="color:#666;">⬤ Expired</span>
  </div>`;
}

window.loadInventory = async function() {
  const grid = document.getElementById("inventoryGrid");
  if (!grid) return;
  await loadBankRecord();
  const inv = bankData?.inventory || {};
  renderInventoryCards(grid, inv, false);
  renderInventoryChart("inventoryChartFull", inv);
};

function renderInventoryCards(container, inv, compact) {
  container.innerHTML = BLOOD_GROUPS.map(g => {
    const units  = inv[g] || 0;
    const status = units <= 5 ? "critical" : units <= 20 ? "low" : "ok";
    const label  = units <= 5 ? "⚠️ Critical" : units <= 20 ? "📉 Low" : "✅ OK";
    return `
      <div class="inv-card ${status}">
        <div class="inv-blood-label">${g}</div>
        <div class="inv-units">${units}</div>
        <div class="inv-label">units available</div>
        <span class="inv-status ${status}">${label}</span>
        ${!compact ? `
          <div style="display:flex;gap:6px;margin-top:var(--gap-sm);">
            <button class="btn btn-outline inv-edit-btn"
              onclick="openEditInventoryModal('${g}',${units})">✏️ Edit</button>
          </div>` : ""}
      </div>`;
  }).join("");
}

function renderInventoryChart(containerId, inv) {
  const el = document.getElementById(containerId);
  if (!el) return;
  const max = Math.max(...BLOOD_GROUPS.map(g => inv[g]||0), 1);
  const colors = {
    "A+":"#C8102E","A-":"#E05070","B+":"#2962FF","B-":"#6699FF",
    "O+":"#1A7A4A","O-":"#44BB88","AB+":"#B85C00","AB-":"#DDAA55"
  };
  el.innerHTML = `
    <div style="display:flex;align-items:flex-end;gap:10px;height:130px;padding:8px 0;">
      ${BLOOD_GROUPS.map(g => {
        const u = inv[g]||0;
        return `
          <div style="flex:1;display:flex;flex-direction:column;align-items:center;gap:4px;">
            <span style="font-size:0.7rem;font-weight:700;">${u}</span>
            <div style="width:100%;background:${colors[g]};border-radius:4px 4px 0 0;
              height:${Math.max((u/max)*110,u>0?4:0)}px;opacity:0.85;"></div>
            <span style="font-size:0.72rem;font-weight:700;color:${colors[g]};">${g}</span>
          </div>`;
      }).join("")}
    </div>
    <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin-top:8px;">
      ${BLOOD_GROUPS.map(g => {
        const u = inv[g]||0;
        const dot = u<=5?"var(--red)":u<=20?"var(--orange)":"var(--green)";
        return `
          <div style="background:#fafafa;border:1px solid var(--border);border-radius:8px;
            padding:6px 8px;display:flex;align-items:center;gap:6px;">
            <div style="width:8px;height:8px;border-radius:50%;background:${dot};"></div>
            <span style="font-size:0.75rem;font-weight:600;">${g}</span>
            <span style="font-size:0.75rem;color:var(--muted);margin-left:auto;">${u}u</span>
          </div>`;
      }).join("")}
    </div>`;
}

// ── Edit Inventory Modal ───────────────────────────────────────
window.openEditInventoryModal = function(bloodGroup, currentUnits) {
  document.getElementById("editBloodGroup").textContent    = bloodGroup;
  document.getElementById("editCurrentUnits").textContent  = currentUnits;
  document.getElementById("editUnitsInput").value          = currentUnits;
  document.getElementById("editAction").value              = "set";
  document.getElementById("editBankGroup").value           = bloodGroup;
  document.getElementById("editInventoryModal").classList.add("open");
};

window.confirmEditInventory = async function() {
  const group    = document.getElementById("editBankGroup").value;
  const action   = document.getElementById("editAction").value;
  const inputVal = parseInt(document.getElementById("editUnitsInput").value);
  const btn      = document.getElementById("editInventoryBtn");

  if (isNaN(inputVal) || inputVal < 0) {
    showToast("Please enter a valid number.", "error"); return;
  }

  btn.disabled = true; btn.textContent = "Saving…";
  try {
    await loadBankRecord();
    const colName = userData.role === "society" ? "organizations" : "bloodBanks";
    const inv     = { ...(bankData?.inventory || {}) };
    let newUnits;
    if (action === "add")    newUnits = (inv[group]||0) + inputVal;
    else if (action === "remove") newUnits = Math.max((inv[group]||0) - inputVal, 0);
    else newUnits = inputVal;
    inv[group] = newUnits;

    if (bankDocId) {
      await updateDoc(doc(db, colName, bankDocId), { inventory: inv, updatedAt: new Date().toISOString() });
    }
    await addDoc(collection(db,"activity"), {
      type: "inventory_updated", userId: currentUser.uid,
      message: `Inventory updated: ${group} → ${newUnits} units (${action})`,
      timestamp: new Date().toISOString()
    });

    if (!bankData) bankData = {};
    bankData.inventory = inv;

    showToast(`✅ ${group} updated to ${newUnits} units.`, "success");
    closeModal("editInventoryModal");
    await loadStats();
    await loadOverviewInventory();
    if (document.getElementById("section-inventory")?.style.display !== "none") {
      window.loadInventory();
    }
  } catch(err) { showToast("Error: " + err.message, "error"); }
  finally { btn.disabled = false; btn.textContent = "Save Changes"; }
};

// ══ REQUESTS ══════════════════════════════════════════════════

async function loadOverviewRequests() {
  await loadIncomingRequests("overviewRequests", true);
}

window.loadRequests = async function() {
  await loadIncomingRequests("requestsList", false);
};

async function loadIncomingRequests(containerId, preview) {
  const container = document.getElementById(containerId);
  if (!container) return;
  container.innerHTML = `<div class="loading-screen"><div class="spinner"></div></div>`;

  try {
    const myLat = bankData?.latitude  || userData?.latitude;
    const myLng = bankData?.longitude || userData?.longitude;
    const inv   = bankData?.inventory || {};

    const snap = await getDocs(
      query(collection(db,"bloodRequests"), where("status","==","open"), limit(200))
    );
    let requests = snap.docs.map(d => ({ id: d.id, ...d.data() }));

    requests = requests.map(r => ({
      ...r,
      distanceKm: (r.latitude && r.longitude && myLat && myLng)
        ? getDistanceKm(myLat, myLng, r.latitude, r.longitude) : null
    }));
    if (myLat && myLng) {
      requests = requests.filter(r => r.distanceKm === null || r.distanceKm <= NEARBY_KM);
    }
    requests.sort((a,b) =>
      getPriorityScore(b.urgency, b.requestedAt) - getPriorityScore(a.urgency, a.requestedAt)
    );

    const shown = preview ? requests.slice(0, 4) : requests;

    if (!shown.length) {
      container.innerHTML = `<div class="empty-state"><div class="empty-icon">✅</div><p>No open blood requests nearby.</p></div>`;
      return;
    }

    container.innerHTML = shown.map(r => {
      const urg      = r.urgency || "routine";
      const distText = r.distanceKm != null ? `${r.distanceKm.toFixed(1)} km` : (r.city||"—");
      const myStock  = inv[r.bloodGroup] || 0;
      const canFulfil = myStock >= (r.unitsRequired || 1);
      return `
        <div class="request-card ${urg}" style="margin-bottom:var(--gap-md);">
          <div class="blood-pill">${r.bloodGroup||"?"}</div>
          <div class="req-info">
            <div class="req-title">
              ${r.hospitalName||"Hospital"} — ${r.unitsRequired||1} unit(s) of ${r.bloodComponent||"Whole Blood"}
            </div>
            <div class="req-meta">
              <span>📍 ${distText}</span>
              <span>🏥 ${r.city||"—"}, ${r.state||"—"}</span>
              <span>📅 ${formatDate(r.requestedAt)}</span>
              <span>🩸 Your ${r.bloodGroup||"?"} stock: <strong>${myStock} units</strong></span>
            </div>
          </div>
          <div class="req-actions">
            <span class="urgency-${urg}">${capitalize(urg)}</span>
            ${canFulfil
              ? `<button class="btn btn-primary btn-sm"
                  onclick="openFulfilModal('${r.id}','${r.bloodGroup}',${r.unitsRequired||1},'${(r.hospitalName||"").replace(/'/g,"\\'")}',${myStock})">
                  ✅ Fulfil
                </button>`
              : `<span class="badge badge-orange" style="font-size:0.72rem;">⚠️ Low stock</span>`}
          </div>
        </div>`;
    }).join("") +
    (preview && requests.length > 4
      ? `<p style="text-align:center;padding:8px 0;font-size:0.82rem;color:var(--muted);">
           <a href="#" onclick="showSection('requests')">+${requests.length-4} more →</a></p>`
      : "");
  } catch(err) {
    container.innerHTML = `<div class="alert alert-error">Error: ${err.message}</div>`;
  }
}

// ── Fulfil Modal ───────────────────────────────────────────────
window.openFulfilModal = function(requestId, bloodGroup, unitsRequired, hospitalName, myStock) {
  pendingFulfil = { requestId, bloodGroup, unitsRequired, hospitalName };
  document.getElementById("fulfillReqId").textContent    = requestId.substring(0,8).toUpperCase();
  document.getElementById("fulfillBlood").textContent    = bloodGroup;
  document.getElementById("fulfillUnits").textContent    = `${unitsRequired} unit(s)`;
  document.getElementById("fulfillAvail").textContent    = `${myStock} units`;
  document.getElementById("fulfillHospital").textContent = hospitalName;
  document.getElementById("fulfillModal").classList.add("open");
};

window.confirmFulfil = async function() {
  if (!pendingFulfil) return;
  const { requestId, bloodGroup, unitsRequired, hospitalName } = pendingFulfil;
  try {
    await loadBankRecord();
    const colName  = userData.role === "society" ? "organizations" : "bloodBanks";
    const inv      = { ...(bankData?.inventory || {}) };
    const current  = inv[bloodGroup] || 0;
    if (current < unitsRequired) {
      showToast(`❌ Insufficient ${bloodGroup} stock (${current} units available).`, "error");
      closeModal("fulfillModal"); return;
    }
    const now = new Date().toISOString();
    inv[bloodGroup] = current - unitsRequired;
    await updateDoc(doc(db, colName, bankDocId), { inventory: inv, updatedAt: now });
    bankData.inventory = inv;
    await updateDoc(doc(db,"bloodRequests",requestId), {
      status: "fulfilled", fulfilledBy: currentUser.uid, fulfilledAt: now,
      fulfilledByName: bankData?.bankName || bankData?.orgName || userData?.fullName || "Blood Bank",
      updatedAt: now
    });
    await addDoc(collection(db,"activity"), {
      type: "request_fulfilled", userId: currentUser.uid, requestId,
      message: `Fulfilled ${unitsRequired} unit(s) of ${bloodGroup} for ${hospitalName}`,
      timestamp: now
    });
    showToast(`✅ Fulfilled! ${unitsRequired}u of ${bloodGroup} deducted.`, "success");
    closeModal("fulfillModal");
    pendingFulfil = null;
    await loadStats();
    await loadOverviewInventory();
    await loadOverviewRequests();
    if (document.getElementById("section-requests")?.style.display !== "none") window.loadRequests();
  } catch(err) { showToast("Error: " + err.message, "error"); }
};

// ══ DONORS ════════════════════════════════════════════════════

window.loadDonorContacts = async function() {
  const container = document.getElementById("donorContactList");
  const groupFilt = document.getElementById("contactGroupFilter")?.value || "";
  if (!container) return;
  container.innerHTML = `<div class="loading-screen"><div class="spinner"></div></div>`;
  try {
    // Fetch all donors — available is stored as boolean true OR string "yes" depending on signup path
    const snap = await getDocs(query(collection(db,"donors"), limit(400)));
    let donors = snap.docs.map(d => ({ id: d.id, ...d.data() }))
      // normalise: treat both true and "yes" as available
      .filter(d => d.available === true || d.available === "yes");
    if (groupFilt) {
      const compat = getCompatibleDonors(groupFilt);
      donors = donors.filter(d => compat.includes(d.bloodGroup));
    }
    if (!donors.length) {
      container.innerHTML = `<div class="empty-state"><div class="empty-icon">👥</div>
        <p>No eligible donors found${groupFilt ? ` for ${groupFilt}` : ""}.</p></div>`;
      return;
    }
    const rows = donors.map(d => {
      const { eligible, reason, nextDate } = checkDonorEligibility(d.lastDonation);
      const nextStr = nextDate ? formatDate(nextDate.toISOString()) : "";
      return `
        <tr style="border-bottom:1px solid var(--border);">
          <td style="padding:10px 12px;"><strong>${d.name||"Donor"}</strong><br/>
            <span style="font-size:0.75rem;color:var(--muted);">${d.city||"—"}</span></td>
          <td style="padding:10px 12px;">
            <span class="blood-pill" style="width:auto;padding:2px 10px;">${d.bloodGroup||"?"}</span></td>
          <td style="padding:10px 12px;">${d.phone||"—"}</td>
          <td style="padding:10px 12px;">${formatDate(d.lastDonation)}</td>
          <td style="padding:10px 12px;" title="${reason}">
            <span class="badge ${eligible?"badge-green":"badge-orange"}">
              ${eligible?"✅ Eligible":`⏳ ${nextStr}`}</span></td>
          <td style="padding:10px 12px;">
            ${d.phone && eligible
              ? `<a href="tel:${d.phone}" class="btn btn-outline btn-sm">📞 Call</a>`
              : d.phone
                ? `<span style="color:var(--muted);font-size:0.78rem;">Not eligible yet</span>`
                : `<span style="color:var(--muted);font-size:0.78rem;">No phone</span>`}</td>
        </tr>`;
    }).join("");
    container.innerHTML = `
      <div style="overflow-x:auto;">
        <table style="width:100%;border-collapse:collapse;font-size:0.85rem;">
          <thead>
            <tr style="background:var(--bg);font-size:0.75rem;text-transform:uppercase;letter-spacing:0.5px;">
              <th style="padding:10px 12px;text-align:left;">Name</th>
              <th style="padding:10px 12px;text-align:left;">Group</th>
              <th style="padding:10px 12px;text-align:left;">Phone</th>
              <th style="padding:10px 12px;text-align:left;">Last Donation</th>
              <th style="padding:10px 12px;text-align:left;">Eligibility</th>
              <th style="padding:10px 12px;text-align:left;">Action</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
      <p style="font-size:0.78rem;color:var(--muted);margin-top:8px;">${donors.length} donor(s) shown</p>`;
  } catch(err) {
    container.innerHTML = `<div class="alert alert-error">${err.message}</div>`;
  }
};

// ══ PROFILE ═══════════════════════════════════════════════════

function loadProfile() {
  const container = document.getElementById("profileFields");
  if (!container) return;
  const d = bankData || {};
  const isNGO = userData?.role === "society";
  const fields = [
    { label: "Organisation Name",  value: d.bankName || d.orgName || userData?.fullName || "—" },
    { label: "Type",               value: isNGO ? (d.orgType||"NGO/Society") : (d.bankType||"—") },
    { label: "Licence / Reg. No.", value: d.licenceNo || d.regNumber || "—" },
    ...(!isNGO ? [
      { label: "Storage Capacity", value: d.storageCapacity ? `${d.storageCapacity} units` : "—" },
      { label: "24-Hr Service",    value: d.service24 ? "✅ Yes" : "No" }
    ] : []),
    { label: "Contact Person",     value: userData?.fullName || "—" },
    { label: "Email",              value: userData?.email || "—" },
    { label: "Phone",              value: userData?.phone || "—" },
    { label: "City",               value: userData?.city || "—" },
    { label: "State",              value: userData?.state || "—" },
    { label: "Account Status",     value: capitalize(userData?.status || "approved") },
    { label: "Member Since",       value: formatDate(userData?.createdAt) }
  ];
  container.innerHTML = fields.map(f => `
    <div class="profile-field">
      <span class="field-label">${f.label}</span>
      <span class="field-value">${f.value}</span>
    </div>`).join("");
}

// ══ SECTION NAVIGATION ════════════════════════════════════════

const SECTION_TITLES = {
  overview:  "Overview",
  inventory: "Blood Inventory",
  requests:  "Nearby Requests",
  donors:    "Eligible Donors",
  camps:     "Donation Camps",
  profile:   "Organisation Profile"
};

window.showSection = function(name) {
  Object.keys(SECTION_TITLES).forEach(s => {
    const el = document.getElementById(`section-${s}`);
    if (el) { el.style.display = "none"; el.classList.remove("active"); }
  });
  const active = document.getElementById(`section-${name}`);
  if (active) { active.style.display = "block"; active.classList.add("active"); }
  document.querySelectorAll(".nav-item").forEach(el =>
    el.classList.toggle("active", el.dataset.section === name)
  );
  document.getElementById("topbarTitle").textContent = SECTION_TITLES[name] || name;
  if (name === "inventory") window.loadInventory();
  if (name === "requests")  window.loadRequests();
  if (name === "donors")    window.loadDonorContacts();
  if (name === "camps")     window.loadCamps();
  if (name === "profile")   loadProfile();
  if (name === "optimizer") loadOptimizerView();
};

// ══ OPTIMIZER VIEW ════════════════════════════════════════════
// Ranked view of all open requests, scored by compatibility,
// distance, urgency, and stock availability.

async function loadOptimizerView() {
  const container = document.getElementById("optimizerResults");
  if (!container) return;

  container.innerHTML = `<div class="loading-screen"><div class="spinner"></div></div>`;

  try {
    const snap = await getDocs(
      query(collection(db, "bloodRequests"), where("status", "==", "open"), limit(200))
    );

    const myLat = bankData?.latitude  || userData?.latitude;
    const myLng = bankData?.longitude || userData?.longitude;
    const inv   = bankData?.inventory || {};

    let requests = snap.docs.map(d => ({ id: d.id, ...d.data() }));

    // Attach distance
    requests = requests.map(r => ({
      ...r,
      distanceKm: (r.latitude && r.longitude && myLat && myLng)
        ? getDistanceKm(myLat, myLng, r.latitude, r.longitude) : null
    }));

    // Sort by priority score (urgency + age)
    requests.sort((a, b) =>
      getPriorityScore(b.urgency, b.requestedAt) - getPriorityScore(a.urgency, a.requestedAt)
    );

    if (!requests.length) {
      container.innerHTML = `<div class="empty-state"><div class="empty-icon">✅</div><p>No open requests — all clear!</p></div>`;
      return;
    }

    let html = `
      <div style="margin-bottom:var(--gap-lg);">
        <div class="card-title">🧠 Optimizer View — ${requests.length} open request(s)</div>
        <p style="font-size:0.82rem;color:var(--muted);margin-top:4px;">
          Requests are ranked by urgency + age. Your stock match is shown for each.
        </p>
        ${myLat && myLng ? "" : `
          <div style="background:#fff8e1;border:1px solid #ffd54f;border-radius:8px;padding:10px;margin-top:8px;font-size:0.82rem;">
            ⚠️ Your location is not set — distance sorting unavailable. Update your profile.
          </div>`}
      </div>`;

    for (const r of requests) {
      const { compatible, myStock } = _checkBankCanFulfil(r, inv);
      const urg    = r.urgency || "routine";
      const distTx = r.distanceKm != null ? `${r.distanceKm.toFixed(1)} km` : r.city || "—";
      const score  = getPriorityScore(r.urgency, r.requestedAt);

      html += `
        <div class="request-card ${urg}" style="margin-bottom:var(--gap-md);">
          <div class="blood-pill">${r.bloodGroup||"?"}</div>
          <div class="req-info">
            <div class="req-title">
              ${r.hospitalName||"Hospital"} — ${r.unitsRequired||1} unit(s) of ${r.bloodComponent||"Whole Blood"}
            </div>
            <div class="req-meta">
              <span>📍 ${distTx}</span>
              <span>📅 ${formatDate(r.requestedAt)}</span>
              <span>⚡ Priority: <strong>${Math.round(score)}</strong></span>
              ${compatible
                ? `<span style="color:var(--green);font-weight:600;">✅ Your ${r.bloodGroup} stock: ${myStock}u</span>`
                : `<span style="color:var(--red);">❌ Insufficient stock (${myStock}u / ${r.unitsRequired||1} needed)</span>`}
            </div>
          </div>
          <div class="req-actions">
            <span class="urgency-${urg}">${capitalize(urg)}</span>
            ${compatible
              ? `<button class="btn btn-primary btn-sm"
                  onclick="openFulfilModal('${r.id}','${r.bloodGroup}',${r.unitsRequired||1},'${(r.hospitalName||"").replace(/'/g,"\\'")}',${myStock})">
                  ✅ Fulfil
                </button>`
              : `<span class="badge badge-orange" style="font-size:0.72rem;">⚠️ Low stock</span>`}
          </div>
        </div>`;
    }

    container.innerHTML = html;
  } catch (err) {
    container.innerHTML = `<div class="alert alert-error">Error: ${err.message}</div>`;
  }
}

function _checkBankCanFulfil(request, inv) {
  const { getCompatibleDonors: compatFrom } = window; // we need the same compat map
  // Check exact match first, then compatible groups
  const exactStock = inv[request.bloodGroup] || 0;
  if (exactStock >= (request.unitsRequired || 1)) {
    return { compatible: true, myStock: exactStock };
  }
  return { compatible: false, myStock: exactStock };
}

// ── Expiry scan ───────────────────────────────────────────────
window.runExpiryScan = async function() {
  if (!bankDocId) { showToast("No bank record found.", "error"); return; }

  const colName  = userData.role === "society" ? "organizations" : "bloodBanks";
  const inv      = bankData?.inventory || {};
  const dates    = bankData?.collectionDates || {};

  const { removed, nearExpiry } = await scanAndRemoveExpiredUnits(bankDocId, inv, dates);

  const expiryContainer = document.getElementById("expiryScanResult");
  if (!expiryContainer) return;

  if (removed.length === 0 && nearExpiry.length === 0) {
    expiryContainer.innerHTML = `
      <div style="background:#e8f5e9;border:1px solid #a5d6a7;border-radius:8px;padding:12px;font-size:0.85rem;margin-top:12px;">
        ✅ All blood units are within expiry dates.
      </div>`;
    return;
  }

  let html = "";
  if (removed.length > 0) {
    html += `
      <div style="background:#ffebee;border:1px solid #ef9a9a;border-radius:8px;padding:12px;margin-top:12px;font-size:0.85rem;">
        <strong>⚠️ Expired units removed from inventory:</strong><br/>
        ${removed.map(r => `${r.bloodGroup}: ${r.units} units (expired ${formatDate(r.expiryDate?.toISOString())})`).join("<br/>")}
      </div>`;
    await loadBankRecord();
    await window.loadInventory();
  }
  if (nearExpiry.length > 0) {
    html += `
      <div style="background:#fff8e1;border:1px solid #ffe082;border-radius:8px;padding:12px;margin-top:8px;font-size:0.85rem;">
        <strong>⏰ Near-expiry units (use soon):</strong><br/>
        ${nearExpiry.map(n => `${n.bloodGroup}: ${n.units} units — ${n.daysLeft} day(s) left`).join("<br/>")}
      </div>`;
  }

  expiryContainer.innerHTML = html;
  showToast(removed.length > 0 ? `Removed ${removed.length} expired group(s).` : "No expiry issues found.", removed.length > 0 ? "warning" : "success");
};

// ══ DONATION CAMPS ════════════════════════════════════════════

window.loadCamps = async function() {
  const container    = document.getElementById("campsList");
  const cityFilter   = document.getElementById("campCityFilter")?.value || "";
  const statusFilter = document.getElementById("campStatusFilter")?.value;
  if (!container) return;
  container.innerHTML = `<div class="loading-screen"><div class="spinner"></div></div>`;

  try {
    let q = query(collection(db,"donationDrives"), limit(100));
    if (statusFilter) q = query(collection(db,"donationDrives"), where("status","==",statusFilter), limit(100));

    const snap  = await getDocs(q);
    let camps   = snap.docs.map(d => ({ id: d.id, ...d.data() }));

    // Populate city filter dynamically
    const cities = [...new Set(camps.map(c => c.city).filter(Boolean))].sort();
    const cityEl = document.getElementById("campCityFilter");
    if (cityEl && cityEl.options.length <= 1) {
      cities.forEach(c => {
        const opt = document.createElement("option");
        opt.value = c; opt.textContent = c;
        cityEl.appendChild(opt);
      });
    }

    if (cityFilter) camps = camps.filter(c => c.city === cityFilter);
    camps.sort((a,b) => (a.date||"").localeCompare(b.date||""));

    if (!camps.length) {
      container.innerHTML = `<div class="empty-state"><div class="empty-icon">🏕️</div><p>No upcoming donation camps found.</p></div>`;
      return;
    }

    // Check which ones current user already RSVP'd
    const rsvpSnap = await getDocs(
      query(collection(db,"campRSVPs"), where("userId","==",currentUser.uid), limit(200))
    );
    const rsvpedIds = new Set(rsvpSnap.docs.map(d => d.data().campId));

    container.innerHTML = camps.map(d => {
      const dateStr = d.date
        ? new Date(d.date+"T00:00:00").toLocaleDateString("en-IN",{day:"numeric",month:"long",year:"numeric"})
        : "—";
      const timeStr  = d.startTime ? `${d.startTime}${d.endTime?" – "+d.endTime:""}` : "";
      const locStr   = [d.location, d.city, d.district, d.state].filter(Boolean).join(", ");
      const isPast   = d.date && d.date < new Date().toISOString().split("T")[0];
      const alreadyIn = rsvpedIds.has(d.id);

      return `
        <div class="card" style="margin-bottom:var(--gap-md);">
          <div style="display:flex;justify-content:space-between;align-items:flex-start;flex-wrap:wrap;gap:8px;">
            <div>
              <div style="font-weight:700;font-size:1rem;">🏕️ ${d.name||"Blood Donation Camp"}</div>
              <div style="font-size:0.82rem;color:var(--muted);margin-top:4px;">
                Organised by <strong>${d.orgName||"NGO"}</strong>
              </div>
            </div>
            <span class="badge ${isPast||d.status==="completed"?"badge-orange":"badge-green"}">
              ${d.status==="completed"?"✅ Completed":isPast?"⏰ Past":"🟢 Upcoming"}
            </span>
          </div>
          <div style="margin-top:var(--gap-md);font-size:0.85rem;line-height:2;color:var(--ink-light);">
            📅 <strong>${dateStr}</strong>${timeStr ? " &nbsp;🕐 "+timeStr : ""}<br/>
            📍 ${locStr||"—"}<br/>
            🩸 ${(d.bloodGroupsNeeded||[]).join(", ")||"All groups"}<br/>
            ${d.partnerBloodBank ? `🏥 Partner: ${d.partnerBloodBank}<br/>` : ""}
            ${d.targetDonors ? `🎯 Target: ${d.targetDonors} donors` : ""}
            &nbsp;&nbsp;👥 RSVPs: <strong>${d.rsvpCount||0}</strong>
          </div>
          ${d.notes ? `<div style="margin-top:8px;font-size:0.82rem;color:var(--muted);font-style:italic;">${d.notes}</div>` : ""}
          <div style="margin-top:var(--gap-md);">
            ${isPast || d.status==="completed" ? "" :
              alreadyIn
              ? `<button class="btn btn-ghost btn-sm" disabled>✅ You've RSVP'd</button>`
              : `<button class="btn btn-primary btn-sm" onclick="rsvpCamp('${d.id}','${(d.name||"Camp").replace(/'/g,"\\'")}')">
                   🏕️ Join This Camp
                 </button>`
            }
          </div>
        </div>`;
    }).join("");

  } catch(err) {
    container.innerHTML = `<div class="alert alert-error">${err.message}</div>`;
  }
};

window.rsvpCamp = async function(campId, campName) {
  if (!confirm(`Register your participation for "${campName}"?`)) return;
  try {
    const now = new Date().toISOString();
    // Write RSVP
    await addDoc(collection(db,"campRSVPs"), {
      campId,
      campName,
      userId:    currentUser.uid,
      userName:  userData?.fullName || currentUser.email,
      userRole:  userData?.role || "bloodbank",
      bloodGroup: bankData?.inventory ? null : null,
      phone:     userData?.phone || null,
      status:    "attending",
      rsvpAt:    now
    });
    // Increment rsvpCount on the camp doc
    const campRef = doc(db,"donationDrives",campId);
    const campSnap = await getDoc(campRef);
    if (campSnap.exists()) {
      await updateDoc(campRef, { rsvpCount: (campSnap.data().rsvpCount||0) + 1 });
    }
    showToast(`✅ You've registered for "${campName}"!`, "success");
    window.loadCamps();
  } catch(err) {
    showToast("Error: " + err.message, "error");
  }
};


// ══ LOGOUT & MODALS ═══════════════════════════════════════════

document.getElementById("logoutBtn").addEventListener("click", async () => {
  await signOut(auth);
  window.location.href = "../index.html";
});

window.closeModal = function(id) {
  document.getElementById(id)?.classList.remove("open");
};
document.querySelectorAll(".modal-overlay").forEach(m => {
  m.addEventListener("click", e => { if (e.target === m) m.classList.remove("open"); });
});

// ══ HELPERS ═══════════════════════════════════════════════════

function capitalize(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : ""; }
function redirectByRole(role) {
  const routes = {
    individual: "../dashboards/individual-donor.html",
    hospital:   "../dashboards/hospital-dashboard.html",
    admin:      "../dashboards/admin.html"
  };
  window.location.href = routes[role] || "../index.html";
}