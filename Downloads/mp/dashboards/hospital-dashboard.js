// ============================================================
//  dashboards/hospital-dashboard.js
//  Handles: blood requests, donor responses,
//           compatibility checker, hospital profile
// ============================================================

import { auth, db }                                       from "../shared/firebase.js";
import { signOut, onAuthStateChanged }                     from "https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js";
import { doc, getDoc, getDocs, addDoc, updateDoc, collection,
         query, where, limit }                            from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";
import { showToast, formatDate, getPriorityScore,
         getCompatibleDonors, getCompatibleRecipients,
         checkDonorEligibility }                           from "../shared/utils.js";
import { runAllocationOptimizer, getNearestBanksForRequest,
         handleEmergencyRequest, deductInventory }         from "../shared/optimizer.js";
import { renderPieChart, renderLineChart, renderHorizBar,
         buildTimeSeries, buildWeeklySeries }              from "../shared/charts.js";

// ── State ──────────────────────────────────────────────────────
let currentUser  = null;
let userData     = null;
let hospitalData = null;
let hospitalDocId = null;

const BLOOD_GROUPS = ["A+","A-","B+","B-","O+","O-","AB+","AB-"];


// ── Auth guard ─────────────────────────────────────────────────
onAuthStateChanged(auth, async (user) => {
  if (!user) { window.location.href = "../index.html"; return; }

  currentUser = user;

  try {
    const snap = await getDoc(doc(db, "users", user.uid));
    if (!snap.exists()) { window.location.href = "../index.html"; return; }

    userData = snap.data();
    const role   = userData.role ?? userData.accountType;
    const status = userData.status ?? "approved";

    if (role !== "hospital" && userData.accountType !== "hospital") {
      redirectByRole(role); return;
    }

    if (status === "pending_setup") { window.location.href = "../auth/signup.html"; return; }
    if (status === "pending_approval" || status === "rejected") {
      await signOut(auth);
      window.location.href = "../index.html";
      return;
    }

    initDashboard();
  } catch (err) {
    console.error("Auth error:", err);
    window.location.href = "../index.html";
  }
});


// ── Init ───────────────────────────────────────────────────────
async function initDashboard() {
  document.getElementById("loadingScreen").style.display   = "none";
  document.getElementById("dashboardLayout").style.display = "grid";

  const name = userData.fullName || currentUser.email.split("@")[0];
  document.getElementById("sidebarName").textContent   = name;
  document.getElementById("sidebarAvatar").textContent = name.charAt(0).toUpperCase();

  // Show exact email in sidebar so we always know whose session is active
  const roleLabel = document.querySelector(".user-role-small");
  if (roleLabel) roleLabel.textContent = currentUser.email;

  await loadHospitalRecord();
  await loadStats();
  await loadOverviewRequests();

  // If arriving from "Donate Blood" landing button → open inventory directly
  const urlSection = new URLSearchParams(window.location.search).get("section");
  if (urlSection) window.showSection(urlSection);
}


// ── Load hospital record ───────────────────────────────────────
async function loadHospitalRecord() {
  try {
    const q    = query(collection(db,"hospitals"), where("userId","==",currentUser.uid), limit(1));
    const snap = await getDocs(q);
    if (!snap.empty) {
      hospitalDocId = snap.docs[0].id;
      hospitalData  = snap.docs[0].data();
    }
  } catch (err) { console.error("Hospital record error:", err); }
}


// ── Stats + Charts ─────────────────────────────────────────────
async function loadStats() {
  try {
    const allSnap = await getDocs(
      query(collection(db, "bloodRequests"), where("requestedBy", "==", currentUser.uid))
    );
    const all          = allSnap.docs.map(d => ({ id: d.id, ...d.data() }));
    const openCount    = all.filter(r => r.status === "open").length;
    const filledCount  = all.filter(r => r.status === "fulfilled").length;

    let responsesCount = 0;
    try {
      const respSnap = await getDocs(
        query(collection(db, "donorResponses"), where("status", "==", "offered"))
      );
      responsesCount = respSnap.size;
    } catch (_) {}

    document.getElementById("statOpen").textContent      = openCount;
    document.getElementById("statFulfilled").textContent = filledCount;
    document.getElementById("statResponses").textContent = responsesCount;
    document.getElementById("statPending").textContent   = openCount;

    // ── Charts in overview ──────────────────────────────────
    _renderOverviewCharts(all);
  } catch (err) {
    console.error("Stats error:", err);
  }
}

function _renderOverviewCharts(requests) {
  // Request status pie
  const pieEl = document.getElementById("hospStatPie");
  if (pieEl) {
    const open      = requests.filter(r=>r.status==="open").length;
    const fulfilled = requests.filter(r=>r.status==="fulfilled").length;
    const cancelled = requests.filter(r=>r.status==="cancelled").length;
    renderPieChart(pieEl, [
      { label:"Open",      value:open,      color:"#B85C00" },
      { label:"Fulfilled", value:fulfilled,  color:"#1A7A4A" },
      { label:"Cancelled", value:cancelled,  color:"#e0e0e0" }
    ], { size:160, donut:true });
  }

  // Weekly request trend line
  const trendEl = document.getElementById("hospTrendChart");
  if (trendEl) {
    const { points } = buildWeeklySeries(requests, "requestedAt", 6);
    renderLineChart(trendEl, [
      { label:"Requests/Week", color:"#C8102E", points }
    ], { height:140, fillArea:true });
  }

  // Blood group demand bar
  const demandEl = document.getElementById("hospDemandBar");
  if (demandEl) {
    const GROUPS = ["A+","A-","B+","B-","O+","O-","AB+","AB-"];
    const counts = {}; GROUPS.forEach(g=>counts[g]=0);
    requests.forEach(r=>{ if(counts[r.bloodGroup]!==undefined) counts[r.bloodGroup]++; });
    renderHorizBar(demandEl,
      GROUPS.map(g=>({ label:g, value:counts[g] })),
      { showStatus:false }
    );
  }

  // Store requests so modals can access them
  window._cachedRequests = requests;

  // Re-init Lucide so chart title icons render
  
}


