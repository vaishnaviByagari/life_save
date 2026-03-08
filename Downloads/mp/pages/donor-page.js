// ============================================================
//  pages/donor-page.js
//  Public donor listing page — browse, filter, paginate.
//  No login required to browse donors.
// ============================================================

import { auth, db }                                from "../shared/firebase.js";
import { onAuthStateChanged, signOut }              from "https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js";
import { getDocs, collection, query,
         where, orderBy, limit }                    from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";
import { showToast, formatDate }                    from "../shared/utils.js";

// ── State ──────────────────────────────────────────────────────
let allDonors      = [];      // full list from Firestore
let filteredDonors = [];      // after filters applied
let currentPage    = 1;
const PAGE_SIZE    = 9;       // cards per page

// Active filters
let filters = {
  group:  "",
  avail:  "",
  city:   "",
  gender: ""
};


// ── Auth state (page works for guests) ────────────────────────
onAuthStateChanged(auth, (user) => {
  if (user) {
    document.getElementById("userChip").textContent    = user.email.split("@")[0];
    document.getElementById("userChip").style.display  = "inline-flex";
    document.getElementById("loginLink").style.display = "none";
    document.getElementById("logoutBtn").style.display = "inline-flex";
  } else {
    document.getElementById("userChip").style.display  = "none";
    document.getElementById("loginLink").style.display = "inline-flex";
    document.getElementById("logoutBtn").style.display = "none";
  }
});


// ── Load donors from Firestore ─────────────────────────────────
async function loadDonors() {
  try {
    const snap   = await getDocs(
      query(collection(db, "donors"), limit(500))
    );
    allDonors = snap.docs.map(d => ({ id: d.id, ...d.data() }));

    // Update hero stats
    const available = allDonors.filter(d => d.available === true || d.available === "yes");
    document.getElementById("totalDonors").textContent    = allDonors.length;
    document.getElementById("availableDonors").textContent = available.length;

    // Show content
    document.getElementById("pageLoading").style.display = "none";
    document.getElementById("mainContent").style.display  = "grid";

    applyFiltersAndRender();

  } catch (err) {
    console.error("Load donors error:", err);
    document.getElementById("pageLoading").innerHTML =
      `<div class="alert alert-error">Could not load donors. Please try again.</div>`;
  }
}


// ── Filter setters ─────────────────────────────────────────────
window.setGroupFilter = function (btn, group) {
  document.querySelectorAll(".bg-filter-btn").forEach(b => b.classList.remove("active"));
  btn.classList.add("active");
  filters.group = group;
  currentPage   = 1;
  applyFiltersAndRender();
};

window.setAvailFilter = function (val) {
  filters.avail = val;
  currentPage   = 1;
  applyFiltersAndRender();
};

window.setCityFilter = function (val) {
  filters.city  = val.toLowerCase().trim();
  currentPage   = 1;
  applyFiltersAndRender();
};

window.setGenderFilter = function (val) {
  filters.gender = val;
  currentPage    = 1;
  applyFiltersAndRender();
};

window.resetFilters = function () {
  filters = { group: "", avail: "", city: "", gender: "" };
  currentPage = 1;

  // Reset UI
  document.querySelectorAll(".bg-filter-btn").forEach(b => b.classList.remove("active"));
  document.querySelector(".bg-filter-btn[data-group='']").classList.add("active");
  document.querySelectorAll("input[name='avail']")[0].checked = true;
  document.getElementById("cityFilter").value   = "";
  document.getElementById("genderFilter").value = "";

  applyFiltersAndRender();
};


// ── Apply all active filters ───────────────────────────────────
function applyFiltersAndRender() {
  filteredDonors = allDonors.filter(d => {
    if (filters.group  && d.bloodGroup !== filters.group)          return false;
    if (filters.avail  === "yes" && !(d.available === true || d.available === "yes")) return false;
    if (filters.gender && d.gender !== filters.gender)             return false;
    if (filters.city   && !(d.city || "").toLowerCase().includes(filters.city)) return false;
    return true;
  });

  applySort();
}


// ── Sort ───────────────────────────────────────────────────────
window.applySort = function () {
  const sort = document.getElementById("sortSelect").value;

  if (sort === "name") {
    filteredDonors.sort((a, b) => (a.name || "").localeCompare(b.name || ""));
  } else if (sort === "available") {
    filteredDonors.sort((a, b) => {
      const aA = a.available === true || a.available === "yes" ? 0 : 1;
      const bA = b.available === true || b.available === "yes" ? 0 : 1;
      return aA - bA;
    });
  } else {
    // Most recent (default)
    filteredDonors.sort((a, b) =>
      new Date(b.createdAt || 0) - new Date(a.createdAt || 0)
    );
  }

  renderPage();
};


