// Comparing GPS rides with an existing trail map (imported KML/KMZ):
// which named trail a surveyed segment follows, and how much of each named
// trail has been ridden so far.

import { makeProjection } from './geo.js';

const SAMPLE = 5; // metres between comparison points

/** Call fn(x, y) every `step` metres along a line of [x, y] points. */
function along(pts, step, fn) {
  if (!pts.length) return;
  fn(pts[0][0], pts[0][1]);
  let need = step;
  for (let i = 1; i < pts.length; i++) {
    const dx = pts[i][0] - pts[i - 1][0], dy = pts[i][1] - pts[i - 1][1];
    const len = Math.hypot(dx, dy);
    let at = need;
    while (at <= len) {
      fn(pts[i - 1][0] + (dx * at) / len, pts[i - 1][1] + (dy * at) / len);
      at += step;
    }
    need = at - len;
  }
}

class PointGrid {
  constructor(cell) { this.cell = cell; this.map = new Map(); }
  key(ix, iy) { return (ix + 32768) * 65536 + (iy + 32768); }
  add(x, y, tag) {
    const k = this.key(Math.floor(x / this.cell), Math.floor(y / this.cell));
    const list = this.map.get(k);
    if (list) list.push(x, y, tag); else this.map.set(k, [x, y, tag]);
  }
  /** Call fn(tag) for every point within `radius` (radius must not exceed the cell size). */
  each(x, y, radius, fn) {
    const cx = Math.floor(x / this.cell), cy = Math.floor(y / this.cell), r2 = radius * radius;
    for (let ix = cx - 1; ix <= cx + 1; ix++) {
      for (let iy = cy - 1; iy <= cy + 1; iy++) {
        const list = this.map.get(this.key(ix, iy));
        if (!list) continue;
        for (let m = 0; m < list.length; m += 3) {
          if ((list[m] - x) ** 2 + (list[m + 1] - y) ** 2 <= r2) fn(list[m + 2]);
        }
      }
    }
  }

  /** Tag of the nearest point within `radius` (radius must not exceed the cell size), or -1. */
  nearest(x, y, radius) {
    const cx = Math.floor(x / this.cell), cy = Math.floor(y / this.cell);
    let best = -1, bestD2 = radius * radius;
    for (let ix = cx - 1; ix <= cx + 1; ix++) {
      for (let iy = cy - 1; iy <= cy + 1; iy++) {
        const list = this.map.get(this.key(ix, iy));
        if (!list) continue;
        for (let m = 0; m < list.length; m += 3) {
          const d2 = (list[m] - x) ** 2 + (list[m + 1] - y) ** 2;
          if (d2 <= bestD2) { bestD2 = d2; best = list[m + 2]; }
        }
      }
    }
    return best;
  }
}

/** Index the named trails of an imported map (the property boundary is left out). */
export function prepareReference(ref) {
  const trails = (ref?.lines ?? []).filter((l) => !l.boundary);
  const origin = trails[0]?.parts[0]?.[0];
  if (!origin) return null;
  const proj = makeProjection(origin[0], origin[1]);
  const grid = new PointGrid(20);
  const out = trails.map((t, ti) => {
    const samples = [];
    for (const part of t.parts) {
      along(part.map(([lat, lon]) => [proj.x(lon), proj.y(lat)]), SAMPLE, (x, y) => {
        samples.push(x, y);
        grid.add(x, y, ti);
      });
    }
    return { name: t.name, color: t.color, samples };
  });
  return { proj, trails: out, grid };
}

/**
 * Set seg[field] to the name of the indexed trail each segment mostly follows
 * (or null). When two trails tie, the one listed first wins.
 */
export function nameSegments(segments, prepared, maxDist = 20, field = 'ref') {
  for (const seg of segments) {
    seg[field] = null;
    if (!prepared) continue;
    const votes = new Map();
    let total = 0;
    along(seg.points.map((p) => [prepared.proj.x(p.lon), prepared.proj.y(p.lat)]), SAMPLE, (x, y) => {
      total++;
      const ti = prepared.grid.nearest(x, y, maxDist);
      if (ti >= 0) votes.set(ti, (votes.get(ti) ?? 0) + 1);
    });
    let best = -1, bestN = 0;
    for (const [ti, n] of votes) if (n > bestN || (n === bestN && ti < best)) { bestN = n; best = ti; }
    if (best >= 0 && bestN >= total * 0.5) seg[field] = prepared.trails[best].name;
  }
}