// ══ CHART DETAIL SECTIONS ════════════════════════════════════

window.scrollToDetail = function(id) {
  const el = document.getElementById(id);
  if (!el) return;
  const requests = window._cachedRequests || [];

  if (id === 'detail-status') _fillStatusDetail(requests);
  if (id === 'detail-weekly') _fillWeeklyDetail(requests);
  if (id === 'detail-demand') _fillDemandDetail(requests);

  el.style.display = 'block';
  setTimeout(() => el.scrollIntoView({ behavior: 'smooth', block: 'start' }), 30);
};

window.closeDetail = function(id) {
  const el = document.getElementById(id);
  if (el) el.style.display = 'none';
};

function _badge(text, color) {
  const colors = {
    red:    { bg:"var(--red-light)",    fg:"var(--red)" },
    green:  { bg:"var(--green-light)",  fg:"var(--green)" },
    orange: { bg:"var(--orange-light)", fg:"var(--orange)" },
    blue:   { bg:"var(--blue-light)",   fg:"var(--blue)" },
    grey:   { bg:"#f0f0f0",             fg:"#888" }
  };
  const c = colors[color] || colors.grey;
  return `<span style="background:${c.bg};color:${c.fg};padding:2px 8px;border-radius:12px;font-size:0.72rem;font-weight:700;">${text}</span>`;
}

function _urgencyBadge(u) {
  if (u === "critical") return _badge("Critical", "red");
  if (u === "urgent")   return _badge("Urgent",   "orange");
  return _badge("Routine", "green");
}

function _statusBadge(s) {
  if (s === "fulfilled") return _badge("Fulfilled", "green");
  if (s === "cancelled") return _badge("Cancelled", "grey");
  return _badge("Open", "orange");
}

// ── Status Modal ──────────────────────────────────────────────
function _fillStatusDetail(requests) {
  const open      = requests.filter(r => r.status === "open");
  const fulfilled = requests.filter(r => r.status === "fulfilled");
  const cancelled = requests.filter(r => r.status === "cancelled");

  document.getElementById("dm-total").textContent     = requests.length;
  document.getElementById("dm-open").textContent      = open.length;
  document.getElementById("dm-fulfilled").textContent = fulfilled.length;

  // Open list
  const openEl = document.getElementById("dm-open-list");
  if (open.length === 0) {
    openEl.innerHTML = `<p style="color:var(--muted);font-size:0.85rem;">No open requests.</p>`;
  } else {
    openEl.innerHTML = `
      <table class="detail-table">
        <thead>
          <tr><th>Patient</th><th>Blood Group</th><th>Units</th><th>Urgency</th><th>Date</th></tr>
        </thead>
        <tbody>
          ${open.map(r => `
            <tr>
              <td>${r.patientName || "—"}</td>
              <td><strong style="color:var(--red);">${r.bloodGroup || "—"}</strong></td>
              <td>${r.unitsRequired || "—"}</td>
              <td>${_urgencyBadge(r.urgency)}</td>
              <td style="color:var(--muted);">${formatDate(r.requestedAt)}</td>
            </tr>`).join("")}
        </tbody>
      </table>`;
  }

  // Fulfilled list
  const fulEl = document.getElementById("dm-fulfilled-list");
  if (fulfilled.length === 0) {
    fulEl.innerHTML = `<p style="color:var(--muted);font-size:0.85rem;">No fulfilled requests yet.</p>`;
  } else {
    fulEl.innerHTML = `
      <table class="detail-table">
        <thead>
          <tr><th>Patient</th><th>Blood Group</th><th>Units</th><th>Fulfilled Date</th><th>Fulfilled By</th></tr>
        </thead>
        <tbody>
          ${fulfilled.map(r => `
            <tr>
              <td>${r.patientName || "—"}</td>
              <td><strong style="color:var(--green);">${r.bloodGroup || "—"}</strong></td>
              <td>${r.unitsRequired || "—"}</td>
              <td style="color:var(--muted);">${formatDate(r.fulfilledAt || r.updatedAt)}</td>
              <td style="color:var(--muted);">${r.fulfilledFromName || "—"}</td>
            </tr>`).join("")}
        </tbody>
      </table>`;
  }

  // Cancelled list
  const canEl = document.getElementById("dm-cancelled-list");
  if (cancelled.length === 0) {
    canEl.innerHTML = `<p style="color:var(--muted);font-size:0.85rem;">No cancelled requests.</p>`;
  } else {
    canEl.innerHTML = `
      <table class="detail-table">
        <thead>
          <tr><th>Patient</th><th>Blood Group</th><th>Units</th><th>Date</th></tr>
        </thead>
        <tbody>
          ${cancelled.map(r => `
            <tr>
              <td>${r.patientName || "—"}</td>
              <td>${r.bloodGroup || "—"}</td>
              <td>${r.unitsRequired || "—"}</td>
              <td style="color:var(--muted);">${formatDate(r.requestedAt)}</td>
            </tr>`).join("")}
        </tbody>
      </table>`;
  }

  
  
}

