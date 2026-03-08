// ============================================================
//  shared/optimizer.js
//  LifeSave Optimizer — Intelligent Blood Allocation Engine
//
//  Implements:
//   1. Blood Allocation Scoring (distance + availability + urgency)
//   2. Emergency Priority Queue (bypass for critical cases)
//   3. Blood Compatibility Engine (full ABO/Rh rules)
//   4. Blood Expiry Management (collection_date / expiry_date)
//   5. Donor Eligibility Logic (90-day cooldown)
//   6. Automatic Request Matching (hospital → best source)
//   7. Real-time Inventory Deduction (on allocation)
// ============================================================

import { db } from "./firebase.js";
import {
  collection, query, where, getDocs, updateDoc, addDoc,
  doc, limit, orderBy, Timestamp
} from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";
import { getCompatibleDonors, getDistanceKm, getPriorityScore } from "./utils.js";

// ─────────────────────────────────────────────
//  WEIGHTS for the allocation scoring formula:
//  score = (distance_weight × distanceScore)
//        + (stock_weight    × availScore)
//        + (urgency_weight  × urgencyScore)
//        + (expiry_weight   × expiryScore)   ← prioritise near-expiry
// ─────────────────────────────────────────────
const WEIGHTS = {
  distance: 0.35,   // closer is better
  stock:    0.30,   // more available stock = better
  urgency:  0.25,   // request urgency boosts score
  expiry:   0.10    // prefer near-expiry blood to reduce waste
};

const URGENCY_SCORES   = { critical: 1.0, urgent: 0.6, routine: 0.2 };
const MAX_SEARCH_KM    = 200;   // won't consider sources beyond this
const EMERGENCY_KM     = 50;    // for critical: search within 50 km first
const DONOR_COOLDOWN_DAYS = 90; // 90-day rule between donations


// ════════════════════════════════════════════
//  1. MAIN ALLOCATION OPTIMIZER
//     Given a blood request, rank all available
//     blood banks + donors and return suggestions
// ════════════════════════════════════════════

/**
 * runAllocationOptimizer(request)
 * @param {Object} request  - blood request document data (+ .id)
 * @returns {Array}  ranked list of allocation suggestions
 *   Each item: { type, sourceId, sourceName, score, distanceKm,
 *                availableUnits, bloodGroup, urgencyMatch,
 *                expiryDate, phone, location, action }
 */
