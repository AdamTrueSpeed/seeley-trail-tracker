// The owner's own property: the measuring behind the Property screen (the boundary's area, a stretch of a trail between
// two taps, corners from a walk around the edge). No screen and no storage here, so tools/test-units.mjs can check it.
// A line or a boundary is a list of [lat, lon]; a boundary's last corner joins back to its first.

import { makeProjection, rdp } from './geo.js';

export const ACRE = 4046.8564224; // square metres

const flat = (pts) => {
  const proj = makeProjection(pts[0][0], pts[0][1]);
  return { proj, xy: pts.map(([lat, lon]) => [proj.x(lon), proj.y(lat)]) };
};

/** The land inside a boundary: { area (square metres), around (metres) }. Fewer than three corners is no land. */
export function measureLand(corners) {
  if (!corners || corners.length < 3) return { area: 0, around: 0 };
  const { xy } = flat(corners);
  let twice = 0, around = 0;
  for (let i = 0; i < xy.length; i++) {
    const a = xy[i], b = xy[(i + 1) % xy.length];
    twice += a[0] * b[1] - b[0] * a[1];
    around += Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  return { area: Math.abs(twice) / 2, around };
}

/** "12.4 acres (5.0 hectares), 1.42 km around" */
export function landText(corners) {
  const { area, around } = measureLand(corners);
  if (!area) return '';
  const acres = area / ACRE, ha = area / 10000;
  const fig = (v) => (v >= 100 ? Math.round(v).toLocaleString() : v >= 10 ? v.toFixed(1) : v.toFixed(2));
  return `${fig(acres)} acres (${fig(ha)} hectares), ${around < 1000 ? `${Math.round(around)} m` : `${(around / 1000).toFixed(2)} km`} around`;
}

/** True when two sides of the boundary cross each other (the corners were tapped out of order). */
export function crossesItself(corners) {
  if (!corners || corners.length < 4) return false;
  const { xy } = flat(corners), n = xy.length;
  const side = (p, q, r) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  for (let i = 0; i < n; i++) {
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue; // neighbours through the closing side
      const a = xy[i], b = xy[(i + 1) % n], c = xy[j], d = xy[(j + 1) % n];
      if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) return true;
    }
  }
  return false;
}

/** Length of a line in metres. */
export function lineLength(pts) {
  if (!pts || pts.length < 2) return 0;
  const { xy } = flat(pts);
  let d = 0;
  for (let i = 1; i < xy.length; i++) d += Math.hypot(xy[i][0] - xy[i - 1][0], xy[i][1] - xy[i - 1][1]);
  return d;
}

/**
 * The spot on a line nearest to a position.
 * @returns { dist (metres off the line), at (metres along it from its start), lat, lon }, or null for an empty line
 */
export function nearestOnLine(pts, lat, lon, closed = false) {
  if (!pts || !pts.length) return null;
  const { proj, xy } = flat(pts);
  const px = proj.x(lon), py = proj.y(lat);
  let best = { dist: Math.hypot(px - xy[0][0], py - xy[0][1]), at: 0, lat: pts[0][0], lon: pts[0][1], i: 0 };
  let run = 0;
  const n = closed ? xy.length : xy.length - 1;
  for (let i = 0; i < n; i++) {
    const a = xy[i], b = xy[(i + 1) % xy.length];
    const dx = b[0] - a[0], dy = b[1] - a[1], len2 = dx * dx + dy * dy, len = Math.sqrt(len2);
    const t = len2 ? Math.min(1, Math.max(0, ((px - a[0]) * dx + (py - a[1]) * dy) / len2)) : 0;
    const x = a[0] + dx * t, y = a[1] + dy * t, dist = Math.hypot(px - x, py - y);
    if (dist < best.dist) best = { dist, at: run + len * t, lat: proj.lat(y), lon: proj.lon(x), i };
    run += len;
  }
  return best;
}

