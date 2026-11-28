// Character collision for Walk Mode.
//
// The character is a vertical capsule; because the room floor is flat and every
// obstacle is an extruded footprint (walls, furniture boxes), the capsule's
// interaction with the world reduces exactly to a circle of `radius` on the XZ
// floor plane. Obstacles are the room's four wall planes plus each furniture
// item's oriented footprint rectangle, taken straight from the editor's item
// data (x, z, rot, w, d, h) — the same data the layout engine uses.
//
// Movement is swept: a proposed displacement is split into small sub-steps and
// each one is validated BEFORE it is committed. When a sub-step would enter an
// obstacle, a binary search finds the last valid fraction so the character
// stops exactly at the boundary (minus a small skin), never inside it.
//
// Pure module (no three.js / DOM) so it is unit-testable in Node.
import { worldToLocal } from '../../engine/geometry.js';
import { CATALOG } from '../../core/catalog.js';

/** Items lower than this (rugs, mats) can be walked over. */
export const WALKOVER_HEIGHT = 0.15;

export class CharacterCollisionSystem {
  constructor({ skin = 0.03 } = {}) {
    this.skin = skin;
    this.room = null;
    this.obstacles = [];
    this.dynamic = []; // transient obstacles, e.g. opened wardrobe doors
  }

  /** Transient obstacles (same shape as furniture obstacles), replaced each call. */
  setDynamic(list) { this.dynamic = list || []; }

  /** Cache obstacle data once per layout change (not per frame). */
  setWorld(room, items = []) {
    this.room = room;
    this.obstacles = [];
    for (const it of items) {
      const c = CATALOG[it.type];
      if (!c || c.collide === false || !(it.h >= WALKOVER_HEIGHT)) continue;
      this.obstacles.push({
        x: it.x, z: it.z, rot: it.rot,
        hw: it.w / 2, hd: it.d / 2, h: it.h,
        label: c.label,
        item: it,
      });
    }
  }

  /**
   * Signed clearance between a circle of `radius` at (x, z) and the nearest
   * obstacle: > 0 free gap, < 0 penetration depth. Includes the skin.
   */
  clearance(x, z, radius) {
    const room = this.room;
    const r = radius + this.skin;
    let best = Infinity, name = '';
    if (room) {
      const walls = [x, room.width - x, z, room.length - z];
      for (const d of walls) if (d - r < best) { best = d - r; name = 'Wall'; }
    }
    for (const list of [this.obstacles, this.dynamic]) {
      for (const o of list) {
        const d = signedBoxDistance(o, x, z) - r;
        if (d < best) { best = d; name = o.label; }
      }
    }
    return { d: best, name };
  }

  isFree(x, z, radius) { return this.clearance(x, z, radius).d >= 0; }

  /**
   * Sweep the circle from (x, z) by (dx, dz). Returns the committed position
   * and the name of the blocker, if any.
   *   - Free sub-steps are committed.
   *   - The first blocked sub-step is binary-searched to the contact boundary
   *     and movement stops there (hard stop, no sliding through anything).
   *   - If the character already overlaps something (e.g. persona radius grew),
   *     moves that increase clearance are allowed so it can never be trapped.
   */
  sweep(x, z, dx, dz, radius) {
    const len = Math.hypot(dx, dz);
    if (len < 1e-9) return { x, z, blocked: '', moved: 0 };
    const maxStep = Math.max(0.01, Math.min(0.05, radius * 0.25));
    const steps = Math.max(1, Math.ceil(len / maxStep));
    const sx = dx / steps, sz = dz / steps;
    let cx = x, cz = z;
    let cur = this.clearance(cx, cz, radius);

    for (let i = 0; i < steps; i++) {
      const nx = cx + sx, nz = cz + sz;
      const next = this.clearance(nx, nz, radius);
      if (next.d >= 0 || (cur.d < 0 && next.d > cur.d + 1e-6)) {
        cx = nx; cz = nz; cur = next;
        continue;
      }
      // Blocked inside this sub-step: find the last valid fraction.
      if (cur.d >= 0) {
        let lo = 0, hi = 1;
        for (let k = 0; k < 10; k++) {
          const mid = (lo + hi) / 2;
          if (this.clearance(cx + sx * mid, cz + sz * mid, radius).d >= 0) lo = mid; else hi = mid;
        }
        cx += sx * lo; cz += sz * lo;
      }
      return { x: cx, z: cz, blocked: next.name, moved: Math.hypot(cx - x, cz - z) };
    }
    return { x: cx, z: cz, blocked: '', moved: Math.hypot(cx - x, cz - z) };
  }

