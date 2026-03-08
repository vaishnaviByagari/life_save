// ============================================================
//  ngo-dashboard.js — Dedicated NGO / Society dashboard
//  Sections: Overview · Blood Requests · Donor Responses ·
//            Donation Drives · Donor Network · Notifications · Profile
//
//  Privacy rule: blood requests show ONLY hospital/blood/units/
//  distance/urgency — no patient names.
// ============================================================

import { auth, db } from "../shared/firebase.js";
import { signOut, onAuthStateChanged }
  from "https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js";
import { doc, getDoc, getDocs, addDoc, updateDoc, setDoc,
         collection, query, where, orderBy, limit, serverTimestamp }
  from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";
import { showToast, formatDate, getPriorityScore,
         getCompatibleDonors, getDistanceKm }
  from "../shared/utils.js";
import { renderLineChart, renderHorizBar, renderHeatmap,
         buildMonthlySeries, buildTimeSeries }
  from "../shared/charts.js";
import { targetCompatibleDonors, buildGeoSupplyMap }
  from "../shared/matching_engine.js";

// ── State ─────────────────────────────────────────────────────
let currentUser = null;
let userData    = null;
let orgDocId    = null;
let orgData     = null;
let pendingNotifyReq = null;   // request being notified
let pendingContactDonor = null; // donor being contacted

const NEARBY_KM    = 50;
const BLOOD_GROUPS = ["A+","A-","B+","B-","O+","O-","AB+","AB-"];

// ── Auth guard — society role only ────────────────────────────
onAuthStateChanged(auth, async (user) => {
  if (!user) { window.location.href = "../index.html"; return; }
  currentUser = user;
  try {
    const snap = await getDoc(doc(db, "users", user.uid));
    if (!snap.exists()) { window.location.href = "../index.html"; return; }
    userData = snap.data();
    const role   = userData.role ?? userData.accountType;
    const status = userData.status ?? "approved";

    // Only society/NGO role gets here
    if (role !== "society" && userData.accountType !== "society") {
      redirectByRole(role); return;
    }

    if (status === "pending_setup") { window.location.href = "../auth/signup.html"; return; }
    if (status === "pending_approval" || status === "rejected") {
      await signOut(auth);
      window.location.href = "../index.html";
      return;
    }

    initDashboard();
  } catch { window.location.href = "../index.html"; }
});


// ── Init ──────────────────────────────────────────────────────
async function initDashboard() {
  document.getElementById("loadingScreen").style.display   = "none";
  document.getElementById("dashboardLayout").style.display = "grid";

  const name = userData.fullName || currentUser.email.split("@")[0];
  document.getElementById("sidebarName").textContent   = name;
  document.getElementById("sidebarAvatar").textContent = name.charAt(0).toUpperCase();

  await loadOrgRecord();
  await loadOverview();
  loadNotifBadges();
}

// ── Load org from organizations collection ────────────────────
async function loadOrgRecord() {
  try {
    const q    = query(collection(db,"organizations"), where("userId","==",currentUser.uid), limit(1));
    const snap = await getDocs(q);
    if (!snap.empty) { orgDocId = snap.docs[0].id; orgData = snap.docs[0].data(); }
  } catch(err) { console.error("Org load:", err); }
}


// ══ SECTION 1: OVERVIEW ═══════════════════════════════════════
async function loadOverview() {
  await Promise.all([
    loadStats(),
    loadNearbyRequestsTable("overviewRequests", true),
    loadRecentNotifs("overviewNotifs", 3)
  ]);
}

async function loadStats() {
  try {
    // Nearby open requests
    const reqSnap = await getDocs(
      query(collection(db,"bloodRequests"), where("status","==","open"), limit(200))
    );
    const myLat = orgData?.latitude || userData?.latitude;
    const myLng = orgData?.longitude || userData?.longitude;
    let nearbyCount = 0;
    reqSnap.docs.forEach(d => {
      const r = d.data();
      if (!myLat || !myLng) { nearbyCount++; return; }
      const dist = (r.latitude && r.longitude)
        ? getDistanceKm(myLat, myLng, r.latitude, r.longitude) : 0;
      if (dist <= NEARBY_KM) nearbyCount++;
    });

    // Available donors
    const donorSnap = await getDocs(
      query(collection(db,"donors"), where("available","==",true), limit(300))
    );

    // Donors responded today (donorContactRequests with status willing/contacted today)
    const today = new Date().toISOString().split("T")[0];
    const respSnap = await getDocs(
      query(collection(db,"donorContactRequests"),
        where("requestedBy","==",currentUser.uid), limit(200))
    );
    const todayResp = respSnap.docs.filter(d =>
      (d.data().createdAt||"").startsWith(today) &&
      (d.data().status === "willing" || d.data().status === "contacted")
    ).length;

    // Drives organised by this NGO
    const driveSnap = await getDocs(
      query(collection(db,"donationDrives"), where("organisedBy","==",currentUser.uid))
    );

    document.getElementById("statRequests").textContent = nearbyCount;
    document.getElementById("statDonors").textContent   = donorSnap.size;
    document.getElementById("statResponded").textContent = todayResp;
    document.getElementById("statDrives").textContent   = driveSnap.size;

    // Update nav badges
    updateBadge("reqBadge", nearbyCount);
    updateBadge("respBadge", todayResp);

    // Render charts (non-blocking)
    _renderNGOCharts(donorSnap, driveSnap);

  } catch(err) { console.error("Stats:", err); }
}