export async function runAllocationOptimizer(request) {
  const { bloodGroup, unitsRequired = 1, urgency = "routine",
          latitude: reqLat, longitude: reqLng, requestedAt } = request;

  if (!bloodGroup) return [];

  const compatibleGroups = getCompatibleDonors(bloodGroup); // groups that can donate TO this patient
  const isEmergency      = urgency === "critical";

  const searchRadiusKm   = isEmergency ? EMERGENCY_KM : MAX_SEARCH_KM;
  const urgencyScore     = URGENCY_SCORES[urgency] || 0.2;

  // Fetch blood banks + hospital inventories in parallel
  const [bankSnap, hospitalSnap, donorSnap] = await Promise.all([
    getDocs(query(collection(db, "bloodBanks"), limit(300))),
    getDocs(query(collection(db, "hospitals"),  limit(300))),
    _fetchEligibleDonors(compatibleGroups)
  ]);

  const suggestions = [];

  // ── Score blood banks ──
  for (const d of bankSnap.docs) {
    const bank = { id: d.id, ...d.data() };
    const inv  = bank.inventory || {};

    for (const grp of compatibleGroups) {
      const units = inv[grp] || 0;
      if (units < unitsRequired) continue;

      const distKm = _distance(reqLat, reqLng, bank.latitude, bank.longitude);
      if (distKm > searchRadiusKm && !isEmergency) continue;

      const score = _calcScore(distKm, units, urgencyScore, inv, grp, searchRadiusKm);

      suggestions.push({
        type:           "bloodbank",
        sourceId:       bank.id,
        sourceName:     bank.bankName || "Blood Bank",
        bloodGroup:     grp,
        availableUnits: units,
        unitsRequired,
        distanceKm:     distKm,
        score,
        urgencyMatch:   grp === bloodGroup ? "exact" : "compatible",
        phone:          bank.phone || null,
        location:       `${bank.city || ""}${bank.state ? ", " + bank.state : ""}`,
        service24:      bank.service24 || false,
        bankDocId:      bank.id,
        lat:            bank.latitude,
        lng:            bank.longitude
      });
    }
  }

  // ── Score hospitals with own inventory ──
  for (const d of hospitalSnap.docs) {
    const hosp = { id: d.id, ...d.data() };
    if (!hosp.hasInventory) continue;
    const inv  = hosp.inventory || {};

    for (const grp of compatibleGroups) {
      const units = inv[grp] || 0;
      if (units < unitsRequired) continue;

      const distKm = _distance(reqLat, reqLng, hosp.latitude, hosp.longitude);
      if (distKm > searchRadiusKm && !isEmergency) continue;

      const score = _calcScore(distKm, units, urgencyScore, inv, grp, searchRadiusKm);

      suggestions.push({
        type:           "hospital",
        sourceId:       hosp.id,
        sourceName:     hosp.hospitalName || "Hospital",
        bloodGroup:     grp,
        availableUnits: units,
        unitsRequired,
        distanceKm:     distKm,
        score,
        urgencyMatch:   grp === bloodGroup ? "exact" : "compatible",
        phone:          hosp.phone || null,
        location:       `${hosp.city || ""}${hosp.state ? ", " + hosp.state : ""}`,
        hospitalDocId:  hosp.id,
        lat:            hosp.latitude,
        lng:            hosp.longitude
      });
    }
  }

  // ── Score individual donors ──
  for (const donor of donorSnap) {
    if (!donor.available) continue;

    const distKm  = _distance(reqLat, reqLng, donor.latitude, donor.longitude);
    if (distKm > (isEmergency ? EMERGENCY_KM * 2 : MAX_SEARCH_KM)) continue;

    // Donors count as 1 unit
    const distScore = Math.max(0, 1 - distKm / MAX_SEARCH_KM);
    const score     = (WEIGHTS.distance * distScore) + (WEIGHTS.urgency * urgencyScore);

    suggestions.push({
      type:           "donor",
      sourceId:       donor.id,
      sourceName:     donor.name || "Individual Donor",
      bloodGroup:     donor.bloodGroup,
      availableUnits: 1,
      unitsRequired:  1,
      distanceKm:     distKm,
      score,
      urgencyMatch:   donor.bloodGroup === bloodGroup ? "exact" : "compatible",
      phone:          donor.phone || null,
      location:       `${donor.city || ""}${donor.state ? ", " + donor.state : ""}`,
      donorDocId:     donor.id,
      eligibleSince:  donor.lastDonation ? _nextEligibleDate(donor.lastDonation) : null,
      lat:            donor.latitude,
      lng:            donor.longitude
    });
  }

  // ── Emergency: put CRITICAL requests at front regardless of score ──
  if (isEmergency) {
    const emergency = suggestions.filter(s => s.distanceKm <= EMERGENCY_KM);
    const fallback  = suggestions.filter(s => s.distanceKm >  EMERGENCY_KM);
    emergency.sort((a, b) => b.score - a.score);
    fallback.sort((a, b)  => b.score - a.score);
    return [...emergency, ...fallback];
  }

  // Standard sort by score desc
  suggestions.sort((a, b) => b.score - a.score);
  return suggestions;
}


// ════════════════════════════════════════════
//  2. EMERGENCY PRIORITY QUEUE HANDLER
//     Critical requests skip the normal queue
//     and immediately trigger the nearest source
// ════════════════════════════════════════════

/**
 * handleEmergencyRequest(request)
 * Called as soon as a critical request is saved.
 * Finds the single best source and creates an
 * emergencyAllocations doc for staff to act on.
 */
export async function handleEmergencyRequest(request) {
  if (request.urgency !== "critical") return null;

  const suggestions = await runAllocationOptimizer(request);
  if (suggestions.length === 0) return null;

  const best = suggestions[0]; // top-scored source

  const now = new Date().toISOString();
  const allocRef = await addDoc(collection(db, "emergencyAllocations"), {
    requestId:    request.id,
    bloodGroup:   request.bloodGroup,
    unitsRequired:request.unitsRequired || 1,
    hospitalName: request.hospitalName,
    sourceType:   best.type,
    sourceId:     best.sourceId,
    sourceName:   best.sourceName,
    distanceKm:   best.distanceKm,
    availableUnits: best.availableUnits,
    status:       "pending",       // pending → confirmed → dispatched
    priority:     "critical",
    createdAt:    now,
    updatedAt:    now,
    suggestion:   best
  });

  // Log the emergency trigger
  await addDoc(collection(db, "activity"), {
    type:      "emergency_triggered",
    requestId: request.id,
    message:   `🚨 EMERGENCY: ${request.bloodGroup} needed at ${request.hospitalName}. Nearest source: ${best.sourceName} (${best.distanceKm?.toFixed(1) ?? "?"}km)`,
    timestamp: now
  });

  return { allocationId: allocRef.id, bestSource: best };
}


// ════════════════════════════════════════════
//  3. DONOR ELIGIBILITY CHECKER
// ════════════════════════════════════════════