// ── Render current page ────────────────────────────────────────
function renderPage() {
  const grid  = document.getElementById("donorsGrid");
  const count = document.getElementById("donorCount");

  // Update count
  count.textContent = `${filteredDonors.length} donor${filteredDonors.length !== 1 ? "s" : ""} found`;

  if (filteredDonors.length === 0) {
    grid.innerHTML = `
      <div class="empty-state" style="grid-column:1/-1;">
        <div class="empty-icon">🔍</div>
        <p>No donors match your filters.<br/>Try adjusting the blood group or city.</p>
        <button class="btn btn-outline btn-sm" style="margin-top:var(--gap-md);"
          onclick="resetFilters()">Reset Filters</button>
      </div>`;
    document.getElementById("pagination").innerHTML = "";
    return;
  }

  // Paginate
  const totalPages = Math.ceil(filteredDonors.length / PAGE_SIZE);
  if (currentPage > totalPages) currentPage = 1;

  const start  = (currentPage - 1) * PAGE_SIZE;
  const paged  = filteredDonors.slice(start, start + PAGE_SIZE);

  // Render cards
  grid.innerHTML = paged.map(donor => renderDonorCard(donor)).join("");

  // Render pagination
  renderPagination(totalPages);
}


// ── Render single donor card ───────────────────────────────────
function renderDonorCard(donor) {
  const isAvail  = donor.available === true || donor.available === "yes";
  const initial  = (donor.name || "D").charAt(0).toUpperCase();
  const lastDon  = donor.lastDonation ? formatDate(donor.lastDonation) : "No record";

  // Next eligible date
  let nextEligible = "Now ✓";
  if (donor.lastDonation) {
    const next = new Date(donor.lastDonation);
    next.setDate(next.getDate() + 56);
    nextEligible = next > new Date() ? formatDate(next.toISOString()) : "Now ✓";
  }

  // Avatar color based on blood group
  const bgColors = {
    "A+":"#e53e3e","A-":"#c53030","B+":"#dd6b20","B-":"#c05621",
    "O+":"#38a169","O-":"#276749","AB+":"#3182ce","AB-":"#2c5282"
  };
  const avatarColor = bgColors[donor.bloodGroup] || "var(--red)";

  return `
    <div class="donor-card ${isAvail ? 'available' : 'unavailable'}">
      <div class="donor-card-top">
        <div class="donor-avatar" style="background:${avatarColor};">${initial}</div>
        <div class="donor-info">
          <div class="donor-name">${donor.name || "Anonymous Donor"}</div>
          <div class="donor-city">
            📍 ${donor.city || "—"}${donor.state ? ", " + donor.state : ""}
          </div>
        </div>
        <div class="donor-blood">${donor.bloodGroup || "?"}</div>
      </div>

      <div class="donor-stats">
        <div class="donor-stat">
          <div class="ds-val">${donor.age || "—"}</div>
          <div class="ds-lbl">Age</div>
        </div>
        <div class="donor-stat">
          <div class="ds-val">${donor.gender || "—"}</div>
          <div class="ds-lbl">Gender</div>
        </div>
        <div class="donor-stat">
          <div class="ds-val" style="font-size:0.75rem;">${nextEligible}</div>
          <div class="ds-lbl">Next eligible</div>
        </div>
      </div>

      <div class="donor-tags">
        <span class="donor-tag ${isAvail ? 'avail' : 'unavail'}">
          ${isAvail ? "✅ Available" : "⏸ Unavailable"}
        </span>
        ${donor.eligibility === "eligible"
          ? `<span class="donor-tag avail">Eligible</span>`
          : donor.eligibility === "deferred"
          ? `<span class="donor-tag">Deferred</span>`
          : ""}
        ${donor.bloodGroup === "O-"
          ? `<span class="donor-tag" style="background:var(--red-light);color:var(--red);border-color:var(--red-border);">Universal Donor</span>`
          : ""}
      </div>

      <button
        class="btn ${isAvail ? 'btn-primary' : 'btn-outline'} btn-sm donor-action"
        onclick="viewDonor('${donor.id}')"
        ${!isAvail ? "style='opacity:0.7;'" : ""}
      >
        ${isAvail ? "View & Contact →" : "View Details →"}
      </button>
    </div>`;
}