async function _renderNGOCharts(donorSnap, driveSnap) {
  try {
    // 1. Donor growth line chart
    const growthEl = document.getElementById("ngoGrowthChart");
    if (growthEl) {
      const donorDocs = donorSnap.docs.map(d=>d.data());
      const { points } = buildMonthlySeries(donorDocs, "createdAt", 6);
      renderLineChart(growthEl,
        [{ label:"New Donors/Month", color:"#0097A7", points }],
        { height:150, fillArea:true }
      );
    }

    // 2. Drives per city bar
    const drivesEl = document.getElementById("ngoDrivesBar");
    if (drivesEl) {
      const drives = driveSnap.docs.map(d=>d.data());
      const cityCounts = {};
      drives.forEach(d=>{ if(d.city) cityCounts[d.city]=(cityCounts[d.city]||0)+1; });
      const cityData = Object.entries(cityCounts)
        .sort((a,b)=>b[1]-a[1]).slice(0,8)
        .map(([label,value])=>({ label, value, color:"#0097A7" }));
      if (cityData.length) renderHorizBar(drivesEl, cityData, { showStatus:false });
      else drivesEl.innerHTML=`<div style="font-size:0.8rem;color:#bbb;text-align:center;padding:16px;">No drives organized yet</div>`;
    }

    // 3. Donor availability heatmap
    const heatEl = document.getElementById("ngoDonorHeatmap");
    if (heatEl) {
      const donorDocs = donorSnap.docs.map(d=>d.data());
      const cityMap = {};
      donorDocs.forEach(d=>{ if(d.city && d.available) cityMap[d.city]=(cityMap[d.city]||0)+1; });
      const heatData = Object.entries(cityMap).sort((a,b)=>b[1]-a[1]).map(([city,value])=>({ city, value }));
      if (heatData.length) renderHeatmap(heatEl, heatData);
      else heatEl.innerHTML=`<div style="font-size:0.8rem;color:#bbb;text-align:center;padding:12px;">No geographic data available</div>`;
    }
  } catch(e) { console.error("NGO charts:", e); }
}


// ══ SECTION 2: BLOOD REQUESTS TABLE ══════════════════════════
async function loadNearbyRequestsTable(containerId, preview=false) {
  const container = document.getElementById(containerId);
  if (!container) return;
  container.innerHTML = `<div class="empty-state"><div class="spinner"></div></div>`;

  try {
    const myLat = orgData?.latitude  || userData?.latitude;
    const myLng = orgData?.longitude || userData?.longitude;

    const reqSnap = await getDocs(
      query(collection(db,"bloodRequests"), where("status","==","open"), limit(200))
    );
    let requests = reqSnap.docs.map(d => ({ id: d.id, ...d.data() }));

    // Filter + attach distance
    if (myLat && myLng) {
      requests = requests.map(r => ({
        ...r,
        distanceKm: (r.latitude && r.longitude)
          ? getDistanceKm(myLat, myLng, r.latitude, r.longitude)
          : null
      })).filter(r => r.distanceKm === null || r.distanceKm <= NEARBY_KM);
    } else {
      requests = requests.map(r => ({ ...r, distanceKm: null }));
    }

    // Sort by priority
    requests.sort((a,b) =>
      getPriorityScore(b.urgency, b.requestedAt) -
      getPriorityScore(a.urgency, a.requestedAt)
    );

    const shown = preview ? requests.slice(0, 5) : requests;

    if (!shown.length) {
      container.innerHTML = `<div class="empty-state">
        <div class="empty-icon">✅</div>
        <p>No open blood requests nearby right now.</p>
      </div>`;
      return;
    }

    // Privacy rule: NO patient name, NO patient details
    const rows = shown.map(r => {
      const urg  = r.urgency || "routine";
      const dist = r.distanceKm != null ? `${r.distanceKm.toFixed(1)} km` : r.city || "—";
      const urgLabel = { critical:"🚨 Critical", urgent:"⚠️ Urgent", routine:"✅ Normal" }[urg] || urg;
      return `
        <tr class="${urg}">
          <td><strong>${r.hospitalName || "—"}</strong><br/>
            <span style="font-size:0.75rem;color:var(--muted);">${r.city||""} ${r.state||""}</span>
          </td>
          <td><div class="blood-badge">${r.bloodGroup||"?"}</div></td>
          <td><strong>${r.unitsRequired||1}</strong> units</td>
          <td>📍 ${dist}</td>
          <td><span class="urg-badge ${urg}">${urgLabel}</span></td>
          <td>
            <div class="action-btns">
              <button class="btn-teal sm" onclick="openNotifyModal('${r.id}','${r.bloodGroup||""}','${r.unitsRequired||1}','${(r.hospitalName||"").replace(/'/g,"\\'")}','${urg}')">
                📣 Notify Donors
              </button>
              <button class="btn btn-outline btn-sm" onclick="viewRequestDetails('${r.id}')">
                Details
              </button>
            </div>
          </td>
        </tr>`;
    }).join("");

    container.innerHTML = `
      <div style="overflow-x:auto;">
        <table class="req-table">
          <thead>
            <tr>
              <th>Hospital</th>
              <th>Blood Group</th>
              <th>Units Needed</th>
              <th>Distance</th>
              <th>Urgency</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
      ${preview && requests.length > 5
        ? `<p style="text-align:center;padding-top:10px;font-size:0.82rem;color:var(--muted);">
             <a href="#" onclick="showSection('requests')">+${requests.length-5} more requests →</a></p>`
        : ""}`;

  } catch(err) {
    container.innerHTML = `<div class="alert alert-error">Error loading requests: ${err.message}</div>`;
  }
}