// ---- trail conditions ---------------------------------------------------------------
//
// While recording, the rider can say what the trail is like ("Muddy"); every
// point recorded from then on carries that word. Later, each stretch of the
// merged network takes its condition from the recorded points beside it, and
// where several rides disagree the most recent one wins.

const CONDITION_REACH = 12; // metres either side of a line that a recorded condition speaks for

/**
 * Index every recorded point that carries a condition.
 * @param tracks [{ segments: [[{ lat, lon, t, cond }]] }]
 */
export function indexConditions(tracks) {
  const first = tracks.flatMap((t) => t.segments).find((s) => s.length)?.[0];
  if (!first) return null;
  const proj = makeProjection(first.lat, first.lon);
  const grid = new PointGrid(CONDITION_REACH);
  const seen = [];
  for (const track of tracks) {
    for (const seg of track.segments) {
      for (const p of seg) {
        if (!p.cond) continue;
        grid.add(proj.x(p.lon), proj.y(p.lat), seen.length);
        seen.push({ cond: p.cond, t: p.t });
      }
    }
  }
  return seen.length ? { proj, grid, seen } : null;
}

/**
 * What a line is like along its length.
 * @param points [{ lat, lon }]
 * @returns { parts: [{ cond, share }] largest first (shares of the whole line),
 *            known: share of the line with any condition recorded, asOf: time of the newest one used }
 */
export function conditionsAlong(points, index) {
  const none = { parts: [], known: 0, asOf: null };
  if (!index || points.length < 2) return none;
  const tally = new Map();
  let total = 0, known = 0, asOf = 0;
  along(points.map((p) => [index.proj.x(p.lon), index.proj.y(p.lat)]), SAMPLE, (x, y) => {
    total++;
    let newest = null;
    index.grid.each(x, y, CONDITION_REACH, (tag) => {
      if (!newest || index.seen[tag].t > newest.t) newest = index.seen[tag];
    });
    if (!newest) return;
    known++;
    asOf = Math.max(asOf, newest.t);
    tally.set(newest.cond, (tally.get(newest.cond) ?? 0) + 1);
  });
  if (!known) return none;
  return {
    parts: [...tally].map(([cond, n]) => ({ cond, share: n / total })).sort((a, b) => b.share - a.share),
    known: known / total,
    asOf,
  };
}

/**
 * "Grassy 60%, Rocky 30%", or '' if nothing has been recorded. Small leftovers
 * are dropped, and it says so when part of the line has no condition recorded.
 */
export function conditionText(c) {
  if (!c?.parts.length) return '';
  const main = c.parts.filter((p) => p.share >= 0.1).slice(0, 3);
  const shown = main.length ? main : c.parts.slice(0, 1);
  if (shown.length === 1 && shown[0].share >= 0.9) return shown[0].cond;
  const known = c.parts.reduce((sum, p) => sum + p.share, 0);
  return shown.map((p) => `${p.cond} ${Math.round(p.share * 100)}%`).join(', ') + (known < 0.9 ? ', rest not recorded' : '');
}

/** Share (0 to 1) of line a that runs within maxDist metres of line b. Both are [[lat, lon]]. */
export function overlapShare(a, b, maxDist = 12) {
  if (!a.length || !b.length) return 0;
  const proj = makeProjection(a[0][0], a[0][1]);
  const xy = (pts) => pts.map(([lat, lon]) => [proj.x(lon), proj.y(lat)]);
  const near = new PointGrid(maxDist);
  along(xy(b), SAMPLE / 2, (x, y) => near.add(x, y, 1));
  let n = 0, hit = 0;
  along(xy(a), SAMPLE, (x, y) => {
    n++;
    if (near.nearest(x, y, maxDist) >= 0) hit++;
  });
  return n ? hit / n : 0;
}

