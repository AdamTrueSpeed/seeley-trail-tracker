// The trail editor's own record (1.85f): what a person decided about the trails their recordings make, kept apart from
// the recordings, which are never changed.
//
//   systems  trail systems made on purpose, each with an id that stays the same when it is renamed: [{ id, name, place }]
//   cuts     places where a recorded stretch is split in two, so each part can have a name: [[lat, lon]]
//   hidden   stretches taken off the trail system (a stray line, a wrong turn): [{ id, pts: [[lat, lon]] }]
//   secSys   which trail system a named section belongs to: { section id: system id } (none = the home system)
//
// A cut and a hidden stretch are kept by where they are on the ground, like the names given to stretches, so they find
// their stretch again however the network is re-merged. One stored value ('trailedit' in kv), shared through cloud sync.

import { haversine } from './geo.js';
import { nearestOnLine, lineLength } from './property.js';
import { overlapShare } from './reference.js';

const pair = (c) => Array.isArray(c) && c.length >= 2 && Number.isFinite(c[0]) && Number.isFinite(c[1]);
const PLACES = ['trail', 'urban', 'park', 'oneoff'];

/** What is kept, made safe to use whatever was stored or came from another phone. */
export function cleanEdits(e) {
  const seen = new Set(), names = new Set();
  const systems = (Array.isArray(e?.systems) ? e.systems : [])
    .filter((s) => s && typeof s.id === 'string' && /^[a-z0-9]{4,20}$/.test(s.id) && typeof s.name === 'string' && s.name.trim())
    .map((s) => ({ id: s.id, name: s.name.trim().slice(0, 60), place: PLACES.includes(s.place) ? s.place : 'trail' }))
    .filter((s) => !seen.has(s.id) && !names.has(s.name) && seen.add(s.id) && names.add(s.name));
  const cuts = (Array.isArray(e?.cuts) ? e.cuts : []).filter(pair).map((c) => [c[0], c[1]]).slice(0, 500);
  const hidden = (Array.isArray(e?.hidden) ? e.hidden : [])
    .filter((h) => h && Array.isArray(h.pts) && h.pts.length >= 2 && h.pts.every(pair))
    .map((h) => ({ id: String(h.id ?? `${h.pts[0][0]},${h.pts[0][1]}`), pts: h.pts.map((c) => [c[0], c[1]]) })).slice(0, 500);
  const secSys = {};
  if (e?.secSys && typeof e.secSys === 'object') {
    for (const k of Object.keys(e.secSys)) if (typeof e.secSys[k] === 'string' && seen.has(e.secSys[k])) secSys[k] = e.secSys[k];
  }
  return { systems, cuts, hidden, secSys };
}

/** A new id for a trail system: 8 letters and digits. */
export function newSystemId(random = Math.random) {
  let id = '';
  while (id.length < 8) id += Math.floor(random() * 36).toString(36);
  return id;
}

export const CUT_REACH = 6;   // a cut belongs to a stretch that runs within this many metres of it
export const CUT_END = 8;     // and never makes a part shorter than this

const ptsOf = (seg) => seg.points.map((p) => [p.lat, p.lon]);
const lengthOf = (points) => {
  let d = 0;
  for (let i = 1; i < points.length; i++) d += haversine(points[i - 1].lat, points[i - 1].lon, points[i].lat, points[i].lon);
  return d;
};

/**
 * Where the cuts fall on one stretch: [{ at, i, lat, lon }] in order along it (`i`: the cut lies between points i and
 * i + 1). Cuts too near an end, or too near the cut before, are left out.
 */
export function cutsOn(seg, cuts) {
  const pts = ptsOf(seg), len = lineLength(pts), out = [];
  if (len < 2 * CUT_END) return out;
  for (const c of cuts) {
    const near = nearestOnLine(pts, c[0], c[1]);
    if (near && near.dist <= CUT_REACH && near.at >= CUT_END && near.at <= len - CUT_END) out.push(near);
  }
  out.sort((a, b) => a.at - b.at);
  return out.filter((c, k) => k === 0 || c.at - out[k - 1].at >= CUT_END);
}

/**
 * The merged network as the person edited it: stretches split at their cuts, and hidden stretches taken out.
 * @param segments the segments of buildNetwork (js/merge.js); they are not changed
 * @returns { segments, hidden }: `hidden` are the stretches taken out (still drawn faintly in the editor, to put back)
 */
export function applyEdits(segments, edits) {
  const cuts = edits?.cuts ?? [], gone = edits?.hidden ?? [];
  if (!cuts.length && !gone.length) return { segments, hidden: [] };
  const parts = [];
  for (const seg of segments) {
    const at = cuts.length ? cutsOn(seg, cuts) : [];
    if (!at.length) { parts.push(seg); continue; }
    const pieces = [];
    let cur = [seg.points[0]], k = 1;
    for (const c of at) {
      while (k <= c.i) cur.push(seg.points[k++]);
      const cp = { lat: c.lat, lon: c.lon, alt: seg.points[c.i]?.alt ?? null };
      cur.push(cp);
      pieces.push(cur);
      cur = [cp];
    }
    while (k < seg.points.length) cur.push(seg.points[k++]);
    pieces.push(cur);
    pieces.forEach((points, j) => {
      const length = lengthOf(points);
      parts.push({ ...seg, id: `${seg.id}${String.fromCharCode(97 + (j % 26))}`, points, length, spread: { ...seg.spread, length }, cutFrom: seg.id });
    });
  }
  if (!gone.length) return { segments: parts, hidden: [] };
  const kept = [], hidden = [];
  for (const seg of parts) {
    const pts = ptsOf(seg);
    const by = gone.find((h) => overlapShare(pts, h.pts, 10) >= 0.7);
    if (by) hidden.push({ ...seg, hiddenBy: by.id }); else kept.push(seg);
  }
  return { segments: kept, hidden };
}