// View details (privacy-safe — no patient name shown)
window.viewRequestDetails = async function(reqId) {
  try {
    const snap = await getDoc(doc(db,"bloodRequests",reqId));
    if (!snap.exists()) { showToast("Request not found.", "error"); return; }
    const r    = snap.data();
    const urg  = r.urgency || "routine";

    const myLat = orgData?.latitude  || userData?.latitude;
    const myLng = orgData?.longitude || userData?.longitude;
    const dist  = (r.latitude && r.longitude && myLat && myLng)
      ? `${getDistanceKm(myLat, myLng, r.latitude, r.longitude).toFixed(1)} km away`
      : (r.city || "—");

    const urgLabel = { critical:"🚨 Critical", urgent:"⚠️ Urgent", routine:"✅ Routine" }[urg] || urg;
    const compat   = getCompatibleDonors(r.bloodGroup || "").join(", ") || "—";

    // Reuse confirm modal as a detail modal
    document.getElementById("confirmTitle").textContent = `Request Details — ${r.bloodGroup||"?"} Blood`;
    document.getElementById("confirmMessage").innerHTML = `
      <div style="font-size:0.85rem;line-height:2.2;">
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px 16px;margin-bottom:12px;">
          <div><span style="color:var(--muted);">Hospital</span><br/><strong>${r.hospitalName||"—"}</strong></div>
          <div><span style="color:var(--muted);">Blood Group</span><br/>
            <strong style="color:var(--red);font-size:1.1rem;">${r.bloodGroup||"?"}</strong></div>
          <div><span style="color:var(--muted);">Units Needed</span><br/><strong>${r.unitsRequired||1} unit(s)</strong></div>
          <div><span style="color:var(--muted);">Urgency</span><br/><strong>${urgLabel}</strong></div>
          <div><span style="color:var(--muted);">Location</span><br/><strong>${r.city||"—"}, ${r.state||"—"}</strong></div>
          <div><span style="color:var(--muted);">Distance</span><br/><strong>📍 ${dist}</strong></div>
          <div><span style="color:var(--muted);">Component</span><br/><strong>${r.bloodComponent||"Whole Blood"}</strong></div>
          <div><span style="color:var(--muted);">Date</span><br/><strong>${formatDate(r.requestedAt)}</strong></div>
        </div>
        <div style="background:var(--bg);border-radius:8px;padding:10px;font-size:0.82rem;margin-top:4px;">
          🩸 Compatible donor groups: <strong>${compat}</strong>
        </div>
      </div>`;
    document.getElementById("confirmYesBtn").style.display = "none";
    document.getElementById("confirmModal").classList.add("open");
  } catch(err) {
    showToast("Error loading details: " + err.message, "error");
  }
};


// ══ NOTIFY DONORS MODAL ══════════════════════════════════════
window.openNotifyModal = function(reqId, bloodGroup, units, hospital, urgency) {
  pendingNotifyReq = { reqId, bloodGroup, units: parseInt(units), hospital, urgency };
  document.getElementById("notifyHospital").textContent = hospital;
  document.getElementById("notifyBlood").textContent    = bloodGroup;
  document.getElementById("notifyUnits").textContent    = units + " unit(s)";
  document.getElementById("notifyUrgency").textContent  = capitalize(urgency);
  document.getElementById("notifyMessage").value        = "";
  document.getElementById("notifyModal").classList.add("open");
};

