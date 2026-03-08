// ============================================================
//  pages/nearest-banks.js
//  Find nearest blood banks using:
//  - Leaflet.js  (free map rendering)
//  - OpenStreetMap Nominatim (free geocoding)
//  - Firestore  (registered blood banks from database)
//  - Haversine formula (distance calculation)
//
//  Replaces the broken localhost:3000 backend call entirely.
// ============================================================

import { auth, db }                                 from "../shared/firebase.js";
import { onAuthStateChanged, signOut }               from "https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js";
import { getDocs, collection, query, limit }         from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";
import { showToast, geocodeAddress, getDistanceKm,
         formatDate }                                from "../shared/utils.js";

// ── State ──────────────────────────────────────────────────────
let map           = null;
let allBanks      = [];         // all banks fetched from Firestore
let filteredBanks = [];         // after blood group filter
let markers       = [];         // Leaflet markers on map
let userLat       = null;
let userLng       = null;
let activeGroupFilter = "";     // currently selected blood group chip
let highlightedCardId = null;


// ── Auth state ─────────────────────────────────────────────────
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


// ── Init map ───────────────────────────────────────────────────
function initMap(lat = 17.385, lng = 78.4867) {
  if (map) {
    map.setView([lat, lng], 12);
    return;
  }

  map = L.map("map").setView([lat, lng], 12);

  // OpenStreetMap tile layer (100% free)
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    attribution: '© <a href="https://www.openstreetmap.org/">OpenStreetMap</a> contributors',
    maxZoom: 19
  }).addTo(map);
}


// ── Custom marker icons ────────────────────────────────────────
function getBankIcon(hasStock) {
  const color = hasStock ? "#1A7A4A" : "#C8102E";

  return L.divIcon({
    className: "",
    html: `
      <div style="
        background: ${color};
        color: #fff;
        border-radius: 50% 50% 50% 0;
        transform: rotate(-45deg);
        width: 32px; height: 32px;
        display: flex; align-items: center; justify-content: center;
        box-shadow: 0 2px 8px rgba(0,0,0,0.3);
        border: 2px solid #fff;
      ">
        <span style="transform: rotate(45deg); font-size: 0.85rem;">🩸</span>
      </div>`,
    iconSize:   [32, 32],
    iconAnchor: [16, 32],
    popupAnchor:[0, -36]
  });
}

function getUserIcon() {
  return L.divIcon({
    className: "",
    html: `
      <div style="
        background: #2962FF;
        color: #fff;
        border-radius: 50%;
        width: 16px; height: 16px;
        border: 3px solid #fff;
        box-shadow: 0 0 0 3px rgba(41,98,255,0.3);
      "></div>`,
    iconSize:   [16, 16],
    iconAnchor: [8, 8]
  });
}


// ── Load all blood banks from Firestore ────────────────────────
async function loadAllBanks() {
  try {
    const snap = await getDocs(query(collection(db, "bloodBanks"), limit(200)));
    allBanks   = snap.docs.map(d => ({ id: d.id, ...d.data() }));
  } catch (err) {
    console.error("Failed to load banks from Firestore:", err);
    allBanks = [];
  }
}


// ── Search by location ─────────────────────────────────────────
window.searchLocation = async function () {
  const input = document.getElementById("locationInput").value.trim();
  if (!input) { showToast("Please enter a city or area.", "error"); return; }

  showMapLoading(true);

  try {
    const coords = await geocodeAddress(input + ", India");

    if (!coords) {
      showToast("Location not found. Try a different city name.", "error");
      showMapLoading(false);
      return;
    }

    userLat = coords.lat;
    userLng = coords.lon;

    initMap(userLat, userLng);

    // Add user location marker
    L.marker([userLat, userLng], { icon: getUserIcon() })
      .addTo(map)
      .bindPopup(`<strong>📍 ${input}</strong>`)
      .openPopup();

    await loadAndRenderBanks();

  } catch (err) {
    showToast("Search failed. Please try again.", "error");
  } finally {
    showMapLoading(false);
  }
};


// ── Use device GPS location ────────────────────────────────────
window.useMyLocation = function () {
  if (!navigator.geolocation) {
    showToast("Geolocation is not supported by your browser.", "error");
    return;
  }

  showMapLoading(true);
  showToast("Getting your location…", "info");

  navigator.geolocation.getCurrentPosition(
    async (pos) => {
      userLat = pos.coords.latitude;
      userLng = pos.coords.longitude;

      initMap(userLat, userLng);

      // User marker
      L.marker([userLat, userLng], { icon: getUserIcon() })
        .addTo(map)
        .bindPopup("<strong>📍 You are here</strong>")
        .openPopup();

      // Reverse geocode to fill input
      try {
        const res  = await fetch(
          `https://nominatim.openstreetmap.org/reverse?format=json&lat=${userLat}&lon=${userLng}`,
          { headers: { "Accept-Language": "en", "User-Agent": "LifeSaveOptimizer/1.0" } }
        );
        const data = await res.json();
        const city = data.address?.city || data.address?.town || data.address?.village || "";
        if (city) document.getElementById("locationInput").value = city;
      } catch { /* not critical */ }

      await loadAndRenderBanks();
      showMapLoading(false);
    },
    (err) => {
      showMapLoading(false);
      const msgs = {
        1: "Location access denied. Please allow location in your browser.",
        2: "Location unavailable. Try searching by city name.",
        3: "Location request timed out."
      };
      showToast(msgs[err.code] || "Could not get location.", "error");
    },
    { timeout: 10000, enableHighAccuracy: true }
  );
};