// ── Pagination ─────────────────────────────────────────────────
function renderPagination(totalPages) {
  const pg = document.getElementById("pagination");

  if (totalPages <= 1) { pg.innerHTML = ""; return; }

  let html = `
    <button class="page-btn" onclick="goPage(${currentPage - 1})"
      ${currentPage === 1 ? "disabled" : ""}>←</button>`;

  for (let i = 1; i <= totalPages; i++) {
    if (
      i === 1 || i === totalPages ||
      (i >= currentPage - 2 && i <= currentPage + 2)
    ) {
      html += `
        <button class="page-btn ${i === currentPage ? 'current' : ''}"
          onclick="goPage(${i})">${i}</button>`;
    } else if (i === currentPage - 3 || i === currentPage + 3) {
      html += `<span style="padding:0 4px; color:var(--muted);">…</span>`;
    }
  }

  html += `
    <button class="page-btn" onclick="goPage(${currentPage + 1})"
      ${currentPage === totalPages ? "disabled" : ""}>→</button>`;

  pg.innerHTML = html;
}

window.goPage = function (n) {
  const total = Math.ceil(filteredDonors.length / PAGE_SIZE);
  if (n < 1 || n > total) return;
  currentPage = n;
  renderPage();
  window.scrollTo({ top: 0, behavior: "smooth" });
};


// ── View donor modal ───────────────────────────────────────────
window.viewDonor = function (donorId) {
  const donor = allDonors.find(d => d.id === donorId);
  if (!donor) return;

  const isAvail = donor.available === true || donor.available === "yes";

  const fields = [
    { label: "Blood Group",    value: donor.bloodGroup || "—" },
    { label: "Age",            value: donor.age ? `${donor.age} years` : "—" },
    { label: "Gender",         value: donor.gender || "—" },
    { label: "City",           value: `${donor.city || "—"}${donor.state ? ", " + donor.state : ""}` },
    { label: "Availability",   value: isAvail ? "✅ Available to donate" : "⏸ Not available right now" },
    { label: "Eligibility",    value: capitalize(donor.eligibility || "—") },
    { label: "Last Donation",  value: donor.lastDonation ? formatDate(donor.lastDonation) : "No record" },
    { label: "Member Since",   value: formatDate(donor.createdAt) }
  ];

  document.getElementById("contactModalBody").innerHTML = `
    <div style="text-align:center; margin-bottom:var(--gap-lg);">
      <div style="
        width:56px; height:56px;
        background:var(--red);
        border-radius:50%;
        display:flex; align-items:center; justify-content:center;
        color:#fff; font-weight:700; font-size:1.3rem;
        margin:0 auto var(--gap-sm);
      ">
        ${(donor.name || "D").charAt(0).toUpperCase()}
      </div>
      <div style="font-weight:700; font-size:1rem;">${donor.name || "Anonymous Donor"}</div>
      <span class="blood-pill" style="margin-top:6px; display:inline-block;">
        ${donor.bloodGroup || "?"}
      </span>
    </div>

    ${fields.map(f => `
      <div class="contact-field">
        <span class="cf-label">${f.label}</span>
        <span class="cf-value">${f.value}</span>
      </div>`).join("")}

    <div class="alert alert-info" style="margin-top:var(--gap-md); font-size:0.82rem;">
      ℹ️ To contact this donor, submit a blood request and they will be notified if compatible.
    </div>`;

  document.getElementById("contactModal").classList.add("open");
};

window.closeModal = function () {
  document.getElementById("contactModal").classList.remove("open");
};

// Close on backdrop click
document.getElementById("contactModal").addEventListener("click", (e) => {
  if (e.target === document.getElementById("contactModal")) closeModal();
});


// ── Logout ─────────────────────────────────────────────────────
document.getElementById("logoutBtn").addEventListener("click", async () => {
  await signOut(auth);
  document.getElementById("userChip").style.display  = "none";
  document.getElementById("loginLink").style.display = "inline-flex";
  document.getElementById("logoutBtn").style.display = "none";
  showToast("Logged out.", "info");
});


// ── Helpers ───────────────────────────────────────────────────
function capitalize(str) {
  return str ? str.charAt(0).toUpperCase() + str.slice(1) : "";
}


// ── Boot ──────────────────────────────────────────────────────
loadDonors();