window.confirmNotify = async function() {
  if (!pendingNotifyReq) return;
  const { reqId, bloodGroup, units, hospital, urgency } = pendingNotifyReq;
  const customMsg = document.getElementById("notifyMessage").value.trim();

  try {
    const compatible = getCompatibleDonors(bloodGroup);
    const donorSnap  = await getDocs(
      query(collection(db,"donors"), where("available","==",true), limit(300))
    );
    const eligible = donorSnap.docs
      .map(d => ({ id: d.id, ...d.data() }))
      .filter(d => compatible.includes(d.bloodGroup));

    if (!eligible.length) {
      showToast("No eligible donors found for this blood group.", "warning");
      closeModal("notifyModal"); return;
    }

    const now = new Date().toISOString();
    const orgName = orgData?.orgName || userData?.fullName || "NGO";

    // Write to donorContactRequests (donors get flagged for contact)
    for (const donor of eligible.slice(0, 20)) {
      await addDoc(collection(db,"donorContactRequests"), {
        donorId:      donor.userId || donor.id,
        donorName:    donor.name,
        donorPhone:   donor.phone || null,
        bloodGroup:   donor.bloodGroup,
        neededGroup:  bloodGroup,
        requestedBy:  currentUser.uid,
        requestId:    reqId,
        orgName,
        hospitalName: hospital,
        urgency,
        customMessage: customMsg || null,
        status:       "pending",
        createdAt:    now
      });
    }

    // Write notification to notifications collection
    await addDoc(collection(db,"notifications"), {
      recipientOrg: currentUser.uid,
      type:         "donors_notified",
      message:      `📣 ${eligible.length} donor(s) notified for ${bloodGroup} request from ${hospital}`,
      urgency,
      createdAt:    now,
      read:         false
    });

    showToast(`✅ ${eligible.length} eligible donor(s) notified!`, "success");
    closeModal("notifyModal");
    await loadStats();

  } catch(err) {
    showToast("Error: " + err.message, "error");
  }
};


// ══ SECTION 3: DONOR RESPONSES ════════════════════════════════
window.loadDonorResponses = async function() {
  const container  = document.getElementById("responsesTable");
  const statusFilt = document.getElementById("respStatusFilter")?.value || "";
  container.innerHTML = `<div class="empty-state"><div class="spinner"></div></div>`;

  try {
    let q = query(
      collection(db,"donorContactRequests"),
      where("requestedBy","==",currentUser.uid),
      limit(200)
    );
    const snap   = await getDocs(q);
    let contacts = snap.docs.map(d => ({ id: d.id, ...d.data() }));

    if (statusFilt) contacts = contacts.filter(c => c.status === statusFilt);

    // Sort newest first
    contacts.sort((a,b) => (b.createdAt||"").localeCompare(a.createdAt||""));

    if (!contacts.length) {
      container.innerHTML = `<div class="empty-state">
        <div class="empty-icon">👋</div>
        <p>No donor responses yet. Notify donors from the Blood Requests section.</p>
      </div>`;
      return;
    }

    const rows = contacts.map(c => {
      const status  = c.status || "pending";
      const labels  = { willing:"Willing to Donate", contacted:"Contacted", pending:"Pending", guided:"Guided" };
      const distStr = c.distanceKm ? `${c.distanceKm.toFixed(1)} km` : c.donorCity || "—";
      return `
        <tr>
          <td><strong>${c.donorName||"Donor"}</strong></td>
          <td><div class="blood-badge" style="display:inline-flex;">${c.bloodGroup||"?"}</div></td>
          <td>📍 ${distStr}</td>
          <td><span class="status-badge ${status}">${labels[status]||status}</span></td>
          <td>
            <div class="action-btns">
              <button class="btn-teal sm"
                onclick="openContactModal('${c.id}','${c.donorName||""}','${c.donorPhone||""}','${c.bloodGroup||""}')">
                📞 Contact
              </button>
              <button class="btn btn-outline btn-sm" onclick="guideDonorById('${c.id}')">
                🗺️ Guide
              </button>
            </div>
          </td>
        </tr>`;
    }).join("");

    container.innerHTML = `
      <div style="overflow-x:auto;">
        <table class="req-table">
          <thead>
            <tr>
              <th>Donor Name</th>
              <th>Blood Group</th>
              <th>Distance</th>
              <th>Status</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>`;

  } catch(err) {
    container.innerHTML = `<div class="alert alert-error">${err.message}</div>`;
  }
};

// Contact donor modal
window.openContactModal = function(contactId, name, phone, bloodGroup) {
  pendingContactDonor = { contactId, phone };
  document.getElementById("contactDonorInfo").innerHTML = `
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
      <div><span style="color:var(--muted);font-size:0.78rem;">Name</span><br/><strong>${name||"Donor"}</strong></div>
      <div><span style="color:var(--muted);font-size:0.78rem;">Blood Group</span><br/><strong style="color:var(--red);">${bloodGroup||"?"}</strong></div>
      <div style="grid-column:1/-1;"><span style="color:var(--muted);font-size:0.78rem;">Phone</span><br/><strong>${phone||"Not provided"}</strong></div>
    </div>`;
  document.getElementById("contactCallBtn").onclick = () => {
    if (phone) window.open(`tel:${phone}`);
    else showToast("No phone number available.", "warning");
    markContactStatus(contactId, "contacted");
  };
  document.getElementById("contactModal").classList.add("open");
};

