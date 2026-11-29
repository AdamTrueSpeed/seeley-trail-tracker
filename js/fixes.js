// Stretches of a recording that the owner has confirmed were a GPS error.
//
// On 2026-11-19 one walk along Teslin was recorded 20 to 28 m to one side of the
// trail for about three minutes, while a second phone walking the same trail at
// the same moment stayed on it. Walked again on 2026-11-22: there is no trail
// there. Left as recorded, the stretch shows on the map as a trail of its own.
//
// Each entry names the outing, the first and last moment of the bad stretch, and
// the trail of the built-in map it really followed. When the tracks are loaded for
// display and merging, those points are moved onto that trail's line. The saved
// recording is not changed, and neither is what is sent to the cloud.

import { makeProjection } from './geo.js';

export const GPS_ERRORS = [
  { ride: 1795090496966, from: 1795092246076, to: 1795092425029, trail: 'Teslin' },
];

const REACH = 45; // metres: a point further than this from the trail is left where it was recorded

/**
 * @param rideId   the outing's id
 * @param segments [[{ lat, lon, t, ... }]] as recorded
 * @param ref      the built-in map: { lines: [{ name, parts: [[[lat, lon]]] }] }
 * @param errors   the list above (a parameter so that it can be tested)
 * @returns the same segments, or copies with the bad stretch moved onto the trail
 */
export function fixGpsErrors(rideId, segments, ref, errors = GPS_ERRORS) {
  const mine = errors.filter((e) => e.ride === rideId);
  if (!mine.length || !ref?.lines) return segments;
  let out = segments;
  for (const e of mine) {
    const parts = ref.lines.filter((l) => l.name === e.trail).flatMap((l) => l.parts);
    const origin = parts[0]?.[0];
    if (!origin) continue;
    const proj = makeProjection(origin[0], origin[1]);
    const lines = parts.map((pts) => pts.map(([lat, lon]) => [proj.x(lon), proj.y(lat)]));
    out = out.map((seg) => seg.map((p) => {
      if (!(p.t >= e.from && p.t <= e.to)) return p;
      const x = proj.x(p.lon), y = proj.y(p.lat);
      let best = null, bestD2 = REACH * REACH;
      for (const line of lines) {
        for (let i = 0; i + 1 < line.length; i++) {
          const [ax, ay] = line[i], [bx, by] = line[i + 1];
          const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
          const u = len2 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len2)) : 0;
          const qx = ax + u * dx, qy = ay + u * dy, d2 = (x - qx) ** 2 + (y - qy) ** 2;
          if (d2 < bestD2) { bestD2 = d2; best = [qx, qy]; }
        }
      }
      return best ? { ...p, lat: proj.lat(best[1]), lon: proj.lon(best[0]), moved: true } : p;
    }));
  }
  return out;
}