// ── Weekly Modal ──────────────────────────────────────────────
function _fillWeeklyDetail(requests) {
  const now      = new Date();
  const weekMs   = 7 * 24 * 60 * 60 * 1000;
  const weekStart = new Date(now - weekMs);
  const lastStart = new Date(now - 2 * weekMs);

  const thisWeek = requests.filter(r => new Date(r.requestedAt) >= weekStart).length;
  const lastWeek = requests.filter(r => {
    const d = new Date(r.requestedAt);
    return d >= lastStart && d < weekStart;
  }).length;

  const { points } = buildWeeklySeries(requests, "requestedAt", 6);
  const total6w  = points.reduce((s, p) => s + p.y, 0);
  const avg      = points.length > 0 ? (total6w / points.length).toFixed(1) : 0;

  document.getElementById("dw-this-week").textContent = thisWeek;
  document.getElementById("dw-last-week").textContent = lastWeek;
  document.getElementById("dw-avg").textContent       = avg;

  // Large line chart
  const largeChartEl = document.getElementById("dw-large-chart");
  if (largeChartEl) {
    renderLineChart(largeChartEl, [
      { label:"Requests/Week", color:"#C8102E", points }
    ], { height:180, fillArea:true });
  }

  // Table sorted by date desc
  const sorted = sortByDate(requests);
  const tbody  = document.getElementById("dw-table-body");
  if (sorted.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;color:var(--muted);">No requests found.</td></tr>`;
  } else {
    tbody.innerHTML = sorted.map(r => `
      <tr>
        <td style="color:var(--muted);">${formatDate(r.requestedAt)}</td>
        <td>${r.patientName || "—"}</td>
        <td><strong style="color:var(--red);">${r.bloodGroup || "—"}</strong></td>
        <td>${r.unitsRequired || "—"}</td>
        <td>${_urgencyBadge(r.urgency)}</td>
        <td>${_statusBadge(r.status)}</td>
      </tr>`).join("");
  }

  
  
}

// ── Demand Modal ──────────────────────────────────────────────
function _fillDemandDetail(requests) {
  const GROUPS = ["A+","A-","B+","B-","O+","O-","AB+","AB-"];

  // Build demand stats per group
  const stats = {};
  GROUPS.forEach(g => { stats[g] = { count: 0, units: 0, latest: null }; });
  requests.forEach(r => {
    if (!stats[r.bloodGroup]) return;
    stats[r.bloodGroup].count++;
    stats[r.bloodGroup].units += (r.unitsRequired || 0);
    const d = r.requestedAt ? new Date(r.requestedAt) : null;
    if (d && (!stats[r.bloodGroup].latest || d > stats[r.bloodGroup].latest)) {
      stats[r.bloodGroup].latest = d;
    }
  });

  // Find top group
  const topGroup = GROUPS.reduce((a, b) => stats[a].count >= stats[b].count ? a : b);

  // Mini bar chart in modal
  const chartEl = document.getElementById("dd-chart");
  if (chartEl) {
    const maxCount = Math.max(...GROUPS.map(g => stats[g].count), 1);
    const COLORS = {
      "A+":"#C8102E","A-":"#E05070","B+":"#2962FF","B-":"#6699FF",
      "O+":"#1A7A4A","O-":"#44BB88","AB+":"#B85C00","AB-":"#DDAA55"
    };
    chartEl.innerHTML = `
      <div style="display:flex;align-items:flex-end;gap:8px;height:100px;padding:4px 0 0;">
        ${GROUPS.map(g => {
          const h = Math.max((stats[g].count / maxCount) * 80, stats[g].count > 0 ? 4 : 0);
          const isTop = g === topGroup && stats[g].count > 0;
          return `
            <div style="flex:1;display:flex;flex-direction:column;align-items:center;gap:3px;">
              <span style="font-size:0.68rem;font-weight:700;">${stats[g].count}</span>
              <div style="width:100%;height:${h}px;background:${COLORS[g]};border-radius:3px 3px 0 0;opacity:${isTop?1:0.7};
                ${isTop?'box-shadow:0 0 0 2px '+COLORS[g]+',0 0 0 3px white;':''}"></div>
              <span style="font-size:0.68rem;font-weight:700;color:${COLORS[g]};">${g}</span>
            </div>`;
        }).join("")}
      </div>`;
    if (topGroup && stats[topGroup].count > 0) {
      chartEl.innerHTML += `<div style="margin-top:10px;padding:8px 12px;background:var(--red-light);border-radius:8px;font-size:0.8rem;">
        <strong style="color:var(--red);">Highest Demand: ${topGroup}</strong> — ${stats[topGroup].count} request(s), ${stats[topGroup].units} units total
      </div>`;
    }
  }

  // Table
  const tbody = document.getElementById("dd-table-body");
  const sorted = [...GROUPS].sort((a,b) => stats[b].count - stats[a].count);
  tbody.innerHTML = sorted.map((g, i) => `
    <tr class="${g === topGroup && stats[g].count > 0 ? 'highlight-row' : ''}">
      <td><strong style="color:var(--red);">${g}</strong>${g === topGroup && stats[g].count > 0 ? ' <span style="font-size:0.68rem;background:var(--red);color:#fff;border-radius:10px;padding:1px 6px;margin-left:4px;">TOP</span>' : ''}</td>
      <td>${stats[g].count}</td>
      <td>${stats[g].units}</td>
      <td style="color:var(--muted);">${stats[g].latest ? formatDate(stats[g].latest.toISOString()) : "—"}</td>
    </tr>`).join("");

  
  
}


// ── Overview requests (last 3) ─────────────────────────────────
// Uses only where("requestedBy") — single field, no composite index needed
async function loadOverviewRequests() {
  const container = document.getElementById("overviewRequests");

  try {
    const snap = await getDocs(
      query(
        collection(db, "bloodRequests"),
        where("requestedBy", "==", currentUser.uid)
      )
    );

    // Sort client-side by date desc, take top 3
    let requests = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    requests = sortByDate(requests).slice(0, 3);

    renderRequestCards(container, requests);
  } catch (err) {
    console.error("Overview requests error:", err);
    container.innerHTML = `
      <div class="alert alert-error">
        Could not load requests. Check your internet connection and try refreshing.
      </div>`;
  }
}