window.guideDonor = async function() {
  if (pendingContactDonor) {
    markContactStatus(pendingContactDonor.contactId, "guided");
    showToast("Donor marked as guided to nearest blood bank.", "success");
    closeModal("contactModal");
  }
};

window.guideDonorById = function(contactId) {
  markContactStatus(contactId, "guided");
  showToast("Donor guided to nearest blood bank.", "success");
  window.loadDonorResponses();
};

async function markContactStatus(contactId, status) {
  try {
    await updateDoc(doc(db,"donorContactRequests",contactId), {
      status,
      updatedAt: new Date().toISOString()
    });
    window.loadDonorResponses();
  } catch(err) { console.error("Status update:", err); }
}


// ══ SECTION 4: DONATION DRIVES ════════════════════════════════
window.submitDrive = async function() {
  const name      = document.getElementById("driveName").value.trim();
  const location  = document.getElementById("driveLocation").value.trim();
  const date      = document.getElementById("driveDate").value;
  const startTime = document.getElementById("driveStartTime").value;
  const endTime   = document.getElementById("driveEndTime").value;
  const city      = document.getElementById("driveCity").value.trim();
  const district  = document.getElementById("driveDistrict").value.trim();
  const state     = document.getElementById("driveState").value.trim();
  const partner   = document.getElementById("drivePartner").value.trim();
  const target    = document.getElementById("driveTarget").value;
  const notes     = document.getElementById("driveNotes").value.trim();

  const bgSelect = document.getElementById("driveBloodGroups");
  const groups   = Array.from(bgSelect.selectedOptions).map(o => o.value);

  if (!name)      { showToast("Please enter a camp name.", "error"); return; }
  if (!location)  { showToast("Please enter the venue/address.", "error"); return; }
  if (!date)      { showToast("Please select a date.", "error"); return; }
  if (!startTime) { showToast("Please enter a start time.", "error"); return; }
  if (!city)      { showToast("Please enter the city.", "error"); return; }

  try {
    await addDoc(collection(db,"donationDrives"), {
      name,
      location,
      date,
      startTime,
      endTime:          endTime || null,
      city,
      district:         district || null,
      state:            state || null,
      partnerBloodBank: partner || null,
      bloodGroupsNeeded: groups,
      targetDonors:     target ? parseInt(target) : null,
      notes:            notes || null,
      organisedBy:      currentUser.uid,
      orgName:          orgData?.orgName || userData?.fullName || "NGO",
      status:           "upcoming",
      rsvpCount:        0,
      createdAt:        new Date().toISOString()
    });

    showToast("✅ Blood donation camp scheduled!", "success");

    ["driveName","driveLocation","driveDate","driveStartTime","driveEndTime",
     "driveCity","driveDistrict","driveState","drivePartner","driveTarget","driveNotes"]
      .forEach(id => { document.getElementById(id).value = ""; });
    Array.from(bgSelect.options).forEach(o => o.selected = false);

    loadDrives();
    await loadStats();

  } catch(err) { showToast("Error: " + err.message, "error"); }
};

async function loadDrives() {
  const container = document.getElementById("drivesList");
  if (!container) return;
  container.innerHTML = `<div class="empty-state"><div class="spinner"></div></div>`;
  try {
    const snap   = await getDocs(
      query(collection(db,"donationDrives"),
        where("organisedBy","==",currentUser.uid), limit(20))
    );
    const drives = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    drives.sort((a,b) => (a.date||"").localeCompare(b.date||""));

    if (!drives.length) {
      container.innerHTML = `<div class="empty-state">
        <div class="empty-icon">🏕️</div>
        <p>No camps scheduled yet. Create one!</p>
      </div>`;
      return;
    }

    container.innerHTML = drives.map(d => {
      const dateStr = d.date
        ? new Date(d.date+"T00:00:00").toLocaleDateString("en-IN",{day:"numeric",month:"long",year:"numeric"})
        : "—";
      const timeStr = d.startTime
        ? `${d.startTime}${d.endTime ? " – "+d.endTime : ""}`
        : "";
      const locationStr = [d.location, d.city, d.district, d.state].filter(Boolean).join(", ");
      const isPast = d.date && d.date < new Date().toISOString().split("T")[0];
      const statusLabel = d.status === "completed" ? "✅ Completed"
                        : isPast ? "⏰ Past" : "🟢 Upcoming";
      const statusClass = d.status === "completed" ? "contacted"
                        : isPast ? "badge-orange" : "willing";
      return `
        <div class="drive-card" style="margin-bottom:var(--gap-md);border:1px solid var(--border);border-radius:var(--radius-lg);padding:var(--gap-md);background:var(--white);">
          <div style="font-weight:700;font-size:0.95rem;margin-bottom:6px;">🏕️ ${d.name||"Blood Camp"}</div>
          <div style="font-size:0.82rem;color:var(--muted);line-height:1.8;">
            📅 ${dateStr}${timeStr ? " &nbsp;🕐 "+timeStr : ""}<br/>
            📍 ${locationStr || "—"}<br/>
            🩸 ${(d.bloodGroupsNeeded||[]).join(", ")||"All groups"}<br/>
            ${d.partnerBloodBank ? `🏥 ${d.partnerBloodBank}<br/>` : ""}
            ${d.targetDonors ? `🎯 Target: ${d.targetDonors} donors<br/>` : ""}
            👥 RSVPs: <strong>${d.rsvpCount||0}</strong>
          </div>
          <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap;">
            <span class="status-badge ${statusClass}" style="display:inline-flex;">${statusLabel}</span>
            <button class="btn btn-outline btn-sm" onclick="loadCampRSVPs('${d.id}','${(d.name||"Camp").replace(/'/g,"\\'")}')">
              👥 View RSVPs
            </button>
            ${!isPast && d.status !== "completed" ? `
            <button class="btn btn-ghost btn-sm" onclick="markCampCompleted('${d.id}')">
              ✅ Mark Complete
            </button>` : ""}
          </div>
        </div>`;
    }).join("");

  } catch(err) {
    container.innerHTML = `<div class="alert alert-error">${err.message}</div>`;
  }
}