// ── Load + render banks sorted by distance ─────────────────────
async function loadAndRenderBanks() {
  // Fetch from Firestore if not already loaded
  if (allBanks.length === 0) await loadAllBanks();

  // Calculate distances
  const banksWithDistance = allBanks.map(bank => {
    let distance = null;

    if (bank.latitude && bank.longitude && userLat && userLng) {
      distance = getDistanceKm(userLat, userLng, bank.latitude, bank.longitude);
    }

    return { ...bank, distance };
  });

  // Sort: banks with coordinates first, by distance
  banksWithDistance.sort((a, b) => {
    if (a.distance === null && b.distance === null) return 0;
    if (a.distance === null) return 1;
    if (b.distance === null) return -1;
    return a.distance - b.distance;
  });

  filteredBanks = banksWithDistance;
  _allBanksWithDist = [...banksWithDistance];  // stable cache for group filtering
  applyGroupFilter();
}


// ── Filter by blood group ──────────────────────────────────────
let _allBanksWithDist = [];   // stable sorted cache, set after each location search

window.filterByGroup = function (chipEl, group) {
  document.querySelectorAll(".filter-chip").forEach(c => c.classList.remove("active"));
  chipEl.classList.add("active");
  activeGroupFilter = group;
  applyGroupFilter();
};

function applyGroupFilter() {
  if (!activeGroupFilter) {
    filteredBanks = [..._allBanksWithDist];
  } else {
    filteredBanks = _allBanksWithDist.filter(bank => {
      const inv   = bank.inventory || {};
      const units = inv[activeGroupFilter] || 0;
      return units > 0;
    });
  }

  clearMarkers();
  renderBankCards();
  addBankMarkers();
}


// ── Render sidebar cards ───────────────────────────────────────
function renderBankCards() {
  const list = document.getElementById("resultsList");

  if (filteredBanks.length === 0) {
    list.innerHTML = `
      <div class="empty-panel">
        <div class="empty-icon">🔍</div>
        <p>No blood banks found${activeGroupFilter ? ` with ${activeGroupFilter} available` : ""}.<br/>
        Try a different location or blood group.</p>
      </div>`;
    return;
  }

  const countEl = `<div class="result-count">
    ${filteredBanks.length} blood bank${filteredBanks.length !== 1 ? "s" : ""} found
    ${activeGroupFilter ? `with <strong>${activeGroupFilter}</strong>` : ""}
  </div>`;

  const cards = filteredBanks.map((bank, idx) => {
    const inv      = bank.inventory || {};
    const distText = bank.distance !== null
      ? `${bank.distance.toFixed(1)} km away`
      : "Distance unknown";

    // Build mini inventory grid for all 8 groups
    const invHtml = ["A+","A-","B+","B-","O+","O-","AB+","AB-"].map(g => {
      const u     = inv[g] || 0;
      const cls   = u <= 0 ? "critical" : u <= 5 ? "low" : "";
      return `
        <div class="inv-mini-item ${cls}">
          <div class="inv-group">${g}</div>
          <div class="inv-count">${u}</div>
        </div>`;
    }).join("");

    return `
      <div class="bank-card" id="card-${bank.id}"
        onclick="focusBank('${bank.id}', ${bank.latitude || 0}, ${bank.longitude || 0})">
        <div class="bank-card-top">
          <div class="bank-rank">${idx + 1}</div>
          <div>
            <div class="bank-name">${bank.bankName || "Blood Bank"}</div>
            <div class="bank-type">${bank.bankType || "Blood Bank"}</div>
          </div>
          <div class="bank-dist">📍 ${distText}</div>
        </div>

        <div class="bank-meta">
          ${bank.city ? `<span>📍 ${bank.city}${bank.state ? ", " + bank.state : ""}</span>` : ""}
          ${bank.service24 ? `<span class="badge badge-green" style="font-size:0.68rem;">24-Hr</span>` : ""}
          ${bank.phone ? `<span>📞 ${bank.phone}</span>` : ""}
        </div>

        <div class="inv-mini">${invHtml}</div>

        <div class="bank-actions">
          ${bank.latitude && bank.longitude
            ? `<a href="https://www.openstreetmap.org/directions?to=${bank.latitude},${bank.longitude}"
                target="_blank" class="btn btn-outline btn-sm">🗺️ Directions</a>`
            : ""}
          <a href="../pages/request.html" class="btn btn-primary btn-sm">🚑 Request Blood</a>
        </div>
      </div>`;
  }).join("");

  list.innerHTML = countEl + cards;
}