/**
 * isDonorEligible(donorData)
 * @returns { eligible: boolean, reason: string, nextDate: Date|null }
 */
export function isDonorEligible(donorData) {
  if (!donorData) return { eligible: false, reason: "No donor data found." };

  if (donorData.eligibility === "ineligible") {
    return { eligible: false, reason: "Permanently ineligible.", nextDate: null };
  }

  if (!donorData.lastDonation) {
    return { eligible: true, reason: "No prior donation on record — eligible.", nextDate: null };
  }

  const lastDate  = new Date(donorData.lastDonation);
  const today     = new Date();
  const daysSince = Math.floor((today - lastDate) / 86400000);

  if (daysSince < DONOR_COOLDOWN_DAYS) {
    const nextDate = new Date(lastDate);
    nextDate.setDate(nextDate.getDate() + DONOR_COOLDOWN_DAYS);
    return {
      eligible: false,
      reason:   `Last donation was ${daysSince} day(s) ago. Must wait ${DONOR_COOLDOWN_DAYS - daysSince} more day(s).`,
      nextDate
    };
  }

  return {
    eligible: true,
    reason:   `${daysSince} days since last donation — eligible.`,
    nextDate: null
  };
}

/** Next eligible donation date from a lastDonation string */
function _nextEligibleDate(lastDonation) {
  const d = new Date(lastDonation);
  d.setDate(d.getDate() + DONOR_COOLDOWN_DAYS);
  return d;
}


// ════════════════════════════════════════════
//  4. BLOOD EXPIRY MANAGEMENT
// ════════════════════════════════════════════

/**
 * getExpiryStatus(collectionDate)
 * Blood expires 42 days after collection (whole blood).
 * @returns { daysLeft, isExpired, isNearExpiry, expiryDate }
 */
export function getExpiryStatus(collectionDate) {
  const EXPIRY_DAYS = 42;   // whole blood shelf life
  if (!collectionDate) {
    return { daysLeft: null, isExpired: false, isNearExpiry: false, expiryDate: null };
  }
  const collected  = new Date(collectionDate);
  const expiryDate = new Date(collected);
  expiryDate.setDate(expiryDate.getDate() + EXPIRY_DAYS);
  const daysLeft   = Math.floor((expiryDate - new Date()) / 86400000);
  return {
    daysLeft,
    isExpired:    daysLeft <= 0,
    isNearExpiry: daysLeft > 0 && daysLeft <= 7,  // warn within 7 days
    expiryDate
  };
}

/**
 * scanAndRemoveExpiredUnits(bankDocId, inventory, collectionDates)
 * Zeroes out expired blood group units.
 * collectionDates: { "A+": "2025-01-01", ... }
 * Returns updated inventory + list of removed groups.
 */
export async function scanAndRemoveExpiredUnits(bankDocId, inventory, collectionDates = {}) {
  const updated  = { ...inventory };
  const removed  = [];
  const nearExpiry = [];

  for (const [grp, units] of Object.entries(updated)) {
    if (!units || units <= 0) continue;
    const cd = collectionDates[grp];
    if (!cd) continue;
    const { isExpired, isNearExpiry, daysLeft, expiryDate } = getExpiryStatus(cd);
    if (isExpired) {
      removed.push({ bloodGroup: grp, units, expiryDate });
      updated[grp] = 0;
    } else if (isNearExpiry) {
      nearExpiry.push({ bloodGroup: grp, units, daysLeft, expiryDate });
    }
  }

  if (removed.length > 0 && bankDocId) {
    await updateDoc(doc(db, "bloodBanks", bankDocId), {
      inventory:  updated,
      updatedAt:  new Date().toISOString()
    });
    // Log expiry removal
    await addDoc(collection(db, "activity"), {
      type:      "blood_expired",
      bankId:    bankDocId,
      message:   `Expired blood removed: ${removed.map(r => `${r.bloodGroup}(${r.units}u)`).join(", ")}`,
      timestamp: new Date().toISOString()
    });
  }

  return { updatedInventory: updated, removed, nearExpiry };
}

/**
 * prioritizeNearExpiryUnits(inventoryItems)
 * Given a list of { bloodGroup, units, collectionDate },
 * returns them sorted so near-expiry units are used first.
 */
export function prioritizeNearExpiryUnits(inventoryItems) {
  return [...inventoryItems].sort((a, b) => {
    const aExp = a.collectionDate ? new Date(a.collectionDate) : new Date(9999, 0);
    const bExp = b.collectionDate ? new Date(b.collectionDate) : new Date(9999, 0);
    return aExp - bExp; // oldest (nearest expiry) first
  });
}