// ── View RSVPs for a specific camp (NGO organiser view) ───────
window.loadCampRSVPs = async function(campId, campName) {
  const section = document.getElementById("campRsvpSection");
  const listEl  = document.getElementById("campRsvpList");
  const titleEl = document.getElementById("campRsvpTitle");
  if (!section) return;

  titleEl.textContent = campName;
  listEl.innerHTML = `<div class="empty-state"><div class="spinner"></div></div>`;
  section.style.display = "block";
  section.scrollIntoView({ behavior: "smooth" });

  try {
    const snap = await getDocs(
      query(collection(db,"campRSVPs"), where("campId","==",campId), limit(200))
    );
    const rsvps = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    rsvps.sort((a,b) => (a.rsvpAt||"").localeCompare(b.rsvpAt||""));

    if (!rsvps.length) {
      listEl.innerHTML = `<div class="empty-state"><div class="empty-icon">👥</div><p>No RSVPs yet for this camp.</p></div>`;
      return;
    }

    listEl.innerHTML = `
      <div style="overflow-x:auto;">
        <table style="width:100%;border-collapse:collapse;font-size:0.85rem;">
          <thead>
            <tr style="background:var(--bg);font-size:0.75rem;text-transform:uppercase;letter-spacing:0.5px;">
              <th style="padding:10px 12px;text-align:left;">Name</th>
              <th style="padding:10px 12px;text-align:left;">Role</th>
              <th style="padding:10px 12px;text-align:left;">Blood Group</th>
              <th style="padding:10px 12px;text-align:left;">Phone</th>
              <th style="padding:10px 12px;text-align:left;">RSVP'd At</th>
              <th style="padding:10px 12px;text-align:left;">Status</th>
            </tr>
          </thead>
          <tbody>
            ${rsvps.map(r => `
              <tr style="border-bottom:1px solid var(--border);">
                <td style="padding:10px 12px;font-weight:600;">${r.userName||"—"}</td>
                <td style="padding:10px 12px;">${capitalize(r.userRole||"donor")}</td>
                <td style="padding:10px 12px;">${r.bloodGroup||"—"}</td>
                <td style="padding:10px 12px;">${r.phone||"—"}</td>
                <td style="padding:10px 12px;color:var(--muted);">${formatDate(r.rsvpAt)}</td>
                <td style="padding:10px 12px;">
                  <span class="badge ${r.status==="attending"?"badge-green":"badge-orange"}">
                    ${r.status==="attending"?"✅ Attending":"🔔 Interested"}
                  </span>
                </td>
              </tr>`).join("")}
          </tbody>
        </table>
        <p style="font-size:0.78rem;color:var(--muted);margin-top:8px;">${rsvps.length} participant(s)</p>
      </div>`;
  } catch(err) {
    listEl.innerHTML = `<div class="alert alert-error">${err.message}</div>`;
  }
};

window.markCampCompleted = async function(campId) {
  if (!confirm("Mark this camp as completed?")) return;
  try {
    await updateDoc(doc(db,"donationDrives",campId), { status:"completed", updatedAt: new Date().toISOString() });
    showToast("Camp marked as completed.", "success");
    loadDrives();
  } catch(err) { showToast("Error: "+err.message, "error"); }
};