/**
 * The named trails a track followed, in the order it reached them: [{ name, metres }]. A trail counts once the
 * track has run beside it (within maxDist) for at least `least` metres, so crossing one does not count.
 * @param segments [[{ lat, lon }]]
 */
export function trailsAlong(prepared, segments, maxDist = 15, least = 60) {
  if (!prepared) return [];
  const got = new Map(); // trail index -> { first sample beside it, samples beside it }
  let k = 0;
  for (const seg of segments) {
    along(seg.map((p) => [prepared.proj.x(p.lon), prepared.proj.y(p.lat)]), SAMPLE, (x, y) => {
      k++;
      const ti = prepared.grid.nearest(x, y, maxDist);
      if (ti < 0) return;
      const e = got.get(ti) ?? { first: k, n: 0 };
      e.n++;
      got.set(ti, e);
    });
  }
  return [...got].map(([ti, e]) => ({ name: prepared.trails[ti].name, metres: e.n * SAMPLE, first: e.first }))
    .filter((t) => t.metres >= least).sort((a, b) => a.first - b.first).map(({ name, metres }) => ({ name, metres }));
}

/**
 * The height of each named trail, from the GPS heights of every recorded point beside it (within 12 m): the more
 * outings pass along a trail, the more readings are averaged at each spot and the steadier the figure.
 * @param tracks [{ segments: [[{ lat, lon, alt }]] }]
 * @param climb  (alts) => { up, down }  (activity.js climbOf)
 * @returns Map of trail name -> { low, high, up, down } in metres; a trail with heights along less than 60% of it is left out
 */
export function elevationAlong(prepared, tracks, climb) {
  const out = new Map();
  if (!prepared) return out;
  const REACH = 12, grid = new PointGrid(REACH), alts = [];
  for (const t of tracks) {
    for (const seg of t.segments) {
      for (const p of seg) {
        if (typeof p.alt !== 'number' || !Number.isFinite(p.alt)) continue;
        grid.add(prepared.proj.x(p.lon), prepared.proj.y(p.lat), alts.length);
        alts.push(p.alt);
      }
    }
  }
  if (!alts.length) return out;
  for (const t of prepared.trails) {
    const raw = [];
    for (let m = 0; m < t.samples.length; m += 2) {
      let sum = 0, n = 0;
      grid.each(t.samples[m], t.samples[m + 1], REACH, (tag) => { sum += alts[tag]; n++; });
      if (n) raw.push(sum / n);
    }
    if (raw.length < 5 || raw.length < 0.6 * (t.samples.length / 2)) continue;
    // each spot averaged with its neighbours (about 20 m each way), as for a single ride
    const smooth = raw.map((_, i) => { const a = raw.slice(Math.max(0, i - 4), i + 5); return a.reduce((s, v) => s + v, 0) / a.length; });
    out.set(t.name, { low: Math.min(...smooth), high: Math.max(...smooth), ...climb(smooth) });
  }
  return out;
}

/**
 * How much of each named trail has a GPS track within `maxDist` of it.
 * @param tracks [{ segments: [[{lat, lon}]] }]
 * @returns [{ name, color, length, pct }]
 */
export function coverage(prepared, tracks, maxDist = 15) {
  if (!prepared) return [];
  const ridden = new PointGrid(maxDist);
  for (const t of tracks) {
    for (const seg of t.segments) {
      along(seg.map((p) => [prepared.proj.x(p.lon), prepared.proj.y(p.lat)]), SAMPLE, (x, y) => ridden.add(x, y, 1));
    }
  }
  return prepared.trails.map((t) => {
    const n = t.samples.length / 2;
    let hit = 0;
    for (let m = 0; m < t.samples.length; m += 2) {
      if (ridden.nearest(t.samples[m], t.samples[m + 1], maxDist) >= 0) hit++;
    }
    return { name: t.name, color: t.color, length: Math.max(0, n - 1) * SAMPLE, pct: n ? Math.round((100 * hit) / n) : 0 };
  });
}
