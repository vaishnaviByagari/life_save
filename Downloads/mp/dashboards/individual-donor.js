// ============================================================
//  dashboards/individual-donor.js
//  Handles: auth guard, donor data, nearby requests,
//           donation history, compatibility checker, profile
// ============================================================

import { auth, db }                                       from "../shared/firebase.js";
import { signOut, onAuthStateChanged }                     from "https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js";
import { doc, getDoc, getDocs, addDoc, updateDoc,
         collection, query, where, orderBy, limit,
         onSnapshot }                                      from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";
import { showToast, getCompatibleDonors,
         getCompatibleRecipients, formatDate,
         getPriorityScore, getDistanceKm,
         checkDonorEligibility }                           from "../shared/utils.js";
import { isDonorEligible }                                 from "../shared/optimizer.js";
import { renderDonutRing, renderLineChart, renderImpactBubbles,
         buildMonthlySeries }                              from "../shared/charts.js";

// ── State ─────────────────────────────────────────────────────
let currentUser  = null;
let userData     = null;       // Firestore user document
let donorDocId   = null;       // ID in the 'donors' collection
let donorData    = null;       // donor document data (blood group, lat/lng)
let allRequests  = [];         // cached blood requests (distance-filtered)
let notifyUnsubscribe = null;  // real-time listener cleanup

const NEARBY_KM  = 20;         // donor sees requests within 20 km


// ── Auth guard ────────────────────────────────────────────────
onAuthStateChanged(auth, async (user) => {
  if (!user) {
    window.location.href = "../index.html";
    return;
  }

  currentUser = user;

  try {
    const snap = await getDoc(doc(db, "users", user.uid));
    if (!snap.exists()) { window.location.href = "../index.html"; return; }

    userData = snap.data();
    const role   = userData.role ?? userData.accountType;
    const status = userData.status ?? "approved";

    // Non-individual roles → redirect to correct dashboard
    if (role !== "individual" && userData.accountType !== "individual") {
      redirectByRole(role);
      return;
    }

    if (status === "pending_setup") { window.location.href = "../auth/signup.html"; return; }
    // Individual donors are auto-approved, but guard just in case
    if (status === "rejected") { window.location.href = "../index.html"; return; }

    initDashboard();
  } catch (err) {
    console.error("Auth error:", err);
    window.location.href = "../index.html";
  }
});


// ── Initialize dashboard ──────────────────────────────────────
async function initDashboard() {
  // Show dashboard, hide loader
  document.getElementById("loadingScreen").style.display   = "none";
  document.getElementById("dashboardLayout").style.display = "grid";

  // Fill name / avatar
  const name = userData.fullName || currentUser.email.split("@")[0];
  document.getElementById("welcomeName").textContent  = name.split(" ")[0];
  document.getElementById("sidebarName").textContent  = name;
  document.getElementById("sidebarAvatar").textContent = name.charAt(0).toUpperCase();
  document.getElementById("topbarTitle").textContent  = "Overview";

  // Load donor record
  await loadDonorRecord();

  // Load overview data
  await loadOverviewRequests();
  loadDonationHistory();

  // Start real-time listener for NGO contact requests (Step 4)
  startNotifyListener();
}