/** The part of a line between two distances along it (metres from its start, in either order). */
export function sliceLine(pts, from, to) {
  if (!pts || pts.length < 2) return [];
  const lo = Math.min(from, to), hi = Math.max(from, to);
  const { proj, xy } = flat(pts);
  const out = [];
  const put = (x, y) => out.push([proj.lat(y), proj.lon(x)]);
  let run = 0;
  for (let i = 1; i < xy.length; i++) {
    const a = xy[i - 1], b = xy[i], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const end = run + len;
    if (len > 0 && end >= lo && run <= hi) {
      const t0 = Math.max(0, (lo - run) / len), t1 = Math.min(1, (hi - run) / len);
      if (!out.length) put(a[0] + (b[0] - a[0]) * t0, a[1] + (b[1] - a[1]) * t0);
      put(a[0] + (b[0] - a[0]) * t1, a[1] + (b[1] - a[1]) * t1);
    }
    run = end;
  }
  return out;
}

/**
 * Where to write a name beside a line: its middle, and which way to step off it so the words do not lie on the line.
 * @returns { lat, lon, shift: [right, down] in screen pixels (the map is north-up), align }
 */
export function labelSpot(pts, gap = 14) {
  const half = lineLength(pts) / 2;
  const mid = sliceLine(pts, Math.max(0, half - 3), half + 3);
  const a = mid[0] ?? pts[0], b = mid[mid.length - 1] ?? pts[pts.length - 1];
  const { xy } = flat([a, b]);
  const dx = xy[1][0], dy = xy[1][1], len = Math.hypot(dx, dy) || 1;
  // A line running mostly up and down the screen gets its name to the right of it; any other, above it.
  const steep = Math.abs(dy) > Math.abs(dx) * 1.5;
  return { lat: (a[0] + b[0]) / 2, lon: (a[1] + b[1]) / 2, shift: steep ? [gap - 4, 0] : [0, -gap], align: steep ? 'left' : 'center', dir: [dx / len, dy / len] };
}

/**
 * Corners for a boundary from a walk around the edge: the bends of the recorded line, in the order walked.
 * The recording is not changed. The fewer bends kept, the smoother the line; it never keeps more than `most`.
 * @param segments [[{ lat, lon }]] the outing's recorded lines
 */
export function cornersFromWalk(segments, most = 60) {
  const pts = (segments ?? []).reduce((all, s) => all.concat(s), []);
  if (pts.length < 3) return [];
  const proj = makeProjection(pts[0].lat, pts[0].lon);
  const xs = pts.map((p) => proj.x(p.lon)), ys = pts.map((p) => proj.y(p.lat));
  let eps = 4, keep;
  do {
    keep = rdp(xs, ys, eps);
    eps *= 1.5;
  } while (keep.reduce((n, k) => n + k, 0) > most && eps < 200);
  const out = [];
  for (let i = 0; i < pts.length; i++) if (keep[i]) out.push([pts[i].lat, pts[i].lon]);
  // a walk that ends back where it began would give the same corner twice
  if (out.length > 3) {
    const a = out[0], b = out[out.length - 1];
    if (Math.hypot(proj.x(a[1]) - proj.x(b[1]), proj.y(a[0]) - proj.y(b[0])) < 15) out.pop();
  }
  return out;
}

/** What is kept for a property, made safe to use whatever was stored or came from another phone. */
export function cleanProperty(p) {
  const pair = (c) => Array.isArray(c) && c.length >= 2 && Number.isFinite(c[0]) && Number.isFinite(c[1]);
  const names = {};
  if (p?.names && typeof p.names === 'object') {
    for (const k of Object.keys(p.names)) if (typeof p.names[k] === 'string' && p.names[k].trim()) names[k] = p.names[k].trim().slice(0, 40);
  }
  const sections = (Array.isArray(p?.sections) ? p.sections : [])
    .filter((s) => s && typeof s.name === 'string' && s.name.trim() && Array.isArray(s.pts) && s.pts.length >= 2 && s.pts.every(pair))
    .map((s) => ({ id: String(s.id ?? `${s.pts[0][0]},${s.pts[0][1]}`), name: s.name.trim().slice(0, 40), pts: s.pts.map((c) => [c[0], c[1]]), on: typeof s.on === 'string' ? s.on : null }));
  const boundary = Array.isArray(p?.boundary) && p.boundary.length >= 3 && p.boundary.every(pair) ? p.boundary.map((c) => [c[0], c[1]]) : null;
  return { names, sections, boundary };
}