// ── Add Leaflet markers for all banks ─────────────────────────
function addBankMarkers() {
  filteredBanks.forEach((bank, idx) => {
    if (!bank.latitude || !bank.longitude) return;

    const inv      = bank.inventory || {};
    const total    = Object.values(inv).reduce((s, v) => s + (v || 0), 0);
    const hasStock = total > 0;

    const marker = L.marker([bank.latitude, bank.longitude], { icon: getBankIcon(hasStock) })
      .addTo(map);

    // Rich popup
    marker.bindPopup(`
      <div style="font-family:'DM Sans',sans-serif; min-width:200px;">
        <strong style="font-size:0.95rem;">${bank.bankName || "Blood Bank"}</strong>
        <div style="font-size:0.78rem; color:#888; margin:4px 0;">
          ${bank.city || ""}${bank.state ? ", " + bank.state : ""}
        </div>
        <div style="font-size:0.78rem; margin-bottom:8px;">
          ${bank.service24 ? "✅ 24-Hour Service" : ""}
          ${bank.phone ? `&nbsp;·&nbsp; 📞 ${bank.phone}` : ""}
        </div>
        <strong style="font-size:0.78rem;">Total stock: ${total} units</strong>
        <br/>
        <a href="../pages/request.html"
          style="display:inline-block; margin-top:8px; background:#C8102E; color:#fff;
                 padding:5px 12px; border-radius:6px; font-size:0.78rem; text-decoration:none;">
          🚑 Request Blood
        </a>
      </div>`);

    // Click on marker → highlight card in sidebar
    marker.on("click", () => {
      highlightCard(bank.id);
      scrollCardIntoView(bank.id);
    });

    markers.push({ id: bank.id, marker });
  });
}


// ── Focus bank: zoom map + highlight card ──────────────────────
window.focusBank = function (bankId, lat, lng) {
  if (lat && lng && map) {
    map.setView([lat, lng], 15, { animate: true });

    // Open that marker's popup
    const found = markers.find(m => m.id === bankId);
    if (found) found.marker.openPopup();
  }

  highlightCard(bankId);
};

function highlightCard(bankId) {
  // Remove previous highlight
  if (highlightedCardId) {
    document.getElementById(`card-${highlightedCardId}`)?.classList.remove("highlighted");
  }
  highlightedCardId = bankId;
  document.getElementById(`card-${bankId}`)?.classList.add("highlighted");
}

function scrollCardIntoView(bankId) {
  const card = document.getElementById(`card-${bankId}`);
  if (card) card.scrollIntoView({ behavior: "smooth", block: "nearest" });
}


// ── Fit all markers in view ────────────────────────────────────
window.fitAllMarkers = function () {
  if (!map || markers.length === 0) return;

  const group = L.featureGroup(markers.map(m => m.marker));
  map.fitBounds(group.getBounds().pad(0.1));
};


// ── Clear all markers from map ─────────────────────────────────
function clearMarkers() {
  markers.forEach(m => map?.removeLayer(m.marker));
  markers = [];
}


// ── Loading overlay ────────────────────────────────────────────
function showMapLoading(show) {
  document.getElementById("mapLoading").classList.toggle("hidden", !show);
}


// ── Logout ─────────────────────────────────────────────────────
document.getElementById("logoutBtn").addEventListener("click", async () => {
  await signOut(auth);
  showToast("Logged out.", "info");
  document.getElementById("userChip").style.display  = "none";
  document.getElementById("loginLink").style.display = "inline-flex";
  document.getElementById("logoutBtn").style.display = "none";
});


// ── Init on page load ──────────────────────────────────────────
// Start map centered on India, load all banks silently
initMap(20.5937, 78.9629); // India center

// Pre-load banks in background so first search is fast
loadAllBanks().then(() => {
  console.log(`Loaded ${allBanks.length} blood banks from database.`);
});

// If URL has ?city= param, auto-search
const urlCity  = new URLSearchParams(window.location.search).get("city");
const urlGroup = new URLSearchParams(window.location.search).get("group");

if (urlGroup) {
  // Auto-select the blood group chip
  const chip = document.querySelector(`.filter-chip[data-group="${urlGroup}"]`);
  if (chip) {
    chip.classList.add("active");
    activeGroupFilter = urlGroup;
  }
}

if (urlCity) {
  document.getElementById("locationInput").value = urlCity;
  window.searchLocation();
} else if (urlGroup && !urlCity) {
  // No city but group provided — load all banks and filter by group
  loadAllBanks().then(() => {
    _allBanksWithDist = [...allBanks.map(b => ({ ...b, distance: null }))];
    applyGroupFilter();
  });
}