// ── Load donor record from 'donors' collection ────────────────
async function loadDonorRecord() {
  try {
    const q    = query(collection(db, "donors"), where("userId", "==", currentUser.uid), limit(1));
    const snap = await getDocs(q);

    if (!snap.empty) {
      const d = snap.docs[0];
      donorDocId = d.id;
      donorData  = d.data();

      // Blood group badge
      document.getElementById("bloodGroupBadge").textContent = donorData.bloodGroup || "?";

      // ── Eligibility check (90-day rule) ──────────────────────
      const eligResult = checkDonorEligibility(donorData.lastDonation);

      // Availability toggle — force off if not eligible
      let avail = donorData.available === true || donorData.available === "yes";
      if (!eligResult.eligible) avail = false;
      document.getElementById("availToggle").checked = avail;
      updateAvailLabel(avail);

      // Show eligibility status
      const nextDateEl = document.getElementById("statNextDate");
      if (nextDateEl) {
        if (eligResult.eligible) {
          nextDateEl.textContent = "Now ✓";
          nextDateEl.style.color = "var(--green)";
        } else {
          nextDateEl.textContent = formatDate(eligResult.nextDate?.toISOString());
          nextDateEl.style.color = "var(--orange)";
        }
      }

      // Show eligibility banner if not yet eligible
      const eligBanner = document.getElementById("eligibilityBanner");
      if (eligBanner) {
        if (!eligResult.eligible) {
          eligBanner.innerHTML = `
            <div style="background:#fff8e1;border:1px solid #ffe082;border-radius:10px;
              padding:12px 16px;font-size:0.85rem;margin-bottom:var(--gap-md);display:flex;align-items:center;gap:10px;">
              ⏳ <div>
                <strong>Not yet eligible to donate.</strong><br/>
                <span style="color:var(--muted);">${eligResult.reason}</span>
              </div>
            </div>`;
          eligBanner.style.display = "block";
        } else {
          eligBanner.style.display = "none";
        }
      }

    } else {
      document.getElementById("bloodGroupBadge").textContent = "?";
    }
  } catch (err) {
    console.error("Donor record error:", err);
  }
}


// ── Load overview requests (compatible + nearby ≤20km) ────────
async function loadOverviewRequests() {
  const container = document.getElementById("overviewRequests");

  try {
    // Get donor's blood group + coordinates
    const bloodGroup = donorData?.bloodGroup || null;
    const myLat      = donorData?.latitude  || userData?.latitude  || null;
    const myLng      = donorData?.longitude || userData?.longitude || null;

    // Fetch open requests
    const reqSnap = await getDocs(
      query(collection(db, "bloodRequests"),
        where("status", "==", "open"),
        orderBy("requestedAt", "desc"),
        limit(200))
    );

    let requests = reqSnap.docs.map(d => ({ id: d.id, ...d.data() }));

    // ── Step 2: Filter by blood group compatibility ──
    if (bloodGroup) {
      requests = requests.filter(r =>
        getCompatibleDonors(r.bloodGroup).includes(bloodGroup)
      );
    }

    // ── Step 2: Attach distance + filter ≤20km (only if we have coords) ──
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
    requests.sort((a, b) =>
      getPriorityScore(b.urgency, b.requestedAt) - getPriorityScore(a.urgency, a.requestedAt)
    );

    allRequests = requests;  // cache for full section

    // Update stat
    document.getElementById("statNearby").textContent = requests.length;

    // Render first 3 in overview
    renderRequestCards(container, requests.slice(0, 3));

  } catch (err) {
    console.error("Requests error:", err);
    container.innerHTML = `<div class="alert alert-error">Could not load requests.</div>`;
  }
}


// ── Load all requests (full section) ─────────────────────────
window.loadRequests = async function () {
  const container  = document.getElementById("allRequests");
  const urgFilter  = document.getElementById("filterUrgency").value;
  const grpFilter  = document.getElementById("filterGroup").value;

  container.innerHTML = `<div class="loading-screen"><div class="spinner"></div></div>`;

  try {
    // Re-fetch if allRequests is empty (e.g. user navigated directly)
    if (!allRequests.length) await loadOverviewRequests();

    let filtered = [...allRequests];

    if (urgFilter) filtered = filtered.filter(r => r.urgency === urgFilter);
    if (grpFilter) filtered = filtered.filter(r => r.bloodGroup === grpFilter);

    filtered.sort((a, b) =>
      getPriorityScore(b.urgency, b.requestedAt) - getPriorityScore(a.urgency, a.requestedAt)
    );

    renderRequestCards(container, filtered);
  } catch (err) {
    container.innerHTML = `<div class="alert alert-error">Could not load requests.</div>`;
  }
};