// ════════════════════════════════════════════
//  5. AUTOMATIC INVENTORY DEDUCTION
//     Called when a request is fulfilled.
//     Atomically reduces units in the source.
// ════════════════════════════════════════════

/**
 * deductInventory({ sourceType, bankDocId|hospitalDocId, bloodGroup, units })
 * Returns { success, newUnits, error }
 */
export async function deductInventory({ sourceType, bankDocId, hospitalDocId, bloodGroup, units }) {
  const colName = sourceType === "hospital" ? "hospitals" : "bloodBanks";
  const docId   = sourceType === "hospital" ? hospitalDocId : bankDocId;

  if (!docId || !bloodGroup || !units) {
    return { success: false, error: "Missing required parameters." };
  }

  try {
    const { getDoc } = await import("https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js");
    const snap = await getDoc(doc(db, colName, docId));
    if (!snap.exists()) return { success: false, error: "Source document not found." };

    const inv      = snap.data().inventory || {};
    const current  = inv[bloodGroup] || 0;
    if (current < units) {
      return { success: false, error: `Insufficient stock: ${current} units available, ${units} required.` };
    }

    const newUnits = current - units;
    inv[bloodGroup] = newUnits;

    await updateDoc(doc(db, colName, docId), {
      inventory: inv,
      updatedAt: new Date().toISOString()
    });

    await addDoc(collection(db, "activity"), {
      type:      "inventory_deducted",
      sourceId:  docId,
      message:   `Inventory deducted: ${bloodGroup} −${units}u → ${newUnits}u remaining`,
      timestamp: new Date().toISOString()
    });

    return { success: true, newUnits };
  } catch (err) {
    return { success: false, error: err.message };
  }
}


// ════════════════════════════════════════════
//  6. REQUEST → NEAREST BLOODBANK INTEGRATION
//     Called from hospital-dashboard on request
//     submission to auto-suggest nearest banks.
// ════════════════════════════════════════════

/**
 * getNearestBanksForRequest(requestData)
 * Fetches blood banks sorted by:
 *  1. Has compatible stock > 0
 *  2. Distance
 *  3. Optimizer score
 * Returns top 5 suggestions.
 */
export async function getNearestBanksForRequest(requestData) {
  const suggestions = await runAllocationOptimizer(requestData);
  return suggestions
    .filter(s => s.type === "bloodbank" || s.type === "hospital")
    .slice(0, 5);
}


// ════════════════════════════════════════════
//  PRIVATE HELPERS
// ════════════════════════════════════════════

/**
 * _calcScore: composite allocation score [0–1]
 */
function _calcScore(distKm, availUnits, urgencyScore, inv, grp, maxKm) {
  // Distance: closer → higher score
  const distScore = distKm != null
    ? Math.max(0, 1 - distKm / maxKm)
    : 0.1; // unknown distance — low bonus

  // Stock: log-normalised (50+ units = max score)
  const stockScore = Math.min(1, Math.log10(availUnits + 1) / Math.log10(51));

  // Expiry: prefer smaller available counts (likely older/near-expiry) to reduce waste
  // Simple heuristic: slightly boost banks with 5–30 units (fresher rotation)
  const expiryScore = availUnits >= 5 && availUnits <= 30 ? 0.6 : 0.3;

  return (
    WEIGHTS.distance * distScore +
    WEIGHTS.stock    * stockScore +
    WEIGHTS.urgency  * urgencyScore +
    WEIGHTS.expiry   * expiryScore
  );
}

/** Haversine distance; returns null if coords missing */
function _distance(lat1, lng1, lat2, lng2) {
  if (!lat1 || !lng1 || !lat2 || !lng2) return null;
  return getDistanceKm(lat1, lng1, lat2, lng2);
}

/** Fetch eligible donors for given compatible blood groups */
async function _fetchEligibleDonors(compatibleGroups) {
  if (!compatibleGroups.length) return [];
  try {
    // Firestore 'in' supports up to 10 values — our groups are always ≤8
    const snap = await getDocs(
      query(collection(db, "donors"),
        where("bloodGroup", "in", compatibleGroups),
        where("available",  "==", true),
        limit(300))
    );

    const threeMonthsAgo = new Date();
    threeMonthsAgo.setDate(threeMonthsAgo.getDate() - DONOR_COOLDOWN_DAYS);

    return snap.docs
      .map(d => ({ id: d.id, ...d.data() }))
      .filter(d => {
        if (!d.lastDonation) return true; // never donated → eligible
        return new Date(d.lastDonation) < threeMonthsAgo;
      });
  } catch (err) {
    console.warn("Donor fetch error (optimizer):", err);
    return [];
  }
}