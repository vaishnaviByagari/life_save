// ============================================================
//  dashboards/admin.js  —  Task 2: Full admin with approvals + rich charts
// ============================================================

import { auth, db } from "../shared/firebase.js";
import { signOut, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js";
import { doc, getDoc, getDocs, updateDoc, collection,
         query, where, orderBy, limit, addDoc }
  from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";
import { showToast, formatDate, getDistanceKm } from "../shared/utils.js";
import { renderStackedBar, renderLineChart, renderPieChart,
         renderHorizBar, renderForecastBar, renderHeatmap,
         buildTimeSeries, buildMonthlySeries,
         BLOOD_COLORS as BC }                    from "../shared/charts.js";
import { predictShortage, buildGeoSupplyMap }    from "../shared/matching_engine.js";

let currentUser = null;
let userData    = null;
let pendingConfirmFn = null;

// ── Auth Guard ───────────────────────────────────────────────
onAuthStateChanged(auth, async (user) => {
  if (!user) { window.location.href = "../index.html"; return; }
  currentUser = user;
  try {
    const snap = await getDoc(doc(db, "users", user.uid));
    if (!snap.exists()) { window.location.href = "../index.html"; return; }
    userData = snap.data();
    const role = userData.role ?? userData.accountType;
    if (role !== "admin") { redirectByRole(role); return; }
    userData.role = role;
    initAdmin();
  } catch { window.location.href = "../index.html"; }
});

async function initAdmin() {
  document.getElementById("loadingScreen").style.display   = "none";
  document.getElementById("dashboardLayout").style.display = "grid";
  const name = userData.fullName || currentUser.email.split("@")[0];
  document.getElementById("sidebarName").textContent   = name;
  document.getElementById("sidebarAvatar").textContent = name.charAt(0).toUpperCase();
  document.getElementById("adminEmail").textContent    = currentUser.email;
  await loadOverview();
  pollApprovalBadge();
}

// ── Section navigation ────────────────────────────────────────
window.showSection = function(name) {
  document.querySelectorAll(".section-panel").forEach(p => p.classList.remove("active"));
  document.getElementById(`section-${name}`).classList.add("active");
  document.querySelectorAll(".nav-item").forEach(el =>
    el.classList.toggle("active", el.dataset.section === name));
  const titles = {
    overview:"Overview", approvals:"Pending Approvals", donors:"All Donors",
    hospitals:"Hospitals", bloodbanks:"Blood Banks & NGOs",
    requests:"All Blood Requests", activity:"Activity Log", stats:"Statistics"
  };
  document.getElementById("topbarTitle").textContent = titles[name] || name;
  if (name === "approvals") loadApprovals();
  if (name === "donors")    loadDonors();
  if (name === "hospitals") loadHospitals();
  if (name === "bloodbanks")loadBloodBanks();
  if (name === "requests")  loadAllRequests();
  if (name === "activity")  loadActivity();
  if (name === "stats")     loadStats();
};

// ── Overview ─────────────────────────────────────────────────
async function loadOverview() {
  try {
    const [donorsSnap, hospitalsSnap, banksSnap, reqSnap, pendingSnap] = await Promise.all([
      getDocs(query(collection(db,"donors"),  limit(500))),
      getDocs(query(collection(db,"hospitals"),limit(200))),
      getDocs(query(collection(db,"bloodBanks"),limit(200))),
      getDocs(query(collection(db,"bloodRequests"), where("status","==","open"), limit(200))),
      getDocs(query(collection(db,"users"), where("status","==","pending_approval"), limit(50)))
    ]);

    document.getElementById("statDonors").textContent    = donorsSnap.size;
    document.getElementById("statHospitals").textContent = hospitalsSnap.size;
    document.getElementById("statBanks").textContent     = banksSnap.size;
    document.getElementById("statRequests").textContent  = reqSnap.size;

    const pending = pendingSnap.size;
    const badge = document.getElementById("approvalBadge");
    badge.textContent    = pending;
    badge.style.display  = pending > 0 ? "inline" : "none";
    document.getElementById("pendingCount").textContent = `${pending} pending`;

    renderBloodGroupChart(donorsSnap.docs.map(d => d.data()));
    await loadRecentActivity();
    renderApprovalSummary(pendingSnap.docs.map(d => ({ id: d.id, ...d.data() })));

  } catch(err) { console.error(err); }
}

function renderBloodGroupChart(donors) {
  const counts = {};
  const GROUPS = ["A+","A-","B+","B-","O+","O-","AB+","AB-"];
  GROUPS.forEach(g => counts[g] = 0);
  donors.forEach(d => { if (d.bloodGroup && counts[d.bloodGroup] !== undefined) counts[d.bloodGroup]++; });
  const max = Math.max(...Object.values(counts), 1);

  const colors = {
    "A+":"#C8102E","A-":"#E05070","B+":"#2962FF","B-":"#6699FF",
    "O+":"#1A7A4A","O-":"#44BB88","AB+":"#B85C00","AB-":"#DDAA55"
  };

  document.getElementById("bloodGroupChart").innerHTML = `
    <div style="display:flex;align-items:flex-end;gap:10px;height:140px;padding:8px 0;">
      ${GROUPS.map(g => `
        <div style="flex:1;display:flex;flex-direction:column;align-items:center;gap:4px;">
          <span style="font-size:0.7rem;font-weight:700;color:var(--ink);">${counts[g]}</span>
          <div style="width:100%;background:${colors[g]};border-radius:4px 4px 0 0;
            height:${Math.max((counts[g]/max)*110, counts[g]>0?4:0)}px;
            transition:height 0.6s ease;opacity:0.85;"></div>
          <span style="font-size:0.72rem;font-weight:700;color:${colors[g]};">${g}</span>
        </div>`).join("")}
    </div>
    <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin-top:8px;">
      ${GROUPS.map(g => `
        <div style="background:#fafafa;border:1px solid var(--border);border-radius:8px;
          padding:6px 8px;display:flex;align-items:center;gap:6px;">
          <div style="width:10px;height:10px;border-radius:50%;background:${colors[g]};flex-shrink:0;"></div>
          <span style="font-size:0.75rem;font-weight:600;">${g}</span>
          <span style="font-size:0.75rem;color:var(--muted);margin-left:auto;">${((counts[g]/donors.length||0)*100).toFixed(0)}%</span>
        </div>`).join("")}
    </div>`;
}

async function loadRecentActivity() {
  const container = document.getElementById("recentActivity");
  try {
    const snap = await getDocs(query(collection(db,"activity"), orderBy("timestamp","desc"), limit(8)));
    if (snap.empty) { container.innerHTML = `<p class="text-muted">No activity yet.</p>`; return; }
    container.innerHTML = snap.docs.map(d => {
      const a = d.data();
      return `<div class="activity-item">
        <div class="activity-dot"></div>
        <div>
          <div style="font-size:0.85rem;">${a.message || a.type}</div>
          <div class="activity-time">${formatDate(a.timestamp)}</div>
        </div>
      </div>`;
    }).join("");
  } catch { container.innerHTML = `<p class="text-muted">No activity data.</p>`; }
}

function renderApprovalSummary(pending) {
  const el = document.getElementById("approvalSummary");
  if (!el) return;
  if (pending.length === 0) {
    el.innerHTML = `<div class="empty-state"><div class="empty-icon">✅</div><p>No pending approvals!</p></div>`;
    return;
  }
  el.innerHTML = pending.slice(0,3).map(u => `
    <div style="display:flex;align-items:center;gap:12px;padding:10px 0;border-bottom:1px solid var(--border);">
      <div style="width:38px;height:38px;border-radius:10px;background:var(--red-light);
        display:flex;align-items:center;justify-content:center;font-size:1.1rem;">
        ${u.role==="hospital"?"🏥":u.role==="bloodbank"?"🩸":"🤝"}
      </div>
      <div style="flex:1;">
        <div style="font-weight:600;font-size:0.88rem;">${u.fullName}</div>
        <div style="font-size:0.75rem;color:var(--muted);">${capitalize(u.role)} • ${u.city||"—"}</div>
      </div>
      <div style="display:flex;gap:6px;">
        <button class="btn btn-primary btn-sm" onclick="approveUser('${u.id}','${u.role}')">Approve</button>
        <button class="btn btn-outline btn-sm" style="color:var(--red);border-color:var(--red);"
          onclick="rejectUser('${u.id}')">Reject</button>
      </div>
    </div>`).join("") +
    (pending.length > 3 ? `<p style="text-align:center;padding-top:8px;font-size:0.82rem;color:var(--muted);">
      <a href="#" onclick="showSection('approvals')">+${pending.length-3} more pending →</a></p>` : "");
}

async function pollApprovalBadge() {
  try {
    const snap = await getDocs(query(collection(db,"users"), where("status","==","pending_approval"), limit(50)));
    const badge = document.getElementById("approvalBadge");
    badge.textContent = snap.size;
    badge.style.display = snap.size > 0 ? "inline" : "none";
  } catch {}
  setTimeout(pollApprovalBadge, 30000);
}

// ── Approvals ────────────────────────────────────────────────
async function loadApprovals() {
  const container = document.getElementById("approvalList");
  container.innerHTML = `<div class="loading-screen"><div class="spinner"></div></div>`;
  try {
    const snap = await getDocs(query(collection(db,"users"), where("status","==","pending_approval")));
    const pending = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    document.getElementById("pendingCount").textContent = `${pending.length} pending`;

    if (pending.length === 0) {
      container.innerHTML = `<div class="empty-state"><div class="empty-icon">✅</div><p>All clear — no pending approvals.</p></div>`;
      return;
    }
    container.innerHTML = pending.map(u => buildApprovalCard(u)).join("");
  } catch(err) {
    container.innerHTML = `<div class="alert alert-error">Failed to load: ${err.message}</div>`;
  }
}

function buildApprovalCard(u) {
  const roleIcon  = u.role==="hospital"?"🏥":u.role==="bloodbank"?"🩸":"🤝";
  const roleLabel = u.role==="hospital"?"Hospital":u.role==="bloodbank"?"Blood Bank / NGO":"Organisation";
  const since     = formatDate(u.createdAt);
  return `
    <div class="approval-card" id="appr-${u.id}">
      <div class="appr-icon" style="font-size:1.6rem;">${roleIcon}</div>
      <div class="appr-info">
        <div class="appr-name">${u.fullName}</div>
        <div class="appr-meta">
          <span class="badge badge-orange" style="margin-right:6px;">${roleLabel}</span>
          📧 ${u.email} &nbsp;•&nbsp; 📞 ${u.phone||"—"} &nbsp;•&nbsp; 📍 ${u.city||"—"}, ${u.state||"—"}
          &nbsp;•&nbsp; Registered ${since}
        </div>
        <div style="margin-top:8px;display:flex;flex-wrap:wrap;gap:8px;" id="extra-${u.id}">
          <span style="font-size:0.78rem;color:var(--muted);">Loading details…</span>
        </div>
      </div>
      <div class="approval-actions">
        <button class="btn btn-primary" onclick="approveUser('${u.id}','${u.role}')">✅ Approve</button>
        <button class="btn btn-outline" style="color:var(--red);border-color:var(--red);"
          onclick="rejectUser('${u.id}')">❌ Reject</button>
      </div>
    </div>`;
}

// Load extra org details into the approval card
async function enrichApprovalCard(uid, role) {
  const container = document.getElementById(`extra-${uid}`);
  if (!container) return;
  try {
    const colMap = { hospital:"hospitals", bloodbank:"bloodBanks", society:"organizations" };
    const colName = colMap[role];
    if (!colName) return;
    const snap = await getDocs(query(collection(db,colName), where("userId","==",uid), limit(1)));
    if (snap.empty) { container.innerHTML = ""; return; }
    const d = snap.docs[0].data();
    const pills = [];
    if (d.hospitalName)  pills.push(`🏥 ${d.hospitalName}`);
    if (d.bankName)      pills.push(`🩸 ${d.bankName}`);
    if (d.orgName)       pills.push(`🤝 ${d.orgName}`);
    if (d.licenceNo)     pills.push(`📋 Lic: ${d.licenceNo}`);
    if (d.hospitalType || d.bankType || d.orgType) pills.push(`Type: ${d.hospitalType||d.bankType||d.orgType}`);
    if (d.beds)          pills.push(`🛏 ${d.beds} beds`);
    container.innerHTML = pills.map(p => `<span style="background:#f5f5f5;border:1px solid var(--border);
      border-radius:20px;padding:2px 10px;font-size:0.75rem;">${p}</span>`).join("");
  } catch { container.innerHTML = ""; }
}

// After approval list renders, enrich cards
const _origLoadApprovals = window.loadApprovals;
window.loadApprovals = async function() {
  await loadApprovals();
  const snap = await getDocs(query(collection(db,"users"), where("status","==","pending_approval")));
  snap.docs.forEach(d => enrichApprovalCard(d.id, d.data().role));
};

window.approveUser = function(uid, role) {
  showConfirm(
    "✅ Approve Account",
    "Are you sure you want to approve this account? They will immediately gain access.",
    async () => {
      try {
        await updateDoc(doc(db,"users",uid), { status:"approved", approvedAt:new Date().toISOString(), approvedBy:currentUser.uid });
        await addDoc(collection(db,"activity"), {
          type:"account_approved", userId:uid, actorId:currentUser.uid,
          message:`Admin approved ${role} account (${uid})`, timestamp:new Date().toISOString()
        });
        document.getElementById(`appr-${uid}`)?.remove();
        showToast("✅ Account approved.", "success");
        pollApprovalBadge();
      } catch(e) { showToast("Error: "+e.message,"error"); }
    }
  );
};

window.rejectUser = function(uid) {
  showConfirm(
    "❌ Reject Account",
    "Are you sure you want to reject this registration? This cannot be undone.",
    async () => {
      try {
        await updateDoc(doc(db,"users",uid), { status:"rejected", rejectedAt:new Date().toISOString(), rejectedBy:currentUser.uid });
        await addDoc(collection(db,"activity"), {
          type:"account_rejected", userId:uid, actorId:currentUser.uid,
          message:`Admin rejected account (${uid})`, timestamp:new Date().toISOString()
        });
        document.getElementById(`appr-${uid}`)?.remove();
        showToast("Account rejected.", "warning");
        pollApprovalBadge();
      } catch(e) { showToast("Error: "+e.message,"error"); }
    }
  );
};

// ── Donors table ─────────────────────────────────────────────
window.loadDonors = async function() {
  const tbody = document.getElementById("donorsBody");
  const grp   = document.getElementById("donorGroupFilter").value;
  tbody.innerHTML = `<tr><td colspan="7" style="text-align:center;padding:2rem;color:var(--muted);">Loading…</td></tr>`;
  try {
    let q = query(collection(db,"donors"), limit(300));
    const snap = await getDocs(q);
    let donors = snap.docs.map(d => ({ id:d.id, ...d.data() }));
    if (grp) donors = donors.filter(d => d.bloodGroup === grp);
    if (!donors.length) {
      tbody.innerHTML = `<tr><td colspan="7" style="text-align:center;padding:2rem;color:var(--muted);">No donors found.</td></tr>`;
      return;
    }
    tbody.innerHTML = donors.map(d => `
      <tr>
        <td><strong>${d.name||"—"}</strong></td>
        <td><span class="blood-pill" style="width:auto;padding:2px 10px;">${d.bloodGroup||"—"}</span></td>
        <td>${d.phone||"—"}</td>
        <td>${d.city||"—"}</td>
        <td><span class="badge ${d.available?"badge-green":"badge-orange"}">${d.available?"Available":"Unavailable"}</span></td>
        <td>${formatDate(d.createdAt)}</td>
        <td><button class="btn btn-outline btn-sm" onclick="viewUser('${d.userId||d.id}')">View</button></td>
      </tr>`).join("");
  } catch(e) {
    tbody.innerHTML = `<tr><td colspan="7" class="text-muted" style="padding:1rem;">${e.message}</td></tr>`;
  }
};

// ── Hospitals table ───────────────────────────────────────────
async function loadHospitals() {
  const tbody = document.getElementById("hospitalsBody");
  tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;padding:2rem;">Loading…</td></tr>`;
  try {
    const snap = await getDocs(query(collection(db,"hospitals"),limit(300)));
    const rows = snap.docs.map(d => ({ id:d.id, ...d.data() }));
    if (!rows.length) { tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;padding:2rem;color:var(--muted);">None registered.</td></tr>`; return; }
    // Fetch statuses
    const statuses = {};
    for (const r of rows) {
      try {
        const us = await getDoc(doc(db,"users",r.userId));
        statuses[r.userId] = us.exists() ? us.data().status : "unknown";
      } catch { statuses[r.userId] = "unknown"; }
    }
    tbody.innerHTML = rows.map(r => {
      const st = statuses[r.userId] || "unknown";
      const stClass = st==="approved"?"badge-green":st==="pending_approval"?"badge-orange":"badge-red";
      return `
        <tr>
          <td><strong>${r.hospitalName||"—"}</strong></td>
          <td>${r.hospitalType||"—"}</td>
          <td>${r.city||"—"}</td>
          <td><code>${r.licenceNo||"—"}</code></td>
          <td><span class="badge ${stClass}">${capitalize(st.replace("_"," "))}</span></td>
          <td>
            ${st==="pending_approval"?`<button class="btn btn-primary btn-sm" onclick="approveUser('${r.userId}','hospital')">Approve</button>`:""}
            <button class="btn btn-outline btn-sm" onclick="viewUser('${r.userId}')">View</button>
          </td>
        </tr>`;
    }).join("");
  } catch(e) {
    tbody.innerHTML = `<tr><td colspan="6" style="padding:1rem;color:var(--muted);">${e.message}</td></tr>`;
  }
}

// ── Blood Banks table ─────────────────────────────────────────
async function loadBloodBanks() {
  const tbody = document.getElementById("bloodbanksBody");
  tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;padding:2rem;">Loading…</td></tr>`;
  try {
    const [banksSnap, orgsSnap] = await Promise.all([
      getDocs(query(collection(db,"bloodBanks"),limit(200))),
      getDocs(query(collection(db,"organizations"),limit(200)))
    ]);
    const rows = [
      ...banksSnap.docs.map(d => ({ id:d.id, type:"Blood Bank", ...d.data() })),
      ...orgsSnap.docs.map(d => ({ id:d.id, type:"NGO/Society", bankName:d.data().orgName, ...d.data() }))
    ];
    if (!rows.length) { tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;padding:2rem;color:var(--muted);">None registered.</td></tr>`; return; }
    tbody.innerHTML = rows.map(r => {
      const inv = r.inventory || {};
      const total = Object.values(inv).reduce((s,v)=>s+(v||0),0);
      return `
        <tr>
          <td><strong>${r.bankName||r.orgName||"—"}</strong></td>
          <td><span class="badge badge-blue">${r.type}</span></td>
          <td>${r.city||"—"}</td>
          <td>${total} units</td>
          <td><span class="badge badge-green">Registered</span></td>
          <td><button class="btn btn-outline btn-sm" onclick="viewUser('${r.userId}')">View</button></td>
        </tr>`;
    }).join("");
  } catch(e) {
    tbody.innerHTML = `<tr><td colspan="6" style="padding:1rem;color:var(--muted);">${e.message}</td></tr>`;
  }
}

// ── All Requests ──────────────────────────────────────────────
window.loadAllRequests = async function() {
  const tbody = document.getElementById("requestsBody");
  const filter = document.getElementById("reqFilter").value;
  tbody.innerHTML = `<tr><td colspan="7" style="text-align:center;padding:2rem;">Loading…</td></tr>`;
  try {
    let q = query(collection(db,"bloodRequests"), limit(200));
    if (filter) q = query(collection(db,"bloodRequests"), where("status","==",filter), limit(200));
    const snap = await getDocs(q);
    const reqs = snap.docs.map(d => ({ id:d.id, ...d.data() }));
    reqs.sort((a,b) => new Date(b.requestedAt||0) - new Date(a.requestedAt||0));
    if (!reqs.length) { tbody.innerHTML = `<tr><td colspan="7" style="text-align:center;padding:2rem;color:var(--muted);">No requests found.</td></tr>`; return; }
    tbody.innerHTML = reqs.map(r => {
      const urg = r.urgency||"routine";
      return `
        <tr>
          <td><span class="blood-pill" style="width:auto;padding:2px 10px;">${r.bloodGroup||"—"}</span></td>
          <td>${r.patientName||"—"}</td>
          <td>${r.hospitalName||"—"}</td>
          <td>${r.unitsRequired||1}</td>
          <td><span class="urgency-${urg}">${capitalize(urg)}</span></td>
          <td><span class="badge ${r.status==="fulfilled"?"badge-green":"badge-orange"}">${capitalize(r.status||"open")}</span></td>
          <td>${formatDate(r.requestedAt)}</td>
        </tr>`;
    }).join("");
  } catch(e) {
    tbody.innerHTML = `<tr><td colspan="7" style="padding:1rem;color:var(--muted);">${e.message}</td></tr>`;
  }
};

// ── Activity Log ──────────────────────────────────────────────
async function loadActivity() {
  const container = document.getElementById("fullActivityFeed");
  container.innerHTML = `<div class="loading-screen"><div class="spinner"></div></div>`;
  try {
    const snap = await getDocs(query(collection(db,"activity"), orderBy("timestamp","desc"), limit(100)));
    if (snap.empty) { container.innerHTML = `<p class="text-muted" style="padding:1rem;">No activity recorded.</p>`; return; }
    container.innerHTML = snap.docs.map(d => {
      const a = d.data();
      const icon = a.type?.includes("approve")?"✅":a.type?.includes("reject")?"❌":a.type?.includes("request")?"🚑":a.type?.includes("register")?"🎉":"📋";
      return `<div class="activity-item">
        <div class="activity-dot"></div>
        <div style="flex:1;">
          <div style="font-size:0.85rem;">${icon} ${a.message||a.type}</div>
          <div class="activity-time">${formatDate(a.timestamp)}</div>
        </div>
      </div>`;
    }).join("");
  } catch { container.innerHTML = `<p class="text-muted" style="padding:1rem;">Could not load activity.</p>`; }
}

// ── Task 4: Statistics with rich multi-level visualizations ──
async function loadStats() {
  const container = document.getElementById("statsContainer");
  container.innerHTML = `<div class="loading-screen"><div class="spinner"></div></div>`;
  try {
    const [donorsSnap, banksSnap, reqSnap, hospSnap, allReqSnap] = await Promise.all([
      getDocs(query(collection(db,"donors"),limit(500))),
      getDocs(query(collection(db,"bloodBanks"),limit(200))),
      getDocs(query(collection(db,"bloodRequests"), where("status","==","open"), limit(200))),
      getDocs(query(collection(db,"hospitals"),limit(200))),
      getDocs(query(collection(db,"bloodRequests"),limit(500)))
    ]);

    const donors   = donorsSnap.docs.map(d=>d.data());
    const banks    = banksSnap.docs.map(d=>d.data());
    const requests = allReqSnap.docs.map(d=>d.data());
    const GROUPS   = ["A+","A-","B+","B-","O+","O-","AB+","AB-"];

    // ── Aggregations ──────────────────────────────────────
    // Total inventory per group across all banks
    const invTotal = {}; GROUPS.forEach(g=>invTotal[g]=0);
    banks.forEach(b=>{ const inv=b.inventory||{}; GROUPS.forEach(g=>invTotal[g]+=(inv[g]||0)); });

    // Donor count per group
    const bgCount = {}; GROUPS.forEach(g=>bgCount[g]=0);
    donors.forEach(d=>{ if(bgCount[d.bloodGroup]!==undefined) bgCount[d.bloodGroup]++; });

    // Request urgency breakdown
    const urgCount = {critical:0,urgent:0,routine:0};
    requests.forEach(r=>{ if(urgCount[r.urgency]!==undefined) urgCount[r.urgency]++; });

    // Status breakdown
    const statusCount = {open:0,fulfilled:0,cancelled:0};
    requests.forEach(r=>{ if(statusCount[r.status]!==undefined) statusCount[r.status]++; });

    // City distribution
    const cityCount = {};
    [...donors,...banks].forEach(x=>{ if(x.city) cityCount[x.city]=(cityCount[x.city]||0)+1; });

    // Donor monthly growth
    const { points: donorMonthly } = buildMonthlySeries(donorsSnap.docs.map(d=>d.data()), "createdAt", 6);

    // Request vs Fulfilled trend (last 14 days)
    const allReqPts   = buildTimeSeries(requests, "requestedAt", 14);
    const fulfilledPts= buildTimeSeries(requests.filter(r=>r.status==="fulfilled"), "fulfilledAt", 14);

    // Shortage predictor — using matching_engine EMA
    const forecast = predictShortage(requests, Math.max(2, Math.round(requests.length/30*0.6)));

    // Geographic supply map from matching_engine
    const geoData = buildGeoSupplyMap(banks, donors).slice(0,20).map(c=>({ city:c.city, value:c.value }));

    // ── Build the stats page HTML ──────────────────────────
    container.innerHTML = `

      <!-- ① KPI Row -->
      <div class="stats-row" style="margin-bottom:var(--gap-xl);">
        ${[
          {icon:"🧑",label:"Registered Donors",value:donors.length,color:"red"},
          {icon:"🏥",label:"Hospitals",value:hospSnap.size,color:"blue"},
          {icon:"🩸",label:"Blood Banks",value:banks.length,color:"green"},
          {icon:"🚑",label:"Open Requests",value:reqSnap.size,color:"orange"}
        ].map(s=>`
          <div class="stat-card">
            <div class="stat-icon ${s.color}">${s.icon}</div>
            <div class="stat-info">
              <div class="stat-value">${s.value}</div>
              <div class="stat-label">${s.label}</div>
            </div>
          </div>`).join("")}
      </div>

      <!-- ② Blood Availability Stacked Bar + Emergency Pie -->
      <div style="display:grid;grid-template-columns:1.6fr 1fr;gap:var(--gap-lg);margin-bottom:var(--gap-lg);">
        <div class="card">
          <div class="card-title">🩸 Blood Availability Distribution</div>
          <p style="font-size:0.78rem;color:var(--muted);margin-bottom:10px;">
            Units in stock (blue) vs registered donor count (red) per blood group
          </p>
          <div id="adminStackedBar"></div>
        </div>
        <div class="card">
          <div class="card-title">🚨 Emergency Request Breakdown</div>
          <p style="font-size:0.78rem;color:var(--muted);margin-bottom:10px;">
            Distribution of requests by urgency level
          </p>
          <div id="adminUrgencyPie"></div>
        </div>
      </div>

      <!-- ③ Request vs Supply Trend Line Chart -->
      <div class="card" style="margin-bottom:var(--gap-lg);">
        <div class="card-title">📈 Request vs Fulfilment Trend (Last 14 Days)</div>
        <p style="font-size:0.78rem;color:var(--muted);margin-bottom:10px;">
          Track system efficiency — a growing gap means supply is falling behind demand
        </p>
        <div id="adminTrendChart"></div>
      </div>

      <!-- ④ Donor Activity + City Heatmap -->
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:var(--gap-lg);margin-bottom:var(--gap-lg);">
        <div class="card">
          <div class="card-title">🧑 Donor Registration Trend</div>
          <p style="font-size:0.78rem;color:var(--muted);margin-bottom:10px;">New donors registered per month</p>
          <div id="adminDonorTrend"></div>
        </div>
        <div class="card">
          <div class="card-title">📍 Geographic Donor Density</div>
          <p style="font-size:0.78rem;color:var(--muted);margin-bottom:10px;">
            City-level donor + blood bank heatmap — darker = more resources
          </p>
          <div id="adminHeatmap"></div>
        </div>
      </div>

      <!-- ⑤ Blood Shortage Predictor -->
      <div class="card" style="margin-bottom:var(--gap-lg);">
        <div class="card-title">🔮 7-Day Blood Shortage Predictor</div>
        <p style="font-size:0.78rem;color:var(--muted);margin-bottom:10px;">
          AI forecast based on 30-day request trend — red bars indicate predicted shortage risk
        </p>
        <div id="adminForecast"></div>
      </div>

      <!-- ⑥ Inventory Horizontal Bars + Status donut -->
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:var(--gap-lg);margin-bottom:var(--gap-lg);">
        <div class="card">
          <div class="card-title">🏦 Total Inventory Across All Banks</div>
          <p style="font-size:0.78rem;color:var(--muted);margin-bottom:10px;">Combined units available per blood group</p>
          <div id="adminInvHoriz"></div>
        </div>
        <div class="card">
          <div class="card-title">✅ Request Fulfilment Status</div>
          <p style="font-size:0.78rem;color:var(--muted);margin-bottom:10px;">Open, fulfilled, and cancelled requests</p>
          <div id="adminStatusPie"></div>
        </div>
      </div>`;

    // ── Render all charts ─────────────────────────────────

    // ① Stacked bar: each blood group → [stock units, donor count]
    renderStackedBar(document.getElementById("adminStackedBar"),
      GROUPS.map(g=>({
        label: g,
        segments: [
          { label:"Stock Units", value: invTotal[g], color: BLOOD_COLORS[g] || "#2962FF" },
          { label:"Donors",      value: bgCount[g],  color: BLOOD_COLORS[g]+"44" || "#88aaff" }
        ]
      })),
      { height:200 }
    );

    // ② Urgency pie
    renderPieChart(document.getElementById("adminUrgencyPie"),
      [
        { label:"Critical", value:urgCount.critical, color:"#C8102E" },
        { label:"Urgent",   value:urgCount.urgent,   color:"#B85C00" },
        { label:"Routine",  value:urgCount.routine,  color:"#1A7A4A" }
      ],
      { size:180, donut:true }
    );

    // ③ Request vs Fulfilment trend line chart
    renderLineChart(document.getElementById("adminTrendChart"),
      [
        { label:"Requests",  color:"#C8102E", points: allReqPts },
        { label:"Fulfilled", color:"#1A7A4A", points: fulfilledPts }
      ],
      { height:180 }
    );

    // ④a Donor monthly bar
    renderLineChart(document.getElementById("adminDonorTrend"),
      [{ label:"New Donors", color:"#2962FF", points: donorMonthly }],
      { height:160, fillArea:true }
    );

    // ④b City heatmap — from matching_engine geo analysis
    renderHeatmap(document.getElementById("adminHeatmap"), geoData.length ? geoData : Object.entries(cityCount).sort((a,b)=>b[1]-a[1]).slice(0,18).map(([city,value])=>({ city, value })));

    // ⑤ Forecast bars — EMA-based prediction from matching_engine
    renderForecastBar(document.getElementById("adminForecast"), forecast,
      { threshold: Math.max(2, Math.round(requests.length/30*0.6)), height:160 }
    );

    // ⑥a Inventory horizontal
    renderHorizBar(document.getElementById("adminInvHoriz"),
      GROUPS.map(g=>({ label:g, value:invTotal[g] }))
    );

    // ⑥b Status pie
    renderPieChart(document.getElementById("adminStatusPie"),
      [
        { label:"Open",      value:statusCount.open,      color:"#B85C00" },
        { label:"Fulfilled", value:statusCount.fulfilled,  color:"#1A7A4A" },
        { label:"Cancelled", value:statusCount.cancelled,  color:"#e0e0e0" }
      ],
      { size:180, donut:true }
    );

  } catch(e) {
    container.innerHTML = `<div class="alert alert-error">${e.message}</div>`;
  }
}

// blood colors imported as BC from charts.js
const BLOOD_COLORS = BC;

// ── View user detail modal ────────────────────────────────────
window.viewUser = async function(uid) {
  try {
    const snap = await getDoc(doc(db,"users",uid));
    if (!snap.exists()) { showToast("User not found.","error"); return; }
    const u = snap.data();
    document.getElementById("confirmTitle").textContent   = `${u.fullName||"User"} — ${capitalize(u.role||"")}`;
    document.getElementById("confirmMessage").innerHTML   = `
      <div style="font-size:0.85rem;line-height:2;">
        📧 ${u.email||"—"}<br/>📞 ${u.phone||"—"}<br/>
        📍 ${u.city||"—"}, ${u.state||"—"}<br/>
        🗓 Registered: ${formatDate(u.createdAt)}<br/>
        Status: <span class="badge ${u.status==="approved"?"badge-green":"badge-orange"}">${capitalize(u.status||"")}</span>
      </div>`;
    document.getElementById("confirmYesBtn").style.display = "none";
    document.getElementById("confirmModal").classList.add("open");
  } catch(e) { showToast("Error: "+e.message,"error"); }
};

// ── Confirm modal ─────────────────────────────────────────────
function showConfirm(title, message, onConfirm) {
  document.getElementById("confirmTitle").textContent      = title;
  document.getElementById("confirmMessage").textContent    = message;
  document.getElementById("confirmYesBtn").style.display   = "inline-flex";
  pendingConfirmFn = onConfirm;
  document.getElementById("confirmModal").classList.add("open");
}

document.getElementById("confirmYesBtn").addEventListener("click", async () => {
  closeModal("confirmModal");
  if (pendingConfirmFn) { await pendingConfirmFn(); pendingConfirmFn = null; }
});

window.closeModal = function(id) {
  document.getElementById(id).classList.remove("open");
};

document.querySelectorAll(".modal-overlay").forEach(m => {
  m.addEventListener("click", e => { if(e.target===m) m.classList.remove("open"); });
});

document.getElementById("logoutBtn").addEventListener("click", async () => {
  await signOut(auth);
  window.location.href = "../index.html";
});

function capitalize(s) { return s ? s.charAt(0).toUpperCase()+s.slice(1) : ""; }
function redirectByRole(role) {
  const r = {individual:"../dashboards/individual-donor.html",hospital:"../dashboards/hospital-dashboard.html",
    bloodbank:"../dashboards/bloodbank-admin.html"};
  window.location.href = r[role]||"../index.html";
}