// ── Render request cards ──────────────────────────────────────
function renderRequestCards(container, requests) {
  if (requests.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">🔍</div>
        <p>No blood requests within ${NEARBY_KM} km that match your blood group.</p>
      </div>`;
    return;
  }

  container.innerHTML = requests.map(r => {
    const distStr = r.distanceKm != null
      ? `📍 ${r.distanceKm.toFixed(1)} km away`
      : `📍 ${r.city || "Unknown Location"}`;
    return `
    <div class="request-card ${r.urgency || 'routine'}">
      <div class="blood-pill">${r.bloodGroup || "?"}</div>
      <div class="req-info">
        <div class="req-title">${r.patientName || "Patient"} — ${r.unitsRequired || 1} unit(s) needed</div>
        <div class="req-meta">
          <span>🏥 ${r.hospitalName || "Unknown Hospital"}</span>
          <span>${distStr}</span>
          <span>📅 ${formatDate(r.requestedAt)}</span>
        </div>
      </div>
      <div class="req-actions">
        <span class="urgency-${r.urgency || 'routine'}">${capitalize(r.urgency || "Routine")}</span>
        <button class="btn btn-primary btn-sm"
          onclick="respondToRequest('${r.id}', '${(r.hospitalName||"").replace(/'/g,"\\'")}', '${r.bloodGroup||""}', '${r.distanceKm != null ? r.distanceKm.toFixed(1) : ""}')">
          Respond
        </button>
      </div>
    </div>`
  }).join("");
}


// ── Respond to a request ──────────────────────────────────────
window.respondToRequest = async function (requestId, hospitalName, bloodGroup, distanceKm) {
  const distLabel = distanceKm ? `${distanceKm} km away` : "";
  const confirmed = confirm(
    `Respond to the ${bloodGroup} blood request at ${hospitalName}?${distLabel ? "\nDistance: " + distLabel : ""}\n\nThe hospital will see your name and phone number to contact you.`
  );
  if (!confirmed) return;

  try {
    const now = new Date().toISOString();

    // Step 5 — Write to donorResponses
    await addDoc(collection(db, "donorResponses"), {
      requestId,
      donorId:    currentUser.uid,
      donorName:  userData.fullName || currentUser.email,
      donorPhone: userData.phone    || null,
      bloodGroup: donorData?.bloodGroup || null,
      distanceKm: distanceKm ? parseFloat(distanceKm) : null,
      status:     "offered",
      offeredAt:  now
    });

    // If this response was triggered by an NGO contact request, mark it as offered
    try {
      const cqSnap = await getDocs(
        query(collection(db, "donorContactRequests"),
          where("donorId",   "==", currentUser.uid),
          where("requestId", "==", requestId),
          where("status",    "==", "pending"),
          limit(5))
      );
      for (const cDoc of cqSnap.docs) {
        await updateDoc(doc(db, "donorContactRequests", cDoc.id), {
          status:    "offered",
          updatedAt: now
        });
      }
    } catch (_) { /* non-critical */ }

    showToast("✅ Response sent! The hospital will contact you.", "success");

    // Dismiss any active alert banner for this request
    const banner = document.getElementById(`alert-${requestId}`);
    if (banner) banner.remove();
    updateAlertBadge();

  } catch (err) {
    showToast("Failed to send response. Please try again.", "error");
  }
};


// ── Load donation history ─────────────────────────────────────
async function loadDonationHistory() {
  const container = document.getElementById("donationHistory");

  try {
    const q    = query(
      collection(db, "donations"),
      where("donorId", "==", currentUser.uid),
      orderBy("donationDate", "desc")
    );
    const snap = await getDocs(q);
    const donations = snap.docs.map(d => ({ id: d.id, ...d.data() }));

    // Update stats
    document.getElementById("statDonations").textContent = donations.length;
    document.getElementById("statLives").textContent     = donations.length * 3;

    // ── Eligibility countdown ring ──────────────────────────
    const ringEl = document.getElementById("eligibilityRing");
    if (ringEl && donorData) {
      const { eligible, daysLeft, nextDate } = checkDonorEligibility(donorData.lastDonation);
      const pct = eligible ? 100 : Math.round(((90 - daysLeft) / 90) * 100);
      renderDonutRing(ringEl, pct, {
        daysLeft: eligible ? 0 : daysLeft,
        total: 90,
        size: 130,
        color: eligible ? "#1A7A4A" : "#B85C00",
        label: "days to go"
      });
    }

    // ── Impact bubbles ──────────────────────────────────────
    const impactEl = document.getElementById("impactBubbles");
    if (impactEl) {
      renderImpactBubbles(impactEl, donations.length, { perDonation: 3 });
    }

    // ── Donation history timeline ───────────────────────────
    if (donations.length === 0) {
      container.innerHTML = `
        <div class="empty-state">
          <div class="empty-icon">🩸</div>
          <p>No donations recorded yet. Log your first donation!</p>
        </div>`;

      // Still show ring + impact for 0 donations
      return;
    }

    // Monthly trend line
    const trendEl = document.getElementById("donationTrendChart");
    if (trendEl) {
      const { points } = buildMonthlySeries(
        donations.map(d=>({ createdAt: d.donationDate })), "createdAt", 6
      );
      renderLineChart(trendEl,
        [{ label:"Donations/Month", color:"#C8102E", points }],
        { height:140, fillArea:true }
      );
    }

    container.innerHTML = donations.map(d => `
      <div class="history-item">
        <div class="history-dot"></div>
        <div class="history-info">
          <div class="history-title">${d.location || "Blood Donation"} — ${d.units || 1} unit(s)</div>
          <div class="history-date">${formatDate(d.donationDate)} ${d.notes ? "· " + d.notes : ""}</div>
        </div>
        <span class="badge badge-green">Completed</span>
      </div>`).join("");

  } catch (err) {
    console.error("History error:", err);
    container.innerHTML = `<div class="alert alert-error">Could not load history.</div>`;
  }
}


// ── Log donation modal ────────────────────────────────────────
window.openLogDonationModal = function () {
  document.getElementById("donationDate").value     = new Date().toISOString().split("T")[0];
  document.getElementById("logDonationModal").classList.add("open");
};

window.logDonation = async function () {
  const date     = document.getElementById("donationDate").value;
  const location = document.getElementById("donationLocation").value.trim();
  const units    = parseInt(document.getElementById("donationUnits").value) || 1;
  const notes    = document.getElementById("donationNotes").value.trim();

  if (!date) { showToast("Please select a donation date.", "error"); return; }

  try {
    await addDoc(collection(db, "donations"), {
      donorId:      currentUser.uid,
      donorName:    userData.fullName,
      donationDate: date,
      location,
      units,
      notes,
      createdAt:    new Date().toISOString()
    });

    // Update lastDonation in donor record
    if (donorDocId) {
      await updateDoc(doc(db, "donors", donorDocId), {
        lastDonation: date,
        updatedAt:    new Date().toISOString()
      });
    }

    showToast("🩸 Donation logged! Thank you.", "success");
    closeModal("logDonationModal");
    loadDonationHistory();

  } catch (err) {
    showToast("Failed to log donation. Please try again.", "error");
  }
};


// ── Availability toggle ───────────────────────────────────────
window.toggleAvailability = async function () {
  const isAvail = document.getElementById("availToggle").checked;
  updateAvailLabel(isAvail);

  if (!donorDocId) return;

  try {
    await updateDoc(doc(db, "donors", donorDocId), {
      available:  isAvail,
      updatedAt:  new Date().toISOString()
    });
    showToast(isAvail ? "✅ You are now marked as available." : "You are now marked as unavailable.", "info");
  } catch {
    showToast("Could not update availability.", "error");
  }
};

function updateAvailLabel(isAvail) {
  document.getElementById("availLabel").style.display   = isAvail ? "none" : "inline";
  document.getElementById("availLabelOn").style.display = isAvail ? "inline" : "none";
}


// ── Compatibility checker ─────────────────────────────────────
window.runCompatCheck = function () {
  const group  = document.getElementById("compatGroup").value;
  const result = document.getElementById("compatResult");

  if (!group) { result.style.display = "none"; return; }

  const donors     = getCompatibleDonors(group);
  const recipients = getCompatibleRecipients(group);

  document.getElementById("donateTo").innerHTML =
    recipients.map(g => `<span class="blood-pill" style="width:auto;padding:4px 12px;">${g}</span>`).join("") || "<span class='text-muted'>None</span>";

  document.getElementById("receiveFrom").innerHTML =
    donors.map(g => `<span class="blood-pill" style="background:var(--green);width:auto;padding:4px 12px;">${g}</span>`).join("") || "<span class='text-muted'>None</span>";

  result.style.display = "block";
};


// ── Profile section ───────────────────────────────────────────
async function loadProfile() {
  const container = document.getElementById("profileFields");

  try {
    const q    = query(collection(db, "donors"), where("userId", "==", currentUser.uid), limit(1));
    const snap = await getDocs(q);
    const data = snap.empty ? {} : snap.docs[0].data();

    const fields = [
      { label: "Full Name",    value: userData.fullName || "—" },
      { label: "Email",        value: userData.email || "—" },
      { label: "Phone",        value: userData.phone || "—" },
      { label: "Blood Group",  value: data.bloodGroup || "—" },
      { label: "Age",          value: data.age ? `${data.age} years` : "—" },
      { label: "Gender",       value: data.gender || "—" },
      { label: "City",         value: userData.city || "—" },
      { label: "State",        value: userData.state || "—" },
      { label: "Eligibility",  value: data.eligibility ? capitalize(data.eligibility) : "—" },
      { label: "Last Donation", value: formatDate(data.lastDonation) },
      { label: "Member Since", value: formatDate(userData.createdAt) }
    ];

    container.innerHTML = fields.map(f => `
      <div class="profile-field">
        <span class="field-label">${f.label}</span>
        <span class="field-value">${f.value}</span>
      </div>`).join("");

  } catch (err) {
    container.innerHTML = `<div class="alert alert-error">Could not load profile.</div>`;
  }
}

window.toggleEditProfile = function () {
  const fields   = document.getElementById("profileFields");
  const editForm = document.getElementById("profileEditForm");
  if (!fields || !editForm) { showToast("Profile editing not available.", "info"); return; }

  const isEditing = editForm.style.display !== "none";

  if (isEditing) {
    // Hide form, show fields
    editForm.style.display  = "none";
    fields.style.display    = "";
    document.getElementById("editProfileBtn").textContent = "✏️ Edit Profile";
  } else {
    // Populate edit form from current data
    const q = query(collection(db, "donors"), where("userId","==",currentUser.uid), limit(1));
    getDocs(q).then(snap => {
      const d = snap.empty ? {} : snap.docs[0].data();
      document.getElementById("editPhone").value      = userData?.phone || "";
      document.getElementById("editCity").value       = userData?.city || "";
      document.getElementById("editDistrict").value   = userData?.district || "";
      document.getElementById("editState").value      = userData?.state || "";
      document.getElementById("editAvailable").value  = (d.available === true || d.available === "yes") ? "yes" : "no";
    });
    editForm.style.display = "block";
    fields.style.display   = "none";
    document.getElementById("editProfileBtn").textContent = "✕ Cancel";
  }
};

window.saveProfile = async function() {
  const phone     = document.getElementById("editPhone").value.trim();
  const city      = document.getElementById("editCity").value.trim();
  const district  = document.getElementById("editDistrict").value.trim();
  const state     = document.getElementById("editState").value.trim();
  const available = document.getElementById("editAvailable").value === "yes";
  const btn       = document.getElementById("saveProfileBtn");

  btn.disabled = true; btn.textContent = "Saving…";

  try {
    const now = new Date().toISOString();

    // Update users document
    await updateDoc(doc(db, "users", currentUser.uid), {
      phone, city, district, state, updatedAt: now
    });
    userData.phone    = phone;
    userData.city     = city;
    userData.district = district;
    userData.state    = state;

    // Update donors document
    if (donorDocId) {
      await updateDoc(doc(db, "donors", donorDocId), {
        available, updatedAt: now
      });
    }

    showToast("✅ Profile updated successfully.", "success");
    // Refresh profile display
    loadProfile();
    // Close edit form
    document.getElementById("profileEditForm").style.display = "none";
    document.getElementById("profileFields").style.display   = "";
    document.getElementById("editProfileBtn").textContent    = "✏️ Edit Profile";
  } catch(err) {
    showToast("Error: " + err.message, "error");
  } finally {
    btn.disabled = false; btn.textContent = "Save Changes";
  }
};


// ── Section navigation ────────────────────────────────────────
window.showSection = function (name) {
  const sections = ["overview", "requests", "alerts", "history", "compatibility", "camps", "profile"];

  sections.forEach(s => {
    const el = document.getElementById(`section-${s}`);
    if (el) el.style.display = s === name ? "block" : "none";
  });

  // Update active nav item
  document.querySelectorAll(".nav-item").forEach(el => {
    el.classList.toggle("active", el.getAttribute("onclick") === `showSection('${name}')`);
  });

  const titles = {
    overview:      "Overview",
    requests:      "Nearby Requests",
    alerts:        "Urgent Alerts",
    history:       "Donation History",
    compatibility: "Compatibility Checker",
    camps:         "Donation Camps",
    profile:       "My Profile"
  };
  document.getElementById("topbarTitle").textContent = titles[name] || name;

  // Lazy load
  if (name === "requests") loadRequests();
  if (name === "camps")    window.loadCamps();
  if (name === "profile")  loadProfile();
  if (name === "alerts")   renderAlertsSection();
};


// ── Donation Camps ────────────────────────────────────────────
window.loadCamps = async function() {
  const container    = document.getElementById("campsList");
  const cityFilter   = document.getElementById("campCityFilter")?.value || "";
  const statusFilter = document.getElementById("campStatusFilter")?.value;
  if (!container) return;
  container.innerHTML = `<div class="loading-screen"><div class="spinner"></div></div>`;

  try {
    let q = query(collection(db,"donationDrives"), limit(100));
    if (statusFilter) q = query(collection(db,"donationDrives"), where("status","==",statusFilter), limit(100));

    const snap = await getDocs(q);
    let camps  = snap.docs.map(d => ({ id: d.id, ...d.data() }));

    // Populate city filter once
    const cityEl = document.getElementById("campCityFilter");
    if (cityEl && cityEl.options.length <= 1) {
      const cities = [...new Set(camps.map(c => c.city).filter(Boolean))].sort();
      cities.forEach(c => {
        const opt = document.createElement("option");
        opt.value = c; opt.textContent = c;
        cityEl.appendChild(opt);
      });
    }

    if (cityFilter) camps = camps.filter(c => c.city === cityFilter);
    camps.sort((a,b) => (a.date||"").localeCompare(b.date||""));

    if (!camps.length) {
      container.innerHTML = `<div class="empty-state"><div class="empty-icon">🏕️</div><p>No upcoming camps found in your area.</p></div>`;
      return;
    }

    // Check user's existing RSVPs
    const rsvpSnap = await getDocs(
      query(collection(db,"campRSVPs"), where("userId","==",currentUser.uid), limit(200))
    );
    const rsvpedIds = new Set(rsvpSnap.docs.map(d => d.data().campId));

    // Get donor's blood group for display
    const donorQ    = query(collection(db,"donors"), where("userId","==",currentUser.uid), limit(1));
    const donorSnap = await getDocs(donorQ);
    const myGroup   = donorSnap.empty ? null : donorSnap.docs[0].data().bloodGroup;

    container.innerHTML = camps.map(d => {
      const dateStr   = d.date
        ? new Date(d.date+"T00:00:00").toLocaleDateString("en-IN",{day:"numeric",month:"long",year:"numeric"})
        : "—";
      const timeStr   = d.startTime ? `${d.startTime}${d.endTime?" – "+d.endTime:""}` : "";
      const locStr    = [d.location, d.city, d.district, d.state].filter(Boolean).join(", ");
      const isPast    = d.date && d.date < new Date().toISOString().split("T")[0];
      const alreadyIn = rsvpedIds.has(d.id);
      const groupsNeeded = d.bloodGroupsNeeded||[];
      const myGroupNeeded = myGroup && (groupsNeeded.length === 0 || groupsNeeded.includes(myGroup));

      return `
        <div class="card" style="margin-bottom:var(--gap-md);">
          <div style="display:flex;justify-content:space-between;align-items:flex-start;flex-wrap:wrap;gap:8px;">
            <div>
              <div style="font-weight:700;font-size:1rem;">🏕️ ${d.name||"Blood Donation Camp"}</div>
              <div style="font-size:0.82rem;color:var(--muted);margin-top:4px;">
                By <strong>${d.orgName||"NGO"}</strong>
                ${myGroupNeeded && !isPast ? `&nbsp;<span style="background:var(--red-light);color:var(--red);padding:1px 7px;border-radius:8px;font-size:0.72rem;font-weight:700;">Your group needed!</span>` : ""}
              </div>
            </div>
            <span class="badge ${isPast||d.status==="completed"?"badge-orange":"badge-green"}">
              ${d.status==="completed"?"✅ Completed":isPast?"⏰ Past":"🟢 Upcoming"}
            </span>
          </div>
          <div style="margin-top:var(--gap-md);font-size:0.85rem;line-height:2;color:var(--ink-light);">
            📅 <strong>${dateStr}</strong>${timeStr ? " &nbsp;🕐 "+timeStr : ""}<br/>
            📍 ${locStr||"—"}<br/>
            🩸 ${groupsNeeded.join(", ")||"All groups welcome"}<br/>
            ${d.partnerBloodBank ? `🏥 Partner: ${d.partnerBloodBank}<br/>` : ""}
            ${d.targetDonors ? `🎯 Target: ${d.targetDonors} donors &nbsp;&nbsp;` : ""}
            👥 RSVPs: <strong>${d.rsvpCount||0}</strong>
          </div>
          ${d.notes ? `<div style="margin-top:8px;font-size:0.82rem;color:var(--muted);font-style:italic;">${d.notes}</div>` : ""}
          <div style="margin-top:var(--gap-md);">
            ${isPast || d.status==="completed" ? `<span style="color:var(--muted);font-size:0.82rem;">This camp has ended.</span>` :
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
  if (!confirm(`Register your attendance for "${campName}"?\n\nThe organiser will be able to see your name and contact details.`)) return;
  try {
    // Get donor details
    const donorQ    = query(collection(db,"donors"), where("userId","==",currentUser.uid), limit(1));
    const donorSnap = await getDocs(donorQ);
    const donorData = donorSnap.empty ? {} : donorSnap.docs[0].data();

    const now = new Date().toISOString();
    await addDoc(collection(db,"campRSVPs"), {
      campId,
      campName,
      userId:    currentUser.uid,
      userName:  userData?.fullName || currentUser.email,
      userRole:  "individual",
      bloodGroup: donorData.bloodGroup || null,
      phone:     userData?.phone || null,
      status:    "attending",
      rsvpAt:    now
    });

    // Increment rsvpCount on camp doc
    const campRef  = doc(db,"donationDrives",campId);
    const campSnap = await getDoc(campRef);
    if (campSnap.exists()) {
      await updateDoc(campRef, { rsvpCount: (campSnap.data().rsvpCount||0) + 1 });
    }

    showToast(`✅ You've registered for "${campName}"! The organiser will contact you.`, "success");
    window.loadCamps();
  } catch(err) {
    showToast("Failed to register: " + err.message, "error");
  }
};


// ══ STEP 4 — Real-time NGO contact-request listener ══════════
// Listens to donorContactRequests where donorId == me && status == pending
// Shows an urgent alert banner at the top of the dashboard for each one.

function startNotifyListener() {
  if (notifyUnsubscribe) notifyUnsubscribe(); // clear previous listener

  const q = query(
    collection(db, "donorContactRequests"),
    where("donorId", "==", currentUser.uid),
    where("status",  "==", "pending")
  );

  notifyUnsubscribe = onSnapshot(q, async (snap) => {
    const container = document.getElementById("alertBannerContainer");
    if (!container) return;

    // Remove stale banners for resolved requests
    const liveIds = new Set(snap.docs.map(d => d.data().requestId).filter(Boolean));
    container.querySelectorAll(".urgent-alert-banner").forEach(el => {
      const rid = el.dataset.requestId;
      if (rid && !liveIds.has(rid)) el.remove();
    });

    for (const change of snap.docChanges()) {
      if (change.type !== "added") continue;

      const contact    = change.doc.data();
      const contactId  = change.doc.id;
      const requestId  = contact.requestId;
      if (!requestId) continue;

      // Avoid duplicates
      if (document.getElementById(`alert-${requestId}`)) continue;

      // Fetch the blood request for full details
      let reqData = null;
      try {
        const rSnap = await getDoc(doc(db, "bloodRequests", requestId));
        if (rSnap.exists()) reqData = rSnap.data();
      } catch (_) {}

      const hospital   = reqData?.hospitalName || contact.hospitalName || "Hospital";
      const bloodGroup = reqData?.bloodGroup   || contact.neededGroup  || "?";
      const urgency    = reqData?.urgency      || contact.urgency      || "urgent";
      const city       = reqData?.city         || "";
      const myLat      = donorData?.latitude   || userData?.latitude;
      const myLng      = donorData?.longitude  || userData?.longitude;
      let distStr      = city;
      if (myLat && myLng && reqData?.latitude && reqData?.longitude) {
        const km = getDistanceKm(myLat, myLng, reqData.latitude, reqData.longitude);
        distStr  = `${km.toFixed(1)} km`;
      }

      const banner = document.createElement("div");
      banner.id               = `alert-${requestId}`;
      banner.dataset.requestId = requestId;
      banner.className        = "urgent-alert-banner";
      banner.innerHTML = `
        <div class="alert-banner-inner">
          <div class="alert-banner-icon">🚨</div>
          <div class="alert-banner-body">
            <div class="alert-banner-title">Urgent Blood Request Near You</div>
            <div class="alert-banner-meta">
              <span>🏥 ${hospital}</span>
              <span>🩸 ${bloodGroup}</span>
              ${distStr ? `<span>📍 ${distStr}</span>` : ""}
              <span class="urg-chip ${urgency}">${capitalize(urgency)}</span>
            </div>
            ${contact.customMessage
              ? `<div class="alert-banner-msg">"${contact.customMessage}"</div>`
              : ""}
          </div>
          <div class="alert-banner-actions">
            <button class="btn btn-primary btn-sm"
              onclick="respondToRequest('${requestId}','${hospital.replace(/'/g,"\\'")}','${bloodGroup}','${distStr.replace(" km","") || ""}')">
              ✅ Respond
            </button>
            <button class="btn btn-ghost btn-sm"
              onclick="dismissAlert('${contactId}','${requestId}')">
              Dismiss
            </button>
          </div>
        </div>`;
      container.prepend(banner);
    }

    updateAlertBadge();
  });
}

window.dismissAlert = async function(contactId, requestId) {
  try {
    await updateDoc(doc(db, "donorContactRequests", contactId), {
      status: "dismissed", updatedAt: new Date().toISOString()
    });
  } catch (_) {}
  const banner = document.getElementById(`alert-${requestId}`);
  if (banner) banner.remove();
  updateAlertBadge();
};

function updateAlertBadge() {
  const count  = document.querySelectorAll(".urgent-alert-banner").length;
  const badge  = document.getElementById("alertNavBadge");
  if (badge) {
    badge.textContent    = count;
    badge.style.display  = count > 0 ? "inline-block" : "none";
  }
}

// Render alerts section — mirrors banners in a scrollable list
function renderAlertsSection() {
  const container = document.getElementById("alertsSectionList");
  if (!container) return;
  const banners = document.querySelectorAll(".urgent-alert-banner");
  if (!banners.length) {
    container.innerHTML = `<div class="empty-state"><div class="empty-icon">🔔</div><p>No active alerts right now. You're all caught up!</p></div>`;
    return;
  }
  // Clone banners into section (visual only — actions still on originals)
  container.innerHTML = "";
  banners.forEach(b => container.appendChild(b.cloneNode(true)));
}


// ── Logout ────────────────────────────────────────────────────
document.getElementById("logoutBtn").addEventListener("click", async () => {
  if (notifyUnsubscribe) notifyUnsubscribe();
  await signOut(auth);
  window.location.href = "../index.html";
});


// ── Modal helpers ─────────────────────────────────────────────
window.closeModal = function (id) {
  document.getElementById(id).classList.remove("open");
};

// Close modal on backdrop click
document.querySelectorAll(".modal-overlay").forEach(m => {
  m.addEventListener("click", e => { if (e.target === m) m.classList.remove("open"); });
});


// ── Helpers ──────────────────────────────────────────────────
function capitalize(str) {
  return str ? str.charAt(0).toUpperCase() + str.slice(1) : "";
}

function redirectByRole(role) {
  const routes = {
    hospital:  "../dashboards/hospital-dashboard.html",
    bloodbank: "../dashboards/bloodbank-admin.html",
    admin:     "../dashboards/admin.html"
  };
  window.location.href = routes[role] || "../index.html";
}