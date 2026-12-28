// Seeley Trail Tracker: screens and glue. The heavy lifting lives in
// tracker.js (GPS), merge.js (de-duplication), kml.js (export) and db.js (storage).

import { db, keepStorage } from './db.js';
import { Tracker } from './tracker.js';
import { MapView } from './mapview.js';
import { buildNetwork } from './merge.js';
import { fixGpsErrors } from './fixes.js';
import { trailGraph, fillGaps } from './gaps.js';
import { buildKml, buildKmz, buildMapKml, parseKml, readKmlFile, TRAIL_COLORS } from './kml.js';
import { prepareReference, nameSegments, coverage, overlapShare, indexConditions, conditionsAlong, conditionText, trailsAlong, elevationAlong } from './reference.js';
import { estimateWidth, widthLabel, VEHICLES, vehicleOf } from './width.js';
import { LiveShare, newCode, cleanCode, formatCode } from './share.js';
import { StepDetector, stepsFromDistance, watchMotion, kcalFor, kcalOfRide, effortOf, elevationOf, profileOf, climbOf, movingTimeOf, stepsWithBlind, STOP_GAP } from './activity.js';
import { natureHunt, placesHunt, photoItem, placesReached, hintFor, foundCount, isComplete, encodeHunt, decodeHunt, REACH, NATURE_ITEMS } from './hunt.js';
import { sendPackage, cleanTransferCode } from './transfer.js';
import { syncNow, withRetries, newSyncCode, cleanSyncCode, forgetSync, changeSyncCode, cleanMapCode, fetchMap, mapLink, mapSharing, sendMap, findMaps, systemMaps, systemMap } from './sync.js';
import { haversine } from './geo.js';
import { measureLand, landText, crossesItself, lineLength, nearestOnLine, sliceLine, labelSpot, cornersFromWalk, cleanProperty } from './property.js';
import { cleanEdits, newSystemId, applyEdits, CUT_END } from './trailedit.js';
import { NATIVE, nativeGeo, nativeSave, installShare, openAppSettings } from './native.js';
import {
  CHALLENGE_KINDS, countsFor, newChallengeId, dayOf, addDays, lastDayOf, inChallenge, isOver, dayLabel, totalsByDay, standings, winnerOf,
  dailyWinners, challengeLink, readChallengeLink, createChallenge, fetchChallenge, postScores, sendInvites, fetchInvites,
} from './challenge.js';

// Numbering (the owner, 2026-11-29): a letter after the number for each release, 1.84a to 1.84z, then 1.85a, so the
// number itself climbs slowly.
const VERSION = '1.85j';
// Where friends get the app. icons/qr.svg and icons/qr.png are this address as a
// QR code: if it ever changes, the two pictures have to be made again.
const SHARE_URL ='https://seeley-trail-tracker.seeley-trails.workers.dev/'; // keep in step with version.json (tools/check-release.mjs checks it)
const PARAMS = new URLSearchParams(location.search);
const DEMO = PARAMS.has('demo');
// The strict Content-Security-Policy (no inline scripts, connections to this site and the two relays only) is on for
// everyone since 1.81 (see _headers; security review S5). Up to 1.80 it was a per-phone test, opened as strict.html: a
// phone still on that page is sent back to the ordinary one. Anything the policy blocks is noted and shown in Settings.
const LEAVING = location.pathname.endsWith('/strict.html'); // about to reopen as the ordinary page: nothing else starts
localStorage.removeItem('tt-strict');
if (LEAVING) location.replace('./' + location.hash);
const strictBlocked = [];
document.addEventListener('securitypolicyviolation', (e) => {
  const what = `${e.violatedDirective}: ${e.blockedURI || 'inline'}`;
  if (!strictBlocked.includes(what)) strictBlocked.push(what);
  if (state?.view === 'settings') renderStrict();
});
function renderStrict() {
  $('strict-wrap').hidden = !strictBlocked.length;
  $('strict-note').textContent = `The safety rule blocked ${strictBlocked.length} thing${strictBlocked.length === 1 ? '' : 's'}: ${strictBlocked.join('; ')}. Tell Claude exactly this.`;
}
// iPhone or iPad (an iPad calls itself a Mac with a touch screen). Adding ?ios
// to the address forces the iPhone behaviour, for trying it on a computer.
const IOS = /iPad|iPhone|iPod/.test(navigator.userAgent)
  || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) || PARAMS.has('ios');
const INSTALLED = NATIVE || navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
installShare(); // inside the Android app, "share" buttons use the phone's share sheet (see native.js)
const SCREEN_TIP = IOS
  ? 'This iPhone would not let the app keep the screen on. While riding, set Settings > Display & Brightness > Auto-Lock to Never.'
  : 'This browser cannot keep the screen on by itself. Set your phone\'s screen timeout as long as it goes while you record.';
// The HEADINGS a pin or a photo can be filed under (a description is written under the heading: see describePin).
// "Animal sighting" and "Trail cam" (the owner, 2026-12-01) come with or without a picture, like every heading; the words
// under them say which animal, or which camera (see PIN_HINTS).
const PIN_LABELS = ['Trailhead', 'Point of interest', 'Animal sighting', 'Trail cam', 'Trail marker', 'Hazard', 'Bridge', 'Intersection', 'Gate', 'Water crossing', 'Fallen tree', 'Viewpoint', 'Deer stand', 'Animal tracks', 'Bench or rest spot', 'Parking'];
const PHOTO_LABELS = [
  'Trailhead', 'Point of interest', 'Animal sighting', 'Trail cam', 'Trail marker', 'Cool sight', 'Deer stand', 'Mushroom', 'Animal tracks', 'Bird', 'Big tree', 'Wildflowers',
  'Berry patch', 'Beaver dam', 'Creek or pond', 'Lookout', 'Old ruins', 'Campsite', 'Boundary marker', 'Trail damage', 'Hazard', 'Fallen tree',
];
// What to ask for under a heading: [the question, an example].
const PIN_HINTS = {
  'Animal sighting': ['What kind of animal, and how many?', 'e.g. White-tailed doe with two fawns'],
  'Trail cam': ['Which camera (make or model), and which way does it face?', 'e.g. Browning Strike Force, facing north'],
  'Animal tracks': ['Whose tracks?', 'e.g. Coyote, heading east'],
  Bird: ['What kind of bird?', 'e.g. Pileated woodpecker'],
  Trailhead: [null, 'e.g. Trespassing sign'],
  Hazard: ['What is the hazard?', 'e.g. Washed-out culvert'],
};
// What a trail can be like underfoot. The rider picks one while recording and it sticks until changed.
// Grouped: the kind of trail, the ground, wet and winter, the lie of the land, and what is in the way (expanded 2026-12-01).
const CONDITIONS = [
  'Forest trail - dirt', 'Forest trail - leafy', 'Forest trail - rocky', 'Forest trail - roots', 'Forest trail - wet', 'Forest trail - pine needles', 'Forest trail - mossy',
  'Walking path - gravel', 'Walking path - dirt', 'Walking path - grass', 'Walking path - paved', 'Walking path - wood chips',
  'Laneway - gravel', 'Laneway - two-track', 'Meadow - mown', 'Meadow - long grass', 'Hardwood bush', 'Cedar bush', 'Pine plantation',
  'Dry and firm', 'Grassy', 'Sandy', 'Gravel', 'Clay', 'Rocky', 'Loose stones', 'Bedrock', 'Roots', 'Rutted',
  'Muddy', 'Swampy', 'Standing water', 'Stream crossing', 'Water', 'Washed out', 'Boardwalk or bridge', 'Corduroy (logs)',
  'Snow', 'Deep snow', 'Packed snow', 'Slush', 'Icy', 'Frozen ruts',
  'Steep climb', 'Steep descent', 'Side slope', 'Flat and easy',
  'Overgrown', 'Brushy', 'Fallen trees', 'Burrs or thorns', 'Low branches',
];
const SAVED_COLOR = '#2fbf9f';
const RAW_COLOR = '#8a97a6';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ---- settings ---------------------------------------------------------------

const DEFAULTS = {
  threshold: 8, smoothing: 3,             // merge
  maxAcc: 15, minDist: 3, autoPause: true, keepAwake: true, // recording
  autoDark: 60,                           // seconds without a touch before the dark screen comes on while recording (0 = never)
  sharing: 'private',                     // who can see my position: 'private' | 'friends' | 'everyone'
  friends: [],                            // [{ code, name }]
  weightKg: 80,                           // for the rough calorie figure
  vehicle: 'grizzly',                     // what the last ride was on (see VEHICLES in width.js)
  color: 'orange', showRaw: true, showMerged: true, showRef: true, showWalked: false,
};
const readJson = (key) => { try { return JSON.parse(localStorage.getItem(key)) ?? {}; } catch { return {}; } };
const settings = { ...DEFAULTS, ...readJson('tt-settings') };
settings.friends = [...settings.friends];
const saveSettings = () => localStorage.setItem('tt-settings', JSON.stringify(settings));
// A random label for this phone, so other phones can tell two people apart. It is not a secret.
if (!settings.deviceId) {
  settings.deviceId = [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, '0')).join('');
  saveSettings();
}

// ---- state ------------------------------------------------------------------

const state = {
  rides: [],            // ride records, oldest first
  tracks: new Map(),    // ride id -> segments [[{seg, lat, lon, alt, t, acc, spd}]]
  altShift: new Map(),  // ride id -> metres to add to its heights so that all phones agree (see findAltShifts)
  heightSegs: new Map(), // ride id -> its lines with that added (made when first asked for)
  fills: new Map(),     // ride id -> gaps filled along the trail map, an estimate (js/gaps.js); most rides have none
  graph: null,          // the trail map as a web of joined points, for filling gaps
  pins: [],
  ref: null,            // imported existing trail map
  refIndex: null,
  current: null,        // ride being recorded
  network: null,        // last merge result
  focusRide: null,      // ride highlighted on the merge map
  focusSeg: null,       // or the segment highlighted there
  branches: [],         // branch names given in the app: [{ name, pts: [[lat, lon]] }], newest first
  branchIndex: null,
  refKept: null,        // the trail map exactly as it is stored (state.ref is the same map under the names in use)
  property: { names: {}, sections: [], boundary: null }, // the owner's own names, sections and boundary (the Property screen)
  guestLand: { names: {}, sections: [], boundary: null }, // the same from an owner who shared their map with this phone (a friends' or public link)
  shown: { names: {}, sections: [], boundary: null },     // what the maps show: this phone's own over the sharing owner's (showLand)
  edits: { systems: [], cuts: [], hidden: [], secSys: {} }, // the trail editor's record (js/trailedit.js)
  view: 'ride',
  goodAt: 0,           // when the last usable fix arrived (wall clock)
  fixAt: 0,
  hiddenAt: 0,
  gpsWanted: false,
  lastKml: null,
};

let tracker;
const rideMap = new MapView($('map-ride'));
const netMap = new MapView($('map-net'));
// The Property screen's map. (A phone can briefly run this script with an older page that has no such screen.)
const propMap = $('map-prop') ? new MapView($('map-prop')) : null;
for (const name of ['land', 'ref', 'visit', 'saved']) rideMap.setLayer(name, []);
for (const name of ['land', 'ref', 'visit', 'raw', 'merged', 'focus']) netMap.setLayer(name, []);
if (propMap) for (const name of ['land', 'ref', 'tracks', 'trails', 'sections', 'pick']) propMap.setLayer(name, []);

// ---- formatting -------------------------------------------------------------

const fmtDist = (m) => (m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(2)} km`);
const fmtDur = (ms) => {
  const min = Math.max(0, Math.round(ms / 60000));
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')}`;
};
const fmtDate = (t) => new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const stamp = () => {
  const d = new Date(), p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`;
};
const rideName = (r) => r.name || 'In progress';
const doneRides = () => state.rides.filter((r) => r.status === 'done');
const byName = (x) => x.by || 'Unknown';

// ---- methods of travel -------------------------------------------------------

/** The built-in methods plus any the user has added on this phone. */
const allMethods = () => [...VEHICLES, ...(settings.customVehicles ?? [])];

/**
 * What a ride was made on. A ride carries its own copy of the name, width and
 * kind, so it still reads correctly on a phone that does not have that method
 * (after a backup is restored) or after the method is removed.
 */
function methodOf(ride) {
  const known = allMethods().find((m) => m.key === ride?.vehicle);
  if (known) return known;
  if (ride?.vehicleName) {
    return { key: ride.vehicle, name: ride.vehicleName, short: ride.vehicleName, width: ride.vehicleWidth ?? vehicleOf().width, kind: ride.vehicleKind ?? 'motor' };
  }
  return vehicleOf(ride?.vehicle);
}
/** What one outing by this method is called: "walk", "run", "jog", or "ride" for anything you sit on or in. */
const nounOf = (ride) => methodOf(ride).noun ?? 'ride';
const capital = (s) => s[0].toUpperCase() + s.slice(1);
/** `seat` ('driver' or 'passenger') is kept only for a method with two seats side by side (see `seats` in width.js). */
const setMethod = (ride, m, seat) => {
  Object.assign(ride, { vehicle: m.key, vehicleName: m.name, vehicleWidth: m.width, vehicleKind: m.kind });
  if (m.seats && seat) ride.seat = seat;
  else delete ride.seat;
  return ride;
};
const SEATS = { driver: 'Driver seat', passenger: 'Passenger seat' };
/** " (passenger seat)" for a side-by-side outing that knows its seat, otherwise "". */
const seatText = (ride) => (SEATS[ride?.seat] ? ` (${SEATS[ride.seat].toLowerCase()})` : '');

/** "1.5", "150 cm", "60 in", "5 ft" -> metres (null if it makes no sense). A bare number over 4 is taken as inches. */
function parseWidth(text) {
  const m = /^\s*([\d.]+)\s*(m|cm|in|inch|inches|"|ft|feet|')?\s*$/i.exec(text.replace(',', '.'));
  if (!m) return null;
  let v = Number(m[1]);
  const unit = (m[2] ?? '').toLowerCase();
  if (!Number.isFinite(v) || v <= 0) return null;
  if (unit === 'cm') v /= 100;
  else if (unit.startsWith('in') || unit === '"') v *= 0.0254;
  else if (unit.startsWith('f') || unit === "'") v *= 0.3048;
  else if (!unit && v > 4) v *= 0.0254;
  return v >= 0.2 && v <= 5 ? Math.round(v * 100) / 100 : null;
}

// ---- time ---------------------------------------------------------------------------
//
// Two figures for every ride. "Time" is the stopwatch: from the first recorded
// point to FINISH, leaving out whatever was spent on PAUSE. "Moving time"
// counts only the stretches where the rider was actually going somewhere.

/** The stopwatch's clock: the phone's own. (The simulated GPS of demo mode runs fast, so there its clock is used.) */
const clockNow = () => (DEMO && tracker?.lastFix ? tracker.lastFix.t : Date.now());

/** How long a ride took, in ms. For the ride being recorded it runs up to now. */
function timeOf(ride) {
  const live = ride === state.current;
  if (live && !ride.count) return 0; // the clock starts with the first recorded point
  const end = live ? (ride.pausedAt ?? clockNow()) : (ride.finishedAt ?? ride.endedAt ?? 0);
  return Math.max(0, end - (ride.clockAt ?? ride.startedAt ?? 0) - (ride.pausedMs ?? 0));
}

/** Time spent actually moving, in ms, from the ride's recorded points (plus the estimated time across filled gaps). */
const movingOf = (ride) => movingTimeOf(state.tracks.get(ride.id) ?? []) + (state.fills.get(ride.id)?.ms ?? 0);

// Gaps filled along the trail map (js/gaps.js): an estimate, kept apart from the recording. It is never saved, synced or
// used for mapping; it is drawn dotted and counted in the outing's distance, moving time and steps.
function estimateGaps(ride) {
  // An estimate must never be able to stop the app: whatever goes wrong here, the outing simply has no filled gaps.
  try {
    const segs = state.tracks.get(ride.id) ?? [];
    const moving = movingTimeOf(segs);
    const fill = segs.length > 1 ? fillGaps(segs, state.graph, methodOf(ride).kind, moving > 0 ? (ride.dist ?? 0) / (moving / 1000) : 0) : null;
    if (fill?.fills.length) state.fills.set(ride.id, fill); else state.fills.delete(ride.id);
  } catch (err) {
    console.error(err);
    state.fills.delete(ride.id);
  }
}
/** Metres of an outing that are estimated along the trail map (0 for most). */
const estOf = (ride) => state.fills.get(ride.id)?.metres ?? 0;
/** An outing's distance: what was recorded plus what was estimated across its gaps. */
const distOf = (ride) => (ride.dist ?? 0) + estOf(ride);

/** Close off a pause that is under way (the ride is resumed, finished, or picked up again after the app closed). */
function endPause(ride, until = clockNow(), since = ride.pausedAt) {
  if (since) ride.pausedMs = (ride.pausedMs ?? 0) + Math.max(0, until - since);
  ride.pausedAt = null;
}

const fmtSpeed = (metres, ms) => (ms > 0 ? `${(metres / (ms / 3600000) / 1000).toFixed(1)} km/h` : '');

/** Distance, time and ride count for each method of travel, furthest first. */
function totalsByMethod(rides) {
  const by = new Map();
  for (const r of rides) {
    const name = methodOf(r).name;
    const e = by.get(name) ?? by.set(name, { name, noun: nounOf(r), kind: methodOf(r).kind, rides: 0, dist: 0, time: 0, moving: 0, kcal: 0, steps: 0 }).get(name);
    e.rides++;
    e.dist += distOf(r);
    e.time += timeOf(r);
    e.moving += movingOf(r);
    e.kcal += kcalOf(r);
    e.steps += stepsOf(r) ?? 0;
  }
  return [...by.values()].sort((a, b) => b.dist - a.dist);
}

// ---- steps and calories ------------------------------------------------------------

/** Rough kcal for a saved ride, worked out from its points and the user's weight. */
const kcalOf = (ride) => kcalOfRide(state.tracks.get(ride.id) ?? [], methodOf(ride), settings.weightKg);

/** Steps for a ride on foot (counted by the phone, or guessed from distance); null for anything else. */
function stepsOf(ride) {
  if (methodOf(ride).kind !== 'foot') return null;
  // Across a filled gap the phone counted nothing: those steps are guessed from the estimated distance.
  return ride.steps != null ? ride.steps + stepsFromDistance(estOf(ride)) : stepsFromDistance(distOf(ride));
}
const stepsText = (ride) => {
  const n = stepsOf(ride);
  if (n == null) return '';
  return `${ride.steps == null || ride.stepsEstimated || estOf(ride) ? '~' : ''}${n.toLocaleString()} steps`;
};
const fmtKcal = (kcal) => `~${Math.round(kcal).toLocaleString()} kcal`;
const fmtClock = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};
/** The same, without the hours until there are some: "12:34", then "1:02:34". */
const fmtStopwatch = (ms) => fmtClock(ms).replace(/^0:0?/, '');

// While a ride is being recorded.
const activity = { detector: null, stopMotion: null, sensor: false, kcal: 0, moving: 0, blind: 0, motionAt: 0 };

/** Start counting for the current ride. Call straight after the tap that starts it (iPhones only allow the motion-sensor question then). */
async function startActivity(ride) {
  stopActivity();
  activity.kcal = kcalOf(ride); // not zero when an unfinished ride is being continued
  activity.moving = movingOf(ride);
  activity.sensor = false;
  if (methodOf(ride).kind !== 'foot') return;
  const detector = new StepDetector();
  // a ride being continued: what the sensor itself had counted, and the metres it did not see (stepsWithBlind)
  detector.count = ride.stepsCounted ?? (ride.stepsEstimated ? 0 : (ride.steps ?? 0));
  activity.blind = ride.stepsBlind ?? 0;
  activity.motionAt = 0;
  activity.detector = detector;
  activity.stopMotion = await watchMotion((x, y, z, t) => {
    activity.sensor = true; // the phone has a working motion sensor
    activity.motionAt = Date.now();
    if (tracker.state === 'recording') detector.feed(x, y, z, t);
  });
}

function stopActivity() {
  activity.stopMotion?.();
  activity.stopMotion = null;
  activity.detector = null;
}

/** Keep the ride's own step figure up to date (it is saved with the ride). */
function noteSteps(ride) {
  // No detector means the counting has already been stopped (FINISH): the figure noted last stands. Reading the stopped
  // detector here used to crash FINISH on every phone with a motion sensor, so walks were never saved (2026-11-21).
  if (methodOf(ride).kind !== 'foot' || !activity.detector) return;
  if (!activity.sensor) {
    ride.stepsEstimated = true;
    ride.steps = stepsFromDistance(tracker.dist);
    return;
  }
  // The sensor goes quiet when the phone's screen is off: those stretches are filled in from their length.
  const fair = stepsWithBlind(activity.detector.count, tracker.dist, activity.blind);
  ride.stepsCounted = activity.detector.count;
  ride.stepsBlind = Math.round(activity.blind);
  ride.steps = fair.steps;
  ride.stepsEstimated = fair.estimated;
}

function updateActivity() {
  const ride = state.current;
  $('activity').hidden = !ride;
  if (!ride) {
    $('cond-pill').hidden = true;
    return;
  }
  noteSteps(ride);
  $('act-moving').textContent = `moving ${fmtStopwatch(activity.moving)}`;
  $('act-steps').textContent = stepsText(ride);
  $('act-kcal').textContent = fmtKcal(activity.kcal);
  const elev = elevationOf(state.tracks.get(ride.id) ?? []);
  $('act-elev').textContent = elev ? `↕ ${Math.round(elev.diff)} m` : '';
  const pill = $('cond-pill');
  pill.hidden = false;
  pill.textContent = `TRAIL: ${ride.cond ? ride.cond.toUpperCase() : 'TAP TO DESCRIBE'}`;
  pill.classList.toggle('set', !!ride.cond);
}

// ---- elevation ---------------------------------------------------------------------

// Phones do not agree on what height means: an iPhone gives metres above sea level, an Android phone gives metres above
// the GPS ellipsoid, which around here lies about 33 m lower. Outings of the two kinds must not be averaged as they are.
// So within one trail system, outings whose typical height sits more than 20 m below the highest group are raised by the
// difference between the two groups (the same rule as trail_heights.py on the map computer). With outings of one kind
// only, nothing is changed. The recording itself is never altered: this is applied where heights are shown.
function findAltShifts() {
  state.altShift.clear();
  state.heightSegs.clear();
  const bySystem = new Map();
  for (const r of state.rides) {
    if (r.status !== 'done') continue;
    const alts = (state.tracks.get(r.id) ?? []).flat().map((p) => p.alt).filter((a) => typeof a === 'number' && Number.isFinite(a)).sort((a, b) => a - b);
    if (alts.length < 20) continue;
    const key = r.system ?? '';
    (bySystem.get(key) ?? bySystem.set(key, []).get(key)).push({ id: r.id, med: alts[alts.length >> 1] });
  }
  const middle = (list) => { const s = list.map((x) => x.med).sort((a, b) => a - b); return s[s.length >> 1]; };
  for (const list of bySystem.values()) {
    const top = Math.max(...list.map((x) => x.med));
    const sea = list.filter((x) => x.med > top - 20), low = list.filter((x) => x.med <= top - 20);
    if (!low.length) continue;
    const shift = middle(sea) - middle(low);
    for (const x of low) state.altShift.set(x.id, shift);
  }
}
/** A ride's recorded lines with their heights put on the common level (see findAltShifts); the same arrays when nothing changes. */
function heightSegs(ride) {
  const shift = state.altShift.get(ride.id);
  const segs = state.tracks.get(ride.id) ?? [];
  if (!shift) return segs;
  let out = state.heightSegs.get(ride.id);
  if (!out) {
    out = segs.map((seg) => seg.map((p) => (typeof p.alt === 'number' ? { ...p, alt: p.alt + shift } : p)));
    state.heightSegs.set(ride.id, out);
  }
  return out;
}

/** Highest and lowest point of a saved ride, from its GPS heights (null if there are too few). */
const elevOf = (ride) => elevationOf(heightSegs(ride));

/** How far a ride went under each trail condition: [{ cond, dist }], longest first. */
function conditionsOfRide(ride) {
  const by = new Map();
  for (const seg of state.tracks.get(ride.id) ?? []) {
    for (let i = 1; i < seg.length; i++) {
      if (!seg[i].cond) continue;
      by.set(seg[i].cond, (by.get(seg[i].cond) ?? 0) + haversine(seg[i - 1].lat, seg[i - 1].lon, seg[i].lat, seg[i].lon));
    }
  }
  return [...by].map(([cond, dist]) => ({ cond, dist })).sort((a, b) => b.dist - a.dist);
}

/** The end-of-ride report, one fact per line. */
function reportLines(ride) {
  const m = methodOf(ride), elev = elevOf(ride), conds = conditionsOfRide(ride);
  const time = timeOf(ride), moving = movingOf(ride), fill = state.fills.get(ride.id);
  const profile = profileOf(heightSegs(ride)), climb = profile.length > 4 ? climbOf(profile.map((p) => p.alt)) : null;
  return [
    `${m.name} · ${fmtDate(ride.startedAt)} · ${byName(ride)}`,
    `Distance: ${fmtDist(distOf(ride))}`,
    `Time: ${fmtClock(time)}`,
    estOf(ride) ? `Estimated: ${fmtDist(estOf(ride))} of that is filled in along the trail map, where the GPS dropped out (${fill.fills.length} gap${fill.fills.length === 1 ? '' : 's'}, about ${fmtDur(fill.ms)}). It is drawn dotted and is not used for mapping.` : null,
    `Moving time: ${fmtClock(moving)}${time > moving + 30000 ? ` (stopped for ${fmtDur(time - moving)})` : ''}`,
    moving > 0 ? `Average speed while moving: ${fmtSpeed(distOf(ride), moving)}` : null,
    stepsOf(ride) != null ? `Steps: ${stepsText(ride).replace(' steps', '')}` : null,
    `Calories: ${fmtKcal(kcalOf(ride))}`,
    climb ? `Climbed: ${Math.round(climb.up)} m up, ${Math.round(climb.down)} m down` : null,
    elev ? `Highest point: ${Math.round(elev.high)} m` : 'Elevation: not enough GPS height readings',
    elev ? `Lowest point: ${Math.round(elev.low)} m` : null,
    elev ? `Elevation difference: ${Math.round(elev.diff)} m` : null,
    conds.length ? `Trail conditions: ${conds.map((c) => `${c.cond} ${fmtDist(c.dist)}`).join(', ')}` : null,
    elev ? 'Heights come from the phone\'s GPS and are rough: the difference is more reliable than the figures themselves.' : null,
  ].filter(Boolean);
}

/** A name from the trails an outing followed ("The Starlit Way, Rivendell and Fangorn walk"), or null if it followed none on the map. */
function suggestedName(ride, noun) {
  const names = trailsAlong(state.refIndex, state.tracks.get(ride.id) ?? [])
    .map((t) => t.name).filter((nm) => !/link|boundary|wetland/i.test(nm)).slice(0, 3);
  if (!names.length) return null;
  return `${names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`} ${noun}`;
}

/**
 * The height along an outing as a small chart (distance across, metres above sea level up), with the climb written
 * over it. Null when the phone gave too few height readings or the ground is as good as flat.
 */
function heightChart(ride) {
  const profile = profileOf(heightSegs(ride));
  if (profile.length < 10) return null;
  const alts = profile.map((p) => p.alt), low = Math.min(...alts), high = Math.max(...alts), far = profile[profile.length - 1].d;
  if (!(far > 50)) return null;
  const climb = climbOf(alts), W = 600, H = 150, pad = 4, span = Math.max(high - low, 6);
  const c = Object.assign(document.createElement('canvas'), { width: W, height: H, className: 'heights' });
  const g = c.getContext('2d'), x = (d) => pad + ((W - 2 * pad) * d) / far, y = (a) => H - pad - ((H - 2 * pad - 22) * (a - low)) / span;
  g.beginPath();
  g.moveTo(x(0), H);
  for (const p of profile) g.lineTo(x(p.d), y(p.alt));
  g.lineTo(x(far), H);
  g.closePath();
  g.fillStyle = 'rgba(47, 191, 159, 0.28)';
  g.fill();
  g.beginPath();
  profile.forEach((p, i) => (i ? g.lineTo(x(p.d), y(p.alt)) : g.moveTo(x(p.d), y(p.alt))));
  g.strokeStyle = '#2fbf9f';
  g.lineWidth = 3;
  g.stroke();
  g.fillStyle = '#c9d3dc';
  g.font = '600 20px system-ui, sans-serif';
  g.fillText(`Height: ${Math.round(low)} to ${Math.round(high)} m · up ${Math.round(climb.up)} m · down ${Math.round(climb.down)} m`, pad + 2, 20);
  const wrap = document.createElement('div');
  wrap.append(c, Object.assign(document.createElement('p'), { className: 'hint', textContent: `Height along the ${nounOf(ride)}, start to finish (${fmtDist(far)}). From the phone's GPS, so rough.` }));
  return wrap;
}

/**
 * The end-of-outing report as a block for the dialog: the three figures people look at, in big type, and the
 * rest folded away under "More details" (it used to be one long list of lines).
 */
function reportView(ride) {
  const el = (tag, cls, text) => Object.assign(document.createElement(tag), cls ? { className: cls } : {}, text != null ? { textContent: text } : {});
  const moving = movingOf(ride), steps = stepsOf(ride) != null ? stepsText(ride).replace(' steps', '') : null;
  const figures = [[fmtDist(distOf(ride)), estOf(ride) ? 'distance (part estimated)' : 'distance'], [fmtClock(timeOf(ride)), 'time'],
    steps ? [steps, 'steps'] : [moving > 0 ? fmtSpeed(distOf(ride), moving).replace(' km/h', '') : '-', 'km/h average']];
  const grid = el('div', 'netstats report');
  for (const [v, k] of figures) { const d = el('div'); d.append(el('b', null, v), el('i', null, k)); grid.append(d); }
  const more = el('details', 'more');
  more.append(el('summary', null, 'More details'));
  const lines = reportLines(ride).slice(1);
  for (const line of lines) if (!/^(Distance|Time|Steps|Estimated):/.test(line)) more.append(el('p', null, line));
  const wrap = el('div');
  wrap.append(grid, ...lines.filter((l) => l.startsWith('Estimated:')).map((l) => el('p', 'hint', l)), ...[heightChart(ride)].filter(Boolean), more);
  return wrap;
}

/** @param dare offer to challenge friends to beat it (for an outing just finished) */
/**
 * The summary of a walk or ride. With `saved` it is also the confirmation that
 * the outing just finished has been kept: the "Saved" pop-up alone is hidden
 * behind this screen, which left it unclear whether FINISH had worked.
 */
async function showReport(ride, dare = false, saved = false) {
  const res = await ask({
    title: saved ? `Saved: ${ride.name}` : ride.name,
    body: (saved ? `✓ Saved on this ${NATIVE ? 'phone' : 'device'}.\n` : '') + reportLines(ride)[0],
    extra: reportView(ride),
    buttons: [{ label: 'OK', value: 'cancel', cls: 'go' }, ...(dare ? [{ label: 'CHALLENGE FRIENDS TO BEAT IT', value: 'dare', cls: 'info' }] : []),
      ...(saved ? [] : [{ label: 'Save as a GPX file (for other apps)', value: 'gpx' }])],
  });
  if (res.button === 'dare') await quickDare(ride);
  if (res.button === 'gpx') {
    const how = await saveFile(`${ride.name.replace(/[^\w .-]+/g, '').trim() || 'walk'}.gpx`, gpxOf(ride), 'application/gpx+xml');
    if (how === 'downloaded') toast('GPX file saved. Other trail apps and GPS units can open it.', 6000);
  }
  if (saved) await offerSync(ride);
}

/**
 * Straight after an outing is saved: ask whether to send it to the cloud now,
 * and say how that went. (It used to be left to a background sync, which this
 * very summary screen was holding up, so it often had to be done by hand.)
 */
async function offerSync(ride) {
  const noun = nounOf(ride), here = NATIVE ? 'phone' : 'device';
  const ok = [{ label: 'OK', value: 'cancel', cls: 'go' }];
  if (!navigator.onLine) {
    await ask({
      title: 'Stored on your ' + here,
      body: `Right now, this ${noun} is stored on your ${here} only, and there is no signal to upload it. `
        + (cloud.code ? 'It will go to the cloud by itself the next time the app is open with a signal.'
          : 'To keep a copy in the cloud, turn on cloud sync under My trails when you have a signal.'),
      buttons: ok,
    });
    return;
  }
  // Chosen "always": no question, it just goes (and says so). Changed under My trails > Cloud sync.
  if (cloud.code && settings.autoUpload) {
    toast('Uploading to the cloud…', 40000);
    await runSync(true, 3); // a dropped connection is tried again twice before anything is said
    if (cloud.error) {
      await ask({
        title: 'The upload did not get through',
        body: `Your ${noun} is still safe on this ${here}. The app will keep trying by itself (${cloud.error}).`,
        buttons: ok,
      });
    } else toast(`✓ Uploaded: your ${noun} is now in the cloud as well as on this ${here}.`, 6000);
    return;
  }
  // Otherwise asked every time, whether or not cloud sync is on yet (the owner, 2026-11-18: with sync off nothing was asked at all).
  const res = await ask({
    title: 'Upload to the cloud?',
    body: `Right now, this ${noun} is stored on your ${here} only. Would you like to upload it to the cloud?`
      + (cloud.code ? '' : `\n\nCloud sync is not turned on yet on this ${here}. Uploading turns it on.`)
      + '\n\nALWAYS UPLOAD does this by itself after every walk or ride from now on. You can switch that off again under My trails > Cloud sync.',
    buttons: [{ label: 'UPLOAD NOW', value: 'save', cls: 'go' }, { label: 'ALWAYS UPLOAD', value: 'always', cls: 'info' }, { label: 'Not now', value: 'cancel' }],
  });
  if (res.button === 'always') {
    settings.autoUpload = true;
    saveSettings();
    res.button = 'save';
  }
  if (res.button !== 'save') {
    toast(cloud.code ? 'Not uploaded yet. It will upload by itself later, or use My trails > Cloud sync > Sync now.'
      : `Kept on your ${here} only. You can turn on cloud sync any time under My trails.`, 6000);
    return;
  }
  if (!cloud.code) {
    // First time on this device: a new cloud copy, or the one the family already has. Joining keeps everything together.
    const how = await ask({
      title: 'Are your walks already in the cloud?',
      body: 'If you already use cloud sync on another phone, a computer or the web version, choose I HAVE A CODE so everything stays together. '
        + 'You get the code there under My trails > Cloud sync > Add another phone or computer.\n\nIf this is your first time, choose START NEW.',
      buttons: [{ label: 'I HAVE A CODE', value: 'join', cls: 'go' }, { label: 'START NEW', value: 'save' }, { label: 'Cancel', value: 'cancel' }],
    });
    if (how.button === 'join') await joinSync();
    else if (how.button === 'save') await useSyncCode(cleanSyncCode(localStorage.getItem('tt-sync-code-last')) ?? newSyncCode());
    if (!cloud.code) { toast(`Kept on your ${here} only. You can turn on cloud sync any time under My trails.`, 6000); return; }
  } else {
    toast('Uploading…', 40000);
    await runSync(true, 3);
  }
  await ask({
    title: cloud.error ? 'The upload did not get through' : 'Uploaded to the cloud',
    body: cloud.error
      ? `Your ${noun} is still safe on this ${here}. The app will keep trying by itself (${cloud.error}).`
      : `✓ Your ${noun} is now in the cloud as well as on this ${here}.`,
    buttons: ok,
  });
}

/** Who has recorded what: [{ name, rides, dist, pins }], busiest first. */
function contributorsOf(rides, pins) {
  const by = new Map();
  const entry = (name) => by.get(name) ?? by.set(name, { name, rides: 0, dist: 0, pins: 0 }).get(name);
  for (const r of rides) { const e = entry(byName(r)); e.rides++; e.dist += distOf(r); }
  for (const p of pins) entry(byName(p)).pins++;
  return [...by.values()].sort((a, b) => b.dist - a.dist || b.pins - a.pins);
}

// ---- small UI helpers -------------------------------------------------------

let toastTimer;
function toast(msg, ms = 3200) {
  const el = $('toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, ms);
}

function notice(msg) {
  const el = $('notice');
  el.textContent = msg ? `${msg}  (tap to hide)` : '';
  el.hidden = !msg;
}
$('notice').addEventListener('click', () => notice(''));

/**
 * Modal question. Resolves with { button, text }: the chosen button's value
 * (or 'cancel') and whatever is in the text box. Chips are quick answers:
 * tapping one puts it in the text box, where it can still be edited; with
 * `pick` set, tapping one is the answer ({ button: 'chip', text: the chip }).
 * A body with line breaks is shown as separate lines.
 */
function ask({ title, body = '', input = null, chips = [], buttons, focus = true, image = null, pick = false, extra = null }) {
  const dlg = $('dlg'), inp = $('dlg-input');
  const make = (label, cls, type) => Object.assign(document.createElement('button'), { textContent: label, className: cls, type });
  $('dlg-title').textContent = title;
  $('dlg-body').textContent = body;
  $('dlg-body').hidden = !body;
  $('dlg-extra').replaceChildren(...(extra ? [extra] : [])); // a ready-made block (DOM, never HTML text) under the body
  $('dlg-img').hidden = !image;
  if (image) $('dlg-img').src = image; else $('dlg-img').removeAttribute('src');
  inp.hidden = !input;
  inp.value = input?.value ?? '';
  inp.placeholder = input?.placeholder ?? '';
  return new Promise((resolve) => {
    // Answer the moment a button is tapped. (The dialog's own "close" event only
    // arrives with the next screen redraw, which is too late if the phone is
    // locked or the app is put away right after the tap.)
    const form = dlg.querySelector('form');
    const answer = (button) => {
      dlg.oncancel = form.onsubmit = null;
      if (dlg.open) dlg.close();
      resolve({ button, text: inp.value.trim() });
    };
    $('dlg-chips').classList.toggle('pick', pick);
    $('dlg-chips').replaceChildren(...chips.map((c) => {
      const b = make(c, '', 'button');
      b.addEventListener('click', () => {
        inp.value = c;
        if (pick) { answer('chip'); return; }
        for (const other of $('dlg-chips').children) other.classList.toggle('on', other === b);
      });
      return b;
    }));
    $('dlg-btns').replaceChildren(...buttons.map((b) => {
      const el = Object.assign(make(b.label, `big ${b.cls ?? 'ghost'}`, 'submit'), { value: b.value });
      el.addEventListener('click', (e) => {
        e.preventDefault();
        answer(b.value);
      });
      return el;
    }));
    // Enter / Done on the keyboard means the first button; Back or Esc means cancel.
    form.onsubmit = (e) => { e.preventDefault(); answer(buttons[0].value); };
    dlg.oncancel = () => answer('cancel');
    dlg.showModal();
    if (input && focus) { inp.focus(); inp.select(); } else dlg.focus();
  });
}

function download(name, text, type) {
  if (NATIVE) { // a page inside an app cannot download: hand the file to the share sheet instead
    nativeSave(name, text).catch(() => toast('That file could not be saved. Try again.', 5000));
    return;
  }
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

/**
 * Hand a file to the user. On an iPhone that is the share sheet (Save to
 * Files, Google Earth, AirDrop, Mail), because downloads from an installed
 * web app are unreliable there; everywhere else it is a normal download.
 * Resolves 'shared', 'cancelled' or 'downloaded'.
 */
async function saveFile(name, text, type) {
  const file = new File([text], name, { type });
  if (IOS && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return 'shared';
    } catch (err) {
      if (err.name === 'AbortError') return 'cancelled';
      // anything else: fall back to a download
    }
  }
  download(name, text, type);
  return 'downloaded';
}

// ---- loading ----------------------------------------------------------------

function toSegments(points) {
  const segs = [];
  let seg = null, id = null;
  for (const p of points) {
    if (p.seg !== id) { seg = []; segs.push(seg); id = p.seg; }
    seg.push(p);
  }
  return segs;
}

/** Totals for a ride, worked out from its points (used after a crash or a restore). */
function measure(segs) {
  let dist = 0, count = 0, first = null, last = null;
  for (const s of segs) {
    count += s.length;
    for (let i = 0; i < s.length; i++) {
      first ??= s[i];
      last = s[i];
      if (i) dist += haversine(s[i - 1].lat, s[i - 1].lon, s[i].lat, s[i].lon);
    }
  }
  return { dist, count, startedAt: first?.t, endedAt: last?.t, lastSeg: last?.seg ?? 0 };
}

// The satellite picture under the map (as in apps that keep a map picture on the phone, such as Avenza). It comes from
// the cloud with the trail map, to the same phones, and is kept on the phone, so it is there with no signal.
// Settings > "Satellite picture under the map" turns it off. Any trouble with it leaves the plain black map.
let baseShown = null; // the stored record now on the maps (so the picture is decoded once, not at every reload)
function showBase(rec) {
  try {
    // only under the map it belongs to: a different map the user loaded themself gets the plain black background
    const want = rec && state.ref && (!rec.name || rec.name === state.ref.name) && settings.satellite !== false ? rec : null;
    if (want === baseShown || (want && baseShown && want.data === baseShown.data)) return;
    baseShown = want;
    if (!want) { rideMap.setBase(null); netMap.setBase(null); return; }
    const img = new Image();
    img.onload = () => { if (baseShown === want) { rideMap.setBase(img, want.geo); netMap.setBase(img, want.geo); } };
    img.src = `data:image/jpeg;base64,${want.data}`;
  } catch (err) {
    console.error(err);
  }
}

async function loadAll() {
  state.rides = (await db.all('rides')).sort((a, b) => a.id - b.id);
  state.pins = (await db.all('pins')).sort((a, b) => a.t - b.t);
  state.tracks.clear();
  for (const r of state.rides) state.tracks.set(r.id, toSegments(await db.pointsOf(r.id)));
  state.ref = (await db.get('kv', 'reference')) ?? null;
  state.visit = (await db.get('kv', 'visit')) ?? null; // someone else's trail map, shown beside this phone's own (showVisit)
  // The built-in trail map is no longer a file on the website (it shows a private property): it comes from the cloud, to
  // the family's devices and to friends with the map link (refreshMap). Only a copy of the app running on the map computer
  // itself still reads the two files beside it, the first time.
  if (!state.ref && !localStorage.getItem('tt-ref-removed') && ['localhost', '127.0.0.1'].includes(location.hostname)) {
    try {
      const res = await fetch('reference.kml', { cache: 'no-store' });
      if (res.ok) {
        state.ref = parseKml(await res.text());
        await db.put('kv', state.ref, 'reference');
        const walked = await fetch('walked.kml', { cache: 'no-store' });
        if (walked.ok) await db.put('kv', parseKml(await walked.text()), 'walked');
        const geo = await fetch('basemap.json', { cache: 'no-store' }), jpg = await fetch('basemap.jpg', { cache: 'no-store' });
        if (geo.ok && jpg.ok) {
          const bytes = new Uint8Array(await jpg.arrayBuffer());
          let bin = '';
          for (let i = 0; i < bytes.length; i += 8000) bin += String.fromCharCode(...bytes.subarray(i, i + 8000));
          await db.put('kv', { geo: await geo.json(), data: btoa(bin), name: state.ref.name }, 'basemap');
        }
      }
    } catch { /* not there: no built-in map */ }
  }
  showBase((await db.get('kv', 'basemap')) ?? null);
  state.property = cleanProperty(await db.get('kv', 'property'));
  state.guestLand = cleanProperty(await db.get('kv', 'mapland'));
  state.edits = cleanEdits(await db.get('kv', 'trailedit'));
  showLand();
  // The map as it is kept (old names, for the one fix below that knows a trail by its old name), then as it is used.
  const kept = state.refKept = state.ref;
  state.ref = homeNames(state.ref);
  state.refIndex = prepareReference(state.ref);
  // A stretch the owner confirmed was a GPS error is shown on the trail it really followed (js/fixes.js).
  for (const r of state.rides) state.tracks.set(r.id, fixGpsErrors(r.id, state.tracks.get(r.id), kept));
  // Gaps in a recording whose two ends lie on the trail map are filled along it, as an estimate (js/gaps.js).
  try { state.graph = trailGraph(state.ref); } catch (err) { console.error(err); state.graph = null; }
  try { findAltShifts(); } catch (err) { console.error(err); state.altShift.clear(); }
  state.fills.clear();
  for (const r of state.rides) if (r.status === 'done') estimateGaps(r);
  state.walked = state.ref ? ((await db.get('kv', 'walked')) ?? null) : null;
  state.branches = (await db.get('kv', 'branches')) ?? [];
  state.branchIndex = branchIndexOf(state.branches);
}

// ---- map layers -------------------------------------------------------------

// ---- the home trails' names ----
//
// OWNER, 2026-12-01: "the MacGregor Estates map can be moved entirely over to the Tolkien version of naming within the app,
// shedding the legacy names and the option to toggle to it. I want the interface as clean as possible." (A "legacy version"
// is kept outside the app: the official map and the plan documents still carry the old names.)
//
// The map the cloud hands out still has the old names in it, because it is the official map. So the names are changed here,
// once, as the map is loaded (homeNames): everything after that (the words on the map, the list of trails, the names
// suggested for a walk, "where am I") sees only the new ones. The scheme is his: west to east from Bag End, nothing dark.
// Keep in step by hand with FANMAP / FANPIECE in render_trailmap_v2.py (the printed "Middle-earth Fan Edition").
const HOME_NAMES = {
  // Teslin and Kings Throne traded names on 2026-12-02 (the owner: "Swap places with The Starlit Way and Fangorn").
  Teslin: 'Fangorn', 'White Pass': 'The Misty Mountains', 'Moose Creek': 'The Enchanted River', 'Kings Throne': 'The Starlit Way',
  Kluane: 'Rivendell', Bucket: 'The Old Forest', Takhini: 'Ithilien', 'Maple Meadow': 'Lothl\u00f3rien', Hootalinqua: 'Mirkwood',
  'Little Salmon': 'The Entwash', 'Rail access': 'Grey Havens', 'To Sea Can': 'The High Pass', Entrance: 'Hobbiton',
  'Hunt Camp': 'Bree', House: 'Bag End',
};
/** True for the home property's map, whatever its trails are called now (The Riddermark is its stored name too). */
const isHomeMap = (ref) => !!ref?.lines?.some((l) => (l.orig ?? l.name) === 'The Riddermark');
/**
 * The trail map under the names in use. Each line keeps `orig` (its name as stored, which never changes) and `was` (its
 * name before the owner's own: on the home map the Middle-earth one). A name the owner gave on the Property screen
 * (state.property.names, by stored name) wins over both. Places (points) are renamed on the home map only.
 */
function homeNames(ref) {
  if (!ref) return ref;
  const home = isHomeMap(ref), own = state.shown?.names ?? {};
  const line = (l) => {
    const orig = l.orig ?? l.name, was = (home && HOME_NAMES[orig]) || orig;
    return { ...l, orig, was, name: (!l.boundary && own[orig]) || was };
  };
  const point = (o) => (home && HOME_NAMES[o.name] ? { ...o, name: HOME_NAMES[o.name] } : o);
  return { ...ref, lines: ref.lines.map(line), points: (ref.points ?? []).map(point) };
}
/** After the owner renames a map trail: the same map under the new names, everywhere it is used. */
function applyNames() {
  state.ref = homeNames(state.refKept);
  state.refIndex = prepareReference(state.ref);
  try { state.graph = trailGraph(state.ref); } catch (err) { console.error(err); state.graph = null; }
  state.network = null;
}

// Where each name is written on the map: the words shown ("\n" starts a second line), a place of their own ([lat, lon];
// otherwise the middle of the line), a shift [right, down] in screen pixels and how the words line up on that spot.
// Placed by hand so that no name lies on a trail line (owner, 2026-11-25). Any other map is placed automatically.
const LABEL_PLACES = {
  'The High Pass': { text: 'The High\nPass', shift: [22, 24] },                                  // the link to the sea can (the owner, 2026-12-02; was The Hidden Valley, then Brandywine Bridge): two lines, lower and right, clear of The Misty Mountains
Mirkwood: { shift: [-32, -8] },                                                                // left of its line, clear of The Elf-path's name
  'The Entwash': { straddle: true },                                                             // the gap between the two words sits on the trail line, so the line shows through
  Bree: { text: '' },                                                                            // the circle's trail: the place name "Bree" is already written inside it
  'Link trails': { text: '' },                                                                   // the links' own names are HOME_POINTS below
  Fangorn: { at: [44.9303302, -75.8201451], shift: [0, -26] },                                   // (the long north and east trail) above The Old Forest's name, between the two lines (the spot is the middle of The Old Forest)
  'The Riddermark': { text: 'The\nRiddermark', at: [44.9269639, -75.8143138], shift: [6, -6], align: 'left' },   // right of the bulge on the meadow's east side, clear of The Enchanted River; may run past the boundary
  'The Enchanted River': { text: 'The Enchanted\nRiver', shift: [-22, 34] },                     // two lines, left and down, clear of the wetland's edge
  'The Misty Mountains': { text: 'The Misty\nMountains' },                                       // was The Great East Road until 2026-12-02 (the owner: it is on the west side)
  Rivendell: { shift: [22, 0] },                                                                 // a little to the right
  'The Old Forest': { shift: [0, 28] },                                                          // down
  'Lothl\u00f3rien': { shift: [6, -24] },                                                        // up a little
};
// What the home trails are like underfoot, in the owner's words (2026-12-01): shown with each trail under My trails >
// "Map trails covered so far". (The green tail into the wetlands, Mordor since 2026-12-02, is "tight, one way and can be
// wet": it is one of the Link trails here, which share one line of that list, so its note is on the printed map's footer.)
const TRAIL_NOTES = {
  'The Starlit Way': 'Easy: wide, smooth and level',
  'The Misty Mountains': 'Moderate: rocky footing along the western stretch',
  'The Old Forest': 'Moderate: winding woods, rocky',
  'Lothl\u00f3rien': 'Moderate: a scenic clearing with rocky sections underfoot',
  'The Riddermark': 'Easy to moderate: open, easy meadow walking, reached by a short rocky climb from Bree',
};
// Three of the link trails have names of their own, written beside the middle of each (they are parts of one "Link trails" line).
const HOME_POINTS = [
  { name: 'The Elf-path', lat: 44.9277398, lon: -75.8158299, shift: [10, -14], color: '#8ecbff' },
  { name: 'Nimrodel', lat: 44.9248997, lon: -75.816235, shift: [0, 14], color: '#8ecbff' },
  { name: 'Mordor', lat: 44.9262317, lon: -75.8129327, shift: [10, 16], color: '#3caa50' },
];

/** The built-in map's place names, plus the marsh's name in the corner behind its wetland line (owner, 2026-11-25;
 *  on the home map it is "The Long Marshes", his choice of 2026-12-01, and plain "Wetlands" on any other map). */
function refPoints(always = false) {
  if (!state.ref || (!settings.showRef && !always)) return [];
  const wet = isHomeMap(state.ref) && state.ref.lines.some((l) => (l.orig ?? l.name) === 'Wetland boundary');
  return [...state.ref.points, ...(wet ? [{ name: 'The Long Marshes', lat: 44.92443, lon: -75.81341 }] : []), ...(isHomeMap(state.ref) ? HOME_POINTS : [])];
}

/** A line of the trail map that marks the edge of the property (not the edge of a wetland or anything else). */
const isLandLine = (l) => l.boundary && !/wetland|marsh|swamp|water|creek|river|lake|pond/i.test(l.orig ?? l.name);

function refLines(alpha, always = false) {
  if (!state.ref || (!settings.showRef && !always)) return [];
  const ownLand = !!state.shown.boundary; // the owner's own boundary is drawn in place of the map's (landLines)
  return state.ref.lines.filter((l) => !(ownLand && isLandLine(l))).flatMap((l) => l.parts.map((pts, i) => {
    const place = isHomeMap(state.ref) ? LABEL_PLACES[l.was ?? l.name] : null;
    const own = l.was != null && l.name !== l.was; // renamed by the owner: their words, in the place chosen for that trail
    return {
      pts,
      color: l.boundary ? '#ffffff' : (l.color ?? '#9fb0c0'),
      width: l.boundary ? 1.5 : 2,
      dash: l.boundary ? null : [7, 5],
      alpha: l.boundary ? alpha * 0.7 : alpha,
      label: !l.boundary && i === 0 ? (((own ? null : place?.text) ?? l.name) || null) : null,
      labelAt: place?.at,
      labelShift: place?.shift,
      labelAlign: place?.align,
      labelStraddle: own ? false : place?.straddle,
    };
  }));
}

/** The boundary the owner drew on the Property screen: a white outline with the land inside it faintly tinted. */
function landLines(alpha = 0.85, corners = state.shown.boundary) {
  if (!corners || corners.length < 2) return [];
  return [{ pts: corners.length > 2 ? [...corners, corners[0]] : corners, color: '#ffffff', width: 2, alpha, fill: corners.length > 2 ? '#ffffff' : null, fillAlpha: 0.07 }];
}

/**
 * What the maps show: this phone's own names, sections and boundary, over those of an owner who shared their trail map
 * with this phone through a friends' or public link (state.guestLand; a phone on the owner's own cloud sync has none,
 * it has the real thing). The owner's sections are marked `guest`: they can be seen here, not changed.
 */
function showLand() {
  const own = state.property, g = state.guestLand ?? { names: {}, sections: [], boundary: null };
  state.shown = {
    names: { ...g.names, ...own.names },
    sections: [...g.sections.map((s) => ({ ...s, guest: true })), ...own.sections],
    boundary: own.boundary ?? g.boundary,
  };
}

/** The names the owner gave to sections of trails, each written beside the middle of its stretch. */
function sectionLabels() {
  return state.shown.sections.map((s) => {
    const spot = labelSpot(s.pts);
    return { name: s.name, lat: spot.lat, lon: spot.lon, shift: spot.shift, align: spot.align, color: '#ffe9a8' };
  });
}
/** Every name written on a map that is not a trail's own: places, the links, and the owner's sections. */
const mapLabels = (always = false) => [...refPoints(always), ...sectionLabels(), ...(state.visit?.ref?.points ?? [])];

/**
 * Another owner's trail map, drawn beside this phone's own: found with "Find trails near me" or opened from a link while
 * this phone already has a map (state.visit; see showVisit). Their trails under the names they gave them, and their
 * boundary. It is only drawn: it names no walks and is never part of this phone's own trails or of what it shares.
 */
function visitLines(alpha) {
  const v = state.visit;
  if (!v?.ref) return [];
  const names = v.land?.names ?? {}, ownLand = !!v.land?.boundary;
  return [
    ...landLines(alpha, v.land?.boundary ?? null),
    ...v.ref.lines.filter((l) => !(ownLand && isLandLine(l))).flatMap((l) => l.parts.map((pts, i) => ({
      pts,
      color: l.boundary ? '#ffffff' : (l.color ?? '#9fb0c0'),
      width: l.boundary ? 1.5 : 2,
      dash: l.boundary ? null : [7, 5],
      alpha: l.boundary ? alpha * 0.7 : alpha,
      label: !l.boundary && i === 0 ? ((names[l.name] ?? l.name) || null) : null,
    }))),
  ];
}
/** The owner's section a position lies on (within `reach` metres), or null. */
function sectionAt(lat, lon, reach = 15) {
  let best = null, bestD = reach;
  for (const s of state.shown.sections) {
    const d = nearestOnLine(s.pts, lat, lon)?.dist ?? Infinity;
    if (d <= bestD) { bestD = d; best = s; }
  }
  return best;
}

/** A green glow under the stretches of the built-in map that GPS has been recorded along (the GPS button on the map). */
function walkedLines(alpha) {
  if (!state.walked || !state.ref || !settings.showRef || !settings.showWalked) return [];
  return state.walked.lines.flatMap((l) => l.parts.map((pts) => ({ pts, color: '#39ff14', width: 8, alpha })));
}

function refreshRideMap() {
  renderPinsButton();
  rideMap.setLayer('walked', walkedLines(0.6)); // first, so the map's own lines are drawn over it
  $('ride-walked').hidden = !state.walked || !state.ref;
  $('ride-walked').classList.toggle('on', !!settings.showWalked);
  rideMap.setLayer('land', landLines());
  rideMap.setLayer('ref', refLines(0.85));
  rideMap.setLayer('visit', visitLines(0.85));
  rideMap.setLabels(mapLabels());
  // The SHOW button: every saved walk and ride over the map, today's only, or the bare map (the owner, 2026-11-25).
  // A walk being recorded is always drawn, whatever is chosen.
  const show = RIDE_SHOW.includes(settings.rideShow) ? settings.rideShow : 'all';
  $('ride-show-what').textContent = show === 'none' ? 'map' : show;
  // On "today", each walk of the day gets a colour of its own, in the order they started (the owner, 2026-11-25).
  const shown = shownRides(show);
  // Gaps filled along the trail map are drawn dotted in the walk's own colour: an estimate, not a recording.
  rideMap.setLayer('saved', shown.flatMap((r, i) => {
    const color = show === 'today' ? dayColor(i, shown.length).hex : SAVED_COLOR;
    return [
      ...(state.tracks.get(r.id) ?? []).map((pts) => ({ pts, color, width: 2.5 })),
      ...(state.fills.get(r.id)?.fills ?? []).map((f) => ({ pts: f.pts, color, width: 2.5, dash: [2, 6] })),
    ];
  }));
  rideMap.setPins(shownPins());
}

const RIDE_SHOW = ['all', 'today', 'none'];
/** The saved walks and rides drawn on the Record map for a SHOW choice. "Today" is this phone's calendar day. */
function shownRides(show, now = Date.now()) {
  if (show === 'none') return [];
  const today = new Date(now).toDateString();
  return doneRides().filter((r) => r.include && (show === 'all' || new Date(r.startedAt).toDateString() === today))
    .sort((a, b) => a.startedAt - b.startedAt);
}
/** The colours that tell one day's walks apart; a single walk keeps the usual colour. After six they come round again. */
const DAY_COLORS = [{ hex: SAVED_COLOR, word: 'teal' }, { hex: '#ffd21f', word: 'yellow' }, { hex: '#ff5ad1', word: 'pink' },
  { hex: '#6ab7ff', word: 'blue' }, { hex: '#ffffff', word: 'white' }, { hex: '#b4ff3d', word: 'lime' }];
const dayColor = (i, count) => DAY_COLORS[count > 1 ? i % DAY_COLORS.length : 0];

/**
 * The review of today's walks and rides, opened by SHOW: TODAY (the owner, 2026-12-28: "You should provide the stats for the
 * current day's walks as a review"). The totals are this person's own, with on foot, bike or horse, and machine kept apart;
 * under them every outing of the day, in the colour it has on the map. A tap on one opens its full report.
 */
async function showToday() {
  const el = (tag, cls, text) => Object.assign(document.createElement(tag), cls ? { className: cls } : {}, text != null ? { textContent: text } : {});
  const clock = (t) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const drawn = shownRides('today'), date = new Date(), today = date.toDateString();
  const all = doneRides().filter((r) => new Date(r.startedAt).toDateString() === today).sort((a, b) => a.startedAt - b.startedAt);
  const climbed = (r) => { const p = profileOf(heightSegs(r)); return p.length > 4 ? climbOf(p.map((q) => q.alt)).up : null; };
  const sum = (list, f) => list.reduce((t, r) => t + (f(r) ?? 0), 0);
  for (;;) {
    const view = el('div');
    for (const [kind, name] of [['foot', 'On foot'], ['bike', 'By bike or horse'], ['motor', 'By machine']]) {
      const group = all.filter((r) => isMine(r) && (['foot', 'bike'].includes(methodOf(r).kind) ? methodOf(r).kind : 'motor') === kind);
      if (!group.length) continue;
      const dist = sum(group, distOf), moving = sum(group, movingOf), ups = group.map(climbed).filter((u) => u != null);
      const rough = group.some((r) => r.steps == null || r.stepsEstimated || estOf(r));
      const figures = [[`${group.some(estOf) ? '~' : ''}${fmtDist(dist)}`, 'distance'], [fmtClock(sum(group, timeOf)), 'time'],
        kind === 'foot' ? [`${rough ? '~' : ''}${sum(group, stepsOf).toLocaleString()}`, 'steps'] : [fmtClock(moving), 'moving'],
        [fmtKcal(sum(group, kcalOf)).replace(' kcal', ''), 'calories'], [moving > 0 ? fmtSpeed(dist, moving).replace(' km/h', '') : '-', 'km/h average'],
        [ups.length ? `${Math.round(ups.reduce((a, b) => a + b, 0))} m` : '-', 'climbed']];
      const grid = el('div', 'netstats report');
      for (const [v, k] of figures) { const d = el('div'); d.append(el('b', null, v), el('i', null, k)); grid.append(d); }
      view.append(el('h3', 'dayhead', `${name}: ${group.length} ${kind === 'foot' ? 'outing' : 'ride'}${group.length === 1 ? '' : 's'}`), grid);
    }
    let picked = null;
    const list = el('div', 'daylist');
    for (const r of all) {
      const i = drawn.indexOf(r), row = el('button', null), dot = el('span', 'dot'), text = el('span');
      row.type = 'button';
      if (i >= 0) dot.style.background = dayColor(i, drawn.length).hex;
      text.append(el('b', null, `${clock(r.startedAt)} · ${rideName(r)}`),
        el('small', null, [isMine(r) ? '' : byName(r), methodOf(r).short, `${estOf(r) ? '~' : ''}${fmtDist(distOf(r))}`, fmtDur(timeOf(r)), stepsText(r),
          isMine(r) ? fmtKcal(kcalOf(r)) : '', i < 0 ? 'switched off, so not on the map' : ''].filter(Boolean).join(' · ')));
      row.append(dot, text);
      row.addEventListener('click', () => { picked = r; $('dlg').oncancel?.(); });
      list.append(row);
    }
    view.append(list, el('p', 'hint', `Colours match the lines on the map. Tap one for its full report.${all.every(isMine) ? '' : ' The totals are your own outings only.'} Calories and climbing are rough; ~ means partly estimated.`));
    await ask({
      title: 'Today so far',
      body: date.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }),
      extra: view,
      buttons: [{ label: "SEE TODAY'S MAP", value: 'cancel', cls: 'go' }],
    });
    if (!picked) return;
    await showReport(picked);
  }
}

// ---- ride screen ------------------------------------------------------------

function updateStats() {
  const fresh = Date.now() - state.goodAt < 5000;
  const v = fresh && tracker.good && !tracker.autoPaused ? tracker.good.v * 3.6 : 0;
  $('st-speed').textContent = v < 10 ? v.toFixed(1) : Math.round(v);
  $('st-dist').textContent = ((state.current ? tracker.dist : 0) / 1000).toFixed(2);
  updateClock();
  updateActivity();
  updatePocket();
  const acc = $('st-acc'), fix = tracker.lastFix;
  if (!fix || Date.now() - state.fixAt > 10000) {
    acc.textContent = '--';
    acc.className = 'bad';
  } else {
    acc.textContent = fix.acc >= 100 ? '99+' : Math.round(fix.acc);
    acc.className = fix.acc <= settings.maxAcc * 0.55 ? 'good' : fix.acc <= settings.maxAcc ? 'fair' : 'bad';
  }
}

/** The stopwatch at the top of the ride screen. It has its own tick, once a second. */
function updateClock() {
  const el = $('st-time'), text = fmtStopwatch(state.current ? timeOf(state.current) : 0);
  el.textContent = text;
  el.classList.toggle('long', text.length > 5);
}

function updateStatus() {
  const el = $('status'), fix = tracker.lastFix, rec = tracker.state !== 'idle';
  const set = (text, cls) => { el.textContent = text; el.className = `status ${cls}`; };
  if (tracker.error === 'denied') set(NATIVE ? 'Location is off or blocked. Tap here to fix it.' : 'Location is blocked for this site', 'bad');
  else if (!state.gpsWanted) set('Press START to turn on GPS', 'wait');
  else if (!fix) set(tracker.error ? (NATIVE && tracker.errorText ? `GPS problem: ${tracker.errorText}` : 'No GPS signal yet') : 'Finding GPS…', tracker.error && NATIVE ? 'bad' : 'wait');
  else if (Date.now() - state.fixAt > 10000) set('GPS signal lost', 'bad');
  else if (tracker.state === 'paused') set('PAUSED', 'wait');
  else if (fix.acc > settings.maxAcc) set(rec ? `Weak GPS ±${Math.round(fix.acc)} m – not recording` : `Weak GPS ±${Math.round(fix.acc)} m`, 'bad');
  else if (rec && tracker.autoPaused) set('Stopped – auto-paused', 'wait');
  else if (rec) set(`● RECORDING · ${methodOf(state.current).short}`, 'rec');
  else set('GPS ready', 'ok');
}

function updateRideUi() {
  const rec = !!state.current;
  $('actions-idle').hidden = rec;
  $('actions-rec').hidden = !rec;
  const pause = $('btn-pause'), paused = tracker.state === 'paused';
  pause.textContent = paused ? 'RESUME' : 'PAUSE';
  pause.className = `big ${paused ? 'go' : 'warn'}`;
  updateStats();
  updateStatus();
}

let wake = null;
/** Hold (or let go of) the screen wake lock. Resolves false if the screen could not be kept on. */
async function setWake(on) {
  try {
    if (on && settings.keepAwake && !wake && document.visibilityState === 'visible') {
      if (!('wakeLock' in navigator)) return false;
      wake = await navigator.wakeLock.request('screen');
      wake.addEventListener('release', () => { wake = null; });
    } else if (!on && wake) {
      const w = wake;
      wake = null;
      await w.release();
    }
    return true;
  } catch {
    return false; // refused, e.g. by battery saver
  }
}

/**
 * Inside the Android app: say plainly what location is used for, before the phone
 * asks for permission. Google Play requires this wording to be shown, and agreed to,
 * by anyone whose location is used with the screen off. Resolves true once agreed.
 */
async function discloseLocation() {
  if (!NATIVE || localStorage.getItem('tt-native-disclosed')) return true;
  const res = await ask({
    title: 'Your location',
    body: 'Seeley Trail Tracker collects location data to record the line of your walk or ride on the map, even when the app is closed or not in use, such as when the screen is off or another app is in front.\n\nThis only happens while you are recording: from the moment you press START until you press FINISH. A notification is shown the whole time.\n\nYour location stays on this phone unless you turn on cloud sync or location sharing yourself.',
    buttons: [{ label: 'I AGREE', value: 'save', cls: 'go' }, { label: 'No thanks', value: 'cancel' }],
  });
  if (res.button !== 'save') return false;
  localStorage.setItem('tt-native-disclosed', '1');
  return true;
}

function startGps() {
  if (NATIVE && !localStorage.getItem('tt-native-disclosed')) return; // not before the explanation above has been agreed to
  state.gpsWanted = true;
  if (NATIVE) localStorage.setItem('tt-native-gps', '1'); // asked for once: next time GPS comes on by itself
  tracker.watch();
  updateStatus();
}

/**
 * Ask what a ride is (or was) on. The one used last is the green button, and
 * a new method can be added on the spot. Resolves with the method, or null if
 * cancelled.
 */
async function chooseVehicle(title, current) {
  const res = await ask({
    title,
    body: 'So the app can measure the trail properly and set the GPS for your speed.',
    buttons: [
      ...allMethods().map((v) => ({ label: v.name, value: v.key, cls: v.key === current ? 'go' : 'ghost' })),
      { label: '+ Add another…', value: 'add', cls: 'info' },
      { label: 'Cancel', value: 'cancel' },
    ],
  });
  if (res.button === 'add') return addMethod();
  return allMethods().find((v) => v.key === res.button) ?? null;
}

/**
 * In a side-by-side, which seat the phone rides on. The phone is off the
 * vehicle's middle, and the trail map allows for it. Resolves with 'driver',
 * 'passenger', or null if cancelled.
 */
async function chooseSeat(method, current) {
  const res = await ask({
    title: 'Which seat is the phone on?',
    body: `In the ${method.short}, the phone sits to one side of the middle. The map allows for it.`,
    buttons: [
      ...Object.entries(SEATS).map(([value, label]) => ({ label, value, cls: value === current ? 'go' : 'ghost' })),
      { label: 'Cancel', value: 'cancel' },
    ],
  });
  return SEATS[res.button] ? res.button : null;
}

/** Three quick questions (name, width, how it moves) to add a method of travel. Resolves with it, or null. */
async function addMethod() {
  const next = [{ label: 'NEXT', value: 'save', cls: 'go' }, { label: 'Cancel', value: 'cancel' }];
  const named = await ask({
    title: 'New method of travel',
    body: 'What is it called?',
    input: { placeholder: 'e.g. Tractor, Horse, Snowmobile' },
    buttons: next,
  });
  if (named.button !== 'save' || !named.text) return null;
  const name = named.text.slice(0, 30);
  const existing = allMethods().find((m) => m.name.toLowerCase() === name.toLowerCase());
  if (existing) {
    toast(`"${existing.name}" is already on the list.`);
    return existing;
  }
  let width = null;
  while (width == null) {
    const res = await ask({
      title: `How wide is ${name}?`,
      body: 'In metres, or in inches like "60 in". Each pass counts as a strip this wide, centred on the phone.',
      input: { placeholder: 'e.g. 1.5 or 60 in' },
      chips: ['0.5 m', '0.8 m', '1.2 m', '1.5 m', '1.8 m', '2.2 m'],
      buttons: next,
    });
    if (res.button !== 'save') return null;
    width = parseWidth(res.text);
    if (width == null) toast('Type a width such as 1.5 or 60 in.');
  }
  const moves = await ask({
    title: `How does ${name} travel?`,
    body: `${width.toFixed(2)} m wide. This last answer tunes the GPS for its speed.`,
    buttons: [
      { label: 'Engine or motor', value: 'motor', cls: 'go' },
      { label: 'Pedal power (bike pace)', value: 'bike' },
      { label: 'On foot (walking pace)', value: 'foot' },
      { label: 'Cancel', value: 'cancel' },
    ],
  });
  if (moves.button === 'cancel') return null;
  const method = { key: `c${Date.now()}`, name, short: name, width, kind: moves.button, basis: 'added on this phone' };
  settings.customVehicles = [...(settings.customVehicles ?? []), method];
  saveSettings();
  prefsChanged();
  renderSettings();
  toast(`Added ${name}`);
  return method;
}

// ---- which trail system an outing belongs to -----------------------------------------
//
// The app grew up on one property, so every outing went into one trail network. An
// outing started well away from every trail system the phone knows (5 km) is asked
// about: another system already known, a new trail system, a new urban walk, a park,
// or a one-off. It is filed under that name (ride.system, ride.place) and is merged
// and exported with its own system, not with the home trails. Outings with no
// `system` belong to the home system.
const AWAY_KM = 5;
const PLACES = { trail: 'trail system', urban: 'urban walk', park: 'park or public trail', oneoff: 'one-off outings' };
const ONE_OFF = 'One-off outings';
const homeName = () => settings.systemName || suggestSystemName();

/** The middle of the home trails: of the loaded map, or else where the first home outing began. */
function homeSpot() {
  const pts = state.ref ? state.ref.lines.flatMap((l) => l.parts.flat()) : [];
  if (pts.length) return { lat: pts.reduce((a, p) => a + p[0], 0) / pts.length, lon: pts.reduce((a, p) => a + p[1], 0) / pts.length };
  const first = doneRides().find((r) => !r.system && state.tracks.get(r.id)?.[0]?.[0]);
  const p = first && state.tracks.get(first.id)[0][0];
  return p ? { lat: p.lat, lon: p.lon } : null;
}

/** Every system this phone knows: home first, then each one named on a saved outing (placed where its first outing began). */
function knownSystems() {
  const out = [{ name: homeName(), place: 'trail', home: true, ...(homeSpot() ?? {}) }];
  for (const r of doneRides()) {
    if (!r.system || out.some((s) => s.name === r.system)) continue;
    const p = state.tracks.get(r.id)?.[0]?.[0];
    out.push({ name: r.system, place: r.place ?? 'trail', lat: p?.lat, lon: p?.lon });
  }
  // and those made on purpose in the trail editor that have no outing yet (1.85f)
  for (const s of state.edits.systems) if (!out.some((o) => o.name === s.name)) out.push({ name: s.name, place: s.place, empty: true });
  return out;
}

/** Keep the trail editor's record (and pass it on through cloud sync). */
async function saveEdits() {
  state.edits = cleanEdits(state.edits);
  await db.put('kv', state.edits, 'trailedit');
  state.network = null;
  state.lastKml = null;
  syncSoon();
}
/** The lasting id of a trail system other than home (it survives a rename); made the first time it is needed. */
async function systemIdOf(name, place = 'trail') {
  let s = state.edits.systems.find((x) => x.name === name);
  if (!s) {
    s = { id: newSystemId(), name, place: knownSystems().find((k) => k.name === name)?.place ?? place };
    state.edits.systems.push(s);
    await saveEdits();
  }
  return s.id;
}

/** The system being looked at on the My trails screen: null means home. */
const activeSystem = () => (settings.viewSystem && knownSystems().some((s) => !s.home && s.name === settings.viewSystem) ? settings.viewSystem : null);
const inActiveSystem = (ride) => (ride.system ?? null) === activeSystem();

/**
 * Decide what an outing starting at `spot` belongs to.
 * @param late true when asked after recording has begun (no position was known at START): then there is no Cancel
 * @returns {} for the home system, { system, place } for another, or 'cancel'
 */
async function whichSystem(spot, noun, late = false) {
  const placed = knownSystems().filter((s) => s.lat != null)
    .map((s) => ({ ...s, km: haversine(spot.lat, spot.lon, s.lat, s.lon) / 1000 })).sort((a, b) => a.km - b.km);
  if (!placed.length) return {}; // nothing to be far from yet
  const near = placed[0];
  if (near.km <= AWAY_KM) return near.home ? {} : { system: near.name, place: near.place };
  const others = knownSystems().filter((s) => !s.home && s.name !== ONE_OFF);
  const res = await ask({
    title: 'Where are you?',
    body: `You are about ${Math.round(near.km)} km from ${near.name}, the nearest trails this app knows. What is this ${noun} part of?`,
    buttons: [
      ...others.map((s) => ({ label: s.name, value: `sys:${s.name}` })),
      { label: 'NEW TRAIL SYSTEM', value: 'trail', cls: 'go' },
      { label: 'NEW URBAN WALK', value: 'urban', cls: 'info' },
      { label: 'NEW PARK OR PUBLIC TRAIL', value: 'park', cls: 'info' },
      { label: 'Just a one-off, no name', value: 'oneoff' },
      { label: `It is part of ${homeName()}`, value: 'home' },
      ...(late ? [] : [{ label: 'Cancel', value: 'cancel' }]),
    ],
  });
  if (res.button === 'home') return {};
  if (res.button === 'cancel') return late ? { system: ONE_OFF, place: 'oneoff' } : 'cancel';
  if (res.button === 'oneoff') return { system: ONE_OFF, place: 'oneoff' };
  if (res.button.startsWith('sys:')) {
    const s = others.find((o) => `sys:${o.name}` === res.button);
    return { system: s.name, place: s.place };
  }
  const named = await ask({
    title: `Name this ${PLACES[res.button]}`,
    body: `Every ${noun} you file under this name is merged into its own map, separate from ${homeName()}.`,
    input: { placeholder: res.button === 'urban' ? 'e.g. Merrickville village loop' : res.button === 'park' ? 'e.g. Limerick Forest' : 'e.g. Camp trails' },
    buttons: [{ label: 'SAVE', value: 'save', cls: 'go' }, { label: late ? 'Skip' : 'Cancel', value: 'cancel' }],
  });
  if (named.button !== 'save' || !named.text) return late ? { system: ONE_OFF, place: 'oneoff' } : 'cancel';
  return { system: named.text.slice(0, 60), place: res.button };
}

/** No position was known at START: ask at the first recorded point instead (waiting for any other question to be answered first). */
async function placeLate(ride, p) {
  while ($('dlg').open) await new Promise((r) => setTimeout(r, 3000));
  if (state.current !== ride) return;
  const where = await whichSystem(p, nounOf(ride), true);
  if (where.system) {
    Object.assign(ride, { system: where.system, place: where.place });
    await db.put('rides', ride);
    toast(`Filed under ${where.system}`);
  }
}

let starting = false;
/** START. Whatever goes wrong is said on screen, and START can always be pressed again. */
async function startRide() {
  try {
    await beginRide();
  } catch (err) {
    starting = false;
    updateRideUi();
    toast(`Could not start: ${err?.message ?? err}. Please try again.`, 8000);
  }
}
async function beginRide() {
  if (!tracker.geo) { toast('This browser cannot use GPS.'); return; }
  if (starting || state.current) return;
  starting = true;
  let vehicle, seat = null;
  try {
    if (!(await discloseLocation())) return;
    vehicle = await chooseVehicle('How are you travelling?', settings.vehicle);
    if (vehicle?.seats) {
      seat = await chooseSeat(vehicle, settings.seat);
      if (!seat) return;
    }
  } finally {
    starting = false;
  }
  if (!vehicle) return;
  settings.vehicle = vehicle.key;
  if (seat) settings.seat = seat;
  saveSettings();
  // Far from every trail system this phone knows? Then ask what this outing belongs to (see whichSystem).
  const here = Date.now() - state.fixAt < 60000 ? (tracker.good ?? tracker.lastFix) : null;
  // A trail system made in the trail editor with "my next walk starts it" takes this outing, wherever it starts (1.85f).
  const waiting = settings.nextSystem && knownSystems().find((s) => !s.home && s.name === settings.nextSystem);
  if (settings.nextSystem) { delete settings.nextSystem; saveSettings(); }
  const where = waiting ? { system: waiting.name, place: waiting.place } : (here ? await whichSystem(here, vehicle.noun ?? 'ride') : null);
  if (where === 'cancel') return;
  if (waiting) toast(`This ${vehicle.noun ?? 'ride'} goes into ${waiting.name}.`, 5000);
  const ride = setMethod({
    id: Date.now(), name: '', by: settings.userName,
    startedAt: Date.now(), endedAt: Date.now(), status: 'recording', include: true, dist: 0, count: 0,
  }, vehicle, seat);
  if (where?.system) Object.assign(ride, { system: where.system, place: where.place });
  else if (!here) ride.placeLate = true; // no position yet: asked at the first recorded point
  startActivity(ride); // straight after the tap: an iPhone only lets the motion sensor be asked for then
  await db.put('rides', ride);
  state.rides.push(ride);
  state.tracks.set(ride.id, []);
  state.current = ride;
  state.network = null;
  rideMap.clearLive();
  startGps();
  tracker.start();
  rideMap.center();
  notice('');
  askLeaveAlarm(); // web version: may the phone buzz if something else takes over the screen while recording?
  setWake(true).then((ok) => {
    if (NATIVE) { // the Android app records with the screen off, so none of the screen advice applies
      if (!localStorage.getItem('tt-native-tip')) {
        localStorage.setItem('tt-native-tip', '1');
        notice('You can turn the screen off or put the phone in your pocket. Recording carries on, and a notification shows while it does.');
      }
      return;
    }
    if (!ok) { notice(SCREEN_TIP); return; }
    // For the first few rides, say how to pocket the phone without losing GPS.
    const shown = Number(localStorage.getItem('tt-dark-tip') ?? 0);
    if (shown < 3) {
      localStorage.setItem('tt-dark-tip', shown + 1);
      notice('Pocketing the phone? Tap DARK SCREEN. It goes black and locks but keeps recording. Pressing the power button stops GPS.');
    }
  });
  touched();
  keepStorage();
  updateRideUi();
}

let storageWarned = false;
function onPoint(p, newSeg) {
  const ride = state.current;
  if (!ride) return;
  const segs = state.tracks.get(ride.id);
  if (ride.placeLate) { delete ride.placeLate; placeLate(ride, p).catch(() => {}); }
  if (newSeg || !segs.length) segs.push([]);
  const seg = segs[segs.length - 1];
  const prev = seg[seg.length - 1];
  if (ride.cond) p.cond = ride.cond; // the trail condition in force when this point was recorded
  seg.push(p);
  if (prev) { // moving time and calories for the stretch just covered (a long gap means a stop, which is not counted)
    const dt = (p.t - prev.t) / 1000;
    // on foot, a stretch covered with no motion reading in the last few seconds was not seen by the step counter
    if (activity.detector && Date.now() - (activity.motionAt ?? 0) > 4000) activity.blind = (activity.blind ?? 0) + haversine(prev.lat, prev.lon, p.lat, p.lon);
    if (dt > 0 && dt <= STOP_GAP) {
      activity.moving += dt * 1000;
      activity.kcal += kcalFor(effortOf(methodOf(ride)), (p.spd ?? 0) * 3.6, dt, settings.weightKg);
    }
  }
  rideMap.addLive(p.lat, p.lon, newSeg);
  if (tracker.count === 1) { // the clock starts here, not at the tap on START
    ride.startedAt = p.t;
    ride.clockAt = clockNow();
    ride.pausedMs = 0;
  }
  ride.endedAt = p.t;
  ride.dist = tracker.dist;
  ride.count = tracker.count;
  db.addPoint({ ride: ride.id, ...p }).catch(() => {
    if (!storageWarned) notice('Could not save to the phone\'s storage. Free up some space, then press FINISH.');
    storageWarned = true;
  });
  if (ride.count % 20 === 0) db.put('rides', ride);
  updateStats();
}

function onFix(fix, verdict) {
  state.fixAt = Date.now();
  if (verdict === 'ok') state.goodAt = state.fixAt;
  rideMap.setPosition(fix.lat, fix.lon, fix.acc, fix.spd != null && fix.spd > 0.7 ? fix.hdg : null, verdict === 'ok');
  if (state.view === 'net') netMap.setPosition(fix.lat, fix.lon, fix.acc, null, verdict === 'ok');
  if (state.view === 'prop' && propMap) { propMap.follow = false; propMap.setPosition(fix.lat, fix.lon, fix.acc, null, verdict === 'ok'); }
  // Does nothing at all in private mode.
  if (verdict === 'ok') {
    share.update(fix, { method: methodOf(state.current ?? { vehicle: settings.vehicle }).short, rec: tracker.state === 'recording' }).catch(() => {});
    checkHuntPlaces(fix);
    checkOffTrail(fix);
  }
  if (state.guide) updateGuide();
  updateStats();
  updateStatus();
  updateHuntLive();
}

// ---- "you have left the trail" (what other hiking apps call a wrong-turn alert) ----
//
// While an outing is being recorded on a place with a trail map: if the phone has been on a mapped trail and then stays
// more than 20 m from every trail for 20 seconds, it buzzes and says so once, and says so again when it is back. It never
// speaks for someone who has not been on a trail yet, or with a weak GPS. Settings > "Tell me when I leave the trail".
const OFF_REACH = 20;      // metres from the nearest trail (the most the map's index can look)
const OFF_AFTER = 20000;   // ms off before saying so
function checkOffTrail(fix) {
  const g = state.refIndex;
  if (!g || !state.current || tracker.state !== 'recording' || settings.offTrail === false) { state.off = null; return; }
  const o = state.off ??= { onAt: 0, since: 0, told: false };
  if (g.grid.nearest(g.proj.x(fix.lon), g.proj.y(fix.lat), OFF_REACH) >= 0) {
    if (o.told) toast('Back on the mapped trail.', 4000);
    Object.assign(o, { onAt: fix.t, since: 0, told: false });
    return;
  }
  if (!o.onAt || o.told || fix.acc > 12) return;
  o.since ||= fix.t;
  if (fix.t - o.since < OFF_AFTER) return;
  o.told = true;
  try { navigator.vibrate?.([300, 150, 300]); } catch { /* not allowed, or no buzzer */ }
  toast('You have left the mapped trails. If this is a trail, carry on: it is being recorded.', 8000);
}

// ---- "guide me" to a pin (as in Gaia GPS and other backcountry apps) ----
//
// My trails > a pin or photo > Guide me: a dotted line on the map from where you are to the pin, and a yellow line of
// text saying how far and which way. It ends by itself within 15 m of the pin, or with a tap on the text.
const COMPASS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
function bearingTo(from, to) {
  const k = Math.cos((from.lat * Math.PI) / 180);
  const deg = (Math.atan2((to.lon - from.lon) * k, to.lat - from.lat) * 180) / Math.PI;
  return COMPASS[Math.round(((deg + 360) % 360) / 45) % 8];
}
function guideTo(pin) {
  state.guide = { name: pin.head ?? pin.name, lat: pin.lat, lon: pin.lon };
  showView('ride');
  if (!state.gpsWanted) startGps();
  updateGuide();
  rideMap.fit(['guide']);
  toast(`Guiding you to ${state.guide.name}. Tap the yellow line of text to stop.`, 6000);
}
function updateGuide() {
  const g = state.guide, fix = tracker?.good ?? tracker?.lastFix;
  if (!$('guide-pill')) return; // an older page with this newer script: no guiding until the page catches up
  $('guide-pill').hidden = !g;
  if (!g) { rideMap.setLayer('guide', []); return; }
  if (!fix || Date.now() - state.fixAt > 30000) {
    $('guide-pill').textContent = `TO ${g.name.toUpperCase()}: waiting for GPS · tap to stop`;
    rideMap.setLayer('guide', [{ pts: [[g.lat, g.lon], [g.lat, g.lon]], color: '#ffee00', width: 3 }]);
    return;
  }
  const d = haversine(fix.lat, fix.lon, g.lat, g.lon);
  if (d < 15) {
    try { navigator.vibrate?.([200, 100, 200]); } catch { /* no buzzer */ }
    toast(`You have arrived: ${g.name}.`, 6000);
    state.guide = null;
    updateGuide();
    return;
  }
  $('guide-pill').textContent = `TO ${g.name.toUpperCase()}: ${fmtDist(d)} ${bearingTo(fix, g)} · tap to stop`;
  rideMap.setLayer('guide', [{ pts: [[fix.lat, fix.lon], [g.lat, g.lon]], color: '#ffee00', width: 3, dash: [3, 7] }]);
}
$('guide-pill')?.addEventListener('click', () => { state.guide = null; updateGuide(); toast('Guiding stopped.'); });

// ---- "where am I?" (tap the GPS figure at the top of the Record screen) ----
//
// Coordinates, height, the trail you are on, and a button that sends them as a message: for telling someone exactly
// where you are. Nothing leaves the phone unless SEND is tapped.
async function whereAmI() {
  const fresh = Date.now() - state.fixAt < 30000;
  const fix = fresh ? (tracker?.good ?? tracker?.lastFix) : null;
  if (!fix) {
    if (!state.gpsWanted) startGps();
    toast('No GPS position yet. Try again in a moment.', 4000);
    return;
  }
  const g = state.refIndex, ti = g ? g.grid.nearest(g.proj.x(fix.lon), g.proj.y(fix.lat), 20) : -1;
  const trail = ti >= 0 ? g.trails[ti].name : null;
  // This phone's heights, put on the same level as the others' (see findAltShifts): the shift most of its outings got.
  const shifts = [...state.altShift.values()], shift = !IOS && shifts.length ? shifts.sort((a, b) => a - b)[shifts.length >> 1] : 0;
  const coords = `${fix.lat.toFixed(5)}, ${fix.lon.toFixed(5)}`;
  const lines = [
    `Coordinates: ${coords}`,
    `GPS is good to about ${Math.round(fix.acc)} m here.`,
    typeof fix.alt === 'number' ? `Height: about ${Math.round(fix.alt + shift)} m above sea level (rough).` : null,
    trail ? `On or beside: ${trail}.` : (g ? 'Not on a mapped trail (more than 20 m from all of them).' : null),
    sectionAt(fix.lat, fix.lon) ? `Section: ${sectionAt(fix.lat, fix.lon).name}.` : null,
  ].filter(Boolean);
  const res = await ask({
    title: 'Where you are',
    body: `${lines.join('\n')}\n\nSEND gives these to someone as a message with a map link, so they can find you.`,
    buttons: [{ label: 'SEND MY POSITION', value: 'send', cls: 'info' }, { label: 'OK', value: 'cancel', cls: 'go' }],
  });
  if (res.button !== 'send') return;
  await shareMessage({
    title: 'Where I am',
    text: `${settings.userName || 'I'} ${settings.userName ? 'is' : 'am'} here (good to about ${Math.round(fix.acc)} m)${trail ? `, on ${trail}` : ''}: ${coords}`,
    url: `https://www.google.com/maps?q=${fix.lat.toFixed(5)},${fix.lon.toFixed(5)}`,
  }, 'Copied. Paste it into a message.');
}
$('stat-where')?.addEventListener('click', whereAmI);

// ---- a walk or ride as a GPX file (the format every other trail app and GPS unit reads) ----
function gpxOf(ride) {
  const x = (s) => String(s ?? '').replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
  const segs = heightSegs(ride).map((seg) => `    <trkseg>\n${seg.map((p) =>
    `      <trkpt lat="${p.lat.toFixed(6)}" lon="${p.lon.toFixed(6)}">${typeof p.alt === 'number' ? `<ele>${p.alt.toFixed(1)}</ele>` : ''}<time>${new Date(p.t).toISOString()}</time></trkpt>`).join('\n')}\n    </trkseg>`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Seeley Trail Tracker" xmlns="http://www.topografix.com/GPX/1/1">\n`
    + `  <metadata><name>${x(ride.name)}</name><time>${new Date(ride.startedAt ?? ride.id).toISOString()}</time></metadata>\n`
    + `  <trk>\n    <name>${x(ride.name)}</name>\n    <type>${x(methodOf(ride).name)}</type>\n${segs.join('\n')}\n  </trk>\n</gpx>\n`;
}

async function finishRide() {
  const ride = state.current;
  if (!ride) return;
  const tappedAt = clockNow(), countAtTap = tracker.count;
  // FINISH means stop: nothing more is recorded while the question is on screen (walking back to the car while typing a
  // name used to be added to the walk). "Keep going" carries on from where it was.
  const heldHere = tracker.state === 'recording';
  if (heldHere) { ride.pausedAt = tappedAt; tracker.pause(); }
  const carryOn = () => { if (heldHere) { endPause(ride); tracker.resume(); db.put('rides', ride); } updateRideUi(); };
  const noun = nounOf(ride);
  const n = doneRides().filter((r) => nounOf(r) === noun).length + 1;
  const suggested = suggestedName(ride, noun);
  noteSteps(ride);
  const effort = [stepsText(ride), fmtKcal(activity.kcal)].filter(Boolean).join(' · ');
  const res = tracker.count < 2
    ? await ask({
      title: 'Nothing recorded yet',
      body: `This ${noun} has no GPS points, so there is nothing to save.`,
      buttons: [{ label: 'KEEP GOING', value: 'cancel', cls: 'go' }, { label: 'End without saving', value: 'discard', cls: 'stop' }],
    })
    : await ask({
      title: `Save this ${noun}`,
      body: `${fmtDist(tracker.dist)} in ${fmtClock(timeOf(ride))} · ${methodOf(ride).name}${seatText(ride)} · ${effort}. ${suggested
        ? 'The name below comes from the trails you followed. Change it if you like.' : 'Give it a name, such as the trail or loop you covered.'}`,
      input: { value: suggested ?? `${capital(noun)} ${n}`, placeholder: `e.g. ${capital(noun)} 1 - North Loop` },
      buttons: [
        { label: `SAVE ${noun.toUpperCase()}`, value: 'save', cls: 'go' },
        { label: 'Keep going', value: 'cancel' },
        { label: `Throw this ${noun} away`, value: 'discard', cls: 'stop' },
      ],
    });
  if (res.button === 'cancel') { carryOn(); return; }
  if (res.button === 'discard' && tracker.count >= 2) {
    const sure = await ask({
      title: `Throw this ${noun} away?`,
      body: `${fmtDist(tracker.dist)} of recording will be deleted. This cannot be undone.`,
      buttons: [{ label: 'Keep it', value: 'cancel', cls: 'go' }, { label: `DELETE ${noun.toUpperCase()}`, value: 'yes', cls: 'stop' }],
    });
    if (sure.button !== 'yes') { carryOn(); return; }
  }
  noteSteps(ride); // steps taken while the question was on screen
  stopActivity();
  tracker.stop();
  setWake(false);
  state.current = null;
  state.network = null;
  if (res.button === 'discard') {
    await db.deleteRide(ride.id);
    state.rides = state.rides.filter((r) => r !== ride);
    state.tracks.delete(ride.id);
  } else {
    // The clock stops at the tap on FINISH, unless more was recorded while the question was on screen.
    ride.finishedAt = tracker.count > countAtTap ? clockNow() : tappedAt;
    endPause(ride, ride.finishedAt);
    ride.name = res.text || suggested || `${capital(noun)} ${n}`;
    ride.status = 'done';
    estimateGaps(ride);
    try { findAltShifts(); } catch { /* heights stay as recorded */ }
    await db.put('rides', ride);
    toast(`Saved "${ride.name}"`);
  }
  rideMap.clearLive();
  refreshRideMap();
  notice('');
  updateRideUi();
  if (ride.status === 'done') {
    refreshChallenges(true); // today's distance goes on the board of any challenge under way
    await showReport(ride, true, true); // says it is saved, then offers to sync it
  } else syncSoon();
}

/** Say what the trail is like from here on. It is stored with every point until it is changed. */
async function chooseCondition() {
  const ride = state.current;
  if (!ride) return;
  const res = await ask({
    title: 'What is the trail like here?',
    body: `Tap one. It applies to everything you record from now until you change it.${ride.cond ? ` Now: ${ride.cond}.` : ''}`,
    chips: CONDITIONS,
    pick: true,
    input: { placeholder: 'Or type your own' },
    focus: false,
    buttons: [
      { label: 'USE WHAT I TYPED', value: 'save', cls: 'go' },
      { label: 'Clear (not set)', value: 'clear' },
      { label: 'Cancel', value: 'cancel' },
    ],
  });
  if (res.button === 'cancel' || (res.button === 'save' && !res.text)) return;
  if (res.button === 'clear') delete ride.cond; else ride.cond = res.text.slice(0, 30);
  await db.put('rides', ride);
  updateActivity();
  toast(ride.cond ? `Trail from here: ${ride.cond}` : 'Trail condition cleared');
}
$('cond-pill').addEventListener('click', chooseCondition);

/**
 * The position to stamp on a pin or photo right now: the latest good fix, or
 * failing that the latest fix of any quality. Null (with a message) if there
 * is nothing recent.
 */
function spotNow() {
  const fresh = Date.now() - state.goodAt < 15000;
  const fix = fresh ? tracker.good : (Date.now() - state.fixAt < 15000 ? tracker.lastFix : null);
  if (fix) return { fix, fresh };
  if (!state.gpsWanted) startGps();
  toast('No GPS position yet – try again in a moment.');
  return null;
}

/**
 * What a pin or photo is, asked in two steps (the owner, 2026-11-18): first the
 * HEADING, picked from a list ("Trailhead", "Point of interest" ...), then a short
 * DESCRIPTION written under that heading ("Trespassing sign").
 *
 * @param o { photo, image, where, head, desc }: `where` is the line about the position;
 *          `head` and `desc` are the present values when something is being renamed
 * @returns { head, desc } (desc may be ''), or null if it was backed out of at the heading,
 *          or 'discard' if the photo is to be thrown away
 */
async function describePin(o) {
  const what = o.photo ? 'photo' : 'pin';
  // Headings typed on this phone before come first, then the standard ones.
  const own0 = (Array.isArray(readJson('tt-pin-heads')) ? readJson('tt-pin-heads') : []).filter((h) => typeof h === 'string');
  const list = [...own0, ...(o.photo ? PHOTO_LABELS : PIN_LABELS).filter((l) => !own0.includes(l))];
  const picked = await ask({
    title: o.rename ? `Change this ${what}'s heading` : `What is this ${what}?`,
    body: `${o.where ? `${o.where} ` : ''}Choose a heading. You can add a few words of your own next.`,
    image: o.image ?? null,
    chips: [...(o.head && !list.includes(o.head) ? [o.head] : []), ...list, 'Something else…'],
    pick: true,
    focus: false,
    buttons: o.photo && !o.rename
      ? [{ label: 'Throw it away', value: 'discard', cls: 'stop' }]
      : [{ label: 'Cancel', value: 'cancel' }],
  });
  if (picked.button === 'discard') return 'discard';
  if (picked.button !== 'chip') return null;
  let head = picked.text;
  if (head === 'Something else…') {
    const own = await ask({
      title: 'Your own heading',
      body: 'One or two words that say what kind of thing this is.',
      image: o.image ?? null,
      input: { placeholder: 'e.g. Sugar shack' },
      buttons: [{ label: 'NEXT', value: 'save', cls: 'go' }, { label: 'Cancel', value: 'cancel' }],
    });
    if (own.button !== 'save' || !own.text) return null;
    head = own.text.slice(0, 30);
    localStorage.setItem('tt-pin-heads', JSON.stringify([head, ...own0.filter((h) => h.toLowerCase() !== head.toLowerCase())].slice(0, 6)));
  }
  const [question, example] = PIN_HINTS[head] ?? [];
  const said = await ask({
    title: head,
    body: `${question ? `${question} ` : ''}Add a short description under "${head}", or leave it empty.`,
    image: o.image ?? null,
    input: { value: o.desc ?? '', placeholder: example ?? 'e.g. By the old fence' },
    // A pin can be given a picture, and a picture can be followed by more of the same thing (the owner, 2026-12-01).
    buttons: [
      { label: o.photo ? 'SAVE PHOTO' : 'SAVE PIN', value: 'save', cls: 'info' },
      ...(o.rename ? [] : [{ label: o.photo ? 'SAVE + ANOTHER PHOTO' : 'SAVE + ADD A PHOTO', value: 'more' }]),
    ],
  });
  const kept = said.button === 'save' || said.button === 'more';
  return { head, desc: kept ? said.text.slice(0, 60) : (o.desc ?? ''), more: said.button === 'more' };
}
/** The one-line name used on the map and in exports: "Trailhead - Trespassing sign". */
const pinName = (head, desc) => (desc ? `${head} - ${desc}` : head);

async function dropPin() {
  const spot = spotNow();
  if (!spot) return;
  const { fix, fresh } = spot;
  // The position is taken now; saying what it is can wait until you have stopped.
  const pin = {
    id: Date.now(), ride: state.current?.id ?? null, name: '', by: settings.userName,
    lat: fix.lat, lon: fix.lon, alt: fix.alt, acc: fix.acc, t: Date.now(),
  };
  const said = await describePin({
    where: fresh ? `Position locked (±${Math.round(fix.acc)} m).` : `GPS is weak right now (±${Math.round(fix.acc)} m), so this pin may be off.`,
  });
  if (!said) return;
  Object.assign(pin, { head: said.head, desc: said.desc, name: pinName(said.head, said.desc) });
  // "Save + add a photo": the camera opens now (it has to be straight after the tap), and the picture is put on this pin.
  if (said.more) morePhotos({ fix, fresh, ride: pin.ride, head: said.head, desc: said.desc, attach: pin });
  await db.put('pins', pin);
  state.pins.push(pin);
  rideMap.setPins(shownPins());
  if (state.view === 'net') renderRides();
  toast(`Pin saved: ${pin.name}`);
}

// ---- photos -----------------------------------------------------------------------
//
// A photo is a pin with a picture. The position is taken at the tap on PHOTO,
// before the phone's camera opens, because the app sits in the background (and
// gets no GPS) while the camera is up.

let photoSpot = null;
/** @param huntItem the id of the scavenger-hunt item this photo is for, if it is for one */
function takePhoto(huntItem = null) {
  const spot = spotNow();
  if (!spot) return;
  photoSpot = { ...spot, t: Date.now(), ride: state.current?.id ?? null, huntItem };
  $('photo-input').click(); // must happen inside the tap, or the phone refuses to open the camera
}
/**
 * Another picture of something already described: same place, heading and words, no questions asked again.
 * @param again { fix, fresh, ride, head, desc, attach: a pin without a picture that the first photo goes on, if any }
 */
function morePhotos(again) {
  photoSpot = { fix: again.fix, fresh: again.fresh, t: Date.now(), ride: again.ride, huntItem: null, again };
  $('photo-input').click();
}

/**
 * Scale a camera picture down to a sensible size for keeping (phones shoot
 * far bigger than a trail record needs) and make a small thumbnail for lists.
 */
async function readPhoto(file) {
  const url = URL.createObjectURL(file);
  try {
    // Wait on the load event rather than img.decode(): decode() only settles when
    // the screen is being redrawn, which is not a given just after the camera closes.
    const img = new Image();
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = () => reject(new Error('not a picture'));
      img.src = url;
    });
    const draw = (maxSide) => {
      const k = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.naturalWidth * k));
      c.height = Math.max(1, Math.round(img.naturalHeight * k));
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      return c;
    };
    const blob = await new Promise((resolve, reject) =>
      draw(2048).toBlob((b) => (b ? resolve(b) : reject(new Error('could not encode'))), 'image/jpeg', 0.85));
    return { blob, thumb: draw(160).toDataURL('image/jpeg', 0.7) };
  } finally {
    URL.revokeObjectURL(url);
  }
}

$('photo-input').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  const spot = photoSpot;
  photoSpot = null;
  if (!file || !spot) return;
  let picture;
  try {
    picture = await readPhoto(file);
  } catch {
    toast('That photo could not be read.', 5000);
    return;
  }
  const n = state.pins.filter((p) => p.photo).length + 1;
  const preview = URL.createObjectURL(picture.blob);
  // A photo taken for a scavenger hunt already has its name: the thing that was being looked for.
  const quarry = spot.huntItem && game?.status === 'active'
    ? game.hunt.items.find((it) => it.id === spot.huntItem && !game.found[it.id]) : null;
  const res = quarry
    ? await ask({
      title: `Found: ${quarry.name}?`,
      body: 'Use this photo as your find? It is pinned to the map where you took it.',
      image: preview,
      buttons: [{ label: 'YES, FOUND IT', value: 'save', cls: 'go' }, { label: 'Throw it away', value: 'discard', cls: 'stop' }],
    })
    : null;
  // One more picture of something already described: nothing to ask.
  if (spot.again) {
    URL.revokeObjectURL(preview);
    const a = spot.again, onto = a.attach && !a.attach.photo ? a.attach : null;
    const pin = onto ?? {
      id: Date.now(), ride: spot.ride, by: settings.userName, head: a.head, desc: a.desc, name: pinName(a.head, a.desc),
      lat: spot.fix.lat, lon: spot.fix.lon, alt: spot.fix.alt, acc: spot.fix.acc, t: spot.t,
    };
    Object.assign(pin, { photo: true, thumb: picture.thumb });
    try {
      await db.put('photos', { id: pin.id, type: picture.blob.type, data: await picture.blob.arrayBuffer() });
      await db.put('pins', pin);
    } catch {
      notice('Could not save the photo to the phone\'s storage. Free up some space and try again.');
      return;
    }
    if (!onto) state.pins.push(pin);
    rideMap.setPins(shownPins());
    if (state.view === 'net') renderRides();
    const count = state.pins.filter((p) => p.photo && p.name === pin.name && Math.abs(p.lat - pin.lat) < 1e-9 && Math.abs(p.lon - pin.lon) < 1e-9).length;
    const next = await ask({
      title: `Photo saved: ${pin.name}`,
      body: `${count} photo${count === 1 ? '' : 's'} of this so far. Take another of the same thing?`,
      image: picture.thumb,
      buttons: [{ label: 'ANOTHER PHOTO', value: 'more', cls: 'info' }, { label: 'Done', value: 'cancel', cls: 'go' }],
    });
    if (next.button === 'more') morePhotos({ ...a, attach: null });
    return;
  }
  // Any other photo: a heading, then a few words under it (see describePin).
  const said = quarry ? null : await describePin({
    photo: true, image: preview,
    where: spot.fresh ? `Pinned where you took it (±${Math.round(spot.fix.acc)} m).`
      : `Pinned where you took it, but GPS was weak (±${Math.round(spot.fix.acc)} m), so the spot may be off.`,
  });
  URL.revokeObjectURL(preview);
  if (res?.button === 'discard' || said === 'discard') return;
  // Backing out of the question keeps the photo, under a plain name: it cannot be retaken.
  const pin = {
    id: Date.now(), ride: spot.ride, name: quarry?.name ?? (said ? pinName(said.head, said.desc) : `Photo ${n}`), by: settings.userName,
    lat: spot.fix.lat, lon: spot.fix.lon, alt: spot.fix.alt, acc: spot.fix.acc, t: spot.t,
    photo: true, thumb: picture.thumb,
  };
  if (said) Object.assign(pin, { head: said.head, desc: said.desc });
  // "Save + another photo": the camera opens again now, for one more picture of the same thing.
  if (said?.more) morePhotos({ fix: spot.fix, fresh: spot.fresh, ride: spot.ride, head: said.head, desc: said.desc, attach: null });
  try {
    await db.put('photos', { id: pin.id, type: picture.blob.type, data: await picture.blob.arrayBuffer() });
    await db.put('pins', pin);
  } catch {
    notice('Could not save the photo to the phone\'s storage. Free up some space and try again.');
    return;
  }
  state.pins.push(pin);
  rideMap.setPins(shownPins());
  if (state.view === 'net') renderRides();
  if (quarry) markFound(quarry, { pin: pin.id });
  else toast(`Photo saved: ${pin.name}`);
});

/** The full picture of a photo pin as a Blob, or null if it is missing. */
async function photoOf(pin) {
  const rec = await db.get('photos', pin.id);
  return rec ? new Blob([rec.data], { type: rec.type || 'image/jpeg' }) : null;
}

async function viewPhoto(pin) {
  const blob = await photoOf(pin);
  if (!blob) {
    toast(cloud?.code ? 'This picture has not reached this phone yet. Press SYNC NOW on My trails, with a signal.' : 'The picture for this pin is missing.', 6000);
    return;
  }
  const url = URL.createObjectURL(blob);
  const said = await showPicture(url, pin.name, `${byName(pin)} · ${fmtDate(pin.t)} · ±${Math.round(pin.acc)} m · pinch or double-tap to zoom`, true);
  URL.revokeObjectURL(url);
  if (said === 'map') showPinOnMap(pin);
}

/** The Record map, with this pin or photo in the middle of it. */
function showPinOnMap(pin) {
  if ($('gallery')?.open) $('gallery').close();
  if (settings.showPins === false) { // it was hidden: a photo nobody can see on the map is no answer
    settings.showPins = true;
    saveSettings();
    renderPinsButton();
    netMap.setPins(shownPins());
  }
  rideMap.setPins(shownPins());
  showView('ride');
  rideMap.lookAt(pin.lat, pin.lon);
  toast(`${pin.name}: the ${pin.photo ? 'blue camera mark' : 'yellow mark'} in the middle of the map.`, 5000);
}

// ---- every photo in one place (1.85g) -------------------------------------------------
//
// Christianne, 2026-12-11, could not find the photos on her map. They were only small marks on the map that did
// nothing when tapped, and a closed list at the bottom of My trails. Now: a PHOTO button on both maps and a PHOTOS
// button on My trails open them all, newest first, and a tap on a mark on the map opens that photo or pin.

const photoPins = () => state.pins.filter((p) => p.photo).sort((a, b) => (b.t ?? 0) - (a.t ?? 0));

function renderPhotoButtons() {
  const n = photoPins().length;
  for (const id of ['ride-photos', 'net-photos']) if ($(id)) $(id).hidden = false;
  if ($('btn-photos')) {
    $('btn-photos').hidden = !n;
    $('btn-photos').textContent = `SEE THE PHOTOS (${n})`;
  }
}

function showGallery() {
  const box = $('gallery');
  if (!box) return; // an older page with this newer script
  const list = photoPins();
  const people = [...new Set(list.map((p) => byName(p)))];
  $('gallery-info').textContent = list.length
    ? `${list.length} photo${list.length === 1 ? '' : 's'}${people.length > 1 ? ` by ${people.join(' and ')}` : ''} · newest first · tap one to open it`
    : '';
  const grid = $('gallery-grid');
  grid.replaceChildren(...list.map((p) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.id = p.id;
    b.innerHTML = `<img src="${esc(p.thumb ?? '')}" alt=""><b>${esc(p.head ?? p.name)}</b><span>${esc(byName(p))} · ${fmtDate(p.t)}</span>`;
    return b;
  }));
  if (!list.length) {
    const p = document.createElement('p');
    p.textContent = cloud?.code
      ? 'No photos yet. Press PHOTO on the Record screen to take one. Photos taken by anyone on your cloud sync show up here by themselves.'
      : 'No photos yet. Press PHOTO on the Record screen to take one. To see the photos your family takes, turn on cloud sync on My trails and join with the family code.';
    grid.append(p);
  }
  if (!box.open) box.showModal();
}
$('gallery-close')?.addEventListener('click', () => $('gallery').close());
$('gallery-grid')?.addEventListener('click', async (e) => {
  const pin = state.pins.find((p) => p.id === Number(e.target.closest('button')?.dataset.id));
  if (pin) await viewPhoto(pin);
});
for (const id of ['ride-photos', 'net-photos', 'btn-photos']) $(id)?.addEventListener('click', showGallery);

/** A tap on the Record map or the My trails map: the pin or photo under the finger, if there is one, is opened. */
async function tapPin(map, lat, lon) {
  if ($('dlg').open) return;
  const reach = map.metres(26); // a finger is not a needle
  let best = null, bestD = reach;
  for (const p of shownPins()) {
    const d = haversine(lat, lon, p.lat, p.lon);
    if (d <= bestD) { best = p; bestD = d; }
  }
  if (!best) return;
  if (best.photo) { await viewPhoto(best); return; }
  const res = await ask({
    title: best.head ?? best.name,
    body: `${best.head && best.desc ? `${best.desc}\n\n` : ''}A pin dropped by ${byName(best)}, ${fmtDate(best.t)}.`,
    buttons: [{ label: 'GUIDE ME THERE', value: 'guide', cls: 'info' }, { label: 'Close', value: 'cancel' }],
    focus: false,
  });
  if (res.button === 'guide') guideTo(best);
}

/**
 * A picture at full screen. Pinch, drag, double-tap or use the mouse wheel to zoom.
 * Resolves when closed: 'map' if "Show on map" was pressed (offered when onMap is true).
 */
function showPicture(url, title, info, onMap = false) {
  const box = $('viewer'), stage = $('viewer-stage'), img = $('viewer-img');
  $('viewer-title').textContent = title;
  $('viewer-info').textContent = info;
  if ($('viewer-map')) $('viewer-map').hidden = !onMap;
  img.style.transform = '';
  img.src = url;
  let s = 1, x = 0, y = 0, lastTap = 0, moved = 0;
  const fingers = new Map();
  const apply = () => {
    s = Math.min(8, Math.max(1, s));
    // never let the picture be dragged off the screen
    const mx = Math.max(0, (img.offsetWidth * s - stage.clientWidth) / 2);
    const my = Math.max(0, (img.offsetHeight * s - stage.clientHeight) / 2);
    x = Math.min(mx, Math.max(-mx, x));
    y = Math.min(my, Math.max(-my, y));
    img.style.transform = `translate(${x}px, ${y}px) scale(${s})`;
  };
  /** Zoom to `next`, keeping the spot under (px, py) where it is. */
  const zoomAt = (px, py, next) => {
    next = Math.min(8, Math.max(1, next));
    const r = stage.getBoundingClientRect();
    const dx = px - (r.left + r.width / 2), dy = py - (r.top + r.height / 2);
    const k = next / s;
    x = dx - k * (dx - x);
    y = dy - k * (dy - y);
    s = next;
    apply();
  };
  const pair = () => {
    const [a, b] = [...fingers.values()];
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) || 1 };
  };
  const stop = new AbortController();
  const on = (el, type, fn, opts = {}) => el.addEventListener(type, fn, { signal: stop.signal, ...opts });
  on(stage, 'pointerdown', (e) => {
    stage.setPointerCapture?.(e.pointerId);
    if (!fingers.size) moved = 0;
    fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  });
  on(stage, 'pointermove', (e) => {
    const was = fingers.get(e.pointerId);
    if (!was) return;
    if (fingers.size === 1) {
      fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      moved += Math.abs(e.clientX - was.x) + Math.abs(e.clientY - was.y);
      if (s > 1) { x += e.clientX - was.x; y += e.clientY - was.y; apply(); }
    } else if (fingers.size === 2) {
      const before = pair();
      fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const after = pair();
      moved = 99;
      x += after.x - before.x;
      y += after.y - before.y;
      zoomAt(after.x, after.y, s * after.d / before.d);
    }
  });
  const lift = (e) => {
    if (!fingers.delete(e.pointerId) || fingers.size || e.type !== 'pointerup' || moved > 10) return;
    const now = performance.now();
    if (now - lastTap < 320) { zoomAt(e.clientX, e.clientY, s > 1 ? 1 : 3); lastTap = 0; } else lastTap = now;
  };
  on(stage, 'pointerup', lift);
  on(stage, 'pointercancel', lift);
  on(stage, 'wheel', (e) => { e.preventDefault(); zoomAt(e.clientX, e.clientY, s * (e.deltaY < 0 ? 1.25 : 0.8)); }, { passive: false });
  return new Promise((resolve) => {
    const done = (said) => {
      stop.abort();
      img.removeAttribute('src');
      img.style.transform = '';
      resolve(said);
    };
    // Finish on the tap itself: the dialog's own "close" event can arrive late (see ask()).
    on($('viewer-close'), 'click', () => { box.close(); done(); });
    if ($('viewer-map')) on($('viewer-map'), 'click', () => { box.close(); done('map'); });
    on(box, 'close', () => done());
    box.showModal();
  });
}

/** A ride left "recording" means the app was closed mid-ride. Its points are all on disk. */
async function recoverUnfinished() {
  for (const ride of state.rides.filter((r) => r.status === 'recording')) {
    const segs = state.tracks.get(ride.id) ?? [];
    const m = measure(segs);
    if (!m.count) {
      await db.deleteRide(ride.id);
      state.rides = state.rides.filter((r) => r !== ride);
      state.tracks.delete(ride.id);
      continue;
    }
    Object.assign(ride, { dist: m.dist, count: m.count, startedAt: m.startedAt, endedAt: m.endedAt });
    const res = await ask({
      title: `Unfinished ${nounOf(ride)} found`,
      body: `The app closed during a ${nounOf(ride)} on ${fmtDate(m.startedAt)} (${fmtDist(m.dist)}). Nothing was lost.`,
      buttons: [{ label: `CONTINUE THIS ${nounOf(ride).toUpperCase()}`, value: 'resume', cls: 'go' }, { label: 'Save it as it is', value: 'save' }],
    });
    if (res.button === 'resume' && !state.current) {
      endPause(ride, Date.now(), ride.pausedAt ?? m.endedAt); // the time the app was closed does not count
      state.current = ride;
      rideMap.clearLive();
      for (const s of segs) s.forEach((p, i) => rideMap.addLive(p.lat, p.lon, i === 0));
      startGps();
      tracker.start({ seg: m.lastSeg, dist: m.dist, count: m.count });
      startActivity(ride);
      setWake(true);
    } else {
      // Saved the same way FINISH & SAVE does it: a name is asked for, and the summary is shown,
      // so there is no doubt it was kept. (It used to be saved silently as "... (recovered)".)
      const noun = nounOf(ride);
      const n = doneRides().filter((r) => nounOf(r) === noun).length + 1;
      const named = await ask({
        title: `Save this ${noun}`,
        body: `${fmtDist(m.dist)} recorded, all of it kept. Give it a name, such as the trail or loop you covered.`,
        input: { value: ride.name || suggestedName(ride, noun) || `${capital(noun)} ${n}`, placeholder: `e.g. ${capital(noun)} 1 - North Loop` },
        buttons: [{ label: `SAVE ${noun.toUpperCase()}`, value: 'save', cls: 'go' }],
      });
      ride.name = named.text || ride.name || `${capital(noun)} ${n}`;
      ride.status = 'done';
      estimateGaps(ride);
      try { findAltShifts(); } catch { /* heights stay as recorded */ }
    }
    await db.put('rides', ride);
    if (ride.status === 'done') {
      refreshRideMap();
      await showReport(ride, true, true);
    }
  }
}

// ---- steps, distance, time and calories by day, week and month (1.85e) ----------------
//
// The owner, 2026-12-10: "a breakdown for the daily, weekly and monthly amount of steps, distance, time spent and
// calories", split "into riding activities and physical activities". Physical is anything done under your own power (on
// foot, and the bike-or-horse kind); riding is anything with a motor. Only this person's own outings count (steps and
// calories are personal, and the calories use this phone's weight setting), from every trail system.

const SUM_SPANS = { day: 14, week: 12, month: 12 }; // how far back each view looks
let sumSpan = SUM_SPANS[localStorage.getItem('tt-sum-span')] ? localStorage.getItem('tt-sum-span') : 'day';

/** The start (local midnight) of the day, week (Monday) or month that holds time `t`. */
function spanStart(t, span) {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  if (span === 'week') d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  if (span === 'month') d.setDate(1);
  return d.getTime();
}
/** The start of the period before the one starting at `start`. */
const spanBefore = (start, span) => spanStart(start - 43200000, span); // half a day back lands inside the one before
function spanLabel(start, span, current) {
  const d = new Date(start), short = { month: 'short', day: 'numeric' };
  if (span === 'day') return current ? 'Today' : d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  if (span === 'month') return current ? 'This month' : d.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  const end = new Date(start);
  end.setDate(end.getDate() + 6);
  return current ? 'This week' : `${d.toLocaleDateString(undefined, short)} to ${end.toLocaleDateString(undefined, short)}`;
}

function renderSums() {
  const me = settings.userName;
  const mine = doneRides().filter((r) => r.startedAt && (!me || !r.by || r.by === me));
  $('sum-details').hidden = !mine.length;
  if (!mine.length) return;
  for (const b of $('sum-tabs').querySelectorAll('button')) b.classList.toggle('ghost', b.dataset.span !== sumSpan);
  const blank = () => ({ n: 0, dist: 0, time: 0, kcal: 0, steps: 0, rough: false });
  const by = new Map(); // period start -> { phys, ride }
  for (const r of mine) {
    const key = spanStart(r.startedAt, sumSpan);
    const e = by.get(key) ?? by.set(key, { phys: blank(), ride: blank() }).get(key);
    const kind = methodOf(r).kind, t = kind === 'foot' || kind === 'bike' ? e.phys : e.ride;
    t.n++;
    t.dist += distOf(r);
    t.time += timeOf(r);
    t.kcal += kcalOf(r);
    t.steps += stepsOf(r) ?? 0;
    if (kind === 'foot' && (r.steps == null || r.stepsEstimated || estOf(r))) t.rough = true;
  }
  const line = (name, t, steps) => (t.n
    ? `<div><span>${name}</span><span>${[steps && t.steps ? `${t.rough ? '~' : ''}${t.steps.toLocaleString()} steps` : '', fmtDist(t.dist), fmtDur(t.time), fmtKcal(t.kcal)].filter(Boolean).join(' · ')}</span></div>`
    : `<div class="none"><span>${name}</span><span>nothing</span></div>`);
  const rows = [];
  let start = spanStart(Date.now(), sumSpan);
  for (let i = 0; i < SUM_SPANS[sumSpan]; i++, start = spanBefore(start, sumSpan)) {
    const e = by.get(start);
    if (!e && i) continue; // the current one always shows; an empty earlier one is left out
    rows.push(`<li><b>${esc(spanLabel(start, sumSpan, i === 0))}</b>${line('Physical', e?.phys ?? blank(), true)}${line('Riding', e?.ride ?? blank(), false)}</li>`);
  }
  $('sum-list').innerHTML = rows.join('');
  const span = { day: 'days', week: 'weeks', month: 'months' }[sumSpan];
  $('sum-note').textContent = `${me ? `${me}'s own outings` : 'Your outings'}, the last ${SUM_SPANS[sumSpan]} ${span}; a quiet ${span.slice(0, -1)} is left out. Physical is on foot, bike or horse. Riding is anything with a motor. Time is from start to finish, less pauses. Calories are rough, and a figure with ~ is partly estimated.`;
}
$('sum-tabs')?.addEventListener('click', (e) => {
  const span = e.target.closest('button')?.dataset.span;
  if (!SUM_SPANS[span]) return;
  sumSpan = span;
  localStorage.setItem('tt-sum-span', span);
  renderSums();
});

// ---- saved rides screen -----------------------------------------------------

function renderRides() {
  const rides = doneRides().filter(inActiveSystem).reverse(); // the trail system being looked at (see activeSystem)
  $('rides-details').querySelector('summary').textContent = knownSystems().length > 1 ? `Your walks and rides: ${systemName()}` : 'Your walks and rides';
  $('ride-list').replaceChildren(...rides.map((r) => {
    const li = document.createElement('li');
    li.dataset.id = r.id;
    if (!r.include) li.className = 'off';
    li.innerHTML = `
      <label class="switch"><input type="checkbox" data-act="include" ${r.include ? 'checked' : ''} aria-label="Use this ride in the trail network"><span></span></label>
      <div data-act="report"><div class="name">${esc(r.name)}</div>
        <div class="meta"><b>${esc(byName(r))}</b> · ${esc(methodOf(r).short + seatText(r))} · ${fmtDate(r.startedAt)} · ${estOf(r) ? '~' : ''}${fmtDist(distOf(r))} · ${fmtDur(timeOf(r))} · ${
  [stepsText(r), fmtKcal(kcalOf(r)), elevOf(r) ? `↕ ${Math.round(elevOf(r).diff)} m` : ''].filter(Boolean).join(' · ')}</div></div>
      <div class="acts five"><button data-act="report">Report</button><button data-act="rename">Rename</button><button data-act="vehicle">Method</button><button data-act="show">Show on map</button><button data-act="delete" class="del">Delete</button></div>`;
    return li;
  }));
  $('ride-empty').hidden = rides.length > 0;

  // Every saved ride counts here, whether or not it is switched into the trail network.
  // On foot (walks, jogs, runs) and by machine are totalled apart and never added together (the owner, 2026-11-25:
  // "ensure that mechanical rides are measured separately from walks/jogs/runs"). Until 1.76 one "All travel" row mixed them.
  const totals = [];
  for (const [kind, name, noun] of [['foot', 'All on foot', 'outing'], ['bike', 'All by bike or horse', 'ride'], ['motor', 'All by machine', 'ride']]) {
    const group = totalsByMethod(rides).filter((t) => (t.kind === 'foot' || t.kind === 'bike' ? t.kind : 'motor') === kind);
    totals.push(...group);
    if (group.length > 1) {
      totals.push(group.reduce((a, t) => ({
        ...a, rides: a.rides + t.rides, dist: a.dist + t.dist, time: a.time + t.time, moving: a.moving + t.moving, kcal: a.kcal + t.kcal, steps: a.steps + t.steps,
      }), { name, noun, rides: 0, dist: 0, time: 0, moving: 0, kcal: 0, steps: 0, all: true }));
    }
  }
  $('totals').hidden = !rides.length;
  $('totals-list').innerHTML = totals.map((t) => `
    <li class="${t.all ? 'all' : ''}"><span class="dot" style="background:${t.all ? '#fff' : 'var(--live)'}"></span>
      <span>${esc(t.name)} <span class="sub">${t.rides} ${t.noun ?? 'ride'}${t.rides === 1 ? '' : 's'} · moving ${fmtDur(t.moving)} · ${fmtKcal(t.kcal)}${t.steps ? ` · ${t.steps.toLocaleString()} steps` : ''}</span></span>
      <span class="pct two">${fmtDist(t.dist)}<i>${fmtDur(t.time)}</i></span></li>`).join('');

  // On foot only: this week, this month, and the bests so far (other hiking apps call these your stats).
  const onFoot = rides.filter((r) => methodOf(r).kind === 'foot');
  const since = (days) => onFoot.filter((r) => Date.now() - (r.startedAt ?? 0) < days * 86400000).reduce((d, r) => d + distOf(r), 0);
  const longest = onFoot.reduce((b, r) => (!b || distOf(r) > distOf(b) ? r : b), null);
  const climbs = onFoot.map((r) => { const p = profileOf(state.tracks.get(r.id) ?? []); return { r, up: p.length > 4 ? climbOf(p.map((q) => q.alt)).up : 0 }; });
  const steepest = climbs.reduce((b, c) => (c.up > (b?.up ?? 0) ? c : b), null);
  $('totals-records').textContent = onFoot.length ? [
    `On foot: ${fmtDist(since(7))} in the last 7 days, ${fmtDist(since(30))} in the last 30.`,
    longest ? `Longest: ${fmtDist(distOf(longest))} (${longest.name}).` : '',
    steepest?.up >= 5 ? `Most climbing: ${Math.round(steepest.up)} m (${steepest.r.name}).` : '',
  ].filter(Boolean).join(' ') : '';

  renderSums();

  $('pin-list').replaceChildren(...state.pins.map((p) => {
    const ride = state.rides.find((r) => r.id === p.ride);
    const li = document.createElement('li');
    li.dataset.id = p.id;
    li.innerHTML = `
      ${p.photo ? `<img class="thumb" src="${esc(p.thumb ?? '')}" alt="" data-act="view">` : '<div class="pinmark"></div>'}
      <div><div class="name">${esc(p.head ?? p.name)}</div>${p.head && p.desc ? `<div class="desc">${esc(p.desc)}</div>` : ''}
        <div class="meta"><b>${esc(byName(p))}</b> · ${fmtDate(p.t)} · ±${Math.round(p.acc)} m${ride ? ` · ${esc(rideName(ride))}` : ''}</div></div>
      <div class="acts">${p.photo ? '<button data-act="view">View</button>' : ''}<button data-act="guide">Guide me</button><button data-act="rename">Rename</button><button data-act="delete" class="del">Delete</button></div>`;
    return li;
  }));
  $('pin-empty').hidden = state.pins.length > 0;
  renderPhotoButtons();
}

$('ride-list').addEventListener('click', async (e) => {
  const act = e.target.closest('[data-act]')?.dataset.act;
  const ride = state.rides.find((r) => r.id === Number(e.target.closest('li')?.dataset.id));
  if (!act || !ride) return;
  if (act === 'report') {
    await showReport(ride);
    return;
  }
  if (act === 'include') {
    ride.include = e.target.checked;
  } else if (act === 'rename') {
    const res = await ask({ title: `Rename ${nounOf(ride)}`, input: { value: ride.name }, buttons: [{ label: 'SAVE', value: 'save', cls: 'go' }, { label: 'Cancel', value: 'cancel' }] });
    if (res.button !== 'save' || !res.text) return;
    ride.name = res.text;
  } else if (act === 'vehicle') {
    const vehicle = await chooseVehicle(`What was "${ride.name}" on?`, methodOf(ride).key);
    if (!vehicle) return;
    const seat = vehicle.seats ? await chooseSeat(vehicle, ride.seat ?? settings.seat) : null;
    if (vehicle.seats && !seat) return;
    setMethod(ride, vehicle, seat);
  } else if (act === 'show') {
    state.focusRide = ride.id;
    showView('net');
    $('view-net').querySelector('.panel').scrollTop = 0; // the map is at the top of this same screen
    return;
  } else if (act === 'delete') {
    const res = await ask({
      title: `Delete "${ride.name}"?`,
      body: `${fmtDist(ride.dist)} recorded ${fmtDate(ride.startedAt)}. This cannot be undone.`,
      buttons: [{ label: 'Keep it', value: 'cancel', cls: 'go' }, { label: `DELETE ${nounOf(ride).toUpperCase()}`, value: 'yes', cls: 'stop' }],
    });
    if (res.button !== 'yes') return;
    state.rides = state.rides.filter((r) => r !== ride);
    state.tracks.delete(ride.id);
  }
  state.network = null;
  if (act === 'delete') await db.deleteRide(ride.id); else await db.put('rides', ride);
  renderRides();
  refreshRideMap();
  syncSoon();
});

$('pin-list').addEventListener('click', async (e) => {
  const act = e.target.closest('[data-act]')?.dataset.act;
  const pin = state.pins.find((p) => p.id === Number(e.target.closest('li')?.dataset.id));
  if (!act || !pin) return;
  if (act === 'view') {
    await viewPhoto(pin);
    return;
  }
  if (act === 'guide') {
    guideTo(pin);
    return;
  }
  if (act === 'rename') {
    // Heading first, then the description. An older pin has only a name: "Heading - words" is split, anything else becomes the description.
    const old = /^(.{1,30}?) - (.+)$/.exec(pin.name);
    const head = pin.head ?? old?.[1] ?? ([...PIN_LABELS, ...PHOTO_LABELS].includes(pin.name) ? pin.name : null);
    const said = await describePin({
      rename: true, photo: !!pin.photo, image: pin.photo ? pin.thumb : null,
      head, desc: pin.desc ?? old?.[2] ?? (head ? '' : pin.name),
    });
    if (!said || said === 'discard') return;
    Object.assign(pin, { head: said.head, desc: said.desc, name: pinName(said.head, said.desc) });
    await db.put('pins', pin);
  } else if (act === 'delete') {
    const res = await ask({
      title: `Delete ${pin.photo ? 'photo' : 'pin'} "${pin.name}"?`,
      body: pin.photo ? 'The picture is deleted with it. This cannot be undone.' : '',
      image: pin.photo ? pin.thumb : null,
      buttons: [{ label: 'Keep it', value: 'cancel', cls: 'go' }, { label: pin.photo ? 'DELETE PHOTO' : 'DELETE PIN', value: 'yes', cls: 'stop' }],
    });
    if (res.button !== 'yes') return;
    await db.del('pins', pin.id);
    if (pin.photo) await db.del('photos', pin.id);
    state.pins = state.pins.filter((p) => p !== pin);
  }
  renderRides();
  rideMap.setPins(shownPins());
  syncSoon();
});

// ---- merge & export screen --------------------------------------------------

function computeNetwork() {
  const tracks = state.rides
    .filter((r) => r.include && inActiveSystem(r) && state.tracks.get(r.id)?.length) // one trail system at a time
    .map((r) => ({
      id: r.id, name: rideName(r), by: byName(r), dist: r.dist, startedAt: r.startedAt, segments: state.tracks.get(r.id),
      vehicle: methodOf(r), vehicleWidth: r.vehicleWidth ?? methodOf(r).width,
    }));
  const net = buildNetwork(tracks, settings);
  // The trail editor's splits and removed stretches (js/trailedit.js). Whatever goes wrong, the network is as merged.
  net.hidden = [];
  try {
    const ed = applyEdits(net.segments, state.edits);
    net.segments = ed.segments;
    net.hidden = ed.hidden;
    net.stats.mergedLength -= ed.hidden.reduce((d, s) => d + s.length, 0);
  } catch (err) {
    console.error(err);
  }
  nameSegments(net.segments, state.refIndex);                 // names from the existing map -> s.ref
  nameSegments(net.segments, state.branchIndex, 12, 'named'); // names given in this app -> s.named
  const conditions = indexConditions(tracks);
  for (const s of net.segments) {
    s.branch = s.named ?? s.ref ?? null;
    s.conditions = conditionsAlong(s.points, conditions); // what the trail is like, newest report winning
    s.contributors = [...new Set(s.sources.map((i) => tracks[i].by))];
    // The trail is at least as wide as the widest thing that travelled it. A
    // ride that only touched the segment (crossing at a junction) does not count.
    let through = s.sources.filter((_, k) => s.shares[k] >= 0.5);
    if (!through.length) through = s.sources;
    const widest = through.map((i) => tracks[i]).reduce((a, b) => (b.vehicleWidth > a.vehicleWidth ? b : a));
    s.vehicles = [...new Set(through.map((i) => tracks[i].vehicle.name))];
    s.width = { ...estimateWidth(s.spread, widest.vehicleWidth), via: widest.vehicle.name };
    const what = s.branch ?? (s.rides.length === 1 ? s.rides[0] : 'New trail');
    s.name = `${what} · ${s.id}`;
  }
  net.tracks = tracks;
  net.branches = branchesOf(net.segments);
  state.network = net;
  state.lastKml = null;
  $('btn-share').hidden = true;
}

// ---- the trail system and its branches -------------------------------------------
//
// The whole network is one trail system with a name. Inside it, each named
// stretch is a branch; several segments can share a branch name. Branch names
// come from the existing map where a segment follows one of its trails, or
// from the user. A name the user gives is stored with the line it was given to,
// so it finds its segment again however the network is re-merged later.

/** A name for the whole system: the existing map's own name, without a trailing "System" or "Map". */
function suggestSystemName() {
  const fromMap = state.ref?.name?.replace(/\s+(trails?\s+)?(system|map|network)$/i, (m, trail) => (trail ? ' Trail' : '')).trim();
  if (fromMap) return /trail/i.test(fromMap) ? fromMap : `${fromMap} Trail`;
  return settings.userName ? `${settings.userName}'s Trail` : 'My Trail';
}
/** The name of the system on screen: the home one, or another one picked on the My trails screen. */
const systemName = () => activeSystem() ?? homeName();

async function askSystemName() {
  const away = activeSystem(); // renaming another system renames it on every outing filed under it
  const suggestion = suggestSystemName();
  const res = await ask({
    title: 'Name of the trail system',
    body: 'The whole network of trails. Each named stretch inside it is a branch.',
    input: { value: systemName(), placeholder: 'e.g. MacGregor Estates Trail' },
    chips: !away && suggestion !== systemName() ? [suggestion] : [],
    buttons: [{ label: 'SAVE', value: 'save', cls: 'go' }, { label: 'Cancel', value: 'cancel' }],
  });
  if (res.button !== 'save' || !res.text) return false;
  const name = res.text.slice(0, 60);
  if (away) {
    if (name !== away && knownSystems().some((s) => s.name === name)) { toast(`Another trail system is already called ${name}. Pick a different name.`, 5000); return false; }
    for (const r of state.rides.filter((x) => x.system === away)) { r.system = name; await db.put('rides', r); }
    const kept = state.edits.systems.find((s) => s.name === away); // its id, and so its shared map, stay with it
    if (kept) { kept.name = name; await saveEdits(); }
    if (settings.nextSystem === away) settings.nextSystem = name;
    settings.viewSystem = name;
    syncSoon();
  } else {
    settings.systemName = name;
    prefsChanged();
  }
  saveSettings();
  state.lastKml = null;
  if (state.view === 'net') { renderRides(); renderNetwork(false); }
  return true;
}
/** "Change" beside the trail system: with more than one system, pick which one to look at; otherwise rename. */
$('btn-sys').addEventListener('click', async () => {
  const systems = knownSystems();
  if (systems.length < 2) { await askSystemName(); return; }
  const now = systemName();
  const res = await ask({
    title: 'Which trail system?',
    body: 'The map, the list of walks and the export below show one system at a time.',
    buttons: [
      ...systems.map((s) => ({ label: `${s.name}${s.home ? '' : ` (${PLACES[s.place] ?? 'trail system'})`}`, value: `sys:${s.name}`, cls: s.name === now ? 'go' : 'ghost' })),
      { label: `Rename "${now}"`, value: 'rename', cls: 'info' },
      { label: 'Cancel', value: 'cancel' },
    ],
  });
  if (res.button === 'rename') { await askSystemName(); return; }
  if (!res.button.startsWith('sys:')) return;
  const pick = systems.find((s) => `sys:${s.name}` === res.button);
  settings.viewSystem = pick.home ? null : pick.name;
  saveSettings();
  state.network = null;
  state.focusRide = state.focusSeg = null;
  renderRides();
  renderNetwork(true);
});

const branchIndexOf = (branches) => prepareReference({ lines: branches.map((b) => ({ name: b.name, parts: [b.pts], boundary: false })) });

/** Segments grouped by branch name, longest first; segments with no name come last under `name: null`. */
function branchesOf(segments) {
  const by = new Map();
  for (const s of segments) {
    const e = by.get(s.branch) ?? by.set(s.branch, { name: s.branch, length: 0, segments: [], narrow: Infinity, wide: 0 }).get(s.branch);
    e.length += s.length;
    e.segments.push(s);
    e.narrow = Math.min(e.narrow, s.width.width);
    e.wide = Math.max(e.wide, s.width.width);
  }
  for (const b of by.values()) {
    // A branch's conditions are its segments' conditions, weighted by how long each segment is.
    const tally = new Map();
    for (const s of b.segments) {
      for (const p of s.conditions.parts) tally.set(p.cond, (tally.get(p.cond) ?? 0) + p.share * s.length);
    }
    b.conditions = {
      parts: [...tally].map(([cond, metres]) => ({ cond, share: metres / b.length })).sort((x, y) => y.share - x.share),
    };
  }
  return [...by.values()].sort((a, b) => (a.name === null) - (b.name === null) || b.length - a.length);
}

async function nameBranch(seg, title = 'Name this branch') {
  const known = [...new Set([
    ...state.network.segments.map((s) => s.branch),
    ...(state.ref?.lines.filter((l) => !l.boundary).map((l) => l.name) ?? []),
  ].filter(Boolean))].sort();
  const res = await ask({
    title,
    body: `${seg.id},${fmtDist(seg.length)} of ${systemName()}. Stretches given the same name are grouped as one branch.`,
    input: { value: seg.branch ?? '', placeholder: 'e.g. Creek Loop' },
    chips: known,
    buttons: [
      { label: 'SAVE', value: 'save', cls: 'go' },
      ...(seg.named ? [{ label: 'Remove this name', value: 'clear', cls: 'stop' }] : []),
      { label: 'Cancel', value: 'cancel' },
    ],
  });
  if (res.button === 'cancel' || (res.button === 'save' && !res.text)) return;
  const pts = seg.points.map((p) => [p.lat, p.lon]);
  // A new name replaces any earlier one given to (mostly) this same stretch.
  state.branches = state.branches.filter((b) => overlapShare(b.pts, pts) < 0.6);
  if (res.button === 'save') state.branches.unshift({ name: res.text.slice(0, 40), pts });
  await db.put('kv', state.branches, 'branches');
  state.branchIndex = branchIndexOf(state.branches);
  state.network = null;
  renderNetwork(false);
  syncSoon();
}

$('seg-list').addEventListener('click', (e) => {
  const seg = state.network?.segments.find((s) => s.id === e.target.closest('li')?.dataset.seg);
  if (!seg) return;
  if (e.target.closest('[data-act=name]')) { nameBranch(seg); return; }
  // Tapping a row shows that stretch on the map (tap again to go back to everything).
  state.focusSeg = state.focusSeg === seg.id ? null : seg.id;
  state.focusRide = null;
  renderNetwork(true);
});

function renderNetwork(fit) {
  if (!state.network) computeNetwork();
  const net = state.network;
  const css = (TRAIL_COLORS[settings.color] ?? TRAIL_COLORS.orange).css;
  $('key-merged').style.background = css;
  $('show-ref-wrap').hidden = !state.ref;

  netMap.setLayer('walked', walkedLines(0.45));
  netMap.setLayer('land', landLines(0.6));
  netMap.setLayer('ref', refLines(0.5));
  netMap.setLayer('visit', visitLines(0.85));
  renderVisitBar();
  netMap.setLabels(mapLabels());
  netMap.setLayer('raw', settings.showRaw
    ? net.tracks.flatMap((t) => t.segments.map((pts) => ({ pts, color: RAW_COLOR, width: 1.5 }))) : []);
  netMap.setLayer('merged', settings.showMerged
    ? net.segments.map((s) => ({ pts: s.points, color: css, width: 4, outline: true })) : []);
  const focusSeg = net.segments.find((s) => s.id === state.focusSeg);
  const focus = focusSeg ? [focusSeg.points] : state.tracks.get(state.focusRide);
  netMap.setLayer('focus', focus ? focus.map((pts) => ({ pts, color: '#ffffff', width: focusSeg ? 6 : 2.5, outline: !!focusSeg })) : []);
  netMap.setPins(shownPins());

  $('sys-val').textContent = systemName();
  $('sys-note').textContent = knownSystems().length > 1 ? 'Showing this system only. Tap Change to look at another one.'
    : settings.systemName ? 'Used as the name of the Google Earth file and map.'
      : (state.ref ? 'Suggested from your existing map. Tap Change if it is not right.' : 'Suggested name. Tap Change to set your own.');

  const st = net.stats, used = doneRides().filter((r) => r.include && inActiveSystem(r)).length;
  $('net-stats').innerHTML = `
    <div><b>${(st.rawLength / 1000).toFixed(2)}</b><i>km travelled</i></div>
    <div class="hl"><b style="color:${css}">${(st.mergedLength / 1000).toFixed(2)}</b><i>km of trail</i></div>
    <div><b>${used}</b><i>${used === 1 ? 'walk or ride used' : 'walks &amp; rides used'}</i></div>`;
  $('btn-export').disabled = !net.segments.length;

  const cov = coverage(state.refIndex, net.tracks);
  // Each map trail's height comes from every recorded outing beside it; the walking time is a rule of thumb
  // (4.5 km/h, plus a minute for every 10 m climbed).
  const heights = elevationAlong(state.refIndex, net.tracks.map((t) => ({ segments: heightSegs(t) })), climbOf);
  const trailFacts = (c) => {
    const h = heights.get(c.name), mins = Math.max(1, Math.round(c.length / 75 + (h?.up ?? 0) / 10));
    // the owner's notes are about the home trails only, and stay with a trail he has since renamed
    const note = isHomeMap(state.ref) ? TRAIL_NOTES[state.ref.lines.find((l) => l.name === c.name)?.was ?? c.name] : null;
    return `${fmtDist(c.length)}${h ? ` · ${Math.round(h.low)} to ${Math.round(h.high)} m high · climbs ${Math.round(h.up)} m, drops ${Math.round(h.down)} m` : ''} · about ${mins} min on foot${note ? ` · ${note}` : ''}`;
  };
  $('coverage').hidden = !cov.length;
  $('coverage-list').innerHTML = cov.map((c) => `
    <li><span class="dot" style="background:${esc(c.color ?? '#9fb0c0')}"></span>
      <span>${esc(c.name)} <span class="sub">${trailFacts(c)}</span></span>
      <span class="pct ${c.pct >= 90 ? 'done' : ''}">${c.pct}%</span></li>`).join('');

  const named = net.branches.filter((b) => b.name !== null);
  $('branch-details').hidden = !net.segments.length;
  $('branch-details').querySelector('summary').textContent = `Branches of ${systemName()} (${named.length})`;
  $('branch-list').innerHTML = net.branches.map((b) => `
    <li><span class="dot" style="background:${b.name === null ? '#555' : css}"></span>
      <span>${b.name === null ? 'Not named yet' : esc(b.name)} <span class="sub">${b.segments.length} segment${b.segments.length === 1 ? '' : 's'} · ${
  b.wide - b.narrow < 0.05 ? `${b.wide.toFixed(1)} m wide` : `${b.narrow.toFixed(1)} to ${b.wide.toFixed(1)} m wide`}${
  conditionText(b.conditions) ? ` · ${esc(conditionText(b.conditions))}` : ''}</span></span>
      <span class="pct">${fmtDist(b.length)}</span></li>`).join('');

  $('seg-details').hidden = !net.segments.length;
  $('seg-details').querySelector('summary').textContent = `Trail segments (${net.segments.length})`;
  $('seg-list').innerHTML = net.segments.map((s) => `
    <li class="tap ${s.id === state.focusSeg ? 'sel' : ''}" data-seg="${s.id}"><span class="dot" style="background:${s.id === state.focusSeg ? '#fff' : css}"></span>
      <span>${esc(s.name)} <span class="sub">${fmtDist(s.length)} · ${widthLabel(s.width)}${
  conditionText(s.conditions) ? ` · ${esc(conditionText(s.conditions))}` : ''} · ridden ×${s.passes} · ${esc(s.contributors.join(', '))}</span></span>
      <button class="mini" data-act="name">Name</button></li>`).join('');

  const who = contributorsOf(net.tracks, state.pins);
  $('who-details').hidden = !who.length;
  $('who-details').querySelector('summary').textContent = `Contributors (${who.length})`;
  $('who-list').innerHTML = who.map((c) => `
    <li><span class="dot" style="background:#fff"></span>
      <span>${esc(c.name)} <span class="sub">${c.rides} ride${c.rides === 1 ? '' : 's'} · ${c.pins} pin${c.pins === 1 ? '' : 's'}</span></span>
      <span class="pct">${fmtDist(c.dist)}</span></li>`).join('');

  if (fit) {
    if (focus) netMap.fit(['focus']);
    else if (!netMap.fit(['raw', 'merged'])) netMap.fit();
  }
  shareMapSoon(); // an owner sharing a map made from their recordings: new trails reach the people it is shared with
  shareSystemSoon(); // and the same for each trail system shared by itself
}

let mergeTimer;
function remergeSoon() {
  clearTimeout(mergeTimer);
  mergeTimer = setTimeout(() => {
    state.network = null;
    renderNetwork(false);
  }, 60);
}

/**
 * The Google Earth file: a .kml, or a .kmz (the same thing zipped together
 * with the pictures) when there are photo pins. Resolves { name, data, type }.
 */
async function makeExport() {
  const net = state.network;
  const system = systemName();
  const slug = system.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'trail-network';
  const pictures = [], waypoints = [];
  for (const p of state.pins) {
    const w = { ...p, rideName: state.rides.find((r) => r.id === p.ride)?.name };
    const rec = p.photo ? await db.get('photos', p.id) : null;
    if (rec) {
      w.image = `files/photo-${p.id}.jpg`;
      pictures.push({ name: w.image, data: new Uint8Array(rec.data) });
    }
    waypoints.push(w);
  }
  const text = buildKml({
    name: system,
    branches: net.branches,
    travel: totalsByMethod(state.rides.filter((r) => net.tracks.some((t) => t.id === r.id))),
    segments: net.segments,
    waypoints,
    rides: net.tracks,
    contributors: contributorsOf(net.tracks, state.pins),
    color: settings.color,
    settings,
    boundary: state.shown.boundary,
    sections: state.shown.sections,
  });
  return pictures.length
    ? { name: `${slug}_${stamp()}.kmz`, data: buildKmz(text, pictures), type: 'application/vnd.google-earth.kmz' }
    : { name: `${slug}_${stamp()}.kml`, data: text, type: 'application/vnd.google-earth.kml+xml' };
}

$('btn-export').addEventListener('click', async () => {
  if (!state.network) computeNetwork(); // a ride was saved or changed since the last merge
  if (!state.network.segments.length) { toast('Nothing to export yet – record a ride first.'); return; }
  // The first export settles what the trail system is called (the suggestion is filled in).
  if (!settings.systemName && !(await askSystemName())) return;
  const kml = await makeExport();
  if (await saveFile(kml.name, kml.data, kml.type) !== 'downloaded') return;
  state.lastKml = new File([kml.data], kml.name, { type: kml.type });
  $('btn-share').hidden = !navigator.canShare?.({ files: [state.lastKml] });
  toast(`Saved ${kml.name} to Downloads`, 4500);
});

$('btn-share').addEventListener('click', async () => {
  try { await navigator.share({ files: [state.lastKml], title: state.lastKml.name }); } catch { /* cancelled */ }
});

// ---- settings screen --------------------------------------------------------

function renderSettings() {
  $('thr').value = settings.threshold;
  $('thr-val').textContent = `${settings.threshold} m (~${Math.round(settings.threshold * 3.281)} ft)`;
  $('smo').value = settings.smoothing;
  $('smo-val').textContent = settings.smoothing === 0 ? 'off' : settings.smoothing;
  $('acc').value = settings.maxAcc;
  $('acc-val').textContent = `${settings.maxAcc} m`;
  $('mind').value = settings.minDist;
  $('mind-val').textContent = `${settings.minDist} m`;
  const added = new Set((settings.customVehicles ?? []).map((v) => v.key));
  $('veh-list').innerHTML = allMethods().map((v) => `
    <li data-key="${esc(v.key)}"><span class="dot" style="background:${v.key === settings.vehicle ? 'var(--go)' : '#555'}"></span>
      <span>${esc(v.name)} <span class="sub">${added.has(v.key) ? `${v.width.toFixed(2)} m wide · ` : ''}${esc(v.basis ?? '')}</span></span>
      ${added.has(v.key) ? '<button class="mini del" data-act="remove">Remove</button>' : `<span class="pct">${v.width.toFixed(2)} m</span>`}</li>`).join('');
  $('autopause').checked = settings.autoPause;
  $('offtrail').checked = settings.offTrail !== false;
  if ($('satellite')) $('satellite').checked = settings.satellite !== false;
  $('awake').checked = settings.keepAwake;
  $('autodark').value = String(settings.autoDark);
  $('show-raw').checked = settings.showRaw;
  $('show-merged').checked = settings.showMerged;
  $('show-ref').checked = settings.showRef;
  $('color').value = settings.color;

  const trails = state.ref?.lines.filter((l) => !l.boundary).length ?? 0;
  $('ref-info').innerHTML = state.ref
    ? `<b>${esc(state.ref.name)}</b> – ${trails} trail${trails === 1 ? '' : 's'}. Shown as dashed lines behind your rides, and used to name what you survey.`
    : 'None loaded. Load your current trail map (KML or KMZ from Google Earth) to see it behind your rides and track which trails you have covered.';
  $('btn-ref-clear').hidden = !state.ref;

  const points = [...state.tracks.values()].reduce((n, segs) => n + segs.reduce((m, s) => m + s.length, 0), 0);
  const photoCount = state.pins.filter((p) => p.photo).length;
  const many = (n, one, more) => `${n.toLocaleString()} ${n === 1 ? one : more}`;
  $('storage-info').textContent = `${many(doneRides().length, 'walk or ride', 'walks and rides')}, ${many(state.pins.length - photoCount, 'pin', 'pins')} and ${many(photoCount, 'photo', 'photos')} are stored on this phone (${many(points, 'GPS point', 'GPS points')}). A backup file holds all of it, pictures included.`;
  $('name-val').textContent = settings.userName || 'Not set yet';
  $('avatar-img').src = settings.avatar ?? blankAvatar();
  $('btn-avatar').textContent = settings.avatar ? 'Change your picture' : 'Choose your picture';
  $('btn-avatar-clear').hidden = !settings.avatar;
  $('weight').value = settings.weightKg;
  $('weight-val').textContent = `${settings.weightKg} kg (${Math.round(settings.weightKg * 2.2046)} lb)`;
  renderSharing();
  renderCloud();
  const checked = update.checkedAt ? ` (checked ${new Date(update.checkedAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })})` : '';
  renderStrict();
  $('version').textContent = `Version ${VERSION}${DEMO ? ' · demo mode' : ''} · ${{
    unknown: 'not checked yet',
    checking: 'checking for a newer version…',
    current: `up to date${checked}`,
    offline: 'could not check for updates (no signal)',
    waiting: `version ${update.latest} will install when you are not in the middle of something`,
    updating: `installing version ${update.latest}…`,
    stuck: `version ${update.latest} is available but did not install; tap Check for updates`,
  }[update.status]}`;
}

// ---- who is using this phone ---------------------------------------------------

/**
 * Save the user's name and put it on everything recorded on this phone that
 * has no name yet (or carries the name being replaced).
 */
async function setUserName(name) {
  const old = settings.userName;
  settings.userName = name;
  saveSettings();
  for (const [store, list] of [['rides', state.rides], ['pins', state.pins]]) {
    for (const item of list) {
      if (item.by && item.by !== old) continue;
      item.by = name;
      await db.put(store, item);
    }
  }
  state.network = null;
  renderSettings();
  if (state.view === 'net') renderRides();
  if (state.view === 'net') renderNetwork(false);
}

async function askName(first) {
  let again = false;
  for (;;) {
    const res = await ask({
      title: first ? 'Welcome! What is your name?' : 'Your name',
      body: again ? 'Please type a name first. A nickname is fine.'
        : 'It is saved with the walks, rides and pins you record, so everyone can see who mapped what.',
      input: { value: settings.userName ?? '', placeholder: 'Your first name' },
      buttons: first
        ? [{ label: 'CONTINUE', value: 'save', cls: 'go' }]
        : [{ label: 'SAVE', value: 'save', cls: 'go' }, { label: 'Cancel', value: 'cancel' }],
    });
    if (res.button === 'save' && res.text?.trim()) { await setUserName(res.text.trim().slice(0, 40)); return; }
    if (!first) return; // the first time, CONTINUE with an empty box used to leave every walk as "Unknown"
    again = true;
  }
}
$('btn-name').addEventListener('click', () => askName(false));

// ---- profile picture ---------------------------------------------------------------

/** What to show when no picture has been chosen: the user's initial on a plain disc. */
function blankAvatar() {
  const letter = esc((settings.userName || '?')[0].toUpperCase());
  return `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" fill="#1b2530"/>`
    + `<text x="48" y="64" font-family="sans-serif" font-size="52" font-weight="700" fill="#18ffff" text-anchor="middle">${letter}</text></svg>`)}`;
}

/** A picture cut to a centred square and scaled down, as a small JPEG data URL. */
async function squarePicture(file, size) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = () => reject(new Error('not a picture'));
      img.src = url;
    });
    const side = Math.min(img.naturalWidth, img.naturalHeight);
    const c = document.createElement('canvas');
    c.width = c.height = size;
    c.getContext('2d').drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, size, size);
    return c.toDataURL('image/jpeg', 0.8);
  } finally {
    URL.revokeObjectURL(url);
  }
}

$('btn-avatar').addEventListener('click', () => $('avatar-file').click());
$('avatar-file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    settings.avatar = await squarePicture(file, 96);
  } catch {
    toast('That picture could not be read.', 5000);
    return;
  }
  saveSettings();
  renderSettings();
  applySharing(); // friends see the new picture
});
$('btn-avatar-clear').addEventListener('click', () => {
  delete settings.avatar;
  saveSettings();
  renderSettings();
  applySharing();
});

// ---- live sharing: private unless the user chooses otherwise ---------------------------
//
// See share.js for how it works. In private mode nothing is connected and
// nothing is sent.

const MODES = {
  private: { label: 'Private', pill: 'LOCATION SHARING: OFF', note: 'Nothing leaves this phone. Nobody can see you, and you see nobody.' },
  // Since 1.75 this mode also covers the phones on the same family cloud sync, with no codes to swap (the key stays 'friends').
  friends: { label: 'Family and friends', pill: 'SHARING: FAMILY & FRIENDS', note: 'Phones on your family\'s cloud sync, and people you have given your friend code to, can see you while this app is open.' },
  everyone: { label: 'Everyone nearby', pill: 'SHARING WITH EVERYONE', note: 'Anyone using this app within roughly 5 km can see you while this app is open.' },
};
const share = new LiveShare({ onChange: () => renderPeople() });

function myCode() {
  if (!settings.friendCode) {
    settings.friendCode = newCode();
    saveSettings();
  }
  return settings.friendCode;
}

function applySharing() {
  return share.configure({
    mode: settings.sharing,
    me: { id: settings.deviceId, name: settings.userName || 'Someone', code: myCode(), avatar: settings.avatar ?? null },
    friends: settings.friends,
    // The family's live channel is made from a key the cloud hands every phone of the family at sync (1.83), so that
    // phones whose sync codes differ but open the same family still meet. Until the first sync, from the code itself.
    family: cloud.code ? (localStorage.getItem('tt-family-key') || cloud.code) : null,
  }).then(renderPeople, () => {});
}

/**
 * Asked once on a phone that has family cloud sync and is still private: one tap and the family's phones see each
 * other, with no friend codes to swap. Never turned on without the question: where you are is yours to share.
 */
async function offerFamilySharing() {
  if (DEMO || !cloud.code || settings.sharing !== 'private' || settings.familyAsked || $('dlg').open) return;
  const res = await ask({
    title: 'See your family on the map?',
    body: 'Phones on your family\'s cloud sync can see each other on the map while the app is open on each of them, or recording a walk. Each phone has to say yes. Your position is scrambled on this phone before it leaves. To stop, tap the sharing line at the top of the map.',
    buttons: [{ label: 'YES, SHARE WITH FAMILY', value: 'yes', cls: 'go' }, { label: 'Not now', value: 'cancel' }],
  });
  settings.familyAsked = true;
  if (res.button === 'yes') settings.sharing = 'friends';
  saveSettings();
  if (res.button !== 'yes') return;
  await applySharing();
  syncSoon();
  if (state.view === 'settings') renderSettings();
  toast('Sharing with family. They see you once they say yes too.', 5000);
}

function renderPeople() {
  const people = share.list();
  rideMap.setPeople(people);
  const pill = $('share-pill');
  pill.className = `sharepill ${settings.sharing}`;
  pill.textContent = settings.sharing === 'private' ? MODES.private.pill
    : `${MODES[settings.sharing].pill} · ${share.connected ? `${people.length} on map` : 'connecting…'}`;
  // A friend's name arrives with their position: remember it for the list.
  let learned = false;
  for (const p of people) {
    const friend = settings.friends.find((f) => f.code === p.code);
    if (friend && friend.name !== p.name) { friend.name = p.name; learned = true; }
  }
  if (learned) saveSettings();
  if (state.view === 'settings') renderSharing();
}

function renderSharing() {
  const people = share.list(), me = tracker?.good;
  const where = (p) => `${me ? `${fmtDist(haversine(me.lat, me.lon, p.lat, p.lon))} away · ` : ''}${Math.max(0, Math.round((Date.now() - p.at) / 1000))} s ago`;
  $('mode-val').textContent = MODES[settings.sharing].label;
  $('mode-note').textContent = MODES[settings.sharing].note;
  $('code-val').textContent = formatCode(myCode());
  $('friend-list').innerHTML = settings.friends.map((f) => {
    const p = people.find((x) => x.code === f.code);
    const status = p ? `on the map now · ${where(p)}` : settings.sharing === 'private' ? 'hidden while you are in private mode' : 'not sharing right now';
    return `<li data-code="${f.code}"><span class="dot" style="background:${p ? '#ff2bd6' : '#555'}"></span>
      <span>${esc(f.name || `Friend ${formatCode(f.code).slice(0, 4)}…`)} <span class="sub">${status}</span></span>
      <button class="mini del" data-act="remove">Remove</button></li>`;
  }).join('');
  $('people-details').hidden = !people.length;
  $('people-details').querySelector('summary').textContent = `On the map now (${people.length})`;
  $('people-list').innerHTML = people.map((p) => `
    <li><span class="dot" style="background:${p.friend ? '#ff2bd6' : '#fff'}"></span>
      <span>${esc(p.name)} <span class="sub">${p.family ? 'family' : p.friend ? 'friend' : 'nearby'}${p.method ? ` · ${esc(p.method)}` : ''}${p.rec ? ' · recording' : ''}</span></span>
      <span class="pct">${where(p)}</span></li>`).join('');
}

async function chooseSharing() {
  const res = await ask({
    title: 'Who can see where you are?',
    body: 'Your position is only sent while this app is open. It is scrambled on this phone before it leaves, and travels through a public relay service on the internet.',
    buttons: [
      ...Object.entries(MODES).map(([key, m]) => ({ label: m.label, value: key, cls: key === settings.sharing ? 'go' : 'ghost' })),
      { label: 'Cancel', value: 'cancel' },
    ],
  });
  if (res.button === 'cancel' || res.button === settings.sharing) return;
  if (res.button === 'everyone') {
    const sure = await ask({
      title: 'Share with everyone nearby?',
      body: 'Anyone using this app within roughly 5 km, including people you do not know, will see your name, picture and position on their map while your app is open.',
      buttons: [{ label: 'Keep it to friends', value: 'friends', cls: 'go' }, { label: 'Yes, everyone nearby', value: 'everyone', cls: 'warn' }, { label: 'Cancel', value: 'cancel' }],
    });
    if (sure.button === 'cancel') return;
    res.button = sure.button;
  }
  settings.sharing = res.button;
  saveSettings();
  await applySharing();
  syncSoon(); // the family's list of phones says who is sharing
  if (state.view === 'settings') renderSettings();
  toast(`Sharing: ${MODES[settings.sharing].label}`);
}
$('share-pill').addEventListener('click', chooseSharing);
$('btn-mode').addEventListener('click', chooseSharing);

async function addFriend(typed = '') {
  const res = await ask({
    title: 'Add a friend\'s code',
    body: 'Type the 12-character code your friend sent you. You will see them on your map whenever they are sharing. For them to see you, send them your code as well.',
    input: { value: typed, placeholder: 'XXXX-XXXX-XXXX' },
    buttons: [{ label: 'ADD FRIEND', value: 'save', cls: 'go' }, { label: 'Cancel', value: 'cancel' }],
  });
  if (res.button !== 'save') return;
  const code = cleanCode(res.text);
  if (!code) { toast('That does not look like a friend code: it is 12 letters and numbers.', 5000); return; }
  if (code === myCode()) { toast('That is your own code.'); return; }
  if (settings.friends.some((f) => f.code === code)) { toast('That friend is already on your list.'); return; }
  settings.friends.push({ code });
  saveSettings();
  await applySharing();
  if (state.view === 'settings') renderSettings();
  toast(settings.sharing === 'private' ? 'Friend added. Turn sharing on to see each other.' : 'Friend added.', 4500);
}
$('btn-friend-add').addEventListener('click', () => addFriend());

$('friend-list').addEventListener('click', async (e) => {
  if (!e.target.closest('[data-act=remove]')) return;
  const friend = settings.friends.find((f) => f.code === e.target.closest('li')?.dataset.code);
  if (!friend) return;
  const res = await ask({
    title: `Remove ${friend.name || 'this friend'}?`,
    body: 'You will stop seeing them. They can still see you if they have your code: to stop that, make yourself a new code.',
    buttons: [{ label: 'Keep', value: 'cancel', cls: 'go' }, { label: 'Remove', value: 'yes', cls: 'stop' }],
  });
  if (res.button !== 'yes') return;
  settings.friends = settings.friends.filter((f) => f !== friend);
  saveSettings();
  await applySharing();
  renderSettings();
});

$('btn-code-share').addEventListener('click', async () => {
  const code = formatCode(myCode());
  const message = {
    title: 'Seeley Trail Tracker friend code',
    text: `Add me on Seeley Trail Tracker so we can see each other on the trail map. My friend code is ${code} (Settings > Friends and sharing > Add a friend's code).`,
    url: `${SHARE_URL}#friend=${code}`,
  };
  if (navigator.share) {
    try { await navigator.share(message); } catch { /* cancelled */ }
    return;
  }
  try {
    await navigator.clipboard.writeText(`${message.text} ${message.url}`);
    toast('Copied. Paste it into a message to your friend.', 4500);
  } catch {
    toast(`Your code is ${code}`, 8000);
  }
});

$('btn-code-new').addEventListener('click', async () => {
  const res = await ask({
    title: 'Make a new friend code?',
    body: 'Everyone who has your current code stops seeing you. You will need to send the new code to the friends you still want.',
    buttons: [{ label: 'Keep my code', value: 'cancel', cls: 'go' }, { label: 'New code', value: 'yes', cls: 'stop' }],
  });
  if (res.button !== 'yes') return;
  settings.friendCode = newCode();
  saveSettings();
  await applySharing();
  renderSettings();
});

$('btn-add-method').addEventListener('click', addMethod);
$('veh-list').addEventListener('click', async (e) => {
  if (!e.target.closest('[data-act=remove]')) return;
  const method = (settings.customVehicles ?? []).find((v) => v.key === e.target.closest('li')?.dataset.key);
  if (!method) return;
  const res = await ask({
    title: `Remove "${method.name}"?`,
    body: 'It will no longer be offered when you start a ride. Rides already recorded with it keep it, and still count in the totals.',
    buttons: [{ label: 'Keep it', value: 'cancel', cls: 'go' }, { label: 'Remove', value: 'yes', cls: 'stop' }],
  });
  if (res.button !== 'yes') return;
  settings.customVehicles = settings.customVehicles.filter((v) => v !== method);
  if (settings.vehicle === method.key) settings.vehicle = 'grizzly';
  saveSettings();
  prefsChanged();
  renderSettings();
});

// ---- scavenger hunt ------------------------------------------------------------------
//
// See hunt.js for what a hunt is. This phone keeps one hunt at a time, with
// what has been found so far, so it is still there after the app is closed:
//   game = { hunt, status: 'draft' | 'active' | 'done', joined, found: { [itemId]: { t, pin } }, startedAt, finishedAt }
// "joined" means the hunt came from someone else and is played as it was sent.

const MAX_HUNT_ITEMS = 40;
let game = readJson('tt-hunt');
if (!game.hunt) game = null;

const huntHistory = () => (Array.isArray(readJson('tt-hunt-history')) ? readJson('tt-hunt-history') : []);
const huntTime = () => (game?.startedAt ? (game.finishedAt ?? Date.now()) - game.startedAt : 0);
const huntScore = () => `${foundCount(game.hunt, game)} of ${game.hunt.items.length}`;
const huntLink = () => `${SHARE_URL}#hunt=${encodeHunt(game.hunt)}`;

function setGame(next) {
  game = next;
  if (game) localStorage.setItem('tt-hunt', JSON.stringify(game)); else localStorage.removeItem('tt-hunt');
  renderHunt();
}

/** The latest position of any quality, or null: for hints, which are not worth a "no GPS" message. */
function hereNow() {
  if (!tracker || Date.now() - state.fixAt > 15000) return null;
  return Date.now() - state.goodAt < 15000 ? tracker.good : tracker.lastFix;
}

async function newNatureHunt() {
  const res = await ask({
    title: 'How many things to find?',
    body: 'Each one is found by taking its photo. The list is picked at random, and you can change it before you start.',
    chips: ['5 things', '8 things', '12 things'],
    pick: true,
    buttons: [{ label: 'Cancel', value: 'cancel' }],
  });
  if (res.button !== 'chip') return;
  setGame({ hunt: { ...natureHunt(parseInt(res.text, 10)), by: settings.userName ?? '' }, status: 'draft', found: {} });
}

function newPlacesHunt() {
  if (state.pins.length < 2) {
    toast('Drop at least two pins first: each pin becomes a place to find.', 5000);
    return;
  }
  // With a great many pins, the newest ones.
  const hunt = placesHunt(state.pins.slice(-MAX_HUNT_ITEMS), `${systemName()} hunt`);
  setGame({ hunt: { ...hunt, by: settings.userName ?? '' }, status: 'draft', found: {} });
}

/** Open a hunt someone sent. `text` is their link or code; without it, ask for one. */
async function joinHunt(text = null) {
  if (text == null) {
    const res = await ask({
      title: 'Join a hunt',
      body: 'Paste the link or the code a friend sent you.',
      input: { placeholder: 'Paste it here' },
      buttons: [{ label: 'JOIN', value: 'save', cls: 'go' }, { label: 'Cancel', value: 'cancel' }],
    });
    if (res.button !== 'save' || !res.text) return;
    text = res.text;
  }
  const hunt = decodeHunt(text);
  if (!hunt) {
    toast('That is not a hunt link or code. Ask your friend to send it again.', 5000);
    return;
  }
  if (game?.status === 'active') {
    const sure = await ask({
      title: 'Swap to the new hunt?',
      body: `You are in the middle of "${game.hunt.name}" (${huntScore()} found). Opening "${hunt.name}" ends it.`,
      buttons: [{ label: 'Keep my hunt', value: 'cancel', cls: 'go' }, { label: 'Swap', value: 'yes', cls: 'warn' }],
    });
    if (sure.button !== 'yes') return;
    if (game?.status === 'active') finishHunt();
  }
  setGame({ hunt, status: 'draft', joined: true, found: {} });
  showView('hunt');
}

/** Changes to a hunt that has not started yet. */
async function editHunt(act, item) {
  const hunt = game.hunt;
  const save = [{ label: 'SAVE', value: 'save', cls: 'go' }, { label: 'Cancel', value: 'cancel' }];
  if (act === 'remove') {
    hunt.items = hunt.items.filter((it) => it !== item);
  } else if (act === 'clue') {
    const res = await ask({
      title: `Clue for "${item.name}"`,
      body: 'One line to help people find it. Leave it empty for no clue.',
      input: { value: item.clue ?? '', placeholder: 'e.g. Where the creek crosses the trail' },
      buttons: save,
    });
    if (res.button !== 'save') return;
    item.clue = res.text.slice(0, 120);
  } else if (act === 'add') {
    if (hunt.items.length >= MAX_HUNT_ITEMS) {
      toast(`A hunt holds up to ${MAX_HUNT_ITEMS} things.`);
      return;
    }
    const have = new Set(hunt.items.map((it) => it.name.toLowerCase()));
    const res = await ask({
      title: 'Add something to photograph',
      input: { placeholder: 'e.g. A red leaf' },
      chips: NATURE_ITEMS.filter((n) => !have.has(n.toLowerCase())).slice(0, 8),
      focus: false,
      buttons: [{ label: 'ADD IT', value: 'save', cls: 'go' }, { label: 'Cancel', value: 'cancel' }],
    });
    if (res.button !== 'save' || !res.text) return;
    hunt.items.push(photoItem(res.text.slice(0, 60)));
  } else if (act === 'rename') {
    const res = await ask({ title: 'Name of this hunt', input: { value: hunt.name }, buttons: save });
    if (res.button !== 'save' || !res.text) return;
    hunt.name = res.text.slice(0, 60);
  } else if (act === 'hints') {
    hunt.hints = !hunt.hints;
  }
  setGame(game);
}

function startHunt() {
  if (game?.status !== 'draft') return;
  if (!game.hunt.items.length) {
    toast('Add something to find first.');
    return;
  }
  Object.assign(game, { status: 'active', found: {}, startedAt: Date.now(), finishedAt: null });
  setGame(game);
  if (tracker.geo && !state.gpsWanted) startGps(); // places are found by GPS, and photos are pinned by it
  toast('The hunt is on!');
  const here = hereNow();
  if (here && Date.now() - state.goodAt < 15000) checkHuntPlaces(here);
}

/** Close the hunt that is being played and put it in the list of finished ones. */
function finishHunt() {
  game.status = 'done';
  game.finishedAt = Date.now();
  const entry = { name: game.hunt.name, found: foundCount(game.hunt, game), total: game.hunt.items.length, ms: huntTime(), at: game.finishedAt };
  localStorage.setItem('tt-hunt-history', JSON.stringify([entry, ...huntHistory()].slice(0, 20)));
  setGame(game);
}

function markFound(item, how = {}) {
  if (game?.status !== 'active' || game.found[item.id]) return;
  game.found[item.id] = { t: Date.now(), ...how };
  try { navigator.vibrate?.(200); } catch { /* not allowed, or no buzzer */ }
  if (!isComplete(game.hunt, game)) {
    setGame(game);
    toast(`Found: ${item.name} (${huntScore()})`);
    return;
  }
  finishHunt();
  const line = `All ${game.hunt.items.length} found in ${fmtClock(huntTime())}.`;
  // No question on top of another question, and nothing bright while the phone is in a pocket.
  if ($('dlg').open || !$('pocket').hidden) {
    toast(`Hunt complete! ${line}`, 8000);
    return;
  }
  ask({
    title: 'Hunt complete!',
    body: line,
    buttons: [{ label: 'SHARE MY RESULT', value: 'share', cls: 'go' }, { label: 'OK', value: 'cancel' }],
  }).then((res) => { if (res.button === 'share') shareResult(); });
}

/** Called with every good GPS position: has it brought us to one of the places? */
function checkHuntPlaces(fix) {
  if (game?.status !== 'active') return;
  for (const item of placesReached(game.hunt, game, fix)) markFound(item);
}

async function endHunt() {
  const res = await ask({
    title: 'End this hunt?',
    body: `${huntScore()} found so far. It goes in your list of finished hunts as it stands.`,
    buttons: [{ label: 'Keep hunting', value: 'cancel', cls: 'go' }, { label: 'End hunt', value: 'yes', cls: 'stop' }],
  });
  if (res.button === 'yes' && game?.status === 'active') finishHunt();
}

/** Hand a message to the phone's share sheet, or copy it where there is none. */
async function shareMessage(message, copied) {
  if (navigator.share) {
    try { await navigator.share(message); } catch { /* cancelled */ }
    return;
  }
  try {
    await navigator.clipboard.writeText(`${message.text} ${message.url}`);
    toast(copied, 4500);
  } catch {
    toast(message.url, 8000);
  }
}

const HOW_TO_JOIN = 'Open this link to play. (If it opens outside the app, copy the link and use Play > Join a hunt in the app.)';
const sendHunt = () => shareMessage({
  title: game.hunt.name,
  text: `Join my scavenger hunt "${game.hunt.name}" on Seeley Trail Tracker: ${game.hunt.items.length} things to find. ${HOW_TO_JOIN}`,
  url: huntLink(),
}, 'Copied. Paste it into a message to your friends.');
const shareResult = () => shareMessage({
  title: game.hunt.name,
  text: `I found ${huntScore()} in the scavenger hunt "${game.hunt.name}" on Seeley Trail Tracker, in ${fmtClock(huntTime())}. Can you beat that? ${HOW_TO_JOIN}`,
  url: huntLink(),
}, 'Copied. Paste it into a message.');

function huntRow(item, i) {
  const found = game.found[item.id], playing = game.status === 'active', editing = game.status === 'draft' && !game.joined;
  const pin = found?.pin ? state.pins.find((p) => p.id === found.pin) : null;
  const how = item.kind === 'place' ? `Get yourself there (within ${REACH} m)` : 'Take its photo';
  const when = found ? ` · found at ${new Date(found.t).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}` : '';
  const acts = editing ? '<button data-act="clue">Clue</button><button data-act="remove" class="del">Remove</button>'
    : playing && !found && item.kind === 'photo' ? '<button data-act="photo" class="go">TAKE PHOTO</button><button data-act="tick">Just tick it</button>' : '';
  return `
    <li class="hunt-item ${found ? 'found' : ''}" data-id="${esc(item.id)}">
      ${pin?.thumb ? `<img class="thumb" src="${esc(pin.thumb)}" alt="" data-act="view">` : `<div class="mark">${found ? '✓' : i + 1}</div>`}
      <div><div class="name">${esc(item.name)}</div>
        <div class="meta">${how}${when}</div>
        ${item.clue ? `<div class="meta">Clue: <b>${esc(item.clue)}</b></div>` : ''}
        ${playing && !found && item.kind === 'place' && game.hunt.hints ? `<div class="hintline" data-hint="${esc(item.id)}"></div>` : ''}</div>
      ${acts ? `<div class="acts">${acts}</div>` : ''}
    </li>`;
}

function renderHunt() {
  const pill = $('hunt-pill');
  pill.hidden = game?.status !== 'active';
  if (!pill.hidden) pill.textContent = `HUNT ${foundCount(game.hunt, game)}/${game.hunt.items.length}`;
  if (state.view !== 'hunt') return;

  const past = huntHistory();
  $('hunt-past').hidden = !past.length;
  $('hunt-history').innerHTML = past.map((h) => `
    <li><span class="dot" style="background:${h.found === h.total ? 'var(--go)' : '#555'}"></span>
      <span>${esc(h.name)} <span class="sub">${fmtDate(h.at)} · ${fmtClock(h.ms)}</span></span>
      <span class="pct">${h.found} of ${h.total}</span></li>`).join('');

  const body = $('hunt-body');
  if (!game) {
    body.innerHTML = `
      <p class="hint">A list of things to find out on the trail. Photograph each one, or get yourself to each place. Send the same hunt to friends and family and see who finishes first.</p>
      <div class="hunt-btns">
        <button class="big go" data-act="nature">NATURE PHOTO HUNT</button>
        <p class="hint">Things to spot and photograph: a mushroom, animal tracks, a bird nest. Each photo is pinned to the map where you took it.</p>
        <button class="big info" data-act="places">PLACES HUNT FROM MY PINS</button>
        <p class="hint">Every pin you have dropped becomes a place to find. The app ticks each one off when you get within ${REACH} m of it.</p>
        <button class="big ghost" data-act="join">JOIN A HUNT A FRIEND SENT</button>
      </div>
      <p class="hint">Want the walk recorded too? Press <b>START</b> on the Record screen first. The hunt carries on either way.</p>`;
    return;
  }
  const { hunt, status } = game;
  const count = `${hunt.items.length} thing${hunt.items.length === 1 ? '' : 's'} to find`;
  const from = hunt.by && (game.joined || hunt.by !== settings.userName) ? ` · from ${esc(hunt.by)}` : '';
  const places = hunt.items.some((it) => it.kind === 'place');
  const list = `<ul class="list">${hunt.items.map(huntRow).join('')}</ul>`;
  if (status === 'draft') {
    body.innerHTML = `
      <div class="hunt-head"><b>${esc(hunt.name)}</b><small>${count}${from} · not started yet</small></div>
      <div class="hunt-btns">
        <button class="big go" data-act="start">START HUNT</button>
        <button class="big info" data-act="send">SEND THIS HUNT TO FRIENDS</button>
      </div>
      ${places ? `<p class="hint">${hunt.hints ? 'Distance hints are on: players see how far away each place is, and in which direction.' : 'Distance hints are off: players get the names and clues only.'}${game.joined ? '' : ' Sending this hunt sends the positions of these places to whoever you send it to.'}</p>` : ''}
      ${list}
      ${game.joined ? '' : `<div class="btnrow">
        <button class="mid" data-act="add">Add something to photograph</button>
        <button class="mid ghost" data-act="rename">Rename</button>
        ${places ? `<button class="mid ghost" data-act="hints">Turn hints ${hunt.hints ? 'off' : 'on'}</button>` : ''}
      </div>`}
      <div class="btnrow"><button class="mid ghost" data-act="cancel">Throw this hunt away</button></div>`;
  } else if (status === 'active') {
    body.innerHTML = `
      <div class="hunt-head"><b>${esc(hunt.name)}</b><div class="score">${huntScore()} found</div>
        <small><span id="hunt-clock">${fmtClock(huntTime())}</span>${from}</small></div>
      ${list}
      <div class="btnrow">
        <button class="mid" data-act="send">Send this hunt to friends</button>
        <button class="mid stop" data-act="end">End hunt</button>
      </div>`;
    updateHuntLive();
  } else {
    body.innerHTML = `
      <div class="hunt-head"><b>${esc(hunt.name)}</b><div class="score">${huntScore()} found</div>
        <small>in ${fmtClock(huntTime())} · finished ${fmtDate(game.finishedAt)}${from}</small></div>
      <div class="hunt-btns"><button class="big go" data-act="result">SHARE MY RESULT</button></div>
      ${list}
      <div class="btnrow">
        <button class="mid" data-act="again">Play it again</button>
        <button class="mid ghost" data-act="new">Start a different hunt</button>
      </div>`;
  }
}

/** The parts of the hunt screen that change by themselves: the clock, and how far away each place is. */
function updateHuntLive() {
  if (state.view !== 'hunt' || game?.status !== 'active') return;
  const clock = $('hunt-clock');
  if (clock) clock.textContent = fmtClock(huntTime());
  const here = hereNow();
  for (const el of $('hunt-body').querySelectorAll('[data-hint]')) {
    const item = game.hunt.items.find((it) => it.id === el.dataset.hint);
    el.textContent = !item ? '' : here ? hintFor(item, here) : 'Waiting for a GPS position…';
  }
}

$('hunt-body').addEventListener('click', async (e) => {
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (!act) return;
  if (act === 'nature') { await newNatureHunt(); return; }
  if (act === 'places') { newPlacesHunt(); return; }
  if (act === 'join') { await joinHunt(); return; }
  if (!game) return;
  const item = game.hunt.items.find((it) => it.id === e.target.closest('li')?.dataset.id);
  if (act === 'photo' && item) {
    takePhoto(item.id); // straight from the tap, or the phone refuses to open the camera
  } else if (act === 'tick' && item) {
    markFound(item);
  } else if (act === 'view' && item) {
    const pin = state.pins.find((p) => p.id === game.found[item.id]?.pin);
    if (pin) await viewPhoto(pin);
  } else if (act === 'start') {
    startHunt();
  } else if (act === 'send') {
    await sendHunt();
  } else if (act === 'result') {
    await shareResult();
  } else if (act === 'end') {
    await endHunt();
  } else if (act === 'again') {
    setGame({ hunt: game.hunt, status: 'draft', joined: game.joined, found: {} });
  } else if (act === 'new') {
    setGame(null);
  } else if (act === 'cancel') {
    if (!game.joined && game.hunt.items.some((it) => it.clue)) {
      const res = await ask({
        title: 'Throw this hunt away?',
        body: 'The clues you wrote go with it.',
        buttons: [{ label: 'Keep it', value: 'cancel', cls: 'go' }, { label: 'Throw it away', value: 'yes', cls: 'stop' }],
      });
      if (res.button !== 'yes') return;
    }
    setGame(null);
  } else if (game.status === 'draft' && !game.joined && ['remove', 'clue', 'add', 'rename', 'hints'].includes(act)) {
    await editHunt(act, item);
  }
});
$('hunt-pill').addEventListener('click', () => showView('hunt'));

// ---- challenges ----------------------------------------------------------------------------
//
// "I did a 3 km walk today. Can you beat me?" A challenge is a shared scoreboard
// in the cloud (rules and cloud calls: challenge.js). This phone posts how far
// its owner went each day, worked out from the saved outings; nothing else leaves it.
// Each entry here: { ch: the challenge, team, scores: the board as last fetched, at, sent, announced }.

let chal = readJson('tt-challenges');
if (!Array.isArray(chal.list)) chal = { list: [], seen: [] };
chal.seen ??= [];
const saveChal = () => localStorage.setItem('tt-challenges', JSON.stringify(chal));
const today = () => dayOf(Date.now());
const myName = () => settings.userName || 'Someone';
/** Recorded by this phone's owner: with cloud sync the family's outings are on this phone too, and are not theirs to score. */
const isMine = (r) => !settings.userName || !r.by || r.by === settings.userName;
const outings = () => doneRides().filter(isMine).map((r) => ({ t: r.startedAt ?? r.id, dist: r.dist ?? 0, ms: movingOf(r) || timeOf(r), method: methodOf(r), noun: nounOf(r) }));
const lengthText = (ch) => (ch.days === 1 ? `${dayLabel(ch.start)} only` : ch.days ? `${dayLabel(ch.start)} to ${dayLabel(lastDayOf(ch))}` : `from ${dayLabel(ch.start)}, no end date`);
const NEEDS_SIGNAL = 'That needs a signal. Try again when you have one.';

/** What this phone's owner did today that counts: { by, dist, noun }, or null if nothing yet. */
function myDare(ch) {
  const mine = outings().filter((o) => dayOf(o.t) === today() && countsFor(ch.kind, o.method));
  const dist = mine.reduce((sum, o) => sum + o.dist, 0);
  if (!(dist > 0)) return null;
  const nouns = [...new Set(mine.map((o) => o.noun))];
  return { by: myName(), dist, noun: nouns.length === 1 ? nouns[0] : ch.kind === 'wheels' ? 'ride' : 'outing' };
}
const dareText = (dare) => `${fmtDist(dare.dist)} ${dare.noun}`;

/** Post this phone's daily totals to one challenge and fetch the board. Throws with no signal. */
async function refreshChallenge(entry) {
  const { ch } = entry, t = today();
  if (isOver(ch, addDays(t, -7))) return; // long finished: the board no longer changes
  const totals = totalsByDay(ch, outings());
  if (inChallenge(ch, t)) totals[t] ??= { dist: 0, ms: 0 }; // on the board from the moment of joining
  const days = Object.entries(totals).filter(([day]) => day >= addDays(t, -6))
    .map(([day, v]) => ({ day, dist: Math.round(v.dist), ms: Math.round(v.ms) }));
  const key = JSON.stringify([myName(), entry.team, days]);
  if (days.length && key !== entry.sent) {
    await postScores(ch.id, settings.deviceId, myName(), entry.team, days);
    entry.sent = key;
  }
  const got = await fetchChallenge(ch.id);
  if (got) { entry.scores = got.scores; entry.at = Date.now(); }
  saveChal();
}

let chalBusy = false, chalAt = 0;
/** Bring every challenge up to date, then say who won yesterday (once). Quietly does nothing with no signal. */
async function refreshChallenges(force = false) {
  if (chalBusy || !chal.list.length || !navigator.onLine || (!force && Date.now() - chalAt < 60000)) return;
  chalBusy = true;
  chalAt = Date.now();
  try {
    for (const entry of chal.list) await refreshChallenge(entry).catch(() => {});
  } finally {
    chalBusy = false;
  }
  renderChallenges();
  const yesterday = addDays(today(), -1), news = [];
  for (const entry of chal.list) {
    if (!entry.at || entry.announced === yesterday || !inChallenge(entry.ch, yesterday)) continue;
    entry.announced = yesterday;
    const w = winnerOf(entry.ch, entry.scores ?? [], yesterday);
    if (w) news.push(`Yesterday's winner in "${entry.ch.name}": ${w.name}, ${fmtDist(w.dist)}${w.tie ? ' each' : ''}.`);
  }
  saveChal();
  if (news.length && !$('dlg').open) toast(news.join(' '), 9000);
}

function challengeCard(entry, t) {
  const { ch } = entry, scores = entry.scores ?? [], over = isOver(ch, t);
  const day = over ? null : t; // a finished challenge shows its final totals
  const board = standings(ch, scores, day);
  const row = (name, sub, dist, mine, i, you = '(you)') => `
    <li><span class="dot" style="background:${mine ? 'var(--go)' : '#555'}"></span>
      <span>${i + 1}. ${esc(name)}${mine ? ` <b>${you}</b>` : ''}${sub ? ` <span class="sub">${esc(sub)}</span>` : ''}</span>
      <span class="pct">${fmtDist(dist)}</span></li>`;
  // One plain sentence on where this phone's owner stands today.
  const rows = ch.teams?.length ? board.teams.map((x) => ({ me: x.team === entry.team, name: x.team, dist: x.dist })) : board.people.map((p) => ({ me: p.player === settings.deviceId, name: p.name, dist: p.dist }));
  const me = rows.find((x) => x.me), top = rows[0], next = rows.find((x) => !x.me);
  const us = ch.teams?.length ? 'Your team is' : 'You are';
  const standing = over || !me ? ''
    : !(me.dist > 0) ? `Nothing counted for you yet today. Press <b>START</b> on the Record screen, then <b>FINISH</b> when you are back: it is added here by itself.`
      : rows.length < 2 || !(next?.dist > 0) ? `You have ${fmtDist(me.dist)} today. Nobody else has gone out yet.`
        : top.me ? `${us} in the lead today, ${fmtDist(me.dist - next.dist)} ahead of ${esc(next.name)}.`
          : `${esc(top.name)} is ${fmtDist(top.dist - me.dist)} ahead of ${ch.teams?.length ? 'your team' : 'you'} today.`;
  const teams = ch.teams?.length
    ? `<ul class="coverage card">${board.teams.map((x, i) => row(x.team, `${x.players} ${x.players === 1 ? 'person' : 'people'}`, x.dist, x.team === entry.team, i, '(your team)')).join('')}</ul>` : '';
  const people = board.people.length
    ? `<ul class="coverage card">${board.people.map((p, i) => row(p.name, p.team, p.dist, p.player === settings.deviceId, i)).join('')}</ul>`
    : '<p class="hint">Nobody is on the board yet.</p>';
  const overall = !over && ch.days !== 1 ? standings(ch, scores).people.slice(0, 3).map((p) => `${esc(p.name)} ${fmtDist(p.dist)}`).join(' · ') : '';
  const won = dailyWinners(ch, scores, t, 1)[0];
  const final = over ? (ch.teams?.length ? board.teams[0] && { name: board.teams[0].team, dist: board.teams[0].dist } : board.people[0]) : null;
  return `
    <div class="chal" data-id="${ch.id}">
      <div class="hunt-head"><b>${esc(ch.name)}</b>
        <small>${CHALLENGE_KINDS[ch.kind].label} · ${lengthText(ch)}${ch.by && ch.by !== myName() ? ` · from ${esc(ch.by)}` : ''}${entry.team ? ` · you are on ${esc(entry.team)}` : ''}</small></div>
      ${over ? `<p class="hint"><b>Finished.</b> ${final?.dist > 0 ? `${esc(final.name)} won with ${fmtDist(final.dist)}.` : 'Nobody went anywhere.'} Final totals:</p>` : `<p class="chal-now">${standing}</p><p class="hint"><b>Today so far</b></p>`}
      ${teams}${people}
      ${overall ? `<p class="hint">Whole challenge so far: ${overall}</p>` : ''}
      ${won && !over ? `<p class="hint">${dayLabel(won.day)}: <b>${esc(won.name)}</b> won with ${fmtDist(won.dist)}${won.tie ? ' each' : ''}.</p>` : ''}
      <div class="btnrow">
        ${over ? '' : '<button class="mid" data-act="invite">Invite more people</button>'}
        <button class="mid ghost" data-act="days">Past winners</button>
        <button class="mid ghost" data-act="leave">${over ? 'Remove' : 'Leave challenge'}</button>
      </div>
    </div>`;
}

/** The challenge started or joined last that is still running (the list is newest first), or null. */
const latestChallenge = () => chal.list.find((entry) => !isOver(entry.ch, today())) ?? null;

function renderChallenges() {
  if (state.view !== 'hunt') return;
  const t = today();
  renderWalkDare();
  if ($('btn-send-chal')) {
    const latest = latestChallenge();
    $('btn-send-chal').textContent = latest ? 'SEND MY LATEST CHALLENGE' : 'START A CHALLENGE AND SEND IT';
    $('send-chal-note').textContent = latest
      ? `"${latest.ch.name}" (${lengthText(latest.ch)}). Send it to as many people as you like: each one who taps the link joins the same scoreboard.`
      : 'No challenge is running at the moment. This starts one and sends it.';
  }
  $('chal-body').innerHTML = `
    ${chal.list.map((entry) => challengeCard(entry, t)).join('')}
    ${chal.list.length ? '' : `<p class="hint">See who can go furthest: you, your friends or your family.</p>
      <ol class="steps">
        <li>Tap <b>START A CHALLENGE</b> and send it to people.</li>
        <li>Everyone records their walks and rides as usual. The app adds up how far each person goes.</li>
        <li>A winner is named every day.</li>
      </ol>
      <p class="hint">Only names and distances are shared. Nobody sees where you are.</p>`}
    <div class="hunt-btns">
      <button class="big go" data-act="new">${chal.list.length ? 'START ANOTHER CHALLENGE' : 'START A CHALLENGE'}</button>
      <button class="big ghost" data-act="join">I WAS SENT A CHALLENGE LINK</button>
    </div>
    <p class="hint">Sent a challenge? Just tap the link in the message. Use the second button only if the link did not open the app.</p>`;
}

/** This phone's owner's most recent walk, or their most recent ride if they have never walked. Null if neither (a few metres is not an outing). */
function latestWalk() {
  const mine = doneRides().filter((r) => isMine(r) && (r.dist ?? 0) >= 50).sort((a, b) => (b.startedAt ?? b.id) - (a.startedAt ?? a.id));
  return mine.find((r) => methodOf(r).kind === 'foot') ?? mine[0] ?? null;
}

/** "today" or "on Thu, Dec 24", for the day of an outing. */
const whenText = (day) => (day === today() ? 'today' : `on ${dayLabel(day)}`);

/** The two "challenge with my latest walk" buttons (Play, and Settings > Share this app) and the line under each. */
function renderWalkDare() {
  const ride = latestWalk();
  for (const b of document.querySelectorAll('[data-walk-dare]')) {
    b.textContent = `CHALLENGE WITH MY LATEST ${ride ? nounOf(ride).toUpperCase() : 'WALK'}`;
    b.disabled = !ride;
  }
  for (const p of document.querySelectorAll('[data-walk-note]')) {
    p.textContent = ride
      ? `"${ride.name}": ${fmtDist(ride.dist)}, ${whenText(dayOf(ride.startedAt ?? ride.id))}. Dares people to beat it.`
      : 'Record a walk first, then you can dare people to beat it.';
  }
}

/**
 * "I did a 3 km walk on Thursday. Can you beat me?", from the owner's most recent walk, at any time (1.85i). The
 * challenge runs 7 days from the day of the walk, so the walk itself is on the board; for a walk too old for that
 * it runs 7 days from today. Pressed again for the same walk, the same challenge goes to the next person.
 */
async function walkDare() {
  const ride = latestWalk();
  if (!ride) return;
  const old = chal.list.find((e) => e.ride === ride.id && !isOver(e.ch, today()));
  if (old) { await inviteTo(old); return; }
  const day = dayOf(ride.startedAt ?? ride.id), noun = nounOf(ride);
  const entry = await newChallenge({
    name: `Beat ${myName()}'s ${fmtDist(ride.dist)} ${noun}`, kind: methodOf(ride).kind === 'foot' ? 'foot' : 'wheels', days: 7,
    start: day >= addDays(today(), -5) ? day : today(),
    ride: ride.id, dare: { by: myName(), dist: ride.dist, noun, day },
  });
  if (entry) await inviteTo(entry);
}
for (const b of document.querySelectorAll('[data-walk-dare]')) b.addEventListener('click', walkDare);

/**
 * Make a challenge. With `quick` ({ name, kind, days }) nothing is asked. Returns its entry, or null.
 * `quick` may also say which day it starts, and which outing (`ride`, `dare`) it dares people to beat.
 */
async function newChallenge(quick = null) {
  let { name, kind, days } = quick ?? {};
  let teams = [], team = '';
  if (!quick) {
    // Two ready-made challenges cover most people; the questions below are only for "set it up myself".
    const easy = await ask({
      title: 'Start a challenge',
      body: 'Pick one. You can invite people as soon as it is made.',
      buttons: [
        { label: 'WHO GOES FURTHEST TODAY', value: 'today', cls: 'go' },
        { label: 'WHO GOES FURTHEST THIS WEEK', value: 'week', cls: 'info' },
        { label: 'Set it up myself (teams, length…)', value: 'custom' },
        { label: 'Cancel', value: 'cancel' },
      ],
    });
    if (easy.button === 'cancel') return null;
    if (easy.button === 'today') quick = { name: `${myName()}'s challenge for today`, kind: 'any', days: 1 };
    if (easy.button === 'week') quick = { name: `${myName()}'s 7-day challenge`, kind: 'any', days: 7 };
    if (quick) ({ name, kind, days } = quick);
  }
  if (!quick) {
    const named = await ask({
      title: 'New challenge',
      body: 'Give it a name your friends will recognise.',
      input: { value: `${myName()}'s challenge`, placeholder: 'e.g. November walking challenge' },
      buttons: [{ label: 'NEXT', value: 'save', cls: 'go' }, { label: 'Cancel', value: 'cancel' }],
    });
    if (named.button !== 'save') return null;
    name = named.text || `${myName()}'s challenge`;
    const what = await ask({
      title: 'What counts?',
      body: 'Each person\'s distance for the day is added up from the outings they save.',
      buttons: [...Object.entries(CHALLENGE_KINDS).map(([key, k], i) => ({ label: k.label, value: key, cls: i ? 'ghost' : 'go' })), { label: 'Cancel', value: 'cancel' }],
    });
    if (what.button === 'cancel') return null;
    kind = what.button;
    const long = await ask({
      title: 'How long does it run?',
      body: 'It starts today. A winner is named for every day.',
      buttons: [{ label: 'Today only', value: '1', cls: 'go' }, { label: '7 days', value: '7' }, { label: '30 days', value: '30' }, { label: 'No end date', value: '0' }, { label: 'Cancel', value: 'cancel' }],
    });
    if (long.button === 'cancel') return null;
    days = Number(long.button);
    const sides = await ask({
      title: 'Teams?',
      body: 'With teams, each team\'s distances are added together and the team that goes furthest wins the day.',
      buttons: [{ label: 'Everyone for themselves', value: 'solo', cls: 'go' }, { label: 'Set up teams', value: 'teams' }, { label: 'Cancel', value: 'cancel' }],
    });
    if (sides.button === 'cancel') return null;
    if (sides.button === 'teams') {
      const res = await ask({
        title: 'Team names',
        body: 'Type the team names with commas between them. Two to six teams.',
        input: { value: 'Red, Blue', placeholder: 'e.g. Red, Blue' },
        buttons: [{ label: 'NEXT', value: 'save', cls: 'go' }, { label: 'Cancel', value: 'cancel' }],
      });
      if (res.button !== 'save') return null;
      teams = [...new Set(res.text.split(',').map((s) => s.trim().slice(0, 24)).filter(Boolean))].slice(0, 6);
      if (teams.length < 2) { toast('A team challenge needs at least two team names.', 5000); return null; }
      const mine = await ask({ title: 'Which team are you on?', buttons: [...teams.map((x, i) => ({ label: x, value: x, cls: i ? 'ghost' : 'go' })), { label: 'Cancel', value: 'cancel' }] });
      if (mine.button === 'cancel') return null;
      team = mine.button;
    }
  }
  const entry = { ch: { id: newChallengeId(), name: name.slice(0, 60), kind, start: quick?.start ?? today(), days, teams, by: myName() }, team, scores: [], ...(quick?.dare ? { ride: quick.ride, dare: quick.dare } : {}) };
  try { await createChallenge(entry.ch); } catch (err) { toast(err.refused ? err.message : NEEDS_SIGNAL, 5000); return null; }
  chal.list.unshift(entry);
  saveChal();
  await refreshChallenge(entry).catch(() => {});
  renderChallenges();
  return entry;
}

/** Straight from a finished outing: "beat my 3 km walk", today only. */
async function quickDare(ride) {
  const kind = methodOf(ride).kind === 'foot' ? 'foot' : 'wheels';
  const entry = await newChallenge({ name: `Beat ${myName()}'s ${nounOf(ride)} today`, kind, days: 1 });
  if (entry) await inviteTo(entry);
}

/** Send a challenge out: to friends inside the app, or as a link by any other means. */
async function inviteTo(entry) {
  const { ch } = entry, dare = entry.dare ?? myDare(ch), friends = settings.friends;
  const when = whenText(dare?.day ?? today());
  const pitch = dare ? `I did a ${dareText(dare)} ${when} on Seeley Trail Tracker. Can you beat me?` : `Join my challenge "${ch.name}" on Seeley Trail Tracker. Can you beat me?`;
  const res = await ask({
    title: 'Send this challenge',
    body: `Your message will say:\n"${pitch}"\n\n${friends.length ? 'Friends on your list see it the next time they open the app. For anyone else, send it by text or email.' : 'Send it the way you send any message.'} When they tap the link they are in. If they do not have the app yet, the link gets it for them first.`,
    buttons: [
      ...(friends.length ? [{ label: `SEND TO MY ${friends.length === 1 ? 'FRIEND' : `${friends.length} FRIENDS`} IN THE APP`, value: 'app', cls: 'go' }] : []),
      { label: 'SEND BY TEXT OR EMAIL', value: 'link', cls: friends.length ? 'info' : 'go' },
      { label: 'Not now', value: 'cancel' },
    ],
  });
  if (res.button === 'app') {
    try {
      const title = dare ? `${dare.by} did a ${dareText(dare)} ${when}. Can you beat that?` : `${myName()} invites you to "${ch.name}".`;
      await sendInvites(friends.map((f) => f.code), ch.id, myName(), title);
      toast(`Sent to ${friends.length === 1 ? 'your friend' : `${friends.length} friends`}. They see it when they next open the app.`, 6000);
    } catch (err) { toast(err.refused ? err.message : NEEDS_SIGNAL, 5000); }
  } else if (res.button === 'link') {
    await shareMessage({ title: ch.name, text: `${pitch} Open this link to join in:`, url: challengeLink(SHARE_URL, ch.id, dare) }, 'Copied. Paste it into a message to your friends.');
  }
}

/**
 * Join a challenge from a link (…#challenge=ID), a pasted link, or an invitation left by a friend.
 * @returns true if the question was answered either way (so an invitation is not asked about again)
 */
async function joinChallenge(text = null, intro = '') {
  if (text == null) {
    const res = await ask({
      title: 'Join a challenge',
      body: 'Paste the link your friend sent you.',
      input: { value: '', placeholder: 'Paste the link here' },
      buttons: [{ label: 'JOIN', value: 'save', cls: 'go' }, { label: 'Cancel', value: 'cancel' }],
    });
    if (res.button !== 'save') return false;
    text = res.text;
  }
  const link = readChallengeLink(text);
  if (!link) { toast('That is not a challenge link. Ask your friend to send it again.', 5000); return false; }
  if (chal.list.some((e) => e.ch.id === link.id)) {
    showView('hunt');
    toast('You are already in that challenge.');
    return true;
  }
  let got;
  try { got = await fetchChallenge(link.id); } catch { toast(NEEDS_SIGNAL, 5000); return false; }
  if (!got) { toast('That challenge no longer exists.', 5000); return true; }
  const ch = got.challenge, people = new Set(got.scores.map((s) => s.player)).size;
  if (isOver(ch, today())) { toast(`"${ch.name}" has already finished.`, 5000); return true; }
  const dare = link.dare ? `${link.dare.by} did a ${dareText(link.dare)}. Can you beat that?\n\n` : intro ? `${intro}\n\n` : '';
  const res = await ask({
    title: ch.name,
    body: `${dare}Counts: ${CHALLENGE_KINDS[ch.kind].text}. Runs ${lengthText(ch)}. ${people ? `${people} ${people === 1 ? 'person is' : 'people are'} in so far.` : ''}\n\nJoining shares your name and how far you go each day with the others in it. It never shares where you are.${ch.teams.length ? '\n\nPick your team:' : ''}`,
    buttons: [
      ...(ch.teams.length ? ch.teams.map((x, i) => ({ label: x, value: `team:${x}`, cls: i ? 'ghost' : 'go' })) : [{ label: 'I\'M IN', value: 'team:', cls: 'go' }]),
      { label: 'Not now', value: 'cancel' },
    ],
  });
  if (!res.button.startsWith('team:')) return true;
  const entry = { ch: { id: ch.id, name: ch.name, kind: ch.kind, start: ch.start, days: ch.days, teams: ch.teams, by: ch.by }, team: res.button.slice(5), scores: got.scores };
  chal.list.unshift(entry);
  saveChal();
  showView('hunt');
  toast('You are in. Save a walk or ride today and it counts.', 5000);
  refreshChallenge(entry).then(renderChallenges, () => {});
  return true;
}

/** Challenges friends sent through the app: asked about once each. */
async function checkInbox() {
  if (!settings.friendCode || !navigator.onLine || state.current || $('dlg').open) return;
  let invites;
  try { invites = await fetchInvites(settings.friendCode); } catch { return; }
  for (const inv of invites) {
    if (chal.seen.includes(inv.challenge) || chal.list.some((e) => e.ch.id === inv.challenge) || $('dlg').open) continue;
    if (await joinChallenge(inv.challenge, inv.title || `${inv.from} sent you a challenge.`)) {
      chal.seen = [...chal.seen, inv.challenge].slice(-100);
      saveChal();
    }
  }
}

$('btn-send-chal')?.addEventListener('click', async () => {
  const entry = latestChallenge() ?? await newChallenge();
  if (entry) await inviteTo(entry);
});
$('btn-send-app')?.addEventListener('click', () => $('btn-share-link').click());
$('chal-body').addEventListener('click', async (e) => {
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (!act) return;
  if (act === 'new') {
    const entry = await newChallenge();
    if (entry) await inviteTo(entry);
    return;
  }
  if (act === 'join') { await joinChallenge(); return; }
  const entry = chal.list.find((x) => x.ch.id === e.target.closest('.chal')?.dataset.id);
  if (!entry) return;
  if (act === 'invite') await inviteTo(entry);
  else if (act === 'days') {
    const days = dailyWinners(entry.ch, entry.scores ?? [], today());
    await ask({
      title: `${entry.ch.name}: daily winners`,
      body: days.length ? days.map((d) => `${dayLabel(d.day)}: ${d.name}, ${fmtDist(d.dist)}${d.tie ? ' each' : ''}`).join('\n') : 'No day has finished yet. The first winner is named tomorrow.',
      buttons: [{ label: 'OK', value: 'cancel', cls: 'go' }],
    });
  } else if (act === 'leave') {
    const res = await ask({
      title: `Leave "${entry.ch.name}"?`,
      body: 'It comes off this phone and your later outings stop counting. What you already did stays on the board for the others.',
      buttons: [{ label: 'Stay in', value: 'cancel', cls: 'go' }, { label: 'Leave', value: 'yes', cls: 'stop' }],
    });
    if (res.button !== 'yes') return;
    chal.list = chal.list.filter((x) => x !== entry);
    saveChal();
    renderChallenges();
  }
});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && tracker) refreshChallenges().then(checkInbox, () => {});
});

// ---- sending rides to the owner's map ---------------------------------------------------
//
// See transfer.js. The computer that keeps the trail map listens with a
// one-time code, which reaches this phone in a link (…#map=CODE). Nothing is
// sent until the user says so here.

let sendingMap = false;

/** What the map needs: every saved ride with its points, the pins (without pictures) and the branch names. */
const mapPackage = () => ({
  app: 'trail-tracker', format: 1, kind: 'rides-for-map', version: VERSION, sentAt: new Date().toISOString(),
  contributor: settings.userName, system: systemName(),
  rides: doneRides().map((r) => ({ ...r, points: (state.tracks.get(r.id) ?? []).flat() })),
  pins: state.pins.map(({ thumb, ...pin }) => pin),
  branches: state.branches,
});

async function sendToMap(code = localStorage.getItem('tt-map-code')) {
  if (sendingMap) return;
  const rides = doneRides();
  if (!rides.length) {
    toast('There are no saved rides to send yet.');
    return;
  }
  if (!code) {
    const res = await ask({
      title: 'Send rides to my map',
      body: 'Paste the send link from the computer that keeps your trail map.',
      input: { placeholder: 'Paste the link here' },
      buttons: [{ label: 'NEXT', value: 'save', cls: 'go' }, { label: 'Cancel', value: 'cancel' }],
    });
    if (res.button !== 'save') return;
    code = cleanTransferCode(res.text);
    if (!code) {
      toast('That is not a send link. Ask for a new one.', 5000);
      return;
    }
  }
  localStorage.setItem('tt-map-code', code);
  const res = await ask({
    title: 'Send your rides to your map?',
    body: `${rides.length} ride${rides.length === 1 ? '' : 's'} (${fmtDist(rides.reduce((d, r) => d + (r.dist ?? 0), 0))}) and ${state.pins.length} pin${state.pins.length === 1 ? '' : 's'} go to the computer that keeps your trail map. They are scrambled on this phone and pass through a public relay service on the internet. Photos stay on this phone.`,
    buttons: [{ label: 'SEND', value: 'save', cls: 'go' }, { label: 'Cancel', value: 'cancel' }],
  });
  if (res.button !== 'save') return;
  sendingMap = true;
  toast('Sending… 0%', 600000);
  let failure = null;
  try {
    const got = await sendPackage(code, new TextEncoder().encode(JSON.stringify(mapPackage())), {
      onProgress: (p) => toast(`Sending… ${Math.round(p * 100)}%`, 600000),
    });
    toast(`Received by your map computer: ${got.rides ?? rides.length} ride(s), ${(got.points ?? 0).toLocaleString()} GPS points, ${got.pins ?? 0} pin(s).`, 10000);
  } catch (err) {
    failure = {
      offline: 'The relay could not be reached. Check that you have a signal, then try again.',
      nobody: 'Your map computer is not listening for this link any more. Ask for a new send link, then tap it.',
    }[err.message] ?? 'The send started but did not finish. Try again where the signal is better.';
  } finally {
    sendingMap = false;
  }
  if (!failure) return;
  toast('Not sent', 1500);
  const again = await ask({ title: 'Not sent', body: failure, buttons: [{ label: 'TRY AGAIN', value: 'save', cls: 'go' }, { label: 'Close', value: 'cancel' }] });
  if (again.button === 'save') await sendToMap(code);
}
$('btn-send-map').addEventListener('click', () => sendToMap());

// ---- cloud sync -----------------------------------------------------------------------
//
// See sync.js. Off until the user turns it on. With it on, this device's rides,
// pins, photos and branch names are kept in step with the family's database
// whenever there is a signal, so they can be seen and changed on any of the
// family's phones and computers.

const cloud = { code: localStorage.getItem('tt-sync-code'), busy: false, at: 0, error: null, again: false };
const sharedPrefs = {
  get: () => ({ systemName: settings.systemName ?? null, customVehicles: settings.customVehicles ?? [] }),
  set: (data) => {
    if (data.systemName) settings.systemName = String(data.systemName).slice(0, 60);
    if (Array.isArray(data.customVehicles)) settings.customVehicles = data.customVehicles;
    saveSettings();
  },
};
/** The shared settings changed on this device: pass them on at the next sync. */
const prefsChanged = () => { if (cloud.code) db.touch('kv', 'prefs').then(syncSoon, () => {}); };

function renderCloud() {
  const on = !!cloud.code;
  const when = cloud.at ? new Date(cloud.at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : '';
  $('sync-info').textContent = !on
    ? 'Off. Your walks and rides are kept on this device only. Turn it on to keep a safe copy in the cloud and to see them on your other phones and computers.'
    : cloud.busy ? 'On. Syncing now…'
      : cloud.error ? `On, but the last sync did not get through (${cloud.error}). It will try again by itself.`
        : when ? `On. Everything was in step at ${when}.` : 'On. Waiting for a signal to sync.';
  // Who is really connected: every phone and computer the cloud has heard from on this family's sync.
  const phones = on ? (cloud.phones ?? []) : [];
  $('sync-phones').hidden = !phones.length;
  if (phones.length) {
    const line = (text, cls) => Object.assign(document.createElement('div'), { textContent: text, className: cls ?? '' });
    const ago = (at) => {
      const min = Math.round((Date.now() - (cloud.skew ?? 0) - at) / 60000);
      return min < 3 ? 'synced just now' : min < 90 ? `synced ${min} minutes ago`
        : `last synced ${new Date(at + (cloud.skew ?? 0)).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`;
    };
    const old = (v) => v.localeCompare(VERSION, undefined, { numeric: true }) < 0;
    $('sync-phones').replaceChildren(
      line(`On your family's sync (${phones.length}):`),
      ...phones.map((p) => line(`• ${p.name}${p.device === settings.deviceId ? ' (this one)' : ''}: ${ago(p.at)}, ${p.mode === 'private' ? 'location sharing OFF' : 'location sharing on'}${old(p.ver) ? `, older app (${p.ver})` : ''}`)),
      line('A phone that is missing here is not on your family\'s sync: send it the link with "Add another phone or computer".'),
    );
  }
  $('btn-sync-join').hidden = on;
  for (const id of ['btn-sync-add', 'btn-sync-off', 'btn-sync-change', 'btn-map-link']) $(id).hidden = !on;
  // The bar at the top of My trails: where the cloud stands in a line, and the one button most people need.
  const bad = on && !cloud.busy && !!cloud.error;
  $('sync-bar').className = `syncbar ${!on ? 'off' : bad ? 'bad' : 'ok'}`;
  $('sync-bar-text').textContent = !on ? 'Cloud sync is off: your walks are on this device only.'
    : cloud.busy ? 'Syncing with the cloud…'
      : bad ? 'The last sync did not get through. It will try again by itself.'
        : when ? `In step with the cloud at ${when}.` : 'Waiting for a signal to sync.';
  $('btn-sync-top').textContent = !on ? 'TURN ON CLOUD SYNC' : cloud.busy ? 'SYNCING…' : 'SYNC NOW';
  $('btn-sync-top').disabled = on && cloud.busy;
  $('btn-sync-move').hidden = !on || !OLD_HOME;
  $('auto-upload-wrap').hidden = !on;
  $('auto-upload').checked = !!settings.autoUpload;
}
// "Upload every finished walk by itself": on, a finished outing goes to the cloud without the question being asked.
$('auto-upload').addEventListener('change', (e) => {
  settings.autoUpload = e.target.checked;
  saveSettings();
  toast(settings.autoUpload ? 'Each walk or ride will upload by itself when you finish it.' : 'You will be asked after each walk or ride.', 5000);
});

// The app used to live on GitHub. A phone still opening it from there keeps its
// rides in that address's storage, so the way across is: sync them to the
// cloud here, then open the new address with the same family code.
const OLD_HOME = location.hostname.endsWith('github.io');
$('btn-sync-move').addEventListener('click', async () => {
  await runSync(true);
  if (cloud.error) return; // not everything is in the cloud yet
  location.href = `${SHARE_URL}#sync=${cloud.code}&moved=1`;
});

/**
 * Opened at the old address: go to the new one, taking the rides along, without
 * the user having to do anything. Returns true if the new address is being opened.
 *  - nothing on this device (a new user with an old link): straight across;
 *  - cloud sync already on: sync, then across with the family code, so the new
 *    address shows the same rides. This happens every time the old icon is used;
 *  - rides here but sync off: ask once (and not again for a week), since moving
 *    them means putting a copy in the cloud.
 * With no signal, or a ride left unfinished, the old address simply carries on working.
 */
async function leaveOldHome() {
  if (!navigator.onLine || state.rides.some((r) => r.status !== 'done')) return false;
  if (!state.rides.length && !state.pins.length && !cloud.code) {
    location.replace(SHARE_URL + location.hash); // a friend, hunt or challenge link carries on working
    return true;
  }
  if (cloud.code) await runSync();
  else {
    if (Date.now() - Number(localStorage.getItem('tt-move-asked') ?? 0) < 7 * 86400000) return false;
    localStorage.setItem('tt-move-asked', String(Date.now()));
    const res = await ask({
      title: 'This app has a new home',
      body: 'Your walks, rides and pins can come with you. It needs a signal and takes a moment: they are copied to your own cloud storage, then the app opens at its new home with everything in it.',
      buttons: [{ label: 'MOVE THEM NOW', value: 'save', cls: 'go' }, { label: 'Later', value: 'cancel' }],
    });
    if (res.button !== 'save') return false;
    await useSyncCode(cleanSyncCode(localStorage.getItem('tt-sync-code-last')) ?? newSyncCode());
  }
  if (cloud.error || !cloud.at) return false; // not everything is in the cloud yet: try again next time
  location.replace(`${SHARE_URL}#sync=${cloud.code}&moved=1`);
  return true;
}

/** Exchange changes with the cloud now, unless something is in the way (a ride being recorded, a question on screen). */
async function runSync(manual = false, tries = 1) {
  if (!cloud.code) return;
  if (cloud.busy) {
    if (!manual) { cloud.again = true; return; }
    // Asked for by a person while a sync is already under way: wait for that one, then do this one, so that what is
    // said afterwards is about a sync that really ran (it used to return at once and report an older sync's result).
    while (cloud.busy) await new Promise((resolve) => setTimeout(resolve, 300));
  }
  if (!manual && (state.current || $('dlg').open || !navigator.onLine)) return;
  if (state.current) { toast('Sync waits until you press FINISH.'); return; }
  cloud.busy = true;
  renderCloud();
  try {
    const me = { id: settings.deviceId, name: settings.userName || 'Someone', v: VERSION, mode: settings.sharing };
    const res = await withRetries(() => syncNow(cloud.code, sharedPrefs, me), tries);
    cloud.at = Date.now();
    cloud.error = null;
    if (res.phones) { cloud.phones = res.phones; cloud.skew = Date.now() - (res.cloudNow ?? Date.now()); }
    if (res.share && res.share !== localStorage.getItem('tt-family-key')) {
      localStorage.setItem('tt-family-key', res.share);
      applySharing(); // onto the family's shared live channel
    }
    if (res.changed && !state.current) {
      await loadAll();
      state.network = null;
      refreshRideMap();
      if (state.view === 'net') renderRides();
      if (state.view === 'net') renderNetwork(false);
      if (state.view === 'prop') renderProperty();
      if (state.view === 'settings') renderSettings();
    }
    if (manual) {
      toast((res.got || res.sent ? `Synced: ${res.sent} sent, ${res.got} received.` : 'Everything is already in step.')
        + (res.skipped ? ` ${res.skipped} photo${res.skipped === 1 ? '' : 's'} could not be sent yet.` : ''));
    }
  } catch (err) {
    cloud.error = navigator.onLine ? (err.message || 'no answer') : 'no signal';
    if (manual) toast(navigator.onLine ? `The sync did not get through (${cloud.error}). It will try again by itself.` : 'No signal. It will sync when there is one.', 5000);
    clearTimeout(retryTimer);
    retryTimer = setTimeout(() => runSync(), 15000); // sooner than the once-a-minute sync
  } finally {
    cloud.busy = false;
    renderCloud();
    if (cloud.again) { cloud.again = false; syncSoon(); }
  }
}
// ---- the built-in trail map, from the cloud ----
//
// The map shows a private property, so the cloud hands it only to a device with the family code, or with the map-only code
// from a link the family sent ("Send the trail map to a friend"). It is kept on the device, so it is there with no signal;
// this looks for a newer one now and then. A different map the user loaded themself is left alone.
let mapBusy = false;
/** @returns true if a newer trail map was put on this device */
async function refreshMap() {
  const mapCode = localStorage.getItem('tt-map-code');
  if (mapBusy || (!cloud.code && !mapCode) || localStorage.getItem('tt-ref-removed') || state.current || !navigator.onLine) return false;
  mapBusy = true;
  try {
    const have = state.ref ? localStorage.getItem('tt-map-ver') : null;
    const map = (cloud.code && await fetchMap({ code: cloud.code }, have)) || (mapCode && await fetchMap({ mapCode }, have)) || null;
    if (!map || state.current) return false;
    const fresh = parseKml(map.reference);
    if (state.ref && state.ref.name !== fresh.name) return false;
    await db.put('kv', fresh, 'reference');
    if (map.walked) await db.put('kv', parseKml(map.walked), 'walked'); else await db.del('kv', 'walked');
    // The satellite picture that goes under the map, if the cloud keeps one with it.
    let geo = null;
    try { geo = map.base && map.basegeo ? JSON.parse(map.basegeo) : null; } catch { /* no picture */ }
    if (geo) await db.put('kv', { geo, data: map.base, name: fresh.name }, 'basemap'); else await db.del('kv', 'basemap');
    // The owner's own trail names, sections and boundary come with a map opened by a friends' or public link.
    if (map.land) await db.put('kv', cleanProperty(map.land), 'mapland'); else await db.del('kv', 'mapland');
    localStorage.setItem('tt-map-ver', map.ver);
    await loadAll();
    state.network = null;
    refreshRideMap();
    if (state.view === 'net') { renderRides(); renderNetwork(false); }
    if (state.view === 'prop') renderProperty();
    if (state.view === 'settings') renderSettings();
    return true;
  } catch (err) {
    console.error(err);
    return false;
  } finally {
    mapBusy = false;
  }
}
setInterval(() => { if (document.visibilityState === 'visible') refreshMap(); }, 30 * 60000);

/** Opened from a "trail map" link a family sent: keep its map-only code and fetch the map. */
async function joinMap(text) {
  const code = cleanMapCode(text);
  if (!code) { toast('That trail map link is not complete. Ask for a new one.', 5000); return; }
  // A phone that has trails of its own (it is on a family's cloud sync, or already holds another map) keeps them: the
  // map from the link is shown beside them (showVisit). Only a phone with nothing else takes it as its own map.
  const held = localStorage.getItem('tt-map-code');
  if (cloud.code || (state.ref && held !== code)) { await showVisit({ code, from: 'link' }); return; }
  localStorage.setItem('tt-map-code', code);
  localStorage.removeItem('tt-ref-removed');
  const had = !!state.ref;
  if (await refreshMap()) toast('The trail map is now on this device. You will see it on the map.', 7000);
  else if (had) toast('This device already has the newest trail map.', 5000);
  else toast('The trail map could not be fetched. The link may have been turned off, or there is no signal.', 8000);
}

let syncTimer, retryTimer;
function syncSoon() {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => runSync(), 3000);
}
window.addEventListener('online', syncSoon);
setInterval(() => { if (document.visibilityState === 'visible') runSync(); }, 60000);

/** Start using a family code on this device: everything here is offered to the cloud, everything there comes down. */
async function useSyncCode(code) {
  await forgetSync();
  await db.touchAll();
  cloud.code = code;
  cloud.at = 0;
  localStorage.setItem('tt-sync-code', code);
  localStorage.removeItem('tt-family-key'); // another family's: this one's comes with the sync below
  if (settings.systemName || settings.customVehicles?.length) await db.touch('kv', 'prefs');
  renderCloud();
  await runSync(true);
  await applySharing(); // the family's phones are now the ones on this code
  await offerFamilySharing();
  refreshMap(); // the family's trail map, if the cloud keeps one for it
}

async function turnOnSync() {
  const res = await ask({
    title: 'Turn on cloud sync?',
    body: 'Your walks, rides, pins and photos are copied to the cloud whenever this device has a signal. Any phone or computer you give your family sync code to can see and change them. Everything still works with no signal.',
    buttons: [{ label: 'TURN ON', value: 'save', cls: 'go' }, { label: 'I have a code already', value: 'join' }, { label: 'Cancel', value: 'cancel' }],
  });
  if (res.button === 'join') await joinSync();
  // Turned off and on again on the same device: the same code, so the same rides.
  else if (res.button === 'save') await useSyncCode(cleanSyncCode(localStorage.getItem('tt-sync-code-last')) ?? newSyncCode());
}
$('btn-sync-top').addEventListener('click', () => (cloud.code ? runSync(true).then(refreshMap) : turnOnSync()));

/** @param quiet arriving from the app's old address with this device's own code: nothing to ask */
async function joinSync(text = null, quiet = false) {
  if (text == null) {
    const res = await ask({
      title: 'Join your family\'s sync',
      body: 'Paste the link or code from a phone or computer that already has cloud sync on (My trails > Cloud sync > Add another phone or computer).',
      input: { placeholder: 'Paste it here' },
      buttons: [{ label: 'JOIN', value: 'save', cls: 'go' }, { label: 'Cancel', value: 'cancel' }],
    });
    if (res.button !== 'save') return;
    text = res.text;
  }
  const code = cleanSyncCode(text);
  if (!code) { toast('That is not a sync link or code.', 5000); return; }
  if (code === cloud.code) { if (!quiet) toast('This device is already using that code.'); return; }
  if (quiet && !cloud.code) { await useSyncCode(code); return; }
  const mine = doneRides().length;
  const res = await ask({
    title: 'Join this family sync?',
    body: `This device will show the family's rides, pins and photos.${mine ? ` The ${mine} ride${mine === 1 ? '' : 's'} already on this device ${mine === 1 ? 'is' : 'are'} added to the family's.` : ''}`,
    buttons: [{ label: 'JOIN', value: 'save', cls: 'go' }, { label: 'Cancel', value: 'cancel' }],
  });
  if (res.button === 'save') await useSyncCode(code);
}
$('btn-sync-join').addEventListener('click', () => joinSync());
$('btn-sync-add').addEventListener('click', async () => {
  const res = await ask({
    title: 'Add another phone or computer',
    body: 'Send yourself this link and open it on the other device. Anyone who has it can see and change your rides, so send it only to devices and people you trust.',
    buttons: [{ label: 'SEND THE LINK', value: 'save', cls: 'go' }, { label: 'Cancel', value: 'cancel' }],
  });
  if (res.button !== 'save') return;
  await shareMessage({
    title: 'Seeley Trail Tracker sync',
    text: 'Open this on the other phone or computer to share the same rides. (If it opens outside the app, copy the link and use My trails > Cloud sync > Join with a code.)',
    url: `${SHARE_URL}#sync=${cloud.code}`,
  }, 'Copied. Paste it into a message to yourself.');
});
// A link that gives a friend the trail map and nothing else (their app keeps the map-only code in it and asks the cloud
// for the map with that). One link per family; turning it off stops updates for everyone who has it.
$('btn-map-link').addEventListener('click', async () => {
  let code;
  try {
    code = await mapLink(cloud.code);
  } catch (err) {
    toast(`The trail map link is not available (${err.message}).`, 7000);
    return;
  }
  const res = await ask({
    title: 'Send the trail map to a friend',
    body: 'The link puts the trail map in a friend\'s app and keeps it up to date. It does not show them your walks, pins or photos.\n\nAnyone who gets the link gets the map, so send it only to people you trust.'
      + (code ? '\n\nA link is in use now. Turning it off stops the map updating for everyone who has it; the map already on their phones stays there.' : ''),
    buttons: [{ label: 'SEND THE LINK', value: 'save', cls: 'go' }, ...(code ? [{ label: 'Turn the link off', value: 'off', cls: 'stop' }] : []), { label: 'Cancel', value: 'cancel' }],
  });
  try {
    if (res.button === 'off') {
      await mapLink(cloud.code, null);
      toast('The trail map link is off. A new link will be made the next time you send one.', 7000);
    } else if (res.button === 'save') {
      code ??= await mapLink(cloud.code, newSyncCode());
      await shareMessage({
        title: 'Seeley trail map',
        text: 'Open this to get our trail map in the Seeley Trail Tracker app.',
        url: `${SHARE_URL}#trailmap=${code}`,
      }, 'Copied. Paste it into a message to your friend.');
    }
  } catch (err) {
    toast(`That did not work (${err.message}). Nothing has changed.`, 7000);
  }
});
// The family code is the only key to the family's rides and, while a phone shares, to where it is. If the link may have
// reached someone it should not have, this replaces the code: everything in the cloud moves to a new one in a single step
// and the old one opens nothing (security review S2, 2026-11-26).
$('btn-sync-change').addEventListener('click', async () => {
  const res = await ask({
    title: 'Change the family code?',
    body: 'Do this if the sync link may have reached someone it should not have. Everything in the cloud moves to a new code and the old one stops working. Nothing is deleted.\n\nEvery other phone and computer stops syncing until you send it the new link (Add another phone or computer).',
    buttons: [{ label: 'Keep the code', value: 'cancel', cls: 'go' }, { label: 'Change it', value: 'yes', cls: 'stop' }],
  });
  if (res.button !== 'yes') return;
  if (state.current) { toast('Finish the walk you are recording first.'); return; }
  while (cloud.busy) await new Promise((resolve) => setTimeout(resolve, 300));
  const next = newSyncCode();
  try {
    await changeSyncCode(cloud.code, next);
  } catch (err) {
    toast(`The code was not changed (${err.message}). Nothing has moved.`, 7000);
    return;
  }
  cloud.code = next;
  localStorage.setItem('tt-sync-code', next);
  localStorage.removeItem('tt-sync-code-last');
  localStorage.removeItem('tt-family-key'); // the cloud makes a new one, which the sync below brings
  renderCloud();
  await applySharing(); // the family's live-position channel follows the code
  await runSync(true);
  toast('The family code is changed. Now send the new link to your other devices: Add another phone or computer.', 9000);
});
$('btn-sync-off').addEventListener('click', async () => {
  const res = await ask({
    title: 'Turn off cloud sync on this device?',
    body: 'The rides stay on this device and in the cloud, but changes stop passing between them until you turn it on again.',
    buttons: [{ label: 'Keep it on', value: 'cancel', cls: 'go' }, { label: 'Turn off', value: 'yes', cls: 'stop' }],
  });
  if (res.button !== 'yes') return;
  localStorage.setItem('tt-sync-code-last', cloud.code);
  cloud.code = null;
  localStorage.removeItem('tt-sync-code');
  localStorage.removeItem('tt-family-key');
  renderCloud();
  applySharing(); // off the family's channel as well
});

// ---- staying up to date ---------------------------------------------------------
//
// version.json on the website says which version is published and which files
// make it up. If that is not the version running here, every file is fetched
// fresh and the app restarts itself. It never does that during a ride or while
// a question is on screen, and it gives up quietly when there is no signal.

const update = { status: 'unknown', latest: null, checkedAt: 0 };
const setUpdate = (status) => { update.status = status; renderSettings(); };

async function checkForUpdate(manual = false) {
  setUpdate('checking');
  let info;
  try {
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), 8000);
    const res = await fetch('version.json', { cache: 'no-store', signal: stop.signal });
    clearTimeout(timer);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    info = await res.json();
  } catch {
    setUpdate('offline');
    return;
  }
  update.latest = info.version;
  update.checkedAt = Date.now();
  if (info.version === VERSION) {
    localStorage.removeItem('tt-update-tried');
    setUpdate('current');
    return;
  }
  // Tried this very version a moment ago and it did not take: don't restart in a loop.
  const tried = readJson('tt-update-tried');
  if (!manual && tried.version === info.version && Date.now() - tried.at < 15 * 60000) {
    setUpdate('stuck');
    return;
  }
  if (state.current || $('dlg').open || sendingMap || cloud.busy) {
    setUpdate('waiting');
    return;
  }
  setUpdate('updating');
  toast(`Updating to version ${info.version}…`, 15000);
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    await reg?.update().catch(() => {});
    // 'reload' skips every cache on the way, and refreshes the offline copy as it passes through.
    await Promise.all(info.files.map((f) => fetch(f, { cache: 'reload' }).then((r) => { if (!r.ok) throw new Error(f); })));
  } catch {
    setUpdate('offline');
    return;
  }
  if (state.current || $('dlg').open || sendingMap) { // something started while the files were coming down
    setUpdate('waiting');
    return;
  }
  localStorage.setItem('tt-update-tried', JSON.stringify({ version: info.version, at: Date.now() }));
  location.reload();
}
$('btn-update').addEventListener('click', async () => {
  await checkForUpdate(true);
  if (update.status === 'current') toast(`You have the latest version (${VERSION}).`);
  if (update.status === 'offline') toast('Could not reach the update server. Try again when you have a signal.');
});

function bindSetting(id, key, { event = 'input', after } = {}) {
  $(id).addEventListener(event, (e) => {
    const el = e.target;
    settings[key] = el.type === 'checkbox' ? el.checked : el.type === 'range' ? Number(el.value) : el.value;
    saveSettings();
    renderSettings();
    after?.();
  });
}
bindSetting('thr', 'threshold', { after: remergeSoon });
bindSetting('smo', 'smoothing', { after: remergeSoon });
bindSetting('acc', 'maxAcc');
bindSetting('mind', 'minDist');
bindSetting('weight', 'weightKg');
bindSetting('autopause', 'autoPause', { event: 'change' });
bindSetting('offtrail', 'offTrail', { event: 'change' });
$('satellite')?.addEventListener('change', async (e) => {
  settings.satellite = e.target.checked;
  saveSettings();
  showBase((await db.get('kv', 'basemap')) ?? null);
});
bindSetting('awake', 'keepAwake', { event: 'change', after: () => setWake(!!state.current && settings.keepAwake) });
$('autodark').addEventListener('change', (e) => {
  settings.autoDark = Number(e.target.value);
  saveSettings();
});
bindSetting('show-raw', 'showRaw', { event: 'change', after: () => renderNetwork(false) });
bindSetting('show-merged', 'showMerged', { event: 'change', after: () => renderNetwork(false) });
bindSetting('show-ref', 'showRef', { event: 'change', after: () => { renderNetwork(false); refreshRideMap(); } });
bindSetting('color', 'color', { event: 'change', after: () => { state.lastKml = null; } });

async function setReference(ref) {
  state.refKept = ref;
  state.walked = null; // it belongs to the built-in map only
  await db.del('kv', 'walked');
  applyNames();
  if (ref) {
    await db.put('kv', ref, 'reference');
    localStorage.removeItem('tt-ref-removed');
  } else {
    await db.del('kv', 'reference');
    localStorage.setItem('tt-ref-removed', '1');
  }
  refreshRideMap();
  renderSettings();
}

$('btn-ref-load').addEventListener('click', () => $('ref-file').click());
$('ref-file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const ref = parseKml(await readKmlFile(file));
    await setReference(ref);
    rideMap.fit(['ref']);
    toast(`Loaded "${ref.name}"`);
  } catch (err) {
    toast(err.message || 'That file could not be read.', 5000);
  }
});
$('btn-ref-clear').addEventListener('click', async () => {
  const res = await ask({
    title: 'Remove the existing trail map?',
    body: 'Only the background map is removed. Your rides and pins are not touched, and you can load the map again later.',
    buttons: [{ label: 'Keep it', value: 'cancel', cls: 'go' }, { label: 'Remove map', value: 'yes', cls: 'stop' }],
  });
  if (res.button === 'yes') await setReference(null);
});

// Pictures travel inside the backup file as text (base64).
function toBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}
const fromBase64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0)).buffer;

// ---- share this app ------------------------------------------------------------

$('share-url').textContent = $('poster-url').textContent = SHARE_URL;
$('btn-share-link').addEventListener('click', async () => {
  const message = { title: 'Seeley Trail Tracker', text: 'Map your trails with your phone, even with no signal. Open this to install it:', url: SHARE_URL };
  if (navigator.share) {
    try { await navigator.share(message); } catch { /* cancelled */ }
    return;
  }
  try {
    await navigator.clipboard.writeText(SHARE_URL);
    toast('Link copied. Paste it into a message.');
  } catch {
    toast(SHARE_URL, 8000);
  }
});
$('btn-share-qr').addEventListener('click', async () => {
  try {
    const picture = await (await fetch('icons/qr.png')).blob();
    const file = new File([picture], 'seeley-trail-tracker-qr.png', { type: 'image/png' });
    if (navigator.canShare?.({ files: [file] })) {
      try { await navigator.share({ files: [file], title: 'Seeley Trail Tracker' }); } catch { /* cancelled */ }
      return;
    }
    download(file.name, picture, 'image/png');
    toast('QR picture saved to Downloads');
  } catch {
    toast('Could not load the QR picture.');
  }
});
$('btn-print-qr').addEventListener('click', () => window.print());

$('btn-backup').addEventListener('click', async () => {
  const photos = [];
  for (const p of state.pins.filter((x) => x.photo)) {
    const rec = await db.get('photos', p.id);
    if (rec) photos.push({ id: p.id, type: rec.type, data: toBase64(rec.data) });
  }
  const data = {
    app: 'trail-tracker', format: 1, exportedAt: new Date().toISOString(), contributor: settings.userName, settings,
    rides: state.rides.map((r) => ({ ...r, points: (state.tracks.get(r.id) ?? []).flat() })),
    pins: state.pins,
    photos,
    branches: state.branches,
    property: state.property,
    edits: state.edits,
  };
  if (await saveFile(`trail-tracker-backup_${stamp()}.json`, JSON.stringify(data), 'application/json') === 'downloaded') {
    toast('Backup saved to Downloads');
  }
});
$('btn-restore').addEventListener('click', () => $('backup-file').click());
$('backup-file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (data.app !== 'trail-tracker' || !Array.isArray(data.rides)) throw new Error('That is not a Trail Tracker backup file.');
    // Whatever carries no name was recorded by whoever made the backup.
    const from = data.contributor || 'Unknown';
    let added = 0;
    for (const { points, ...ride } of data.rides) {
      if (state.rides.some((r) => r.id === ride.id) || !points?.length) continue;
      await db.put('rides', { ...ride, by: ride.by || from, status: 'done', name: ride.name || 'Restored ride' });
      await db.addPoints(points.map((p) => ({ ...p, ride: ride.id })));
      added++;
    }
    let addedPins = 0;
    for (const pin of data.pins ?? []) {
      if (state.pins.some((p) => p.id === pin.id)) continue;
      await db.put('pins', { ...pin, by: pin.by || from });
      addedPins++;
    }
    for (const photo of data.photos ?? []) {
      if (photo?.id == null || !photo.data || await db.get('photos', photo.id)) continue;
      await db.put('photos', { id: photo.id, type: photo.type || 'image/jpeg', data: fromBase64(photo.data) });
    }
    // Branch names come across too, except where this phone has already named the same stretch.
    const branches = state.branches.slice();
    for (const b of data.branches ?? []) {
      if (!b?.name || !Array.isArray(b.pts) || b.pts.length < 2) continue;
      if (!branches.some((mine) => overlapShare(b.pts, mine.pts) >= 0.6)) branches.push({ name: b.name, pts: b.pts });
    }
    await db.put('kv', branches, 'branches');
    // The property (boundary, trail names, sections) comes across only where this phone has none of its own yet.
    const land = cleanProperty(data.property), mine = state.property;
    if ((land.boundary || land.sections.length || Object.keys(land.names).length)
      && !mine.boundary && !mine.sections.length && !Object.keys(mine.names).length) await db.put('kv', land, 'property');
    // The trail editor's record likewise, only where this phone has none.
    const ed = cleanEdits(data.edits), own = state.edits;
    if ((ed.systems.length || ed.cuts.length || ed.hidden.length) && !own.systems.length && !own.cuts.length && !own.hidden.length) await db.put('kv', ed, 'trailedit');
    const current = state.current;
    await loadAll();
    if (current) state.current = state.rides.find((r) => r.id === current.id) ?? null;
    state.network = null;
    refreshRideMap();
    renderSettings();
    toast(added || addedPins
      ? `Restored ${added} ride(s) and ${addedPins} pin(s) or photo(s)`
      : 'Everything in that backup is already here');
  } catch (err) {
    toast(err.message || 'That backup could not be read.', 5000);
  }
});

// Chrome offers installation once it has checked the app over; show our own buttons for it.
let installPrompt = null;
const showInstall = (on) => { $('btn-install').hidden = $('btn-install-top').hidden = !on; };
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installPrompt = e;
  showInstall(true);
});
window.addEventListener('appinstalled', () => showInstall(false));
for (const id of ['btn-install', 'btn-install-top']) {
  $(id).addEventListener('click', async () => {
    await installPrompt?.prompt();
    installPrompt = null;
    showInstall(false);
  });
}

// An iPhone has no install button a page can offer: it is done from Safari's
// Share menu, so show how. Rides recorded in a Safari tab are not carried over
// to the installed app, which is why the hint says to install first.
if (IOS) {
  $('tip-ios').hidden = false;
  $('ios-install').hidden = INSTALLED || !!localStorage.getItem('tt-ios-hint-off');
  $('ios-install-close').addEventListener('click', () => {
    localStorage.setItem('tt-ios-hint-off', '1');
    $('ios-install').hidden = true;
  });
  // The iPhone file picker greys out file types it does not recognise (KML, KMZ).
  for (const id of ['ref-file', 'backup-file']) $(id).removeAttribute('accept');
  // Stop a two-finger pinch from zooming the whole page instead of the map.
  document.addEventListener('gesturestart', (e) => e.preventDefault());
}

// ---- the Property screen ---------------------------------------------------------
//
// OWNER, 2026-12-03: "Update the app with property owners in mind, providing them with a module to name their own trails
// and trail sections as well as to define their property boundaries. This is a big upgrade. Make it friendly to use."
//
// Three numbered cards under a map: the property's name (the trail system's name), its boundary, and its trails.
//   - A TRAIL is a line of the trail map, or a stretch recorded in this app that follows none of the map's lines. A map
//     trail's new name is kept by the map's own (stored) name in state.property.names; a recorded stretch is named the way
//     it always was (nameBranch). The map file itself is never changed.
//   - A SECTION is a stretch of a trail between two taps, with a name of its own (state.property.sections).
//   - The BOUNDARY is a list of corners (state.property.boundary): tapped on the map, taken where the owner stands, or
//     taken from a walk around the edge. It is drawn in place of the trail map's own boundary line, in this app only.
// All three are one stored value ('property' in kv), shared through cloud sync like the branch names. Measuring is in
// js/property.js.

const prop = { mode: null, trails: [], focus: null, trail: null, part: null, from: null, preview: null, draft: null, undo: [], moving: false };
const r6 = (c) => [Math.round(c[0] * 1e6) / 1e6, Math.round(c[1] * 1e6) / 1e6];
const SECTION_COLOR = '#ffe9a8';

async function saveProperty() {
  state.property = cleanProperty(state.property);
  showLand();
  await db.put('kv', state.property, 'property');
  state.lastKml = null;
  syncSoon();
  shareMapSoon();
  shareSystemSoon();
}

/** The boundary drawn on the trail map itself, as corners, when it is one closed line; otherwise null. */
function mapLand() {
  const parts = (state.ref?.lines ?? []).filter(isLandLine).reduce((all, l) => all.concat(l.parts), []);
  if (!parts.length) return null;
  const ring = parts.reduce((a, b) => (lineLength(b) > lineLength(a) ? b : a));
  const a = ring[0], b = ring[ring.length - 1];
  if (ring.length < 4 || haversine(a[0], a[1], b[0], b[1]) > 30) return null;
  return ring.slice(0, -1);
}

/** Everything that can be named: the map's trails (lines with one name are one trail), then recorded stretches on none of them. */
function propTrails() {
  const out = [], seen = new Map();
  // the trail map belongs to the home system: another system has only what was recorded in it
  for (const l of activeSystem() ? [] : (state.ref?.lines ?? [])) {
    if (l.boundary) continue;
    let t = seen.get(l.orig);
    if (!t) {
      t = { key: `ref:${l.orig}`, kind: 'ref', orig: l.orig, was: l.was, name: l.name, color: l.color ?? '#9fb0c0', parts: [], length: 0 };
      seen.set(l.orig, t);
      out.push(t);
    }
    for (const p of l.parts) { t.parts.push(p); t.length += lineLength(p); }
  }
  if (!state.network) computeNetwork();
  const css = (TRAIL_COLORS[settings.color] ?? TRAIL_COLORS.orange).css;
  // Recorded stretches that share a name are one trail (that is how two are joined); one with no name stands alone.
  const named = new Map();
  for (const s of state.network.segments) {
    if (s.ref && !activeSystem()) continue; // it follows a trail of the map, which is named there
    let t = s.named ? named.get(s.named) : null;
    if (!t) {
      t = { key: s.named ? `name:${s.named}` : `seg:${s.id}`, kind: 'seg', seg: s, segs: [], orig: null, name: s.named ?? null, color: css, parts: [], length: 0 };
      if (s.named) named.set(s.named, t);
      out.push(t);
    }
    t.segs.push(s);
    t.parts.push(s.points.map((p) => [p.lat, p.lon]));
    t.length += s.length;
  }
  return out;
}
/** What the editor's map is fitted to: the system being worked on (the trail map is the home system's). */
const propFit = () => (activeSystem() ? ['trails', 'tracks'] : ['land', 'ref', 'trails', 'tracks']);
/** The stored id of the system being worked on: null for home, '-' for another one that has no id yet. */
const editSysId = () => (activeSystem() ? (state.edits.systems.find((s) => s.name === activeSystem())?.id ?? '-') : null);
const sectionHere = (s) => (state.edits.secSys[s.id] ?? null) === editSysId();

/** The trail (and which of its lines) nearest a position, within `reach` metres; `only` looks at one trail. */
function trailNear(lat, lon, reach, only = null) {
  let best = null;
  for (const t of only ? [only] : prop.trails) {
    t.parts.forEach((pts, i) => {
      const near = nearestOnLine(pts, lat, lon);
      if (near && near.dist <= reach && (!best || near.dist < best.near.dist)) best = { trail: t, part: i, near };
    });
  }
  return best;
}
const tapReach = () => Math.max(12, propMap.metres(26)); // a finger covers about 26 pixels, and never less than 12 m of ground

function renderProperty(fit = false) {
  if (!propMap || !$('view-prop') || !$('ed-sys-val')) return; // (an older page with this newer script: it reloads itself shortly)
  const P = state.shown, mine = state.property; // what is shown (a sharing owner's included), and what is this phone's own to change
  const trails = prop.trails = propTrails();
  if (prop.trail) prop.trail = trails.find((t) => t.key === prop.trail.key) ?? prop.trail;

  // ---- the map ----
  propMap.setLayer('land', prop.mode === 'land' ? landLines(1, prop.draft) : landLines());
  propMap.setLayer('ref', refLines(0.9, true));
  propMap.setLayer('tracks', [
    ...doneRides().filter((r) => r.include && inActiveSystem(r))
      .flatMap((r) => (state.tracks.get(r.id) ?? []).map((pts) => ({ pts, color: RAW_COLOR, width: 1.2, alpha: 0.55 }))),
    // stretches taken off the trail system: still there to see, and to put back
    ...(state.network?.hidden ?? []).map((s) => ({ pts: s.points, color: '#9a9a9a', width: 2.5, dash: [2, 6] })),
  ]);
  propMap.setLayer('trails', trails.filter((t) => t.kind === 'seg')
    .flatMap((t) => t.parts.map((pts, i) => ({ pts, color: t.color, width: 3.5, outline: true, label: i === 0 ? t.name : null }))));
  propMap.setLayer('sections', P.sections.map((s) => ({ pts: s.pts, color: SECTION_COLOR, width: 4, alpha: 0.9 })));
  const lit = ['sec', 'cut', 'join'].includes(prop.mode) ? prop.trail : trails.find((t) => t.key === prop.focus);
  propMap.setLayer('pick', [
    ...(lit ? lit.parts.map((pts) => ({ pts, color: '#ffffff', width: 5, outline: true })) : []),
    ...(prop.preview ? [{ pts: prop.preview, color: SECTION_COLOR, width: 7, outline: true }] : []),
  ]);
  propMap.setLabels(mapLabels(true));
  propMap.setHandles(prop.mode === 'land' ? prop.draft.map((c, i) => ({ lat: c[0], lon: c[1], label: i + 1 }))
    : (prop.mode === 'sec' && prop.from ? [{ lat: prop.from.lat, lon: prop.from.lon, label: 'A', color: SECTION_COLOR }] : []));

  // ---- the words ----
  $('prop-cards').hidden = !!prop.mode;
  $('prop-work').hidden = !prop.mode;
  $('prop-tip').hidden = !prop.mode;
  if (prop.mode) renderPropWork();
  else {
    const away = activeSystem(), sys = knownSystems().find((s) => (away ? s.name === away : s.home));
    const inIt = doneRides().filter(inActiveSystem).reverse();
    $('ed-sys-val').textContent = systemName();
    $('ed-sys-note').textContent = away ? `A ${PLACES[sys?.place] ?? 'trail system'} of its own, apart from ${homeName()}.`
      : (knownSystems().length > 1 ? 'Your home trails. Tap Change to work on another trail system.' : 'Your home trails. Found trails somewhere else? Make a new trail system for them.');
    $('btn-ed-sys').hidden = knownSystems().length < 2;
    $('ed-name-head').textContent = away ? 'This trail system' : 'Your property';
    $('ed-name-note').textContent = away ? 'The name of the whole trail system: on its map, in the list of systems and on the file you send to Google Earth.'
      : 'The name on your map and on the file you send to Google Earth.';
    $('ed-trails-head').textContent = away ? 'Its trails' : 'Your trails';
    $('ed-share-head').textContent = away ? 'Who can see this trail system' : 'Who can see your trails';
    $('land-card').hidden = !!away; // a boundary is for the home property
    $('ed-walks-sum').textContent = `Walks and rides in it (${inIt.length})`;
    $('ed-walks').innerHTML = inIt.map((r) => `
      <li data-ride="${r.id}"><span class="dot" style="background:${RAW_COLOR}"></span>
        <span>${esc(rideName(r))} <span class="sub">${esc(byName(r))} · ${fmtDate(r.startedAt)} · ${fmtDist(distOf(r))}</span></span>
        <button class="mini" data-act="move">Move</button></li>`).join('');
    $('btn-ed-remove').hidden = !away || inIt.length > 0;
    let stepNo = 0;
    for (const card of $('prop-cards').querySelectorAll('.propcard')) if (!card.hidden) card.querySelector('.step').textContent = ++stepNo;
    $('prop-name').textContent = systemName();
    const onMap = mapLand(), n = mine.boundary?.length ?? 0, theirs = !n && P.boundary;
    $('land-val').textContent = P.boundary ? landText(P.boundary) : (onMap ? landText(onMap) : 'Not drawn yet');
    $('land-note').textContent = n
      ? `${n} corners, drawn by you.${(state.ref?.lines ?? []).some(isLandLine) ? ' Shown in this app in place of the line on your trail map; the trail map itself is not changed.' : ''}`
      : theirs ? 'Drawn by the owner who shared this trail map with you.'
      : (onMap ? 'Measured inside the boundary line on your trail map (a measure of the line as drawn, not a legal survey). You can draw your own to show in this app instead.'
        : ((state.ref?.lines ?? []).some(isLandLine) ? 'Your trail map shows a boundary. You can draw your own here, and the app will work out the acreage.'
          : 'Tap the corners on the map, stand at each corner in turn, or walk the edge and use that walk. The app works out the acreage.'));
    $('btn-land-draw').textContent = n ? 'Change it' : (onMap ? 'Draw my own' : 'Draw my boundary');
    $('btn-land-clear').hidden = !n;
    const steps = $('view-prop').querySelectorAll('.propcard .step');
    steps[0]?.classList.toggle('done', !!away || !!settings.systemName);
    steps[1]?.classList.toggle('done', !!P.boundary || !!onMap);
    renderShareCard();
    loadSharing();
    loadSysShare();
    shareMapSoon();
    steps[2]?.classList.toggle('done', trails.length > 0 && trails.every((t) => t.name));

    $('trail-note').textContent = trails.length
      ? `Tap a trail on the map, or its ${trails.some((t) => t.kind === 'seg') ? 'Edit' : 'Name'} button here, to name it or to name a section of it.${
        trails.some((t) => t.kind === 'seg') ? ' A trail recorded in this app can also be split in two, joined to another, or removed.' : ''}`
      : (away ? (settings.nextSystem === away ? 'No trails yet. Your next walk goes into this trail system: press START on the Record tab when you are there.'
        : 'No trails yet. Bring in walks you already saved (step 1), or record one here.')
        : 'No trails yet. Record a walk on the Record tab, or load a map you already have (Settings, then Advanced settings). They appear here, ready to be named.');
    // each section is listed under the trail it lies on; one whose trail has gone comes last
    const secs = P.sections.filter(sectionHere);
    const home = new Map(secs.map((s) => {
      const spot = labelSpot(s.pts);
      return [s.id, trailNear(spot.lat, spot.lon, 25)?.trail.key ?? null];
    }));
    const secRow = (s) => `
      <li class="sec" data-sec="${esc(s.id)}"><span class="dot" style="background:${SECTION_COLOR}"></span>
        <span>${esc(s.name)} <span class="sub">section · ${fmtDist(lineLength(s.pts))}</span></span>
        ${s.guest ? '<span></span>' : '<button class="mini" data-act="sec">Change</button>'}</li>`;
    $('prop-trails').innerHTML = trails.map((t) => `
      <li class="tap ${t.key === prop.focus ? 'sel' : ''}" data-trail="${esc(t.key)}"><span class="dot" style="background:${esc(t.color)}"></span>
        <span>${t.name ? esc(t.name) : 'Not named yet'} <span class="sub">${fmtDist(t.length)}${
  t.kind === 'ref' && t.name !== t.was ? ` · on the map as ${esc(t.was)}` : ''}${t.kind === 'seg' ? ` · recorded by GPS${t.segs.length > 1 ? `, ${t.segs.length} stretches` : ''}` : ''}</span></span>
        <button class="mini" data-act="name">${t.kind === 'seg' ? 'Edit' : 'Name'}</button></li>${secs.filter((s) => home.get(s.id) === t.key).map(secRow).join('')}`).join('')
      + secs.filter((s) => !home.get(s.id)).map(secRow).join('');
    const gone = state.network?.hidden ?? [];
    $('ed-hidden-wrap').hidden = !gone.length;
    $('ed-hidden').innerHTML = gone.map((s) => `
      <li data-gone="${esc(s.hiddenBy)}"><span class="dot" style="background:#9a9a9a"></span>
        <span>Removed stretch <span class="sub">${fmtDist(s.length)}</span></span>
        <button class="mini" data-act="back">Put back</button></li>`).join('');
  }

  if (fit && !propMap.fit(propFit())) propMap.fit();
}

/** The card shown while the boundary is being drawn or the two ends of a section are being picked. */
function renderPropWork() {
  const btn = (label, run, cls = 'ghost', off = false) => {
    const el = Object.assign(document.createElement('button'), { textContent: label, className: `big ${cls}`, type: 'button', disabled: off });
    el.addEventListener('click', run);
    return el;
  };
  let title, text, fig = '', tip, buttons;
  if (prop.mode === 'land') {
    const d = prop.draft, n = d.length;
    title = 'Drawing your boundary';
    text = 'Tap the map at each corner, going around the edge in order. Drag a corner to move it. Tap a corner to take it out.';
    fig = n < 3 ? `${n} corner${n === 1 ? '' : 's'} so far. At least 3 are needed.`
      : `${n} corners: ${landText(d)}.${crossesItself(d) ? ' Two sides cross each other: the corners may be out of order.' : ''}`;
    tip = n ? 'Tap the next corner' : 'Tap the first corner';
    buttons = [
      btn('CORNER WHERE I STAND', landHere, 'info'),
      btn('USE A WALK', landFromWalk, 'ghost'),
      btn('Undo', landUndo, 'ghost', !prop.undo.length),
      btn('Clear all', () => { landKeep(); prop.draft = []; renderProperty(); }, 'ghost', !n),
      btn('DONE', landDone, 'go', n < 3),
      btn('Cancel', landCancel, 'ghost'),
    ];
  } else if (prop.mode === 'cut') {
    title = `Split ${prop.trail.name ?? 'this trail'} in two`;
    text = 'Tap the white trail on the map at the place where it should be split. Each part can then have its own name. The line itself is not moved.';
    tip = 'Tap where to split it';
    buttons = [btn('Cancel', endPropWork)];
  } else if (prop.mode === 'join') {
    title = `Join ${prop.trail.name ?? 'this trail'} to another`;
    text = 'Tap the other trail on the map. The two become one trail under one name. The lines themselves are not moved.';
    tip = 'Tap the other trail';
    buttons = [btn('Cancel', endPropWork)];
  } else {
    const t = prop.trail;
    title = `A section of ${t.name ?? 'this trail'}`;
    text = prop.from ? 'Now tap the trail where the section ENDS.' : 'Tap the white trail on the map where the section STARTS.';
    tip = prop.from ? 'Tap where it ends' : 'Tap where it starts';
    buttons = [
      ...(prop.from && t.parts.length > 1 ? [btn('THIS WHOLE STRETCH', () => finishSection(t.parts[prop.part].slice()), 'info')] : []),
      ...(prop.from ? [btn('Start again', () => { prop.from = prop.part = null; renderProperty(); })] : []),
      btn('Cancel', endPropWork),
    ];
  }
  $('prop-work-title').textContent = title;
  $('prop-work-text').textContent = text;
  $('prop-work-fig').textContent = fig;
  $('prop-tip').textContent = tip;
  $('prop-work-btns').replaceChildren(...buttons);
}

function endPropWork() {
  prop.mode = prop.trail = prop.part = prop.from = prop.preview = prop.draft = prop.focus = null;
  prop.undo = [];
  refreshRideMap();
  renderProperty();
}

// ---- naming a trail, and a section of one ----

async function trailSheet(t, tap = null, part = null) {
  const sec = tap ? sectionAt(tap.lat, tap.lon, tapReach()) : null;
  const own = t.kind === 'seg'; // recorded in this app: it can be split, joined and removed as well as named
  const one = own && part != null && t.segs.length > 1; // a tap on one stretch of a trail made of several
  const res = await ask({
    title: t.name ?? 'A trail with no name yet',
    body: `${fmtDist(t.length)} long${own && t.segs.length > 1 ? `, in ${t.segs.length} stretches` : ''}.${sec ? ` You tapped its section "${sec.name}".` : ''}`,
    focus: false,
    buttons: [
      { label: t.name ? 'RENAME THIS TRAIL' : 'NAME THIS TRAIL', value: 'name', cls: 'go' },
      { label: 'NAME A SECTION OF IT', value: 'sec', cls: 'info' },
      ...(own ? [
        { label: 'SPLIT IT IN TWO', value: 'cut', cls: 'info' },
        { label: 'JOIN IT TO ANOTHER TRAIL', value: 'join', cls: 'info' },
        { label: one ? 'Remove this stretch from the trail system' : 'Remove it from the trail system', value: 'hide', cls: 'stop' },
      ] : []),
      ...(sec && !sec.guest ? [{ label: `Change the section "${sec.name}"`, value: 'change' }] : []),
      { label: 'Close', value: 'cancel' },
    ],
  });
  const work = (mode) => { prop.mode = mode; prop.trail = t; prop.part = prop.from = prop.preview = null; prop.focus = t.key; renderProperty(); };
  if (res.button === 'name') await nameTrail(t);
  else if (res.button === 'sec' || res.button === 'cut' || res.button === 'join') work(res.button);
  else if (res.button === 'hide') await hideTrail(t, one ? part : null);
  else if (res.button === 'change') await changeSection(sec);
}

// ---- recorded trails: naming, splitting, joining and removing (1.85f) ----
//
// The owner, 2026-12-10: "a trail editor section ... for people discovering new trails", to "name both the trail as a
// whole and the trail segments". A recorded trail is one or more stretches of the merged network under one name.
// Nothing here moves a line or touches a recording: a split is a remembered place on the line, a join is a shared name,
// and a removed stretch is only left out (js/trailedit.js), so every one of them can be undone.

/** Give a stretch a name (or, with null, take its name away). A new name replaces an earlier one given to this same stretch. */
function nameStretch(pts, name) {
  state.branches = state.branches.filter((b) => overlapShare(b.pts, pts) < 0.6);
  if (name) state.branches.unshift({ name: name.slice(0, 40), pts: pts.map(r6) });
}
async function saveBranches() {
  await db.put('kv', state.branches, 'branches');
  state.branchIndex = branchIndexOf(state.branches);
  state.network = null;
  state.lastKml = null;
  syncSoon();
  shareSystemSoon();
}

async function nameSegTrail(t) {
  const others = [...new Set(prop.trails.filter((o) => o !== t && o.kind === 'seg' && o.name).map((o) => o.name))].sort();
  const res = await ask({
    title: t.name ? 'Rename this trail' : 'Name this trail',
    body: `${fmtDist(t.length)} of ${systemName()}${t.segs.length > 1 ? `, in ${t.segs.length} stretches` : ''}.${others.length ? ' Giving it the name of another trail makes the two one trail.' : ''}`,
    input: { value: t.name ?? '', placeholder: 'e.g. Creek Loop' },
    chips: others,
    buttons: [
      { label: 'SAVE', value: 'save', cls: 'go' },
      ...(t.name ? [{ label: 'Remove this name', value: 'clear', cls: 'stop' }] : []),
      { label: 'Cancel', value: 'cancel' },
    ],
  });
  if (res.button === 'cancel' || (res.button === 'save' && !res.text)) return;
  for (const pts of t.parts) nameStretch(pts, res.button === 'save' ? res.text : null);
  await saveBranches();
  prop.focus = null;
  refreshRideMap();
  renderProperty();
  toast(res.button === 'save' ? `This trail is now ${res.text.slice(0, 40)}` : 'The name is removed. The trail itself is untouched.', 4000);
}

/** A tap while splitting: show the two parts, ask, then remember the place and let each part be named. */
async function cutTap(lat, lon) {
  const t = prop.trail, hit = trailNear(lat, lon, tapReach() * 1.5, t);
  if (!hit) { toast('Tap on the white trail, at the place to split it.', 4000); return; }
  const pts = t.parts[hit.part], len = lineLength(pts), at = hit.near.at;
  if (at < CUT_END + 2 || len - at < CUT_END + 2) { toast('That is too close to the end of the trail. Tap further along it.', 4500); return; }
  const a = sliceLine(pts, 0, at), b = sliceLine(pts, at, len);
  prop.preview = a;
  renderProperty();
  const sure = await ask({
    title: 'Split it here?',
    body: `One part is ${fmtDist(lineLength(a))} long (yellow on the map), the other ${fmtDist(lineLength(b))}. You can join them again later.`,
    focus: false,
    buttons: [{ label: 'SPLIT HERE', value: 'yes', cls: 'go' }, { label: 'Pick another place', value: 'again' }, { label: 'Cancel', value: 'cancel' }],
  });
  if (sure.button === 'again') { prop.preview = null; renderProperty(); return; }
  if (sure.button !== 'yes') { endPropWork(); return; }
  state.edits.cuts.push(r6([hit.near.lat, hit.near.lon]));
  const was = t.name;
  if (was) { nameStretch(pts, null); nameStretch(a, was); nameStretch(b, was); } // both parts keep the name until told otherwise
  const names = [];
  for (const [i, part] of [a, b].entries()) {
    prop.preview = part;
    renderProperty();
    propMap.fit(['pick']);
    const res = await ask({
      title: i ? 'Name the second part' : 'Name the first part',
      body: `${fmtDist(lineLength(part))} long, yellow on the map.${was ? ` It is still "${was}" unless you give it a name of its own.` : ''}`,
      input: { value: was ?? '', placeholder: 'e.g. Creek Loop' },
      buttons: [{ label: 'SAVE', value: 'save', cls: 'go' }, { label: was ? 'Leave it as it is' : 'No name for now', value: 'cancel' }],
    });
    if (res.button === 'save' && res.text) nameStretch(part, res.text);
    names.push(res.button === 'save' && res.text ? res.text.slice(0, 40) : was);
  }
  await saveEdits();
  await saveBranches();
  endPropWork();
  propMap.fit(propFit());
  toast(names[0] && names[0] === names[1] ? `Split. Both parts are still ${names[0]}: rename one to make them two trails.` : 'Split in two. Your recorded walks are untouched.', 6000);
}

/** A tap while joining: the tapped trail and the one being worked on become one trail under one name. */
async function joinTap(lat, lon) {
  const t = prop.trail, hit = trailNear(lat, lon, tapReach());
  if (!hit) { toast('Tap on the other trail.', 3500); return; }
  const o = hit.trail;
  if (o.key === t.key) { toast('That is the same trail. Tap the other one.', 4000); return; }
  if (o.kind !== 'seg') { toast('That one is a trail of your trail map. Only trails recorded in this app can be joined.', 6000); return; }
  let name = t.name ?? o.name;
  if (t.name && o.name && t.name !== o.name) {
    const res = await ask({
      title: 'Which name does the joined trail keep?', focus: false,
      buttons: [{ label: t.name, value: 'a', cls: 'go' }, { label: o.name, value: 'b', cls: 'go' }, { label: 'Cancel', value: 'cancel' }],
    });
    if (res.button === 'cancel') return;
    name = res.button === 'a' ? t.name : o.name;
  } else if (!name) {
    const res = await ask({
      title: 'Name the joined trail', body: 'Neither trail has a name yet. Joined trails share one.',
      input: { value: '', placeholder: 'e.g. Creek Loop' },
      buttons: [{ label: 'SAVE', value: 'save', cls: 'go' }, { label: 'Cancel', value: 'cancel' }],
    });
    if (res.button !== 'save' || !res.text) return;
    name = res.text;
  }
  // Where a stretch of one meets a stretch of the other at a split, the split is undone: they are one line again.
  const lines = [...t.parts, ...o.parts].map((pts) => pts.slice());
  const ends = (pts) => [pts[0], pts[pts.length - 1]];
  const at = (p, c) => haversine(p[0], p[1], c[0], c[1]) <= 3;
  state.edits.cuts = state.edits.cuts.filter((c) => {
    const ia = t.parts.findIndex((pts) => ends(pts).some((p) => at(p, c))), ib = o.parts.findIndex((pts) => ends(pts).some((p) => at(p, c)));
    if (ia < 0 || ib < 0) return true;
    const a = t.parts[ia], b = o.parts[ib];
    const head = at(a[a.length - 1], c) ? a : a.slice().reverse(), tail = at(b[0], c) ? b : b.slice().reverse();
    lines.push(head.concat(tail.slice(1)));
    return false;
  });
  for (const pts of lines) nameStretch(pts, name);
  await saveEdits();
  await saveBranches();
  endPropWork();
  toast(`Joined: one trail now, called ${name.slice(0, 40)}.`, 5000);
}

/** Take a recorded trail (or one stretch of it) off the trail system. It is only left out, and can be put back. */
async function hideTrail(t, part = null) {
  const parts = part != null ? [t.parts[part]] : t.parts, len = parts.reduce((d, p) => d + lineLength(p), 0);
  const res = await ask({
    title: part != null ? 'Remove this stretch?' : 'Remove this trail?',
    body: `${fmtDist(len)} is taken off the trail system: off the list of trails, the merged map and the Google Earth file. For a stray line or a wrong turn.\n\nYour recorded walks are not changed, and you can put it back here at any time.`,
    focus: false,
    buttons: [{ label: 'REMOVE IT', value: 'yes', cls: 'stop' }, { label: 'Keep it', value: 'cancel', cls: 'go' }],
  });
  if (res.button !== 'yes') return;
  parts.forEach((pts, i) => state.edits.hidden.push({ id: `${Date.now().toString(36)}${i}`, pts: pts.map(r6) }));
  await saveEdits();
  shareSystemSoon();
  prop.focus = null;
  refreshRideMap();
  renderProperty();
  toast('Removed from the trail system. "Put back" under the list of trails undoes it.', 6000);
}

async function nameTrail(t) {
  if (t.kind === 'seg') { await nameSegTrail(t); return; }
  const mine = t.name !== t.was;
  const res = await ask({
    title: 'Name this trail',
    body: `${fmtDist(t.length)} long.${mine ? ` On your trail map it is "${t.was}".` : ''} Your name is used on this app's maps, in your list of trails and in the names suggested for new walks, on every phone that shares your cloud sync. Walks already saved keep their titles, and maps already printed or exported are not changed.`,
    input: { value: t.name, placeholder: 'e.g. Creek Loop' },
    buttons: [
      { label: 'SAVE', value: 'save', cls: 'go' },
      ...(mine ? [{ label: `Go back to "${t.was}"`, value: 'clear' }] : []),
      { label: 'Cancel', value: 'cancel' },
    ],
  });
  if (res.button === 'cancel' || (res.button === 'save' && !res.text)) return;
  const name = res.text.slice(0, 40);
  if (res.button === 'save' && prop.trails.some((o) => o !== t && o.name && o.name.toLowerCase() === name.toLowerCase())) {
    toast(`Another trail is already called ${name}. Pick a different name.`, 5000);
    return;
  }
  if (res.button === 'clear' || name === t.was) delete state.property.names[t.orig];
  else state.property.names[t.orig] = name;
  await saveProperty();
  applyNames();
  refreshRideMap();
  renderProperty();
  toast(res.button === 'clear' || name === t.was ? `Back to ${t.was}` : `This trail is now ${name}`, 4000);
}

function sectionTap(lat, lon) {
  const reach = tapReach() * 1.5;
  if (!prop.from) {
    const hit = trailNear(lat, lon, reach, prop.trail);
    if (!hit) { toast('Tap on the white trail, where the section starts.', 4000); return; }
    prop.part = hit.part;
    prop.from = hit.near;
    renderProperty();
    return;
  }
  const pts = prop.trail.parts[prop.part], near = nearestOnLine(pts, lat, lon);
  if (!near || near.dist > reach) { toast('Tap on the same trail, where the section ends.', 4000); return; }
  finishSection(sliceLine(pts, prop.from.at, near.at));
}

async function finishSection(pts) {
  const len = lineLength(pts);
  if (len < 5) { toast('That is too short to be a section. Tap further along the trail.', 4500); return; }
  prop.preview = pts;
  renderProperty();
  const res = await ask({
    title: 'Name this section',
    body: `${fmtDist(len)} of ${prop.trail.name ?? 'this trail'}, shown in yellow on the map.`,
    input: { value: '', placeholder: 'e.g. The Old Bridge' },
    buttons: [{ label: 'SAVE', value: 'save', cls: 'go' }, { label: 'Pick the ends again', value: 'again' }, { label: 'Cancel', value: 'cancel' }],
  });
  if (res.button === 'again' || (res.button === 'save' && !res.text)) {
    prop.from = prop.part = prop.preview = null;
    renderProperty();
    return;
  }
  if (res.button === 'save') {
    const P = state.property, name = res.text.slice(0, 40);
    // a new name replaces an earlier one given to this same stretch
    P.sections = P.sections.filter((s) => !(overlapShare(s.pts, pts, 6) >= 0.8 && overlapShare(pts, s.pts, 6) >= 0.8));
    const id = Date.now().toString(36);
    P.sections.push({ id, name, pts: pts.map(r6), on: prop.trail.orig ?? null });
    if (activeSystem()) { // a section of another trail system is listed, and shared, with that system
      state.edits.secSys[id] = await systemIdOf(activeSystem());
      await saveEdits();
    }
    await saveProperty();
    toast(`Section saved: ${name}`, 4000);
  }
  endPropWork();
}

async function changeSection(sec) {
  if (!sec || sec.guest) return;
  const res = await ask({
    title: 'Change this section',
    body: `${fmtDist(lineLength(sec.pts))} long.`,
    input: { value: sec.name, placeholder: 'e.g. The Old Bridge' },
    buttons: [{ label: 'SAVE', value: 'save', cls: 'go' }, { label: 'Remove this section', value: 'clear', cls: 'stop' }, { label: 'Cancel', value: 'cancel' }],
  });
  if (res.button === 'cancel' || (res.button === 'save' && !res.text)) return;
  const P = state.property;
  if (res.button === 'clear') P.sections = P.sections.filter((s) => s.id !== sec.id);
  else P.sections = P.sections.map((s) => (s.id === sec.id ? { ...s, name: res.text.slice(0, 40) } : s));
  await saveProperty();
  refreshRideMap();
  renderProperty();
  toast(res.button === 'clear' ? 'Section removed. The trail itself is untouched.' : `Section renamed: ${res.text.slice(0, 40)}`, 4000);
}

// ---- drawing the boundary ----

/** Remember the corners as they are, so the next change can be undone. */
function landKeep() {
  prop.undo.push(prop.draft.map((c) => c.slice()));
  if (prop.undo.length > 60) prop.undo.shift();
}
function landUndo() {
  if (!prop.undo.length) return;
  prop.draft = prop.undo.pop();
  renderProperty();
}
function landTap(lat, lon) {
  const d = prop.draft;
  landKeep();
  // A tap on a side of the shape puts a new corner into that side; anywhere else is the next corner in order.
  if (d.length >= 3) {
    const near = nearestOnLine(d, lat, lon, true);
    if (near && near.dist <= propMap.metres(16)) { d.splice(near.i + 1, 0, r6([lat, lon])); renderProperty(); return; }
  }
  d.push(r6([lat, lon]));
  renderProperty();
}
function landHere() {
  const spot = spotNow();
  if (!spot) return;
  landKeep();
  prop.draft.push(r6([spot.fix.lat, spot.fix.lon]));
  renderProperty();
  propMap.center();
  propMap.setFollow(false);
  toast(`Corner ${prop.draft.length} is where you are standing (GPS good to about ${Math.round(spot.fix.acc)} m here).`, 5000);
}
async function landFromWalk() {
  const rides = doneRides().filter((r) => (state.tracks.get(r.id) ?? []).length).sort((a, b) => b.startedAt - a.startedAt).slice(0, 10);
  if (!rides.length) { toast('No saved walks yet. Walk the edge of your land with START on the Record tab, then come back.', 6000); return; }
  const label = (r) => `${rideName(r)} · ${fmtDate(r.startedAt)}`;
  const res = await ask({
    title: 'Which walk went around the edge?',
    body: 'Its line becomes your boundary, and its bends become corners that you can then move or take out. The walk itself is not changed.',
    chips: rides.map(label), pick: true, focus: false,
    buttons: [{ label: 'Cancel', value: 'cancel' }],
  });
  const ride = res.button === 'chip' ? rides.find((r) => label(r) === res.text) : null;
  if (!ride) return;
  const corners = cornersFromWalk(state.tracks.get(ride.id)).map(r6);
  if (corners.length < 3) { toast('That walk is too short to make a boundary.', 4500); return; }
  landKeep();
  prop.draft = corners;
  renderProperty();
  propMap.fit(['land']);
  toast(`${corners.length} corners taken from that walk. Drag any that are off, then press DONE.`, 6000);
}
async function landDone() {
  if (prop.draft.length < 3) return;
  state.property.boundary = prop.draft.map(r6);
  await saveProperty();
  const said = landText(state.property.boundary);
  endPropWork();
  toast(`Boundary saved: ${said}`, 6000);
}
async function landCancel() {
  const saved = JSON.stringify(state.property.boundary ?? []);
  if (JSON.stringify(prop.draft) !== saved) {
    const res = await ask({
      title: 'Leave without saving?', body: 'The corners you changed just now will be forgotten.', focus: false,
      buttons: [{ label: 'Keep drawing', value: 'cancel', cls: 'go' }, { label: 'Leave', value: 'yes', cls: 'stop' }],
    });
    if (res.button !== 'yes') return;
  }
  endPropWork();
}

// ---- trail systems: choosing one to work on, making one, moving walks between them (1.85f) ----
//
// Until 1.85f a trail system other than home came into being only when START was pressed more than 5 km from every
// known trail (whichSystem). Here one is made on purpose, for trails found anywhere, and saved walks are moved in or out.

function showSystem(name) {
  settings.viewSystem = name && knownSystems().some((s) => !s.home && s.name === name) ? name : null;
  saveSettings();
  state.network = null;
  state.focusRide = state.focusSeg = null;
  prop.focus = null;
  refreshRideMap();
  if (state.view === 'prop') renderProperty(true);
  if (state.view === 'net') { renderRides(); renderNetwork(true); }
}

async function chooseEditSystem() {
  const systems = knownSystems(), now = systemName();
  const res = await ask({
    title: 'Which trail system?',
    body: 'The editor works on one trail system at a time. My trails shows the same one.',
    focus: false,
    buttons: [
      ...systems.map((s) => ({ label: `${s.name}${s.home ? ' (home)' : ` (${PLACES[s.place] ?? 'trail system'})`}`, value: `sys:${s.name}`, cls: s.name === now ? 'go' : 'ghost' })),
      { label: 'Cancel', value: 'cancel' },
    ],
  });
  if (!res.button.startsWith('sys:')) return;
  const pick = systems.find((s) => `sys:${s.name}` === res.button);
  showSystem(pick.home ? null : pick.name);
}

async function newSystem() {
  const kind = await ask({
    title: 'A new trail system',
    body: `For trails that are not part of ${homeName()}: ones you found, a park, a walk in town. It gets its own map, its own trail names and its own sharing.\n\nWhat kind of place is it?`,
    focus: false,
    buttons: [
      { label: 'A TRAIL SYSTEM', value: 'trail', cls: 'go' },
      { label: 'A PARK OR PUBLIC TRAIL', value: 'park', cls: 'info' },
      { label: 'AN URBAN WALK', value: 'urban', cls: 'info' },
      { label: 'Cancel', value: 'cancel' },
    ],
  });
  if (!PLACES[kind.button]) return;
  const named = await ask({
    title: `Name this ${PLACES[kind.button]}`,
    body: 'The name of the whole system. Its trails are named one by one afterwards.',
    input: { placeholder: kind.button === 'urban' ? 'e.g. Merrickville village loop' : kind.button === 'park' ? 'e.g. Limerick Forest' : 'e.g. Camp trails' },
    buttons: [{ label: 'SAVE', value: 'save', cls: 'go' }, { label: 'Cancel', value: 'cancel' }],
  });
  if (named.button !== 'save' || !named.text) return;
  const name = named.text.slice(0, 60);
  if (name === ONE_OFF || knownSystems().some((s) => s.name.toLowerCase() === name.toLowerCase())) { toast(`A trail system is already called ${name}. Pick a different name.`, 5000); return; }
  state.edits.systems.push({ id: newSystemId(), name, place: kind.button });
  await saveEdits();
  showSystem(name);
  const others = doneRides().length;
  const how = await ask({
    title: `${name} is made`,
    body: 'It has no trails yet. Trails come from recorded walks and rides. How do you want to start?',
    focus: false,
    buttons: [
      { label: 'MY NEXT WALK STARTS IT', value: 'next', cls: 'go' },
      ...(others ? [{ label: 'BRING IN WALKS I ALREADY SAVED', value: 'bring', cls: 'info' }] : []),
      { label: 'Later', value: 'cancel' },
    ],
  });
  if (how.button === 'next') {
    settings.nextSystem = name;
    saveSettings();
    renderProperty();
    toast(`The next walk or ride you START goes into ${name}, wherever you are.`, 7000);
  } else if (how.button === 'bring') await bringWalks();
}

/** File a saved outing under another trail system. Only where it is filed changes: the recording is untouched. */
async function fileWalk(ride, sys) {
  if (sys.home) { delete ride.system; delete ride.place; } else Object.assign(ride, { system: sys.name, place: sys.place ?? 'trail' });
  await db.put('rides', ride);
  state.network = null;
  state.lastKml = null;
  syncSoon();
  shareMapSoon();
  shareSystemSoon();
}

async function moveWalk(ride) {
  if (ride === state.current) return;
  const now = ride.system ?? null, others = knownSystems().filter((s) => (s.home ? null : s.name) !== now);
  if (!others.length) { toast('There is no other trail system yet. Make one with NEW TRAIL SYSTEM.', 6000); return; }
  const res = await ask({
    title: `Move "${rideName(ride)}"`,
    body: 'Which trail system does it belong to? Its trails then count there and no longer here.',
    focus: false,
    buttons: [...others.map((s) => ({ label: `${s.name}${s.home ? ' (home)' : ''}`, value: `sys:${s.name}`, cls: 'ghost' })), { label: 'Cancel', value: 'cancel' }],
  });
  const to = others.find((s) => `sys:${s.name}` === res.button);
  if (!to) return;
  await fileWalk(ride, to);
  refreshRideMap();
  renderProperty(true);
  toast(`Moved to ${to.name}.`, 4000);
}

/** Pick saved outings from the other trail systems, one after another, to file under the one being worked on. */
async function bringWalks() {
  const here = knownSystems().find((s) => (activeSystem() ? s.name === activeSystem() : s.home));
  let moved = 0;
  for (;;) {
    const list = doneRides().filter((r) => !inActiveSystem(r)).reverse();
    if (!list.length) { if (!moved) toast('Every saved walk is already in this trail system.', 5000); break; }
    const labels = list.map((r, i) => `${i + 1}. ${rideName(r)} · ${fmtDate(r.startedAt)} · ${fmtDist(distOf(r))} · now in ${r.system ?? homeName()}`);
    const res = await ask({
      title: `Bring a walk into ${here.name}`,
      body: `${moved ? `${moved} moved so far. ` : ''}Tap a walk or ride to move it here.`,
      chips: labels, pick: true, focus: false,
      buttons: [{ label: moved ? 'DONE' : 'Cancel', value: 'cancel', cls: moved ? 'go' : 'ghost' }],
    });
    const pick = res.button === 'chip' ? list[labels.indexOf(res.text)] : null;
    if (!pick) break;
    await fileWalk(pick, here);
    moved++;
  }
  if (moved) {
    refreshRideMap();
    renderProperty(true);
    toast(`${moved} walk${moved === 1 ? '' : 's'} moved into ${here.name}.`, 5000);
  }
}

async function removeSystem() {
  const name = activeSystem();
  if (!name || doneRides().some((r) => r.system === name)) return;
  const entry = state.edits.systems.find((s) => s.name === name), shared = entry && sysShareOf(entry.id);
  const res = await ask({
    title: `Remove ${name}?`,
    body: `It has no walks in it, so nothing recorded is lost.${shared ? ' Its shared map is taken out of the cloud, and its links stop working.' : ''}`,
    focus: false,
    buttons: [{ label: 'REMOVE IT', value: 'yes', cls: 'stop' }, { label: 'Keep it', value: 'cancel', cls: 'go' }],
  });
  if (res.button !== 'yes') return;
  if (shared) {
    try { await systemMap(cloud.code, entry.id, 'delete'); } catch (err) { toast(`Its shared map could not be taken out of the cloud (${err.message}). Try again with a signal.`, 7000); return; }
    sysShare.list = sysShare.list.filter((m) => m.sys !== entry.id);
  }
  state.edits.systems = state.edits.systems.filter((s) => s.name !== name);
  if (settings.nextSystem === name) delete settings.nextSystem;
  await saveEdits();
  showSystem(null);
  toast(`${name} is removed.`, 4000);
}

// ---- sharing one trail system by itself (1.85f) ----
//
// The home property's map is shared as before (below). Any other trail system is shared by itself: the app sends the
// cloud a small map of it (its recorded trails under their names, and its named sections), which gets a friends' link and
// a public link of its own (worker/index.js, "one trail system's own map"). Never walks, pins, photos or positions.

const sysShare = { known: false, busy: false, at: 0, list: [], error: null }; // list: [{ sys, code, pub, title }]
const sysShareOf = (id) => sysShare.list.find((m) => m.sys === id) ?? null;
const sysShareMode = (m) => (m?.pub ? 'public' : (m?.code ? 'friends' : 'private'));

async function loadSysShare(force = false) {
  if (!cloud.code || sysShare.busy || !navigator.onLine || (!force && Date.now() - sysShare.at < 60000)) return;
  sysShare.busy = true;
  try {
    sysShare.list = await systemMaps(cloud.code);
    sysShare.known = true;
    sysShare.error = null;
    sysShare.at = Date.now();
  } catch (err) {
    sysShare.error = err.message;
  }
  sysShare.busy = false;
  if (state.view === 'prop' && !prop.mode && activeSystem()) renderShareCard();
}

/** What the cloud is sent for one trail system: its map as KML, its sections, its name and roughly where it is; null with no trails. */
function systemPackage(name, id) {
  const viewing = settings.viewSystem;
  let segments;
  settings.viewSystem = name;
  state.network = null;
  try {
    computeNetwork();
    segments = state.network.segments;
  } finally {
    settings.viewSystem = viewing;
    state.network = null;
  }
  if (!segments.length) return null;
  const css = (TRAIL_COLORS[settings.color] ?? TRAIL_COLORS.orange).css, by = new Map();
  let s = Infinity, n = -Infinity, w = Infinity, e = -Infinity;
  for (const seg of segments) {
    const key = seg.named ?? 'Trail', line = by.get(key) ?? by.set(key, { name: key, color: css, parts: [] }).get(key);
    line.parts.push(seg.points.map((p) => [p.lat, p.lon]));
    for (const p of seg.points) { s = Math.min(s, p.lat); n = Math.max(n, p.lat); w = Math.min(w, p.lon); e = Math.max(e, p.lon); }
  }
  const r3 = (v) => Math.round(v * 1000) / 1000;
  return {
    kml: buildMapKml({ name, lines: [...by.values()], points: [] }),
    land: { names: {}, sections: state.property.sections.filter((x) => state.edits.secSys[x.id] === id), boundary: null },
    title: name, lat: r3((s + n) / 2), lon: r3((w + e) / 2),
  };
}

/** Send a trail system's map if it differs from the one last sent. @returns false when it has no trails yet */
async function uploadSystem(name, id, force = false) {
  const pack = systemPackage(name, id);
  if (!pack) return false;
  const text = JSON.stringify(pack);
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (Math.imul(h, 31) + text.charCodeAt(i)) | 0;
  const marks = readJson('tt-sys-up'), mark = `${text.length}:${h}`;
  if (!force && marks[id] === mark) return true;
  await systemMap(cloud.code, id, 'put', pack);
  localStorage.setItem('tt-sys-up', JSON.stringify({ ...marks, [id]: mark }));
  return true;
}

let sysTimer, sysQuiet = false;
/** While trail systems are shared: keep the cloud's copies in step with new trails, names, splits and sections. */
function shareSystemSoon() {
  if (!cloud.code || sysQuiet) return;
  clearTimeout(sysTimer);
  sysTimer = setTimeout(async () => {
    if (state.current || !navigator.onLine || $('dlg').open) return;
    if (!sysShare.known) await loadSysShare();
    const shared = sysShare.list.map((m) => (sysShareMode(m) === 'private' ? null : state.edits.systems.find((s) => s.id === m.sys))).filter(Boolean);
    if (!shared.length) return;
    for (const entry of shared) {
      try { await uploadSystem(entry.name, entry.id); } catch (err) { console.error(err); }
    }
    // the network was re-merged for the upload: draw the one on screen again, without setting this off once more
    sysQuiet = true;
    try {
      if (state.view === 'prop' && !prop.mode) renderProperty();
      else if (state.view === 'net') renderNetwork(false);
    } finally {
      sysQuiet = false;
    }
  }, 5000);
}

function renderSystemShareCard() {
  const name = activeSystem(), entry = state.edits.systems.find((s) => s.name === name), m = entry ? sysShareOf(entry.id) : null, mode = sysShareMode(m);
  let val, note, change = true;
  if (!cloud.code) {
    val = 'Private';
    note = 'This trail system is on this phone only. To share it with friends or make it public, first turn on cloud sync (My trails), which also keeps a safe copy.';
    change = false;
  } else if (!sysShare.known) {
    val = navigator.onLine ? (sysShare.error ? 'Could not check' : 'Checking…') : 'No signal';
    note = sysShare.error ? `The cloud did not answer (${sysShare.error}). Tap Change to try again.` : 'Asking the cloud who can see this trail system.';
  } else {
    val = { private: 'Private', friends: 'Shared with friends', public: 'Public' }[mode];
    note = {
      private: 'Only the phones on your own cloud sync have this trail system.',
      friends: 'Whoever you send the friends\' link to gets the map of this trail system: its trails and their names. Never your walks, pins, photos or where you are.',
      public: 'Anyone using this app nearby can find this trail system with "Find trails near me", and anyone who has the public link gets it: its trails and their names. Never your walks, pins, photos or where you are. The friends\' link works as well.',
    }[mode];
  }
  $('share-val').textContent = val;
  $('share-note').textContent = note;
  $('btn-share-change').hidden = !change;
  $('btn-share-friends').hidden = !change || !m?.code;
  $('btn-share-public').hidden = !change || !m?.pub;
  $('share-card').querySelector('.step').classList.toggle('done', sysShare.known);
}

async function changeSystemSharing() {
  const name = activeSystem();
  if (!cloud.code || !name) return;
  if (!navigator.onLine) { toast(NEEDS_SIGNAL, 5000); return; }
  await loadSysShare(true);
  if (!sysShare.known) { toast(`The cloud did not answer (${sysShare.error ?? 'no answer'}). Try again in a moment.`, 6000); return; }
  const id = await systemIdOf(name), cur = sysShareOf(id), now = sysShareMode(cur), cls = (m) => (m === now ? 'go' : 'ghost');
  const res = await ask({
    title: `Who can see ${name}?`,
    body: 'This is about the map of this one trail system: its trails, their names and its named sections. Your walks, pins, photos and where you are, are never part of it, and your other trail systems are not touched.\n\nThe green one is how it is now.',
    focus: false,
    buttons: [
      { label: 'PRIVATE: my family only', value: 'private', cls: cls('private') },
      { label: 'FRIENDS: people I send the link', value: 'friends', cls: cls('friends') },
      { label: 'PUBLIC: anyone nearby can find it', value: 'public', cls: cls('public') },
      { label: 'Cancel', value: 'cancel' },
    ],
  });
  const pick = res.button;
  if (pick === 'cancel' || pick === now) return;
  const sure = {
    public: [`Make ${name} public?`, 'It will be listed, by its name and roughly where it is, for anyone using this app nearby ("Find trails near me"). They, and anyone who has the public link, will be able to see its trails and their names. You can go back to private at any time; a map already on someone\'s phone stays there.', 'MAKE IT PUBLIC'],
    private: [`Make ${name} private?`, 'Both links stop working, for everyone who has them. A map already on someone\'s phone stays there but gets no more updates. Next time you share, new links are made.', 'MAKE IT PRIVATE'],
  }[pick];
  if (sure) {
    const ok = await ask({ title: sure[0], body: sure[1], focus: false, buttons: [{ label: sure[2], value: 'yes', cls: pick === 'public' ? 'warn' : 'go' }, { label: 'Cancel', value: 'cancel' }] });
    if (ok.button !== 'yes') return;
  }
  toast('One moment…', 20000);
  try {
    if (pick === 'private') {
      await systemMap(cloud.code, id, 'delete'); // the copy this app sent is taken out of the cloud, and its links with it
    } else {
      if (!(await uploadSystem(name, id, true))) { toast('There are no trails in it to share yet. Record a walk first, or bring one in.', 6000); renderProperty(); return; }
      await systemMap(cloud.code, id, 'links', { code: cur?.code ?? newSyncCode(), pub: pick === 'public' ? (cur?.pub ?? newSyncCode()) : null });
      syncSoon();
    }
    await loadSysShare(true);
    toast({ private: `${name} is private again.`, friends: 'Shared with friends. Use "Send the friends\' link" to send it.', public: `${name} is public. Use "Share the public link" to post it.` }[pick], 7000);
  } catch (err) {
    await loadSysShare(true);
    toast(`That did not work (${err.message}). Check the setting and try again.`, 8000);
  }
  renderProperty();
}

// ---- who can see the trails ----
//
// OWNER, 2026-12-03: "Ensure the owner has the ability to make the trail public, private or to share with friends."
//
// The thing shared is the TRAIL MAP: the trails, their names, the sections and the boundary. Never walks, pins, photos
// or positions. The cloud keeps two links for a family (worker/index.js, "the trail map"):
//   private  both links off: only the phones on the family's own cloud sync have the map
//   friends  the friends' link works: whoever is sent it
//   public   the public link works too: it is meant to be posted anywhere, and can be turned off without the friends' one
// Since 1.85c a public map is also listed for people nearby ("Find trails near me", further down); until then "public"
// meant only anyone who has the link.
// A family whose map is kept by its map computer (tools/push-map.mjs) shares that. Any other owner's map exists only as
// recordings on their phones, so their app sends a plain copy of it (ownMapKml) while sharing is on, and takes it away
// again when they go back to private.

const sharing = { known: false, busy: false, at: 0, state: null, error: null }; // state: { code, pub, sent }, or null = no map in the cloud
const sharingMode = () => (sharing.state?.pub ? 'public' : (sharing.state?.code ? 'friends' : 'private'));
/** True when the trail map on this phone came from someone else's link: it is theirs to share, not this phone's. */
const mapIsBorrowed = () => !!localStorage.getItem('tt-map-code') && !!state.ref;

async function loadSharing(force = false) {
  if (!cloud.code || sharing.busy || !navigator.onLine || (!force && Date.now() - sharing.at < 60000)) return;
  sharing.busy = true;
  try {
    sharing.state = await mapSharing(cloud.code);
    sharing.known = true;
    sharing.error = null;
    sharing.at = Date.now();
    // remembered, so that a map sent by this app is kept up to date without asking the cloud each time
    if (sharing.state?.sent && sharingMode() !== 'private') localStorage.setItem('tt-map-sent', '1'); else localStorage.removeItem('tt-map-sent');
    await listOwnPlace();
  } catch (err) {
    sharing.error = err.message;
  }
  sharing.busy = false;
  if (state.view === 'prop' && !prop.mode) renderShareCard();
}

function renderShareCard() {
  if (!$('share-card')) return;
  if (activeSystem()) { renderSystemShareCard(); return; } // another trail system is shared by itself
  const mode = sharingMode();
  let val, note, change = true;
  if (mapIsBorrowed()) {
    val = 'Shared with you';
    note = 'The trail map on this phone was shared with you by its owner, so who else sees it is theirs to decide.';
    change = false;
  } else if (!cloud.code) {
    val = 'Private';
    note = 'Your trails are on this phone only. To share them with friends or make them public, first turn on cloud sync (My trails), which also keeps a safe copy.';
    change = false;
  } else if (!sharing.known) {
    val = navigator.onLine ? (sharing.error ? 'Could not check' : 'Checking…') : 'No signal';
    note = sharing.error ? `The cloud did not answer (${sharing.error}). Tap Change to try again.` : 'Asking the cloud who can see your trail map.';
  } else {
    val = { private: 'Private', friends: 'Shared with friends', public: 'Public' }[mode];
    note = {
      private: 'Only the phones on your own cloud sync have your trail map.',
      friends: 'Whoever you send the friends\' link to gets your trail map: the trails, their names and your boundary. Never your walks, pins, photos or where you are.',
      public: 'Anyone using this app near your trails can find your trail map with "Find trails near me", and anyone who has the public link gets it: the trails, their names and your boundary. Never your walks, pins, photos or where you are. The friends\' link works as well.',
    }[mode];
  }
  $('share-val').textContent = val;
  $('share-note').textContent = note;
  $('btn-share-change').hidden = !change;
  $('btn-share-friends').hidden = !change || !sharing.state?.code;
  $('btn-share-public').hidden = !change || !sharing.state?.pub;
  $('share-card').querySelector('.step').classList.toggle('done', sharing.known);
}

/** A plain copy of this owner's trail map, for the cloud to hand to the people it is shared with; null if there are no trails. */
function ownMapKml() {
  // the property is the home trail system, whichever one My trails happens to be looking at
  const viewing = settings.viewSystem;
  if (viewing) { settings.viewSystem = null; state.network = null; }
  let segments;
  try {
    if (!state.network) computeNetwork();
    segments = state.network.segments;
  } finally {
    if (viewing) { settings.viewSystem = viewing; state.network = null; }
  }
  const css = (TRAIL_COLORS[settings.color] ?? TRAIL_COLORS.orange).css;
  const lines = [
    // the map's lines under their stored names: the names in use travel separately, with the sections and the boundary
    ...(state.refKept?.lines ?? []).map((l) => ({ name: l.name, color: l.color, parts: l.parts })),
    ...segments.filter((s) => !s.ref).map((s) => ({ name: s.named ?? 'Trail', color: css, parts: [s.points.map((p) => [p.lat, p.lon])] })),
  ];
  return lines.length ? buildMapKml({ name: homeName(), lines, points: state.refKept?.points ?? [] }) : null;
}

/** Send the map if it differs from the one last sent. @returns false when there are no trails to send yet */
async function uploadOwnMap() {
  const text = ownMapKml();
  if (!text) return false;
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (Math.imul(h, 31) + text.charCodeAt(i)) | 0;
  const mark = `${text.length}:${h}`;
  if (localStorage.getItem('tt-map-up') === mark) return true;
  await sendMap(cloud.code, text);
  localStorage.setItem('tt-map-up', mark);
  return true;
}

let shareTimer;
/** While a map sent by this app is being shared: keep the cloud's copy in step with new trails and new names. */
function shareMapSoon() {
  if (!cloud.code || !localStorage.getItem('tt-map-sent') || mapIsBorrowed()) return;
  clearTimeout(shareTimer);
  shareTimer = setTimeout(() => {
    if (state.current || !navigator.onLine) return;
    uploadOwnMap().catch((err) => console.error(err));
  }, 4000);
}

async function changeSharing() {
  if (!cloud.code || mapIsBorrowed()) return;
  if (!navigator.onLine) { toast(NEEDS_SIGNAL, 5000); return; }
  if (!sharing.known) {
    await loadSharing(true);
    if (!sharing.known) { toast(`The cloud did not answer (${sharing.error ?? 'no answer'}). Try again in a moment.`, 6000); return; }
  }
  const now = sharingMode(), cls = (m) => (m === now ? 'go' : 'ghost');
  const res = await ask({
    title: 'Who can see your trails?',
    body: 'This is about your trail map: the trails, their names, the sections and your boundary. Your walks, pins, photos and where you are, are never part of it.\n\nThe green one is how it is now.',
    focus: false,
    buttons: [
      { label: 'PRIVATE: my family only', value: 'private', cls: cls('private') },
      { label: 'FRIENDS: people I send the link', value: 'friends', cls: cls('friends') },
      { label: 'PUBLIC: anyone nearby can find it', value: 'public', cls: cls('public') },
      { label: 'Cancel', value: 'cancel' },
    ],
  });
  const pick = res.button;
  if (pick === 'cancel' || pick === now) return;
  const sure = {
    public: ['Make your trail map public?', 'Your trail map will be listed, by its name and roughly where it is, for anyone using this app nearby ("Find trails near me"). They, and anyone who has the public link, will be able to see your trails, their names and your boundary. You can go back to private at any time; a map already on someone\'s phone stays there.', 'MAKE IT PUBLIC'],
    private: ['Make your trail map private?', 'Both links stop working, for everyone who has them. A map already on someone\'s phone stays there but gets no more updates. Next time you share, new links are made.', 'MAKE IT PRIVATE'],
  }[pick];
  if (sure) {
    const ok = await ask({ title: sure[0], body: sure[1], focus: false, buttons: [{ label: sure[2], value: 'yes', cls: pick === 'public' ? 'warn' : 'go' }, { label: 'Cancel', value: 'cancel' }] });
    if (ok.button !== 'yes') return;
  }
  toast('One moment…', 20000);
  try {
    if (pick === 'private') {
      if (sharing.state) await mapSharing(cloud.code, { code: null, pub: null });
      if (sharing.state?.sent) await sendMap(cloud.code, null); // the copy this app sent is taken out of the cloud again
      localStorage.removeItem('tt-map-up');
      localStorage.removeItem('tt-map-sent');
      localStorage.removeItem('tt-map-place');
    } else {
      if (!sharing.state || sharing.state.sent) {
        localStorage.removeItem('tt-map-up');
        if (!(await uploadOwnMap())) { toast('There are no trails to share yet. Record a walk first.', 6000); return; }
      }
      const cur = await mapSharing(cloud.code);
      if (!cur) throw new Error('the cloud has no map to share');
      await mapSharing(cloud.code, { code: cur.code ?? newSyncCode(), pub: pick === 'public' ? (cur.pub ?? newSyncCode()) : null });
      localStorage.removeItem('tt-map-place'); // a public map is listed for people nearby: loadSharing sends its name and place
      syncSoon(); // so the names, sections and boundary that go with the map are in the cloud too
    }
    await loadSharing(true);
    toast({ private: 'Your trail map is private again.', friends: 'Shared with friends. Use "Send the friends\' link" to send it.', public: 'Your trail map is public. Use "Share the public link" to post it.' }[pick], 7000);
  } catch (err) {
    await loadSharing(true);
    toast(`That did not work (${err.message === 'kept' ? 'the cloud refused the map' : err.message}). Check the setting and try again.`, 8000);
  }
  renderShareCard();
}

// ---- find trails near me; someone else's map beside your own (1.85c) ----
//
// The owner, 2026-12-05: "an option to find other public or friend shared trails if you aren't close to them"; asked
// whether public maps should be findable by anyone nearby in the app, he chose "Yes, build it" (2026-12-07).
//   - An owner who chooses PUBLIC is listed: the app tells the cloud what the map is called and roughly where it is
//     (ownPlace, to about 100 m). Private and friends-only maps are never listed.
//   - FIND TRAILS NEAR ME (My trails) asks the cloud for public maps within 150 km of the phone (its position rounded to
//     about a kilometre, not kept), and adds the maps this phone was sent by link.
//   - The one picked is drawn beside the phone's own trails (state.visit, kv 'visit'), one at a time, until removed.

/** Where this owner's trails are, for the list of public maps: the middle of the boundary, else of the map, else of the walks. */
function ownPlace() {
  let pts = state.property.boundary ?? [];
  if (!pts.length) pts = (state.refKept?.lines ?? []).flatMap((l) => l.parts.flat());
  if (!pts.length) pts = doneRides().filter((r) => !r.system).flatMap((r) => (state.tracks.get(r.id) ?? []).flat().map((p) => [p.lat, p.lon]));
  if (!pts.length) return null;
  let s = Infinity, n = -Infinity, w = Infinity, e = -Infinity;
  for (const p of pts) { s = Math.min(s, p[0]); n = Math.max(n, p[0]); w = Math.min(w, p[1]); e = Math.max(e, p[1]); }
  const r3 = (v) => Math.round(v * 1000) / 1000;
  return { title: homeName(), lat: r3((s + n) / 2), lon: r3((w + e) / 2) };
}
/** While the map is public: keep its name and place in the cloud's list in step (a renamed property, a first boundary). */
async function listOwnPlace() {
  if (sharingMode() !== 'public' || mapIsBorrowed()) return;
  const place = ownPlace();
  if (!place) return;
  const mark = `${place.title}|${place.lat}|${place.lon}`;
  if (localStorage.getItem('tt-map-place') === mark) return;
  try {
    await mapSharing(cloud.code, { place });
    localStorage.setItem('tt-map-place', mark);
  } catch (err) {
    console.error(err);
  }
}

const COMPASS8 = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
function wayTo(from, to) {
  const rad = Math.PI / 180;
  const y = Math.sin((to.lon - from.lon) * rad) * Math.cos(to.lat * rad);
  const x = Math.cos(from.lat * rad) * Math.sin(to.lat * rad) - Math.sin(from.lat * rad) * Math.cos(to.lat * rad) * Math.cos((to.lon - from.lon) * rad);
  return COMPASS8[Math.round(((Math.atan2(y, x) / rad + 360) % 360) / 45) % 8];
}

function redrawVisit() {
  refreshRideMap();
  if (state.view === 'net') renderNetwork(false); else renderVisitBar();
}
function renderVisitBar() {
  if (!$('visit-bar')) return; // an older page with this newer script
  const v = state.visit;
  $('visit-bar').hidden = !v;
  if (!v) return;
  $('visit-name').textContent = v.name;
  $('visit-note').textContent = v.from === 'link' ? 'A trail map you were sent. It is drawn beside your own trails.' : 'A public trail map. It is drawn beside your own trails.';
}

/** Fetch another owner's map by its link code and draw it beside this phone's own. @returns true if it is now shown */
async function showVisit(entry) {
  toast('Fetching the trail map…', 20000);
  const map = await fetchMap({ mapCode: entry.code });
  if (!map) { toast('That trail map could not be fetched. Its owner may have made it private, or there is no signal.', 8000); return false; }
  let ref;
  try { ref = parseKml(map.reference); } catch { ref = null; }
  const first = ref?.lines.find((l) => l.parts[0]?.length)?.parts[0][0];
  if (!first) { toast('That trail map has no trails in it yet.', 6000); return false; }
  state.visit = { code: entry.code, name: entry.title || ref.name || 'Trail map', ver: map.ver, ref, land: map.land ? cleanProperty(map.land) : null, from: entry.from, lat: first[0], lon: first[1] };
  await db.put('kv', state.visit, 'visit');
  // remembered, so that a map sent by link is offered again under FIND TRAILS NEAR ME after it is taken off the map
  const known = ((await db.get('kv', 'visits')) ?? []).filter((k) => k.code !== entry.code);
  known.unshift({ code: entry.code, title: state.visit.name, lat: first[0], lon: first[1], from: entry.from });
  await db.put('kv', known.slice(0, 30), 'visits');
  showView('net');
  redrawVisit();
  netMap.setFollow(false);
  netMap.fit(['visit']);
  toast(`${state.visit.name} is on your map now, beside your own trails. "Remove" under the map takes it off again.`, 8000);
  return true;
}
async function stopVisit() {
  if (!state.visit) return;
  const name = state.visit.name;
  state.visit = null;
  await db.del('kv', 'visit');
  redrawVisit();
  toast(`${name} is off your map. Find it again with FIND TRAILS NEAR ME.`, 6000);
}
/** A newer copy of the map being visited, if its owner changed it. Quietly: a failure leaves the one on the phone. */
async function refreshVisit() {
  const v = state.visit;
  if (!v || !navigator.onLine || state.current) return;
  const map = await fetchMap({ mapCode: v.code }, v.ver);
  if (!map || state.visit !== v) return;
  try {
    state.visit = { ...v, ver: map.ver, ref: parseKml(map.reference), land: map.land ? cleanProperty(map.land) : null };
    await db.put('kv', state.visit, 'visit');
    redrawVisit();
  } catch (err) {
    console.error(err);
  }
}

async function findTrails() {
  if (!navigator.onLine) { toast(NEEDS_SIGNAL, 5000); return; }
  const spot = spotNow();
  if (!spot) return;
  if (!localStorage.getItem('tt-near-ok')) {
    const ok = await ask({
      title: 'Find trails near you?',
      body: 'The app asks the Seeley cloud for public trail maps near where you are now. Your position is rounded to about a kilometre for this, and it is not kept.\n\nMaps that friends sent you by link are listed too.',
      focus: false,
      buttons: [{ label: 'FIND TRAILS', value: 'yes', cls: 'go' }, { label: 'Cancel', value: 'cancel' }],
    });
    if (ok.button !== 'yes') return;
    localStorage.setItem('tt-near-ok', '1');
  }
  toast('Looking…', 20000);
  let found = [], failed = null;
  try { found = await findMaps(spot.fix.lat, spot.fix.lon); } catch (err) { failed = err.message; }
  toast('', 1);
  if (!sysShare.known) await loadSysShare();
  const mine = new Set([sharing.state?.pub, sharing.state?.code, localStorage.getItem('tt-map-code'), ...sysShare.list.flatMap((m) => [m.pub, m.code])].filter(Boolean));
  const sent = ((await db.get('kv', 'visits')) ?? []).filter((k) => k.from === 'link');
  const list = [
    ...sent.map((k) => ({ ...k, km: haversine(spot.fix.lat, spot.fix.lon, k.lat, k.lon) / 1000, tag: 'sent to you' })),
    ...found.filter((m) => !sent.some((k) => k.code === m.code)).map((m) => ({ ...m, from: 'public', tag: 'public' })),
  ].filter((m) => !mine.has(m.code)).sort((a, b) => a.km - b.km);
  const far = (m) => (m.km < 1 ? 'under 1 km away' : `${m.km < 10 ? m.km.toFixed(1) : Math.round(m.km)} km ${wayTo(spot.fix, m)}`);
  const label = (m, i) => `${i + 1}. ${m.title} · ${far(m)}${m.from === 'link' ? ' · sent to you' : ''}${state.visit?.code === m.code ? ' · on your map now' : ''}`;
  const labels = list.map(label);
  const res = await ask({
    title: list.length ? 'Trails near you' : 'No trails found near you',
    body: (failed ? `The cloud could not be asked for public maps (${failed}). ` : '')
      + (list.length ? 'Tap one to put it on your map, beside your own trails. One is shown at a time.'
        : 'There are no public trail maps within 150 km of you yet, and no maps have been sent to this phone by link.\n\nAn owner makes a map public on the Editor tab, under "Who can see your trails".'),
    chips: labels, pick: true, focus: false,
    buttons: [...(state.visit ? [{ label: `Take ${state.visit.name} off my map`, value: 'off' }] : []), { label: list.length ? 'Cancel' : 'OK', value: 'cancel' }],
  });
  if (res.button === 'off') { await stopVisit(); return; }
  const pick = res.button === 'chip' ? list[labels.indexOf(res.text)] : null;
  if (pick) await showVisit({ code: pick.code, title: pick.title, from: pick.from });
}
$('btn-near')?.addEventListener('click', findTrails);
$('btn-visit-off')?.addEventListener('click', stopVisit);

if ($('btn-share-change')) {
  $('btn-share-change').addEventListener('click', () => (activeSystem() ? changeSystemSharing() : changeSharing()));
  // the links of whatever the editor is working on: the home property's map, or another trail system's own
  const linksNow = () => {
    if (!activeSystem()) return sharing.state;
    const entry = state.edits.systems.find((s) => s.name === activeSystem());
    return entry ? sysShareOf(entry.id) : null;
  };
  $('btn-share-friends').addEventListener('click', () => {
    const code = linksNow()?.code;
    if (!code) return;
    shareMessage({ title: `${systemName()}: trail map`, text: 'Open this to get our trail map in the Seeley Trail Tracker app. Please keep the link to yourself.', url: `${SHARE_URL}#trailmap=${code}` },
      'Copied. Paste it into a message to your friend.');
  });
  $('btn-share-public').addEventListener('click', () => {
    const pub = linksNow()?.pub;
    if (!pub) return;
    shareMessage({ title: `${systemName()}: trail map`, text: `The trail map of ${systemName()}, in the Seeley Trail Tracker app.`, url: `${SHARE_URL}#trailmap=${pub}` },
      'Copied. Paste it wherever you want to post it.');
  });
}

if (propMap) {
  propMap.follow = false;
  propMap.onTap = (lat, lon) => {
    if (prop.mode === 'land') { landTap(lat, lon); return; }
    if (prop.mode === 'sec') { sectionTap(lat, lon); return; }
    if (prop.mode === 'cut') { cutTap(lat, lon); return; }
    if (prop.mode === 'join') { joinTap(lat, lon); return; }
    const hit = trailNear(lat, lon, tapReach());
    if (!hit) { if (prop.focus) { prop.focus = null; renderProperty(); } return; }
    prop.focus = hit.trail.key;
    renderProperty();
    trailSheet(hit.trail, { lat, lon }, hit.part);
  };
  propMap.onHandleMove = (i, lat, lon, done) => {
    if (prop.mode !== 'land' || !prop.draft[i]) return;
    if (!prop.moving) { landKeep(); prop.moving = true; }
    prop.draft[i] = r6([lat, lon]);
    if (done) prop.moving = false;
    renderProperty();
  };
  propMap.onHandleTap = (i) => {
    if (prop.mode !== 'land' || !prop.draft[i]) return;
    landKeep();
    prop.draft.splice(i, 1);
    renderProperty();
  };
  $('prop-in').addEventListener('click', () => propMap.zoom(1.5));
  $('prop-out').addEventListener('click', () => propMap.zoom(1 / 1.5));
  $('prop-fit').addEventListener('click', () => { if (!propMap.fit(propFit())) propMap.fit(); });
  $('prop-me').addEventListener('click', () => {
    if (!spotNow()) return;
    propMap.center();
    propMap.setFollow(false); // show where I am once; the map then stays put for tapping
  });
  $('btn-prop-name').addEventListener('click', async () => {
    await askSystemName(); // the system being worked on: the home property, or another trail system
    renderProperty();
  });
  $('btn-ed-sys')?.addEventListener('click', chooseEditSystem);
  $('btn-ed-new')?.addEventListener('click', newSystem);
  $('btn-ed-bring')?.addEventListener('click', bringWalks);
  $('btn-ed-remove')?.addEventListener('click', removeSystem);
  $('ed-walks')?.addEventListener('click', (e) => {
    const ride = state.rides.find((r) => String(r.id) === e.target.closest('li')?.dataset.ride);
    if (ride && e.target.closest('[data-act=move]')) moveWalk(ride);
  });
  $('ed-hidden')?.addEventListener('click', async (e) => {
    const id = e.target.closest('li')?.dataset.gone;
    if (!id || !e.target.closest('[data-act=back]')) return;
    state.edits.hidden = state.edits.hidden.filter((h) => h.id !== id);
    await saveEdits();
    shareSystemSoon();
    refreshRideMap();
    renderProperty();
    toast('Put back on the trail system.', 3500);
  });
  $('btn-land-draw').addEventListener('click', () => {
    prop.mode = 'land';
    prop.draft = (state.property.boundary ?? []).map((c) => c.slice());
    prop.undo = [];
    prop.focus = null;
    renderProperty();
  });
  $('btn-land-clear').addEventListener('click', async () => {
    const res = await ask({
      title: 'Remove your boundary?',
      body: `The boundary you drew is removed from this app on every phone that shares your cloud sync.${(state.ref?.lines ?? []).some(isLandLine) ? ' The one on your trail map is shown again.' : ''}`,
      focus: false,
      buttons: [{ label: 'Keep it', value: 'cancel', cls: 'go' }, { label: 'Remove', value: 'yes', cls: 'stop' }],
    });
    if (res.button !== 'yes') return;
    state.property.boundary = null;
    await saveProperty();
    refreshRideMap();
    renderProperty();
  });
  $('prop-trails').addEventListener('click', (e) => {
    const li = e.target.closest('li');
    if (!li) return;
    if (li.dataset.sec) { if (e.target.closest('button')) changeSection(state.property.sections.find((s) => s.id === li.dataset.sec)); return; }
    const t = prop.trails.find((x) => x.key === li.dataset.trail);
    if (!t) return;
    if (e.target.closest('[data-act=name]')) { prop.focus = t.key; renderProperty(); trailSheet(t); return; }
    // a tap on the row shows that trail on the map (again: back to everything)
    prop.focus = prop.focus === t.key ? null : t.key;
    renderProperty();
    if (prop.focus) propMap.fit(['pick']); else propMap.fit(propFit());
  });
}

// ---- navigation ---------------------------------------------------------------

function showView(view) {
  if (view !== 'net') state.focusRide = null;
  state.view = view;
  if (view === 'rides') view = state.view = 'net'; // the Saved screen is part of My trails since 1.39
  if (view === 'prop' && !$('view-prop')) view = state.view = 'net'; // an older page with this newer script
  for (const v of ['ride', 'net', 'prop', 'hunt', 'settings']) if ($(`view-${v}`)) $(`view-${v}`).hidden = v !== view;
  if (view === 'prop') renderProperty(true);
  for (const b of $('tabs').children) b.classList.toggle('active', b.dataset.view === view);
  if (view === 'net') renderRides();
  if (view === 'hunt') {
    if (game?.status === 'active' && tracker?.geo && !state.gpsWanted) startGps(); // a hunt needs to know where you are
    renderHunt();
    renderChallenges();
    refreshChallenges();
  }
  if (view === 'settings') { renderSettings(); renderWalkDare(); }
  if (view === 'net') renderCloud(); // Cloud sync is on the My trails screen
  if (view === 'net') {
    renderSettings();
    renderNetwork(true);
  }
}
$('tabs').addEventListener('click', (e) => {
  const view = e.target.closest('button')?.dataset.view;
  if (view) showView(view);
});

$('btn-start').addEventListener('click', startRide);
$('btn-finish').addEventListener('click', () => finishRide().catch((err) => {
  // Nothing is lost if this goes wrong: the points are already on the phone, and the app offers the outing again when reopened.
  try { updateRideUi(); } catch { /* the message below must show whatever went wrong */ }
  toast(`Could not finish: ${err?.message ?? err}. Your recording is safe; please press FINISH again.`, 9000);
}));

// ---- dark screen ---------------------------------------------------------------------
//
// A web app gets no GPS once the phone's screen is really off: Android and
// iPhone both cut it. So the app never lets the screen switch off while
// recording, and offers the next best thing: a black, touch-locked screen that
// can go in a pocket. On most phones black pixels use almost no power.

let lastTouch = Date.now();
const touched = () => { lastTouch = Date.now(); };
document.addEventListener('pointerdown', touched, true);

function enterDark() {
  if (!state.current || !$('pocket').hidden || $('dlg').open) return;
  $('pocket').hidden = false;
  updatePocket();
  // Full screen hides the phone's own bars and gestures where the browser allows it.
  try { document.documentElement.requestFullscreen?.({ navigationUI: 'hide' })?.catch(() => {}); } catch { /* not supported */ }
}

function leaveDark() {
  if ($('pocket').hidden) return;
  $('pocket').hidden = true;
  touched();
  if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
}

function updatePocket() {
  if ($('pocket').hidden) return;
  if (!state.current) { leaveDark(); return; }
  const stale = Date.now() - state.fixAt > 10000, weak = tracker.lastFix && tracker.lastFix.acc > settings.maxAcc;
  const label = tracker.state === 'paused' ? 'PAUSED' : stale ? 'NO GPS SIGNAL' : weak ? 'WEAK GPS' : 'RECORDING';
  $('pocket-state').textContent = label;
  $('pocket-state').classList.toggle('warn', label !== 'RECORDING');
  $('pocket-stats').textContent = `${fmtDist(tracker.dist)} · ${fmtClock(timeOf(state.current))}`;
}

// In the Android app the dark screen is the worse choice: the screen is really still on, so in a pocket the phone's own
// gestures can open the camera or another app over it. The power button turns the screen properly off and the app goes on
// recording (owner, 2026-11-29: "most times I put it in my pocket, something else is enabled when I pull it out").
$('btn-dark').addEventListener('click', async () => {
  if (!NATIVE || !state.current) { enterDark(); return; }
  const res = await ask({
    title: 'Press the power button instead',
    body: 'In this app you do not need the dark screen. Press the phone\'s power button and put it in your pocket: recording carries on with the screen really off, and nothing in your pocket can open the camera or anything else.\n\nThe dark screen leaves the screen on, so bumps in a pocket can still get through.',
    buttons: [{ label: 'OK, I\'LL USE THE POWER BUTTON', value: 'cancel', cls: 'go' }, { label: 'Dark screen anyway', value: 'dark' }],
  });
  if (res.button === 'dark') enterDark();
});

// Slide the knob most of the way across to get the screen back: a pocket does not do that by accident.
{
  const track = $('pocket-slide'), knob = $('pocket-knob');
  let startX = null, progress = 0;
  const reset = () => { startX = null; progress = 0; knob.style.transform = ''; };
  knob.addEventListener('pointerdown', (e) => {
    startX = e.clientX;
    try { knob.setPointerCapture(e.pointerId); } catch { /* the drag still works while the finger stays on the knob */ }
  });
  knob.addEventListener('pointermove', (e) => {
    if (startX == null) return;
    const max = track.clientWidth - knob.offsetWidth - 4;
    const dx = Math.min(max, Math.max(0, e.clientX - startX));
    progress = max > 0 ? dx / max : 0;
    knob.style.transform = `translateX(${dx}px)`;
  });
  knob.addEventListener('pointerup', () => {
    const done = progress > 0.8;
    reset();
    if (done) leaveDark();
  });
  knob.addEventListener('pointercancel', reset);
}

// Go dark by itself after a while without a touch, the way a screen normally times out.
setInterval(() => {
  if (!tracker || !state.current || !settings.autoDark || state.view !== 'ride' || NATIVE) return; // the Android app has the real screen-off instead
  if (Date.now() - lastTouch > settings.autoDark * 1000) enterDark();
}, 2000);
$('btn-pin').addEventListener('click', dropPin);
$('btn-pin-idle').addEventListener('click', dropPin);
$('btn-photo').addEventListener('click', () => takePhoto());
$('btn-photo-idle').addEventListener('click', () => takePhoto());
$('btn-pause').addEventListener('click', () => {
  const ride = state.current;
  if (!ride) return;
  // The stopwatch stops while the ride is on PAUSE.
  if (tracker.state === 'paused') {
    endPause(ride);
    tracker.resume();
  } else {
    ride.pausedAt = clockNow();
    tracker.pause();
  }
  db.put('rides', ride);
});
$('status').addEventListener('click', () => {
  if (NATIVE && tracker.error === 'denied') { openAppSettings().catch(() => {}); return; } // location was refused: the phone's settings are the only way back
  if (!state.gpsWanted) discloseLocation().then((ok) => { if (ok) startGps(); });
});

$('ride-in').addEventListener('click', () => rideMap.zoom(1.5));
$('ride-out').addEventListener('click', () => rideMap.zoom(1 / 1.5));
// One button for the two views (the owner, 2026-12-01: "the me and all buttons can be integrated as toggles so that we have
// one button instead of two"). Following me: a tap shows everything. Anything else (everything shown, or the map dragged
// about): a tap goes back to me and follows again. The button says which view is on. The old ALL button stays in the page,
// hidden, because a phone can briefly run an older copy of this script that still looks for it.
$('ride-center').addEventListener('click', () => {
  if (rideMap.follow && rideMap.fit()) return;
  if (!state.gpsWanted) startGps();
  rideMap.center();
});
if ($('ride-fit')) $('ride-fit').hidden = true;
function showMapView(following) {
  const b = $('ride-center');
  b.classList.toggle('on', following);
  b.setAttribute('aria-label', following ? 'Following me. Tap to show everything.' : 'Showing the map. Tap to centre on me and follow.');
  if ($('ride-view-icon')) $('ride-view-icon').textContent = following ? '\u25ce' : '\u2922';
  if ($('ride-view-what')) $('ride-view-what').textContent = following ? 'me' : 'all';
}
$('ride-walked').addEventListener('click', () => {
  settings.showWalked = !settings.showWalked;
  if (settings.showWalked) settings.showRef = true; // nothing to see without the map itself
  saveSettings();
  refreshRideMap();
  renderSettings();
  state.network = null;
  if (settings.showWalked && !state.current) rideMap.fit(['ref']); // show the whole map, unless a recording is following you
  toast(settings.showWalked
    ? 'Green: trails recorded with GPS. Dashes with no green: drawn from the old paper map only.'
    : 'GPS-recorded trails hidden', 6000);
});
// The PINS button (the owner, 2026-12-01: "a toggle in the app to show or hide photos and features to clean up the map
// aesthetics if desired"): pins and photos on, or off, on both maps. Hidden ones are all still there under My trails.
function shownPins() { return settings.showPins === false ? [] : state.pins; }
function renderPinsButton() {
  const b = $('ride-pins');
  if (!b) return; // an older page with this newer script
  b.hidden = false;
  b.classList.toggle('on', settings.showPins !== false);
  $('ride-pins-what').textContent = settings.showPins === false ? 'off' : 'on';
}
$('ride-pins')?.addEventListener('click', () => {
  settings.showPins = settings.showPins === false;
  saveSettings();
  renderPinsButton();
  rideMap.setPins(shownPins());
  netMap.setPins(shownPins());
  const count = state.pins.length;
  toast(settings.showPins === false ? `Pins and photos hidden (${count}). They are all still under My trails.` : `Pins and photos shown (${count}).`, 4000);
});
$('ride-show').addEventListener('click', () => {
  const now = RIDE_SHOW.includes(settings.rideShow) ? settings.rideShow : 'all';
  settings.rideShow = RIDE_SHOW[(RIDE_SHOW.indexOf(now) + 1) % RIDE_SHOW.length];
  saveSettings();
  refreshRideMap();
  const day = shownRides(settings.rideShow), n = day.length;
  // The day's figures. Not during a recording: there the map and FINISH must stay in reach, so the short message does.
  if (settings.rideShow === 'today' && !state.current && !$('dlg').open
    && doneRides().some((r) => new Date(r.startedAt).toDateString() === new Date().toDateString())) {
    $('toast').hidden = true;
    showToday();
    return;
  }
  // More than one today: say which colour is which, by who recorded it and when it started.
  const key = settings.rideShow === 'today' && n > 1 ? ` ${day.map((r, i) => `${dayColor(i, n).word}: ${r.by ? `${r.by}, ` : ''}${new Date(r.startedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`).join('; ')}`.replace(/\.?$/, '.') : '';
  const things = (k) => `${k} walk${k === 1 ? '' : 's'} or ride${k === 1 ? '' : 's'}`;
  toast(settings.rideShow === 'all' ? `Showing everything recorded so far (${things(n)}).`
    : settings.rideShow === 'today' ? (n ? `Showing today only (${things(n)}).${key}` : 'Showing today only: nothing recorded yet today.')
      : 'Showing the map only. Your walks and rides are hidden, not deleted.', key ? 9000 : 5000);
});
rideMap.onFollowChange = showMapView;
rideMap.onTap = (lat, lon) => { tapPin(rideMap, lat, lon); };
netMap.onTap = (lat, lon) => { tapPin(netMap, lat, lon); };
renderPhotoButtons();
$('net-in').addEventListener('click', () => netMap.zoom(1.5));
$('net-out').addEventListener('click', () => netMap.zoom(1 / 1.5));
$('net-fit').addEventListener('click', () => { if (!netMap.fit(['raw', 'merged'])) netMap.fit(); });
// ME on My trails (the owner, 2026-12-05: "a center button as well to go back to your present location"): the map goes to
// where you are, once, and then stays put for looking around. (An older page with this newer script has no such button.)
$('net-me')?.addEventListener('click', () => {
  const spot = spotNow();
  if (!spot) return;
  netMap.setPosition(spot.fix.lat, spot.fix.lon, spot.fix.acc, null, spot.fresh);
  netMap.center();
  netMap.setFollow(false);
});

// ---- an alarm when the app is pushed off the screen during a recording (web version) ----
//
// In a pocket the phone's own gestures can open something else (the camera, say) over the dark screen, and a web page
// cannot stop that: the recording then stands still and nobody notices until the phone comes out. So at that moment the
// phone buzzes with a notification that brings the app back when tapped. The Android app does not need it (it records in
// the background). It needs the phone's permission to notify, asked once at START.
const LEFT_TAG = 'tt-left';
const canAlarm = () => !NATIVE && !DEMO && 'Notification' in window && 'serviceWorker' in navigator;
function askLeaveAlarm() {
  if (!canAlarm() || Notification.permission !== 'default' || settings.alarmAsked) return;
  settings.alarmAsked = true;
  saveSettings();
  try { Notification.requestPermission()?.catch?.(() => {}); } catch { /* an old browser: no alarm */ }
}
async function leaveAlarm(on) {
  if (!canAlarm() || Notification.permission !== 'granted') return;
  try {
    const reg = await navigator.serviceWorker.ready;
    if (on) {
      await reg.showNotification('Recording has stopped: tap to get it back', {
        body: 'Something else came up on the screen, so GPS is not being recorded. Tap here to bring Seeley Trail Tracker back.',
        tag: LEFT_TAG, renotify: true, requireInteraction: true, vibrate: [600, 200, 600, 200, 600], icon: 'icons/icon-192.png',
      });
    } else for (const n of await reg.getNotifications({ tag: LEFT_TAG })) n.close();
  } catch { /* no alarm this time */ }
}

document.addEventListener('visibilitychange', () => {
  if (!tracker) return;
  if (document.visibilityState === 'hidden') {
    state.hiddenAt = Date.now();
    if (state.current && tracker.state === 'recording') leaveAlarm(true);
    // No position goes out while the app is in the background, except during a walk or ride that is being recorded:
    // the phone is then in a pocket with the screen off, and that is exactly when the family wants to see it (1.83).
    if (!state.current) share.pause();
    if (state.current) db.put('rides', state.current);
    else tracker.unwatch(); // save the battery when nothing is being recorded
    return;
  }
  leaveAlarm(false);
  share.resume();
  syncSoon();
  if (state.gpsWanted) tracker.watch();
  if (state.current) {
    setWake(true);
    const away = Date.now() - state.hiddenAt;
    if (away > 15000 && tracker.state === 'recording' && !NATIVE) {
      notice(`GPS was not recorded for ${fmtDur(away)} while the screen was off or another app was in front. If that stretch is on the trail map it is filled in as an estimate. The installed Android app keeps recording with the screen off.`);
    }
  } else if (Date.now() - update.checkedAt > 10 * 60000) {
    checkForUpdate(); // the app was brought back to the front: same check as when it opens
  }
});

setInterval(() => { if (tracker) { updateStats(); updateStatus(); } }, 2000);
setInterval(() => { if (tracker) { updateClock(); updateHuntLive(); } }, 1000); // the two stopwatches
setInterval(() => { if (tracker && settings.sharing !== 'private') renderPeople(); }, 10000); // drops people who have gone quiet

// ---- start-up -------------------------------------------------------------------

async function boot() {
  if (LEAVING) return;
  for (const [key, c] of Object.entries(TRAIL_COLORS)) $('color').add(new Option(c.label, key));
  await loadAll();
  if (OLD_HOME && !DEMO && await leaveOldHome()) return; // the app's new address is opening instead

  // The Android app's GPS keeps coming with the screen off. If it cannot be started, the app records the way the
  // web version does and says so (see nativeGeo).
  let geo = NATIVE ? nativeGeo((why) => {
    state.nativeGpsNote = why;
    if (why) notice(`Recording works, but keep the screen on this time: the phone's background GPS could not start (${why}).`);
    else if (state.current) notice('');
  }) : navigator.geolocation;
  if (NATIVE) {
    document.querySelector('.tips li').textContent = 'In this Android app, GPS keeps recording with the screen off or another app in front. A notification stays up while it does.';
    $('awake').closest('label').querySelector('small').textContent = 'Not needed in this Android app: it records with the screen off.';
  }
  if (DEMO) {
    geo = (await import('./demo.js')).createDemoGeo(state.ref);
    $('demo-flag').hidden = false;
  }
  // The GPS filters are tuned to what the ride is on: a walker is slower than a machine.
  const trackerSettings = () => ({ ...settings, kind: methodOf(state.current ?? { vehicle: settings.vehicle }).kind });
  tracker = new Tracker(trackerSettings, { fix: onFix, point: onPoint, status: updateRideUi }, geo);

  refreshRideMap();
  renderSettings();
  renderHunt(); // puts the HUNT pill back if a hunt was under way
  rideMap.fit();
  updateRideUi();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

  // Turn GPS on straight away if this site already has permission; otherwise wait for a tap.
  let granted = DEMO || (NATIVE && !!localStorage.getItem('tt-native-gps'));
  try { granted ||= (await navigator.permissions.query({ name: 'geolocation' })).state === 'granted'; } catch { /* not supported */ }
  if (granted) startGps();

  // Just restarted into a new version?
  if (readJson('tt-update-tried').version === VERSION) {
    localStorage.removeItem('tt-update-tried');
    toast(`Updated to version ${VERSION}`, 5000);
  }
  // Look for a newer version before anything else asks for attention: if there
  // is one, the app restarts here. With no signal this comes back at once, and
  // a slow connection is not allowed to hold things up for long.
  await Promise.race([checkForUpdate(), new Promise((resolve) => setTimeout(resolve, 4000))]);

  await recoverUnfinished();
  updateRideUi();
  if (!settings.userName) await askName(true);

  // Private by default: this connects to nothing unless the user has chosen to share.
  await applySharing();
  window.addEventListener('hashchange', checkInvite); // the link was tapped while the app was already open
  await checkInvite();
  await offerFamilySharing(); // once, and only on a phone that has family cloud sync and is still private
  runSync().then(refreshMap).then(refreshVisit, () => {}); // nothing unless cloud sync is on (or, for the map, a friend's map link was opened)
  refreshChallenges().then(checkInbox, () => {}); // nothing unless a challenge is under way or a friend has sent one
}

/** Opened from a friend's "add me" link (…#friend=CODE) or a hunt link (…#hunt=CODE)? Offer to add them, or open the hunt. */
async function checkInvite() {
  const hash = location.hash;
  const invite = /[#&]friend=([^&]+)/.exec(hash), hunt = /[#&]hunt=/.test(hash), map = /[#&]map=/.test(hash), sync = /[#&]sync=/.test(hash);
  const dared = /[#&]challenge=/.test(hash), trail = /[#&]trailmap=/.test(hash);
  if ((!invite && !hunt && !map && !sync && !dared && !trail) || $('dlg').open) return;
  history.replaceState(null, '', location.pathname + location.search);
  if (dared) await joinChallenge(hash);
  else if (trail) await joinMap(hash);
  else if (sync) {
    const moved = /[#&]moved=1/.test(hash);
    await joinSync(hash, moved);
    // Said once: the old home-screen icon still works (it brings you here), but this is the one to keep.
    if (moved && !INSTALLED && !localStorage.getItem('tt-moved-told')) {
      localStorage.setItem('tt-moved-told', '1');
      await ask({
        title: 'You are at the app\'s new home',
        body: `Everything came with you.\n\nTo finish, put this one on your home screen: ${IOS ? 'tap Share, then Add to Home Screen' : 'tap INSTALL at the top of the screen (or the browser menu, then Install app)'}. After that you can delete the old icon.`,
        buttons: [{ label: 'OK', value: 'cancel', cls: 'go' }],
      });
    }
  }
  else if (map) {
    const code = cleanTransferCode(hash);
    if (code) await sendToMap(code);
    else toast('That send link is not complete. Ask for a new one.', 5000);
  } else if (hunt) await joinHunt(hash);
  else await addFriend(decodeURIComponent(invite[1]));
}

boot().catch((err) => {
  console.error(err);
  notice(`The app could not start: ${err.message}`);
  // A version that cannot start must still be able to replace itself with a fixed one (it could not until 1.84e:
  // the update check came after the step that failed).
  checkForUpdate().catch(() => {});
});