// ── All requests (full section) ────────────────────────────────
// ALL filtering is done client-side to avoid Firestore composite index errors
window.loadRequests = async function () {
  const container     = document.getElementById("allRequests");
  const statusFilter  = document.getElementById("statusFilter").value;
  const urgencyFilter = document.getElementById("urgencyFilter").value;

  container.innerHTML = `<div class="loading-screen"><div class="spinner"></div></div>`;

  try {
    // Single where clause only — no orderBy in query = no composite index needed
    const snap = await getDocs(
      query(
        collection(db, "bloodRequests"),
        where("requestedBy", "==", currentUser.uid)
      )
    );

    let requests = snap.docs.map(d => ({ id: d.id, ...d.data() }));

    // ── All filtering is client-side ──
    if (statusFilter) {
      requests = requests.filter(r => r.status === statusFilter);
    }
    if (urgencyFilter) {
      requests = requests.filter(r => r.urgency === urgencyFilter);
    }

    // Sort by priority score (urgency + age)
    requests.sort((a, b) =>
      getPriorityScore(b.urgency, b.requestedAt) -
      getPriorityScore(a.urgency, a.requestedAt)
    );

    renderRequestCards(container, requests);

  } catch (err) {
    console.error("loadRequests error:", err);
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">⚠️</div>
        <p style="color:var(--red); font-weight:600;">Could not load requests.</p>
        <p style="font-size:0.82rem; margin-top:8px;">
          Open your browser console (F12) for details.
          This is usually a Firestore permissions or index issue.
        </p>
        <button class="btn btn-outline btn-sm" style="margin-top:16px;" onclick="loadRequests()">
          Retry
        </button>
      </div>`;
  }
};


// ── Render request cards ───────────────────────────────────────
function renderRequestCards(container, requests) {
  if (requests.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <i class="fa-solid fa-truck-medical" style="font-size:2rem;color:var(--muted);margin-bottom:12px;display:block;"></i>
        <p>No blood requests found.</p>
        <a href="../pages/request.html" class="btn btn-primary btn-sm" style="margin-top:var(--gap-md);">
          + Submit a Request
        </a>
      </div>`;
    return;
  }

  const urgencyColor = { critical: "var(--red)", urgent: "var(--orange)", routine: "var(--green)" };
  const urgencyBg    = { critical: "var(--red-light)", urgent: "var(--orange-light)", routine: "var(--green-light)" };

  container.innerHTML = requests.map((r, index) => {
    const patientRef = r.patientRef || `patient_${index + 1}`;
    const hospital   = r.hospitalName || userData?.fullName || "—";
    const urg        = r.urgency || "routine";
    const uColor     = urgencyColor[urg] || "var(--muted)";
    const uBg        = urgencyBg[urg]    || "var(--bg)";

    return `
    <div class="request-card ${urg}" style="border-left-color:${uColor};">
      <div class="blood-pill">${r.bloodGroup || "?"}</div>
      <div class="req-info">
        <div class="req-title">
          ${patientRef} — ${r.unitsRequired || 1} unit(s) of ${r.bloodComponent || "Whole Blood"}
        </div>
        <div class="req-meta">
          <span><i class="fa-solid fa-hospital"></i> ${hospital}</span>
          <span><i class="fa-solid fa-notes-medical"></i> ${r.medicalReason || "—"}</span>
          <span><i class="fa-regular fa-calendar"></i> ${formatDate(r.requestedAt)}</span>
          ${r.requiredBy ? `<span><i class="fa-regular fa-clock"></i> Needed by: ${formatDate(r.requiredBy)}</span>` : ""}
        </div>
      </div>
      <div class="req-actions">
        <span style="font-size:0.75rem;font-weight:600;color:${uColor};background:${uBg};padding:3px 10px;border-radius:12px;">
          ${capitalize(urg)}
        </span>
        <span style="font-size:0.75rem;font-weight:600;color:var(--muted);background:var(--bg);padding:3px 10px;border-radius:12px;border:1px solid var(--border);">
          ${capitalize(r.status || "open")}
        </span>
        ${r.status === "open" ? `
          <button class="btn btn-primary btn-sm"
            onclick="fulfillRequest('${r.id}','${r.bloodGroup||""}','${hospital.replace(/'/g,"\\'")}')">
            <i class="fa-solid fa-check"></i> Mark Fulfilled
          </button>
          <button class="btn btn-outline btn-sm"
            onclick="cancelRequest('${r.id}')">
            <i class="fa-solid fa-xmark"></i> Cancel
          </button>` : ""}
      </div>
    </div>`;
  }).join("");
}


