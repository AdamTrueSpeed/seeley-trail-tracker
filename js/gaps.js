// Filling the gaps in a recording along the trail map (the owner, 2026-11-29).
//
// When the phone loses its GPS for a while (or the app is shut out), the recording carries on as a new line where the
// signal came back, and the stretch between is missing: no distance, no time, no steps. If both ends of such a gap lie on
// the built-in trail map, the way between them along the map's trails is taken as an ESTIMATE of what was walked.
//
// It is synthetic, so it is kept strictly apart from what was recorded: nothing here is saved with the outing, sent to
// the cloud or used to draw or measure trails. It is worked out again each time the outings are loaded, drawn dotted,
// and counted (and said to be estimated) in the outing's distance, moving time and steps.

import { makeProjection } from './geo.js';

const STEP = 10;      // metres between the points of the map's lines, and of a filled stretch
const JOIN = 8;       // metres: two trails this close at some point are joined there
const REACH = 25;     // metres: an end of a gap further than this from every trail is not on the map
const LEAST = 30;     // metres: a gap shorter than this is not worth filling (the tracker uses the same figure)
const LONGEST = 3000; // metres: never guess further than this
// Faster than this (m/s) along the map and the gap was not covered that way, so it is left empty.
const TOP = { foot: 3.5, bike: 12, motor: 20 };

/** The built-in map as a web of points joined along its trails and where trails meet. Null if there is no map. */
export function trailGraph(ref) {
  const parts = (ref?.lines ?? []).filter((l) => !l.boundary).flatMap((l) => l.parts).filter((p) => p.length > 1);
  if (!parts.length) return null;
  const proj = makeProjection(parts[0][0][0], parts[0][0][1]);
  const xs = [], ys = [], part = [], adj = [];
  const link = (a, b) => { const w = Math.hypot(xs[a] - xs[b], ys[a] - ys[b]); adj[a].push(b, w); adj[b].push(a, w); };
  const add = (x, y, pi) => { xs.push(x); ys.push(y); part.push(pi); adj.push([]); return xs.length - 1; };
  parts.forEach((pts, pi) => {
    let prev = -1;
    for (let i = 0; i < pts.length; i++) {
      const x = proj.x(pts[i][1]), y = proj.y(pts[i][0]);
      if (prev >= 0) { // extra points so that none are further apart than STEP
        const n = Math.ceil(Math.hypot(x - xs[prev], y - ys[prev]) / STEP);
        const x0 = xs[prev], y0 = ys[prev];
        for (let k = 1; k < n; k++) { const m = add(x0 + ((x - x0) * k) / n, y0 + ((y - y0) * k) / n, pi); link(prev, m); prev = m; }
      }
      const m = add(x, y, pi);
      if (prev >= 0) link(prev, m);
      prev = m;
    }
  });
  // Where two trails come within JOIN of each other they meet.
  const cells = new Map(), key = (cx, cy) => `${cx},${cy}`;
  for (let i = 0; i < xs.length; i++) {
    const k = key(Math.floor(xs[i] / REACH), Math.floor(ys[i] / REACH));
    (cells.get(k) ?? cells.set(k, []).get(k)).push(i);
  }
  const near = (x, y, reach, fn) => {
    const cx = Math.floor(x / REACH), cy = Math.floor(y / REACH);
    for (let ix = cx - 1; ix <= cx + 1; ix++) for (let iy = cy - 1; iy <= cy + 1; iy++) {
      for (const j of cells.get(key(ix, iy)) ?? []) if (Math.hypot(xs[j] - x, ys[j] - y) <= reach) fn(j);
    }
  };
  for (let i = 0; i < xs.length; i++) near(xs[i], ys[i], JOIN, (j) => { if (j > i && part[j] !== part[i]) link(i, j); });
  return { proj, xs, ys, adj, near };
}

/** The shortest way along the map from point a to point b: { nodes, metres }, or null if there is none within `limit`. */
function wayAlong(g, a, b, limit) {
  const n = g.xs.length, dist = new Float64Array(n).fill(Infinity), from = new Int32Array(n).fill(-1), done = new Uint8Array(n);
  dist[a] = 0;
  for (;;) {
    let u = -1, best = Infinity;
    for (let i = 0; i < n; i++) if (!done[i] && dist[i] < best) { best = dist[i]; u = i; }
    if (u < 0 || best > limit) return null;
    if (u === b) break;
    done[u] = 1;
    const e = g.adj[u];
    for (let k = 0; k < e.length; k += 2) if (best + e[k + 1] < dist[e[k]]) { dist[e[k]] = best + e[k + 1]; from[e[k]] = u; }
  }
  const nodes = [];
  for (let u = b; u >= 0; u = from[u]) nodes.push(u);
  return { nodes: nodes.reverse(), metres: dist[b] };
}

/**
 * The estimated stretches for one recording.
 * @param segments [[{ lat, lon, t }]] as recorded: each array is one unbroken line
 * @param graph    from trailGraph()
 * @param kind     'foot' | 'bike' | 'motor'
 * @param pace     the outing's usual speed in m/s, for how much of a gap's time counts as moving
 * @returns { fills: [{ after: index of the line before the gap, pts: [{ lat, lon, t, est: true }], metres, ms }], metres, ms }
 */
export function fillGaps(segments, graph, kind = 'foot', pace = 0) {
  const out = { fills: [], metres: 0, ms: 0 };
  if (!graph || !segments) return out;
  const nearest = (x, y) => {
    let best = -1, d = Infinity;
    graph.near(x, y, REACH, (j) => { const dj = Math.hypot(graph.xs[j] - x, graph.ys[j] - y); if (dj < d) { d = dj; best = j; } });
    return best < 0 ? null : { node: best, d };
  };
  for (let i = 0; i + 1 < segments.length; i++) {
    // (No Array.at here or anywhere in the app: an iPhone on iOS older than 15.4 does not have it, and the app then
    // would not start on any phone holding a walk with a gap. That stopped Christianne's phone from 2026-11-29.)
    const a = segments[i]?.[segments[i].length - 1], b = segments[i + 1]?.[0];
    if (!a || !b) continue;
    const ax = graph.proj.x(a.lon), ay = graph.proj.y(a.lat), bx = graph.proj.x(b.lon), by = graph.proj.y(b.lat);
    const chord = Math.hypot(bx - ax, by - ay), secs = (b.t - a.t) / 1000;
    if (chord < LEAST || !(secs > 0)) continue;
    const na = nearest(ax, ay), nb = nearest(bx, by);
    if (!na || !nb) continue;
    const way = wayAlong(graph, na.node, nb.node, Math.min(LONGEST, 4 * chord + 100));
    if (!way) continue;
    const metres = na.d + way.metres + nb.d;
    if (metres / secs > (TOP[kind] ?? TOP.motor)) continue;
    // The points: the two recorded ends and the map's line between, with times spread evenly by distance.
    const xy = [[ax, ay], ...way.nodes.map((j) => [graph.xs[j], graph.ys[j]]), [bx, by]];
    let run = 0;
    const pts = xy.map(([x, y], k) => {
      if (k) run += Math.hypot(x - xy[k - 1][0], y - xy[k - 1][1]);
      return { lat: graph.proj.lat(y), lon: graph.proj.lon(x), t: Math.round(a.t + (metres > 0 ? run / metres : 0) * (b.t - a.t)), est: true };
    });
    const ms = Math.min(b.t - a.t, pace > 0 ? (metres / pace) * 1000 : b.t - a.t);
    out.fills.push({ after: i, pts, metres, ms });
    out.metres += metres;
    out.ms += ms;
  }
  return out;
}