// ══ SECTION 5: DONOR NETWORK ══════════════════════════════════
window.loadDonorNetwork = async function() {
  const container  = document.getElementById("donorNetworkTable");
  const groupFilt  = document.getElementById("donorGroupFilter")?.value || "";
  const availFilt  = document.getElementById("donorAvailFilter")?.value || "";
  container.innerHTML = `<div class="empty-state"><div class="spinner"></div></div>`;

  try {
    const snap   = await getDocs(query(collection(db,"donors"), limit(400)));
    let donors   = snap.docs.map(d => ({ id: d.id, ...d.data() }));

    if (groupFilt) {
      const compat = getCompatibleDonors(groupFilt);
      donors = donors.filter(d => compat.includes(d.bloodGroup) || d.bloodGroup === groupFilt);
    }

    if (availFilt === "eligible")   donors = donors.filter(d => d.available === true);
    if (availFilt === "ineligible") donors = donors.filter(d => d.available !== true);

    if (!donors.length) {
      container.innerHTML = `<div class="empty-state"><div class="empty-icon">🔍</div><p>No donors found.</p></div>`;
      return;
    }

    // Eligibility: donated more than 3 months ago
    const threeMonthsAgo = new Date();
    threeMonthsAgo.setMonth(threeMonthsAgo.getMonth() - 3);

    const rows = donors.map(d => {
      const lastDon = d.lastDonation ? new Date(d.lastDonation) : null;
      const eligible = d.available && (!lastDon || lastDon < threeMonthsAgo);
      const lastDonStr = lastDon
        ? timeAgo(lastDon)
        : "Never";

      return `
        <tr>
          <td><strong>${d.name||"Donor"}</strong><br/>
            <span style="font-size:0.75rem;color:var(--muted);">${d.city||"—"}</span>
          </td>
          <td><div class="blood-badge">${d.bloodGroup||"?"}</div></td>
          <td>${lastDonStr}</td>
          <td>
            <span class="status-badge ${eligible?"eligible":"ineligible"}">
              ${eligible?"✅ Eligible":"⏳ Not Eligible"}
            </span>
          </td>
          <td>
            <div class="action-btns">
              <button class="btn-teal sm"
                onclick="sendDonorReminder('${d.id}','${d.name||""}','${d.phone||""}')">
                🔔 Remind
              </button>
              <button class="btn btn-outline btn-sm"
                onclick="openContactModal('${d.id}','${d.name||""}','${d.phone||""}','${d.bloodGroup||""}')">
                📞 Contact
              </button>
            </div>
          </td>
        </tr>`;
    }).join("");

    container.innerHTML = `
      <div style="overflow-x:auto;">
        <table class="req-table">
          <thead>
            <tr>
              <th>Name</th>
              <th>Blood Group</th>
              <th>Last Donation</th>
              <th>Availability</th>
              <th>Actions</th>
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

window.sendDonorReminder = async function(donorId, name, phone) {
  try {
    await addDoc(collection(db,"donorContactRequests"), {
      donorId,
      donorName:    name,
      donorPhone:   phone || null,
      requestedBy:  currentUser.uid,
      orgName:      orgData?.orgName || userData?.fullName || "NGO",
      type:         "reminder",
      status:       "pending",
      createdAt:    new Date().toISOString()
    });
    showToast(`🔔 Reminder logged for ${name||"donor"}.`, "success");
  } catch(err) { showToast("Error: " + err.message, "error"); }
};


// ══ SECTION 6: NOTIFICATIONS ══════════════════════════════════
async function loadRecentNotifs(containerId, maxItems=null) {
  const container = document.getElementById(containerId);
  if (!container) return;
  container.innerHTML = `<div class="empty-state"><div class="spinner"></div></div>`;

  try {
    // Blend: real critical blood requests + org's own notification logs
    const reqSnap  = await getDocs(
      query(collection(db,"bloodRequests"),
        where("status","==","open"),
        where("urgency","==","critical"), limit(10))
    );

    const orgNotifSnap = await getDocs(
      query(collection(db,"notifications"),
        where("recipientOrg","==",currentUser.uid), limit(20))
    );

    const criticalReqs = reqSnap.docs.map(d => ({
      type:    "critical_request",
      message: `🚨 Critical: ${d.data().bloodGroup} needed at ${d.data().hospitalName||"Hospital"} (${d.data().city||""})`,
      urgency: "critical",
      time:    d.data().requestedAt
    }));

    const orgNotifs = orgNotifSnap.docs.map(d => ({
      type:    d.data().type || "info",
      message: d.data().message,
      urgency: d.data().urgency || "info",
      time:    d.data().createdAt,
      read:    d.data().read,
      id:      d.id
    }));

    let all = [...criticalReqs, ...orgNotifs];
    all.sort((a,b) => (b.time||"").localeCompare(a.time||""));
    if (maxItems) all = all.slice(0, maxItems);

    if (!all.length) {
      container.innerHTML = `<div class="empty-state">
        <div class="empty-icon">🔔</div><p>No notifications yet.</p>
      </div>`;
      return;
    }

    container.innerHTML = `<div class="notif-list">
      ${all.map(n => `
        <div class="notif-item ${n.urgency==="critical"?"critical":"info"}">
          <div class="notif-icon">${n.urgency==="critical"?"🚨":"🩸"}</div>
          <div class="notif-text">
            <strong>${n.message}</strong>
            <div class="notif-time">${n.time ? timeAgo(new Date(n.time)) : "Just now"}</div>
          </div>
          ${!n.read && n.id ? `<span style="width:8px;height:8px;background:var(--red);border-radius:50%;flex-shrink:0;margin-top:6px;"></span>` : ""}
        </div>`).join("")}
    </div>`;

    // Update badge
    const unread = orgNotifs.filter(n => !n.read).length + criticalReqs.length;
    updateBadge("notifBadge", unread);

  } catch(err) {
    container.innerHTML = `<div class="alert alert-error">${err.message}</div>`;
  }
}

window.markAllRead = async function() {
  try {
    const snap = await getDocs(
      query(collection(db,"notifications"),
        where("recipientOrg","==",currentUser.uid),
        where("read","==",false))
    );
    await Promise.all(snap.docs.map(d =>
      updateDoc(doc(db,"notifications",d.id), { read: true })
    ));
    showToast("All notifications marked as read.", "success");
    loadRecentNotifs("notifList");
    updateBadge("notifBadge", 0);
  } catch(err) { showToast("Error: " + err.message, "error"); }
};

async function loadNotifBadges() {
  try {
    const snap = await getDocs(
      query(collection(db,"notifications"),
        where("recipientOrg","==",currentUser.uid),
        where("read","==",false))
    );
    updateBadge("notifBadge", snap.size);
  } catch { /* silent */ }
}


// ══ PROFILE ═══════════════════════════════════════════════════
async function loadProfile() {
  const container = document.getElementById("profileFields");
  const d = orgData || {};
  const fields = [
    { label: "Full Name",       value: userData.fullName || "—" },
    { label: "Email",           value: userData.email || "—" },
    { label: "Phone",           value: userData.phone || "—" },
    { label: "Organisation",    value: d.orgName || "—" },
    { label: "Reg. Number",     value: d.regNumber || "—" },
    { label: "Type",            value: d.orgType || "NGO / Society" },
    { label: "City",            value: userData.city || "—" },
    { label: "State",           value: userData.state || "—" },
    { label: "Member Since",    value: formatDate(userData.createdAt) }
  ];
  container.innerHTML = fields.map(f => `
    <div class="profile-field">
      <span class="field-label">${f.label}</span>
      <span class="field-value">${f.value}</span>
    </div>`).join("");
}


// ══ SECTION NAVIGATION ════════════════════════════════════════
const SECTION_TITLES = {
  overview:      "Overview",
  requests:      "Nearby Blood Requests",
  responses:     "Donor Responses",
  drives:        "Donation Drives",
  donors:        "Donor Network",
  notifications: "Notifications",
  profile:       "Profile"
};

window.showSection = function(name) {
  const all = Object.keys(SECTION_TITLES);
  all.forEach(s => {
    const el = document.getElementById(`section-${s}`);
    if (el) el.style.display = s === name ? "block" : "none";
  });
  document.querySelectorAll(".nav-item").forEach(el =>
    el.classList.toggle("active", el.dataset.section === name)
  );
  document.getElementById("topbarTitle").textContent = SECTION_TITLES[name] || name;

  // Lazy-load section data
  if (name === "requests")      loadNearbyRequestsTable("requestsTable");
  if (name === "responses")     window.loadDonorResponses();
  if (name === "drives")        loadDrives();
  if (name === "donors")        window.loadDonorNetwork();
  if (name === "notifications") loadRecentNotifs("notifList");
  if (name === "profile")       loadProfile();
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
document.addEventListener("keydown", e => {
  if (e.key === "Escape") document.querySelectorAll(".modal-overlay.open").forEach(m => m.classList.remove("open"));
});


// ══ HELPERS ═══════════════════════════════════════════════════
function capitalize(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : ""; }

function updateBadge(id, count) {
  const el = document.getElementById(id);
  if (!el) return;
  if (count > 0) { el.textContent = count; el.style.display = "inline-block"; }
  else           { el.style.display = "none"; }
}

function timeAgo(date) {
  if (!date) return "—";
  const d = date instanceof Date ? date : new Date(date);
  const secs = Math.floor((Date.now() - d) / 1000);
  if (secs < 60)   return "Just now";
  if (secs < 3600) return `${Math.floor(secs/60)}m ago`;
  if (secs < 86400) return `${Math.floor(secs/3600)}h ago`;
  const days = Math.floor(secs/86400);
  if (days < 30)   return `${days}d ago`;
  if (days < 365)  return `${Math.floor(days/30)} month(s) ago`;
  return `${Math.floor(days/365)} year(s) ago`;
}

function redirectByRole(role) {
  const routes = {
    individual: "../dashboards/individual-donor.html",
    hospital:   "../dashboards/hospital-dashboard.html",
    bloodbank:  "../dashboards/bloodbank-admin.html",
    admin:      "../dashboards/admin.html"
  };
  window.location.href = routes[role] || "../index.html";
}