  /**
   * Find a valid spawn: `preferred` if free, else the free grid cell closest
   * to it (a 5 cm grid over the room).
   */
  findSpawn(preferred, inward, radius) {
    const room = this.room;
    const [px, pz] = preferred;
    const want = 0.08;
    if (this.clearance(px, pz, radius).d >= want) return [px, pz];
    // Nearest free spot to the door, mildly preferring spots further inside
    // the room (along `inward`) and with more elbow room.
    let best = null, bestScore = Infinity;
    const step = 0.05;
    for (let x = step; x < room.width; x += step) {
      for (let z = step; z < room.length; z += step) {
        const c = this.clearance(x, z, radius).d;
        if (c < want) continue;
        const dx = x - px, dz = z - pz;
        const along = dx * inward[0] + dz * inward[1];
        const score = Math.hypot(dx, dz) - Math.min(c, 0.3) * 0.5 + (along < 0 ? 1 : 0);
        if (score < bestScore) { bestScore = score; best = [x, z]; }
      }
    }
    return best || [room.width / 2, room.length / 2];
  }

  /**
   * Segment (3D) vs obstacles for camera collision. Returns the smallest hit
   * fraction t in [0, 1] (1 = unobstructed). Walls bound the room interior;
   * furniture is its footprint box extruded to its height, grown by `pad`.
   */
  segmentHit(a, b, pad = 0.1, ceiling = Infinity) {
    let tMin = 1;
    const room = this.room;
    if (room) {
      const lo = [pad, 0.05, pad];
      const hi = [room.width - pad, ceiling - pad, room.length - pad];
      const o = [a.x, a.y, a.z], d = [b.x - a.x, b.y - a.y, b.z - a.z];
      for (let k = 0; k < 3; k++) {
        if (d[k] > 1e-9) tMin = Math.min(tMin, Math.max(0, (hi[k] - o[k]) / d[k]));
        else if (d[k] < -1e-9) tMin = Math.min(tMin, Math.max(0, (lo[k] - o[k]) / d[k]));
      }
    }
    for (const ob of this.obstacles) {
      const t = segmentBox(ob, a, b, pad);
      if (t >= 0 && t < tMin) tMin = t;
    }
    return tMin;
  }
}

/** Signed distance from point to an oriented rectangle (negative inside). */
export function signedBoxDistance(o, x, z) {
  const [lx, lz] = worldToLocal(o, x, z);
  const qx = Math.abs(lx) - o.hw, qz = Math.abs(lz) - o.hd;
  const outside = Math.hypot(Math.max(qx, 0), Math.max(qz, 0));
  const inside = Math.min(Math.max(qx, qz), 0);
  return outside + inside;
}

function segmentBox(o, a, b, pad) {
  const [ax, az] = worldToLocal(o, a.x, a.z);
  const [bx, bz] = worldToLocal(o, b.x, b.z);
  const org = [ax, a.y, az], dir = [bx - ax, b.y - a.y, bz - az];
  const mn = [-o.hw - pad, -1, -o.hd - pad], mx = [o.hw + pad, o.h + pad, o.hd + pad];
  let t0 = 0, t1 = 1;
  for (let k = 0; k < 3; k++) {
    if (Math.abs(dir[k]) < 1e-9) { if (org[k] < mn[k] || org[k] > mx[k]) return -1; continue; }
    let ta = (mn[k] - org[k]) / dir[k], tb = (mx[k] - org[k]) / dir[k];
    if (ta > tb) [ta, tb] = [tb, ta];
    t0 = Math.max(t0, ta); t1 = Math.min(t1, tb);
    if (t0 > t1) return -1;
  }
  return t0;
}