// ── Donor responses ────────────────────────────────────────────
async function loadDonorResponses() {
  const container = document.getElementById("responsesList");

  try {
    // Fetch hospital's open requests
    const reqSnap = await getDocs(
      query(collection(db, "bloodRequests"), where("requestedBy", "==", currentUser.uid))
    );
    const requestIds = reqSnap.docs.map(d => d.id);
    const reqMap     = {};
    reqSnap.docs.forEach(d => { reqMap[d.id] = d.data(); });

    if (requestIds.length === 0) {
      container.innerHTML = `
        <div class="empty-state">
          <div class="empty-icon">🙋</div>
          <p>No donor responses yet.<br/>Submit a blood request to start receiving responses.</p>
        </div>`;
      document.getElementById("responsesCount").textContent = "0 responses";
      return;
    }

    // Fetch all offered responses
    const respSnap = await getDocs(
      query(collection(db, "donorResponses"), where("status", "==", "offered"))
    );

    // Filter to this hospital's requests client-side
    let responses = respSnap.docs
      .map(d => ({ id: d.id, ...d.data() }))
      .filter(r => requestIds.includes(r.requestId));

    responses = sortByField(responses, "offeredAt");

    document.getElementById("responsesCount").textContent =
      `${responses.length} response${responses.length !== 1 ? "s" : ""}`;

    if (responses.length === 0) {
      container.innerHTML = `
        <div class="empty-state">
          <div class="empty-icon">🙋</div>
          <p>No donor responses yet. Donors will appear here when they respond to your requests.</p>
        </div>`;
      return;
    }

    container.innerHTML = responses.map(r => {
      const req        = reqMap[r.requestId] || {};
      const phone      = r.donorPhone || null;
      const distStr    = r.distanceKm != null ? `📍 ${r.distanceKm.toFixed(1)} km away` : "";
      const bloodGroup = r.bloodGroup || req.bloodGroup || "?";

      return `
        <div class="response-card">
          <div class="response-avatar">${(r.donorName || "D").charAt(0).toUpperCase()}</div>
          <div style="flex:1;">
            <div style="font-weight:700; font-size:0.95rem; margin-bottom:2px;">
              ${r.donorName || "Anonymous Donor"}
            </div>
            <div style="font-size:0.8rem; color:var(--muted); display:flex; gap:12px; flex-wrap:wrap; margin-bottom:6px;">
              <span>🩸 ${bloodGroup}</span>
              ${distStr ? `<span>${distStr}</span>` : ""}
              <span>📅 ${formatDate(r.offeredAt)}</span>
            </div>
            <div style="font-size:0.82rem;">
              Request: <strong>${req.bloodGroup || "?"}</strong> — ${req.hospitalName || "—"}
              &nbsp;·&nbsp; Urgency: <strong>${capitalize(req.urgency || "routine")}</strong>
            </div>
          </div>
          <div style="display:flex; flex-direction:column; gap:6px; align-items:flex-end;">
            <span class="badge badge-green">✅ Offered</span>
            ${phone
              ? `<a href="tel:${phone}" class="btn btn-primary btn-sm" style="text-decoration:none;">
                   📞 Call ${phone}
                 </a>`
              : `<span style="font-size:0.75rem; color:var(--muted);">No phone on file</span>`}
          </div>
        </div>`;
    }).join("");

  } catch (err) {
    console.error("Responses error:", err);
    container.innerHTML = `<div class="alert alert-error">Could not load donor responses.</div>`;
  }
}


// ── Fulfill Request (hospital side) ───────────────────────────
window.fulfillRequest = async function(requestId, bloodGroup, hospitalName) {
  const confirmed = confirm(
    `Mark this ${bloodGroup} request for ${hospitalName} as fulfilled?\n\nThis indicates blood has been received and the need is met.`
  );
  if (!confirmed) return;
  try {
    const now = new Date().toISOString();
    await updateDoc(doc(db, "bloodRequests", requestId), {
      status:      "fulfilled",
      fulfilledAt: now,
      updatedAt:   now
    });
    await addDoc(collection(db, "activity"), {
      type:      "request_fulfilled_by_hospital",
      userId:    currentUser.uid,
      requestId,
      message:   `Hospital marked ${bloodGroup} request as fulfilled — ${hospitalName}`,
      timestamp: now
    });
    showToast("✅ Request marked as fulfilled.", "success");
    loadStats();
    loadOverviewRequests();
    if (document.getElementById("section-requests")?.classList.contains("active")) loadRequests();
  } catch(err) {
    showToast("Error: " + err.message, "error");
  }
};

// ── Cancel Request ─────────────────────────────────────────────
window.cancelRequest = async function(requestId) {
  const confirmed = confirm(
    "Cancel this blood request?\n\nThis will remove it from the active queue. This cannot be undone."
  );
  if (!confirmed) return;
  try {
    const now = new Date().toISOString();
    await updateDoc(doc(db, "bloodRequests", requestId), {
      status:    "cancelled",
      cancelledAt: now,
      updatedAt: now
    });
    await addDoc(collection(db, "activity"), {
      type:      "request_cancelled",
      userId:    currentUser.uid,
      requestId,
      message:   `Hospital cancelled blood request (${requestId.substring(0,6).toUpperCase()})`,
      timestamp: now
    });
    showToast("Request cancelled.", "info");
    loadStats();
    loadOverviewRequests();
    if (document.getElementById("section-requests")?.classList.contains("active")) loadRequests();
  } catch(err) {
    showToast("Error: " + err.message, "error");
  }
};


// ── Compatibility checker ──────────────────────────────────────
window.runCompatCheck = function () {
  const group  = document.getElementById("compatGroup").value;
  const result = document.getElementById("compatResult");

  if (!group) { result.style.display = "none"; return; }

  const donors     = getCompatibleDonors(group);
  const recipients = getCompatibleRecipients(group);

  document.getElementById("receiveFrom").innerHTML =
    donors.map(g =>
      `<span class="blood-pill" style="background:var(--green);width:auto;padding:4px 12px;">${g}</span>`
    ).join("") || "<span class='text-muted'>None</span>";

  document.getElementById("donateTo").innerHTML =
    recipients.map(g =>
      `<span class="blood-pill" style="width:auto;padding:4px 12px;">${g}</span>`
    ).join("") || "<span class='text-muted'>None</span>";

  result.style.display = "block";
};


