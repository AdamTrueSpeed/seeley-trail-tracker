// Cloud sync: this device's storage (db.js) and the family's database on
// Cloudflare (worker/index.js) exchange changes whenever there is a signal.
//
// The device's own storage stays the working copy, so everything still works
// with no signal. Each change made here is noted in an outbox; a sync sends
// the outbox, takes in what other devices changed, then moves the bulky parts
// (a ride's GPS points, a photo's picture) whichever way they are missing.
// When two devices change the same thing, the later change wins.

import { db } from './db.js';
import { newTransferCode } from './transfer.js';

// Where the database lives when the app itself is opened from somewhere else (the old GitHub address).
export const CLOUD = 'https://seeley-trail-tracker.seeley-trails.workers.dev';
const api = () => (location.hostname.endsWith('github.io') ? `${CLOUD}/api` : `${location.origin}/api`);

/** A new family sync code: long and random, it is the only key to the family's rides. */
export const newSyncCode = newTransferCode;

/** Tidy up a pasted code, or pull it out of a link (…#sync=CODE). Null if it is not one. */
export function cleanSyncCode(text) {
  const raw = /[#&?]sync=([A-Za-z0-9-]+)/.exec(String(text ?? ''))?.[1] ?? String(text ?? '');
  const s = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return /^[A-HJKMNP-TV-Z2-9]{26}$/.test(s) ? s : null;
}

/** Start again from nothing (a different family code is being used on this device). */
export const forgetSync = () => db.del('kv', 'sync');

const POINT_FIELDS = ['seg', 'lat', 'lon', 'alt', 't', 'acc', 'spd', 'cond'];
// The cloud's refusals that mean something to a person, in words for the screen.
const REFUSED = {
  429: 'the cloud is busy; it will carry on in a minute', 507: 'your family\'s cloud space is full',
  410: 'your family changed its sync code; ask them for the new link (My trails > Cloud sync > Join with a code)',
};

/**
 * Move everything the family keeps in the cloud to a new sync code. The old code then opens nothing.
 * This device's own sync state stays valid: only the key changes. Throws with words for the screen.
 */
export async function changeSyncCode(code, next) {
  let res;
  try {
    res = await fetch(`${api()}/rekey`, { method: 'POST', cache: 'no-store', headers: { Authorization: `Bearer ${code}` }, body: JSON.stringify({ to: next }) });
  } catch {
    throw new Error('the connection dropped');
  }
  if (!res.ok) throw new Error(REFUSED[res.status] ?? `cloud ${res.status}`);
}

/** Pull a map-only code out of a link (…#trailmap=CODE). Null if it is not one. */
export function cleanMapCode(text) {
  const s = (/[#&?]trailmap=([A-Za-z0-9-]+)/.exec(String(text ?? ''))?.[1] ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return /^[A-HJKMNP-TV-Z2-9]{26}$/.test(s) ? s : null;
}

/**
 * The built-in trail map, which the cloud hands only to the family's devices and to friends with the family's map-only code.
 * @param who { code } the family code, or { mapCode } a friend's map-only code
 * @param have the version already on this device
 * @returns { ver, reference, walked } (KML text), or null when there is nothing newer, no map for this code, or no signal
 */
export async function fetchMap({ code, mapCode }, have) {
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), 30000);
  try {
    const res = await fetch(`${api()}/map${have ? `?have=${encodeURIComponent(have)}` : ''}`,
      { cache: 'no-store', signal: stop.signal, headers: { Authorization: code ? `Bearer ${code}` : `Map ${mapCode}` } });
    if (!res.ok) return null;
    const map = await res.json();
    return map.same || !map.reference ? null : map;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** The family's map-only code (null if none), or with `set` given, make it that (null turns the link off). Throws with words for the screen. */
export async function mapLink(code, set) {
  let res;
  try {
    res = await fetch(`${api()}/map/link`, {
      cache: 'no-store', headers: { Authorization: `Bearer ${code}` },
      ...(set === undefined ? {} : { method: 'POST', body: JSON.stringify({ code: set }) }),
    });
  } catch {
    throw new Error('the connection dropped');
  }
  if (res.status === 404) throw new Error('no trail map is kept in the cloud for your family');
  if (!res.ok) throw new Error(REFUSED[res.status] ?? `cloud ${res.status}`);
  return (await res.json()).code ?? null;
}

/**
 * Who can open the family's trail map (the Property screen's "Who can see your trails").
 * With no `set`: reads it. With `set` ({ code } the friends' link, { pub } the public link; null turns one off): changes
 * what is named and leaves the other as it is.
 * @returns { code, pub, sent } (`sent`: the map in the cloud was sent by this family's own app), or null when the cloud
 *          keeps no map for the family yet. Throws with words for the screen.
 */
export async function mapSharing(code, set) {
  let res;
  try {
    res = await fetch(`${api()}/map/link`, {
      cache: 'no-store', headers: { Authorization: `Bearer ${code}` },
      ...(set === undefined ? {} : { method: 'POST', body: JSON.stringify(set) }),
    });
  } catch {
    throw new Error('the connection dropped');
  }
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(REFUSED[res.status] ?? `cloud ${res.status}`);
  const got = await res.json();
  return { code: got.code ?? null, pub: got.pub ?? null, sent: !!got.sent };
}

/**
 * Public trail maps near a place ("Find trails near me"). The position is rounded to about a kilometre before it is
 * sent, and the cloud does not keep it. Needs no code.
 * @returns [{ title, km, lat, lon, code }] nearest first; `code` opens that map (fetchMap({ mapCode })). Throws with words for the screen.
 */
export async function findMaps(lat, lon) {
  let res;
  try {
    res = await fetch(`${api()}/near`, { method: 'POST', cache: 'no-store', body: JSON.stringify({ lat: Math.round(lat * 100) / 100, lon: Math.round(lon * 100) / 100 }) });
  } catch {
    throw new Error('the connection dropped');
  }
  if (!res.ok) throw new Error(REFUSED[res.status] ?? `cloud ${res.status}`);
  const maps = (await res.json()).maps;
  return Array.isArray(maps) ? maps.filter((m) => m && typeof m.code === 'string' && typeof m.title === 'string') : [];
}

/**
 * Send the family's own trail map (KML text made on this phone) to the cloud, so that the links have something to open;
 * with no text, take it away again. A family whose map is kept by its map computer is refused ('kept').
 */
export async function sendMap(code, text) {
  let res;
  try {
    res = await fetch(`${api()}/map`, { method: text ? 'PUT' : 'DELETE', cache: 'no-store', headers: { Authorization: `Bearer ${code}` }, ...(text ? { body: text } : {}) });
  } catch {
    throw new Error('the connection dropped');
  }
  if (res.status === 409) throw new Error('kept');
  if (res.status === 413) throw new Error('the trail map is too large to share');
  if (!res.ok) throw new Error(REFUSED[res.status] ?? `cloud ${res.status}`);
  return (await res.json()).ver ?? null;
}

/**
 * The trail systems this family shares one by one (1.85f): each is a small map of its own in the cloud, with a friends'
 * link and a public link, apart from the family's main trail map.
 * @returns [{ sys, code, pub, title }]. Throws with words for the screen.
 */
export async function systemMaps(code) {
  let res;
  try {
    res = await fetch(`${api()}/sysmap`, { cache: 'no-store', headers: { Authorization: `Bearer ${code}` } });
  } catch {
    throw new Error('the connection dropped');
  }
  if (!res.ok) throw new Error(REFUSED[res.status] ?? `cloud ${res.status}`);
  const maps = (await res.json()).maps;
  return Array.isArray(maps) ? maps.filter((m) => m && typeof m.sys === 'string') : [];
}

/**
 * Change one trail system's shared map. `how`: 'put' sends it ({ kml, land, title, lat, lon }), 'links' sets its two
 * links ({ code, pub }; null turns one off), 'delete' takes it out of the cloud. Throws with words for the screen.
 */
export async function systemMap(code, sys, how, body) {
  let res;
  try {
    res = await fetch(`${api()}/sysmap/${sys}`, {
      method: { put: 'PUT', links: 'POST', delete: 'DELETE' }[how], cache: 'no-store', headers: { Authorization: `Bearer ${code}` },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  } catch {
    throw new Error('the connection dropped');
  }
  if (res.status === 413) throw new Error('the trail map is too large to share');
  if (res.status === 404) throw new Error('the cloud has no map for this trail system');
  if (!res.ok) throw new Error(REFUSED[res.status] ?? `cloud ${res.status}`);
  return res.json();
}

/**
 * One full exchange with the cloud.
 * @param shared { get(), set(data) } the settings every device shares (trail system name, added methods of travel)
 * @param device { id, name, v, mode } who this device is, for the family's list of connected devices
 * @returns { changed, sent, got, share, phones }: `changed` means this device's storage now holds something new
 */
export async function syncNow(code, shared, device = null) {
  const call = async (path, init = {}) => {
    // A request that cannot connect, is cut off (the phone changing from mobile data to Wi-Fi, a weak signal in the bush) or
    // gets no answer in a minute is a dropped connection, said in plain words and marked so that it can be tried again.
    const stop = new AbortController(), timer = setTimeout(() => stop.abort(), 60000);
    let res;
    try {
      res = await fetch(`${api()}/${path}`, { ...init, cache: 'no-store', signal: stop.signal, headers: { Authorization: `Bearer ${code}`, ...(init.headers ?? {}) } });
    } catch {
      throw Object.assign(new Error('the connection dropped'), { network: true });
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok && res.status !== 404) throw new Error(REFUSED[res.status] ?? `cloud ${res.status}`);
    return res;
  };
  const state = { cursor: 0, points: {}, photos: {}, kvAt: {}, ...((await db.get('kv', 'sync')) ?? {}) };
  let changed = false, sent = 0, got = 0, skipped = 0, share = null, phones = null, cloudNow = null;

  // ---- what has changed here ----
  const byId = async (store) => new Map((await db.all(store)).map((v) => [String(v.id), v]));
  let rides = await byId('rides'), pins = await byId('pins');
  const notes = await db.all('outbox');
  const noted = new Map(notes.map((n) => [`${n.kind}:${n.id}`, n.updated]));
  const out = [];
  for (const n of notes) {
    const item = { kind: n.kind, id: n.id, updated: n.updated, deleted: !!n.deleted };
    if (n.deleted) { out.push(item); continue; }
    if (n.kind === 'ride') {
      const ride = rides.get(n.id);
      if (ride && ride.status !== 'done') continue; // still being recorded: it goes when it is saved
      item.data = ride;
    } else if (n.kind === 'pin') item.data = pins.get(n.id);
    else item.data = n.id === 'prefs' ? shared.get() : await db.get('kv', n.id);
    if (item.data == null) await db.sent(item); // noted, then removed again before it could be sent
    else out.push(item);
  }

  // ---- send it, and take in what other devices changed ----
  const take = async (item) => {
    if ((noted.get(`${item.kind}:${item.id}`) ?? 0) >= item.updated) return; // this device's own, or changed here since
    if (item.kind === 'kv') {
      if ((state.kvAt[item.id] ?? 0) >= item.updated || item.deleted) return;
      state.kvAt[item.id] = item.updated;
      if (item.id === 'prefs') shared.set(item.data ?? {});
      else if (item.id === 'branches') await db.put('kv', item.data ?? [], 'branches', { remote: true });
      else if (item.id === 'property') await db.put('kv', item.data ?? {}, 'property', { remote: true });
      else if (item.id === 'trailedit') await db.put('kv', item.data ?? {}, 'trailedit', { remote: true });
      changed = true;
      return;
    }
    const mine = (item.kind === 'ride' ? rides : pins).get(item.id);
    if (mine?.status === 'recording') return;
    if (item.deleted) {
      if (!mine) return;
      if (item.kind === 'ride') await db.deleteRide(mine.id, { remote: true });
      else {
        await db.del('pins', mine.id, { remote: true });
        await db.del('photos', mine.id);
      }
      delete state[item.kind === 'ride' ? 'points' : 'photos'][item.id];
    } else {
      if (!item.data || (mine?.updated ?? 0) >= item.updated) return;
      await db.put(item.kind === 'ride' ? 'rides' : 'pins', { ...item.data, updated: item.updated }, undefined, { remote: true });
    }
    changed = true;
    got++;
  };
  let more = true;
  while (more) {
    const batch = out.splice(0, 100);
    const res = await (await call('sync', { method: 'POST', body: JSON.stringify({ since: state.cursor, items: batch, device }) })).json();
    for (const item of batch) {
      await db.sent(item);
      if (item.kind === 'kv') state.kvAt[item.id] = item.updated;
    }
    sent += batch.length;
    for (const item of res.items ?? []) await take(item);
    state.cursor = res.seq ?? state.cursor;
    share = res.share ?? share;
    phones = res.phones ?? phones;
    cloudNow = res.now ?? cloudNow;
    await db.put('kv', state, 'sync');
    more = out.length > 0 || !!res.more;
  }

  // ---- the bulky parts, whichever way they are missing ----
  rides = await byId('rides');
  pins = await byId('pins');
  for (const [id, ride] of rides) {
    if (state.points[id] || ride.status !== 'done') continue;
    const points = await db.pointsOf(ride.id);
    if (points.length) {
      const slim = points.map((p) => Object.fromEntries(POINT_FIELDS.filter((f) => p[f] != null).map((f) => [f, p[f]])));
      await call(`points/${id}`, { method: 'PUT', body: JSON.stringify(slim) });
    } else {
      const res = await call(`points/${id}`);
      if (res.status === 404) continue; // the device that recorded it has not sent them yet
      await db.addPoints((await res.json()).map((p) => ({ ...p, ride: ride.id })));
      changed = true;
    }
    state.points[id] = 1;
    await db.put('kv', state, 'sync');
  }
  for (const [id, pin] of pins) {
    if (state.photos[id] || !pin.photo) continue;
    const mine = await db.get('photos', pin.id);
    if (mine) {
      // One picture that will not go must not hold up everything else: it is tried again next time.
      try {
        const fit = await fitPhoto(mine);
        await call(`photo/${id}`, { method: 'PUT', body: fit.data, headers: { 'Content-Type': fit.type || 'image/jpeg' } });
      } catch { skipped++; continue; }
    } else {
      const res = await call(`photo/${id}`);
      if (res.status === 404) continue;
      await db.put('photos', { id: pin.id, type: res.headers.get('Content-Type') || 'image/jpeg', data: await res.arrayBuffer() });
    }
    state.photos[id] = 1;
    await db.put('kv', state, 'sync');
  }
  // share: the family's key for its live-position channel; phones: the family's devices and when the cloud last heard from each
  return { changed, sent, got, skipped, share, phones, cloudNow };
}

/**
 * Run `job`, and if the connection drops try it again, up to `tries` times in all, waiting a little longer each time.
 * Anything else that goes wrong (the cloud refusing, say) is not tried again here. A sync can safely be run twice.
 * @param pause milliseconds before the second try; the third waits twice that, and so on
 */
export async function withRetries(job, tries = 1, pause = 4000, online = () => globalThis.navigator?.onLine !== false) {
  for (let n = 1; ; n++) {
    try { return await job(); } catch (err) {
      if (n >= tries || !err?.network || !online()) throw err;
      await new Promise((resolve) => setTimeout(resolve, n * pause));
    }
  }
}

/** The cloud takes pictures up to about 1.9 MB; some phones' cameras make bigger ones. */
const PHOTO_ROOM = 1500000;

/**
 * A copy of a picture small enough for the cloud. The full picture stays on this device.
 * @param photo { type, data: ArrayBuffer }
 */
export async function fitPhoto(photo) {
  // The cloud takes only JPEG, PNG and WebP; any other kind (an iPhone's HEIC, say) goes up as a JPEG copy.
  if (photo.data.byteLength <= PHOTO_ROOM && ['image/jpeg', 'image/png', 'image/webp'].includes(photo.type || 'image/jpeg')) return photo;
  const url = URL.createObjectURL(new Blob([photo.data], { type: photo.type || 'image/jpeg' }));
  try {
    const img = new Image();
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = () => reject(new Error('not a picture'));
      img.src = url;
    });
    for (const [side, quality] of [[2048, 0.7], [1600, 0.75], [1280, 0.75], [1024, 0.7]]) {
      const k = Math.min(1, side / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.naturalWidth * k));
      c.height = Math.max(1, Math.round(img.naturalHeight * k));
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      const blob = await new Promise((resolve) => c.toBlob(resolve, 'image/jpeg', quality));
      if (blob && blob.size <= PHOTO_ROOM) return { type: 'image/jpeg', data: await blob.arrayBuffer() };
    }
    throw new Error('picture too large');
  } finally {
    URL.revokeObjectURL(url);
  }
}