// ── Hospital profile ───────────────────────────────────────────
function loadProfile() {
  const card = document.getElementById("profileCard");

  const fields = [
    { label: "Hospital Name",  value: hospitalData?.hospitalName || userData?.fullName || "—" },
    { label: "Type",           value: hospitalData?.hospitalType || "—" },
    { label: "Licence No.",    value: hospitalData?.licenceNo    || "—" },
    { label: "No. of Beds",    value: hospitalData?.beds         || "—" },
    { label: "Has Blood Bank", value: hospitalData?.hasBloodBank ? "Yes" : "No" },
    { label: "Contact Person", value: userData?.fullName         || "—" },
    { label: "Email",          value: userData?.email            || "—" },
    { label: "Phone",          value: userData?.phone            || "—" },
    { label: "City",           value: userData?.city             || "—" },
    { label: "State",          value: userData?.state            || "—" },
    { label: "Member Since",   value: formatDate(userData?.createdAt) }
  ];

  card.innerHTML = `
    <div class="card-title">Hospital Information</div>
    ${fields.map(f => `
      <div class="profile-field">
        <span class="field-label">${f.label}</span>
        <span class="field-value">${f.value}</span>
      </div>`).join("")}`;
}


// ══ INVENTORY ══════════════════════════════════════════════════

window.loadHospitalInventory = async function () {
  const grid = document.getElementById("hospitalInvGrid");
  if (!grid) return;

  // Refresh hospital record to get latest inventory
  await loadHospitalRecord();
  const inv = hospitalData?.inventory || {};

  renderHospInvCards(grid, inv);
  renderHospInvChart("invChartHospital", inv);
};

function renderHospInvCards(container, inv) {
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
        <div style="margin-top:var(--gap-sm);">
          <button class="btn btn-outline inv-edit-btn"
            onclick="openHospInvModal('${g}',${units})">✏️ Edit</button>
        </div>
      </div>`;
  }).join("");
}

function renderHospInvChart(containerId, inv) {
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
              height:${Math.max((u/max)*110, u>0?4:0)}px;opacity:0.85;"></div>
            <span style="font-size:0.72rem;font-weight:700;color:${colors[g]};">${g}</span>
          </div>`;
      }).join("")}
    </div>
    <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin-top:8px;">
      ${BLOOD_GROUPS.map(g => {
        const u   = inv[g]||0;
        const dot = u<=5?"var(--red)":u<=20?"var(--orange)":"var(--green)";
        return `
          <div style="background:#fafafa;border:1px solid var(--border);border-radius:8px;
            padding:6px 8px;display:flex;align-items:center;gap:6px;">
            <div style="width:8px;height:8px;border-radius:50%;background:${dot};flex-shrink:0;"></div>
            <span style="font-size:0.75rem;font-weight:600;">${g}</span>
            <span style="font-size:0.75rem;color:var(--muted);margin-left:auto;">${u}u</span>
          </div>`;
      }).join("")}
    </div>`;
}

window.openHospInvModal = function (group, current) {
  document.getElementById("hospInvGroup").textContent   = group;
  document.getElementById("hospInvCurrent").textContent = current + " units";
  document.getElementById("hospInvGroupKey").value      = group;
  document.getElementById("hospInvAction").value        = "set";
  document.getElementById("hospInvUnits").value         = current;
  document.getElementById("hospInvModal").classList.add("open");
};

window.confirmHospInvEdit = async function () {
  const group    = document.getElementById("hospInvGroupKey").value;
  const action   = document.getElementById("hospInvAction").value;
  const inputVal = parseInt(document.getElementById("hospInvUnits").value);
  const btn      = document.getElementById("hospInvSaveBtn");

  if (isNaN(inputVal) || inputVal < 0) {
    showToast("Please enter a valid number.", "error"); return;
  }

  btn.disabled = true; btn.textContent = "Saving…";

  try {
    await loadHospitalRecord(); // get latest
    const inv = { ...(hospitalData?.inventory || {}) };

    let newUnits;
    if (action === "add")         newUnits = (inv[group]||0) + inputVal;
    else if (action === "remove") newUnits = Math.max((inv[group]||0) - inputVal, 0);
    else                          newUnits = inputVal;
    inv[group] = newUnits;

    if (hospitalDocId) {
      await updateDoc(doc(db,"hospitals",hospitalDocId), {
        inventory: inv, updatedAt: new Date().toISOString()
      });
    } else {
      // No hospitals doc yet — create one
      const newDoc = await addDoc(collection(db,"hospitals"), {
        userId:    currentUser.uid,
        email:     userData.email,
        inventory: inv,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      });
      hospitalDocId = newDoc.id;
    }

    if (!hospitalData) hospitalData = {};
    hospitalData.inventory = inv;

    await addDoc(collection(db,"activity"), {
      type: "inventory_updated", userId: currentUser.uid,
      message: `Hospital inventory: ${group} → ${newUnits} units (${action})`,
      timestamp: new Date().toISOString()
    });

    showToast(`✅ ${group} updated to ${newUnits} units.`, "success");
    closeModal("hospInvModal");
    window.loadHospitalInventory();
  } catch (err) {
    showToast("Error: " + err.message, "error");
  } finally {
    btn.disabled = false; btn.textContent = "Save Changes";
  }
};

window.closeModal = function (id) {
  document.getElementById(id)?.classList.remove("open");
};
document.querySelectorAll(".modal-overlay").forEach(m => {
  m.addEventListener("click", e => { if (e.target === m) m.classList.remove("open"); });
});


// ── Section navigation ─────────────────────────────────────────
window.showSection = function (name) {
  const sections = ["overview","inventory","requests","responses","compatibility","allocation","profile"];

  sections.forEach(s => {
    const el = document.getElementById(`section-${s}`);
    if (el) el.classList.toggle("active", s === name);
  });

  document.querySelectorAll(".nav-item[data-section]").forEach(el => {
    el.classList.toggle("active", el.dataset.section === name);
  });

  const titles = {
    overview:      "Overview",
    inventory:     "Blood Inventory",
    requests:      "Blood Requests",
    responses:     "Donor Responses",
    compatibility: "Compatibility Checker",
    allocation:    "Smart Allocation",
    profile:       "Hospital Profile"
  };
  document.getElementById("topbarTitle").textContent = titles[name] || name;

  // Lazy load sections
  if (name === "inventory")   window.loadHospitalInventory();
  if (name === "requests")    loadRequests();
  if (name === "responses")   loadDonorResponses();
  if (name === "profile")     loadProfile();
  if (name === "allocation")  loadSmartAllocation();
};


// ── Logout ─────────────────────────────────────────────────────
document.getElementById("logoutBtn").addEventListener("click", async () => {
  await signOut(auth);
  window.location.replace("../index.html");
});


// ══ SMART ALLOCATION ENGINE ════════════════════════════════════
// Loads open requests and runs the optimizer for each one.
// Displays ranked suggestions so staff can act immediately.

async function loadSmartAllocation() {
  const container = document.getElementById("allocationResults");
  if (!container) return;

  container.innerHTML = `<div class="loading-screen"><div class="spinner"></div></div>`;

  try {
    // Fetch this hospital's open requests
    const snap = await getDocs(
      query(collection(db, "bloodRequests"),
        where("requestedBy", "==", currentUser.uid),
        where("status", "==", "open"))
    );

    const requests = snap.docs.map(d => ({ id: d.id, ...d.data() }));

    if (requests.length === 0) {
      container.innerHTML = `
        <div class="empty-state">
          <div class="empty-icon">🧠</div>
          <p>No open requests to optimise.<br/>Submit a blood request first.</p>
          <a href="../pages/request.html" class="btn btn-primary btn-sm" style="margin-top:16px;">
            + Submit a Request
          </a>
        </div>`;
      return;
    }

    // Sort requests by priority score
    requests.sort((a, b) =>
      getPriorityScore(b.urgency, b.requestedAt) - getPriorityScore(a.urgency, a.requestedAt)
    );

    let html = `
      <div style="margin-bottom:var(--gap-lg);">
        <div class="card-title"><i class="fa-solid fa-brain" style="color:var(--red);margin-right:6px;"></i>Smart Allocation — ${requests.length} open request(s)</div>
        <p style="font-size:0.83rem;color:var(--muted);margin-top:4px;">
          Each request is ranked against all blood banks, hospital inventories, and donors by distance, availability and urgency.
        </p>
      </div>`;

    // Run optimizer for each request (top 3 suggestions each)
    for (const req of requests) {
      const suggestions = await runAllocationOptimizer(req);
      const top3        = suggestions.slice(0, 3);
      const urgClass    = req.urgency || "routine";

      const urgColor = urgClass === "critical" ? "var(--red)" : urgClass === "urgent" ? "var(--orange)" : "var(--green)";
      const urgBg    = urgClass === "critical" ? "var(--red-light)" : urgClass === "urgent" ? "var(--orange-light)" : "var(--green-light)";
      html += `
        <div class="card" style="margin-bottom:var(--gap-lg);border-left:3px solid ${urgColor};">
          <div style="display:flex;align-items:center;gap:12px;margin-bottom:var(--gap-md);flex-wrap:wrap;">
            <span class="blood-pill">${req.bloodGroup || "?"}</span>
            <div style="flex:1;">
              <div style="font-weight:700;">${req.patientRef || req.hospitalName || "Patient"} — ${req.unitsRequired || 1} unit(s)</div>
              <div style="font-size:0.78rem;color:var(--muted);">${req.medicalReason || ""} · ${formatDate(req.requestedAt)}</div>
            </div>
            <span style="font-size:0.75rem;font-weight:600;color:${urgColor};background:${urgBg};padding:3px 10px;border-radius:12px;">
              ${capitalize(urgClass)}
            </span>
          </div>

          ${top3.length === 0
            ? `<div class="alert alert-info">No compatible sources found within range. Consider widening the search or contacting neighbouring hospitals.</div>`
            : `<div style="font-size:0.72rem;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:0.5px;margin-bottom:8px;">
                 Top Suggestions (by optimizer score)
               </div>
               <div style="display:flex;flex-direction:column;gap:6px;">
                 ${top3.map((s, i) => _renderSuggestionCard(s, i, req)).join("")}
               </div>`}
        </div>`;
    }

    container.innerHTML = html;

  } catch (err) {
    console.error("Smart allocation error:", err);
    container.innerHTML = `<div class="alert alert-error">Could not run optimizer: ${err.message}</div>`;
  }
}

function _renderSuggestionCard(s, rank, req) {
  const typeIcon = s.type === "bloodbank"
    ? `<i class="fa-solid fa-building-columns" style="color:var(--muted);font-size:0.85rem;"></i>`
    : s.type === "hospital"
    ? `<i class="fa-solid fa-hospital" style="color:var(--muted);font-size:0.85rem;"></i>`
    : `<i class="fa-solid fa-user" style="color:var(--muted);font-size:0.85rem;"></i>`;
  const isExact  = s.urgencyMatch === "exact";
  const scorePct = Math.round(s.score * 100);
  const distText = s.distanceKm != null ? `${s.distanceKm.toFixed(1)} km` : "—";
  const isTop    = rank === 0;

  return `
    <div style="background:var(--${isTop ? 'white' : 'bg'});border:1px solid var(--border);
      border-radius:10px;padding:12px 14px;${isTop ? 'box-shadow:var(--shadow-sm);' : ''}">
      <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
        <div style="width:24px;height:24px;border-radius:50%;background:var(--${isTop ? 'ink' : 'border'});
          color:${isTop ? '#fff' : 'var(--muted)'};display:flex;align-items:center;justify-content:center;
          font-size:0.72rem;font-weight:700;flex-shrink:0;">
          ${rank + 1}
        </div>
        ${typeIcon}
        <div style="flex:1;min-width:0;">
          <div style="font-weight:600;font-size:0.88rem;">${s.sourceName}</div>
          <div style="font-size:0.75rem;color:var(--muted);margin-top:2px;">
            <span>${s.bloodGroup}</span>
            <span style="margin:0 4px;">·</span>
            <span>${s.availableUnits} units</span>
            <span style="margin:0 4px;">·</span>
            <span><i class="fa-solid fa-location-dot"></i> ${distText}</span>
            ${s.service24 ? `<span style="margin:0 4px;">·</span><span><i class="fa-solid fa-circle-check" style="color:var(--green);"></i> 24-hr</span>` : ""}
            ${s.phone ? `<span style="margin:0 4px;">·</span><span><i class="fa-solid fa-phone"></i> ${s.phone}</span>` : ""}
          </div>
        </div>
        <span style="font-size:0.72rem;font-weight:600;color:${isExact ? 'var(--green)' : 'var(--muted)'};
          background:${isExact ? 'var(--green-light)' : 'var(--bg)'};
          padding:2px 8px;border-radius:10px;border:1px solid ${isExact ? 'var(--green-border)' : 'var(--border)'};
          flex-shrink:0;">
          ${isExact ? '<i class="fa-solid fa-check"></i> Exact Match' : '~ Compatible'}
        </span>
        <div style="text-align:right;flex-shrink:0;min-width:44px;">
          <div style="font-size:0.68rem;color:var(--muted);">Score</div>
          <div style="font-weight:700;color:var(--ink);font-size:0.95rem;">${scorePct}%</div>
        </div>
      </div>
      <div style="margin-top:8px;background:var(--border);border-radius:4px;height:3px;overflow:hidden;">
        <div style="height:3px;background:var(--${isTop ? 'ink' : 'muted'});width:${scorePct}%;border-radius:4px;opacity:${isTop ? 0.7 : 0.35};"></div>
      </div>
      ${isTop ? `
        <div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap;">
          <a href="../pages/nearest-banks.html?city=${encodeURIComponent(s.location||'')}"
            class="btn btn-primary btn-sm" style="text-decoration:none;">
            <i class="fa-solid fa-map-location-dot"></i> View on Map
          </a>
          ${s.phone
            ? `<a href="tel:${s.phone}" class="btn btn-outline btn-sm" style="text-decoration:none;">
                 <i class="fa-solid fa-phone"></i> Call Now
               </a>`
            : ""}
          <button class="btn btn-outline btn-sm"
            onclick="window._confirmAllocate('${req.id}','${s.sourceId}','${s.type}','${s.bloodGroup}',${req.unitsRequired||1},'${s.sourceName.replace(/'/g,"\\'")}')">
            <i class="fa-solid fa-circle-check"></i> Confirm Allocation
          </button>
        </div>` : ""}
    </div>`;
}

/** Confirm allocation — deduct inventory + mark request fulfilled */
window._confirmAllocate = async function(requestId, sourceId, sourceType, bloodGroup, units, sourceName) {
  const ok = confirm(`Confirm allocation of ${units} unit(s) of ${bloodGroup} from ${sourceName}?\n\nThis will deduct the units from their inventory and mark the request as fulfilled.`);
  if (!ok) return;

  try {
    const result = await deductInventory({
      sourceType,
      bankDocId:     sourceType === "bloodbank" ? sourceId : undefined,
      hospitalDocId: sourceType === "hospital"  ? sourceId : undefined,
      bloodGroup,
      units
    });

    if (!result.success) {
      showToast(`❌ Allocation failed: ${result.error}`, "error");
      return;
    }

    const now = new Date().toISOString();
    await updateDoc(doc(db, "bloodRequests", requestId), {
      status:       "fulfilled",
      fulfilledAt:  now,
      fulfilledBy:  currentUser.uid,
      fulfilledFrom: sourceId,
      fulfilledFromType: sourceType,
      fulfilledFromName: sourceName,
      updatedAt:    now
    });

    await addDoc(collection(db, "activity"), {
      type:      "smart_allocation_confirmed",
      requestId,
      message:   `Smart allocation: ${units}u of ${bloodGroup} from ${sourceName} → inventory deducted.`,
      timestamp: now
    });

    showToast(`✅ Allocated! ${units}u of ${bloodGroup} from ${sourceName}. Inventory updated.`, "success");
    loadSmartAllocation();
    loadStats();
  } catch (err) {
    showToast("Error: " + err.message, "error");
  }
};


// ── Helpers ───────────────────────────────────────────────────
function capitalize(str) {
  return str ? str.charAt(0).toUpperCase() + str.slice(1) : "";
}

// Sort array of objects by a date field, newest first
function sortByDate(arr) {
  return [...arr].sort((a, b) =>
    new Date(b.requestedAt || 0) - new Date(a.requestedAt || 0)
  );
}

function sortByField(arr, field) {
  return [...arr].sort((a, b) =>
    new Date(b[field] || 0) - new Date(a[field] || 0)
  );
}

function redirectByRole(role) {
  const routes = {
    individual: "../dashboards/individual-donor.html",
    bloodbank:  "../dashboards/bloodbank-admin.html",
    admin:      "../dashboards/admin.html"
  };
  window.location.href = routes[role] || "../index.html";
}