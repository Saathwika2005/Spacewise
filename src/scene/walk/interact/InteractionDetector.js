// Finds the nearest object the character can interact with, and resolves each
// of its actions into concrete, validated positions:
//   approach  where the character stands before acting (free of obstacles,
//             inside the room, reachable by a straight swept walk)
//   face      yaw to face while acting
//   seat/edge/lie anchors for sitting & lying, computed from the item's real
//             dimensions and rotation (item-local → world), so rotated and
//             resized furniture work the same as the defaults.
import { localToWorld, worldToLocal, wallPoint, wallInward } from '../../../engine/geometry.js';
import { CATALOG } from '../../../core/catalog.js';
import { REGISTRY, FIXTURE_REGISTRY, seatsOf } from './FurnitureInteractionRegistry.js';
import { signedBoxDistance } from '../CharacterCollision.js';

const yawOf = (dx, dz) => Math.atan2(dx, dz);
/** World yaw of an item-local direction. */
const localYaw = (it, lx, lz) => { const [x, z] = localToWorld({ ...it, x: 0, z: 0 }, lx, lz); return yawOf(x, z); };
const CHAIRS = ['dining_chair', 'office_chair'];

export class InteractionDetector {
  constructor(collision) { this.collision = collision; }

  setWorld(room, items, fixtures = []) { this.room = room; this.items = items; this.fixtures = fixtures; }

  /** All interactable targets. */
  targets() {
    const out = [];
    for (const it of this.items || []) {
      const spec = REGISTRY[it.type]; if (!spec) continue;
      out.push({ kind: 'item', id: it.id, item: it, spec, label: CATALOG[it.type].label });
    }
    for (const f of this.fixtures || []) {
      const spec = FIXTURE_REGISTRY[f.kind]; if (!spec) continue;
      out.push({ kind: 'fixture', id: f.id, fixture: f, spec, label: f.label });
    }
    return out;
  }

  /** Context used by `available()` and by anchor resolution. */
  context(target) {
    const ctx = {};
    if (target.kind !== 'item') { ctx.fixture = target.fixture; return ctx; }
    const it = target.item;
    if (it.type === 'desk') ctx.pairedChair = this.pairedChair(it);
    if (it.type === 'dining_table') ctx.tableChair = this.items.some((c) => CHAIRS.includes(c.type) && this.chairAtTable(c, it));
    return ctx;
  }

  pairedChair(desk) {
    const [fx, fz] = localToWorld(desk, 0, desk.d / 2 + 0.3);
    let best = null, bd = 0.95;
    for (const c of this.items) {
      if (!CHAIRS.includes(c.type)) continue;
      const d = Math.hypot(c.x - fx, c.z - fz);
      if (d < bd) { bd = d; best = c; }
    }
    return best;
  }

  /** Chair standing at a table edge (within 0.7 m of its footprint). */
  chairAtTable(chair, table) { return signedBoxDistance({ ...table, hw: table.w / 2, hd: table.d / 2 }, chair.x, chair.z) < 0.7; }

  /** TV in front of a seat and facing it (for "Turn TV on" while seated). */
  tvFor(seatPos, seatYaw) {
    for (const tv of this.items) {
      if (tv.type !== 'tv_stand') continue;
      const dx = tv.x - seatPos[0], dz = tv.z - seatPos[1], d = Math.hypot(dx, dz);
      if (d > 6.5 || d < 0.5) continue;
      const seatF = [Math.sin(seatYaw), Math.cos(seatYaw)], tvF = [Math.sin(tv.rot), Math.cos(tv.rot)];
      if ((seatF[0] * dx + seatF[1] * dz) / d > 0.6 && (tvF[0] * -dx + tvF[1] * -dz) / d > 0.4) return tv;
    }
    return null;
  }

  /**
   * Nearest target with at least one valid action.
   * @returns { target, options: [{ action, ...resolved }] } | null
   */
  find(pos, radius, states) {
    const cands = [];
    for (const t of this.targets()) {
      const d = this.distanceTo(t, pos);
      if (d > Math.max(t.spec.range, 0.01) + 0.6 && !(t.item && t.item.type === 'rug')) continue;
      cands.push({ t, d });
    }
    cands.sort((a, b) => a.d - b.d);
    for (const { t } of cands) {
      const ctx = this.context(t);
      const options = [];
      for (const action of t.spec.actions) {
        if (action.available && !action.available(ctx)) continue;
        if (options.some((o) => o.action.key === action.key)) continue;
        const r = this.resolve(t, action, ctx, pos, radius);
        if (r) options.push({ action, ...r });
      }
      if (options.length) return { target: t, options, state: states?.stateOf(t.id) || {} };
    }
    return null;
  }

  distanceTo(t, pos) {
    if (t.kind === 'item') return Math.max(0, signedBoxDistance({ ...t.item, hw: t.item.w / 2, hd: t.item.d / 2 }, pos.x, pos.z));
    const [x, z] = wallPoint(this.room, t.fixture.wall, t.fixture.u, 0);
    return Math.hypot(pos.x - x, pos.z - z);
  }

  /** Free, inside the room, and reachable from `pos` by a straight swept walk. */
  valid(p, pos, radius, range) {
    if (!p) return false;
    const [x, z] = p;
    if (Math.hypot(x - pos.x, z - pos.z) > range) return false;
    if (this.collision.clearance(x, z, radius).d < 0) return false;
    const res = this.collision.sweep(pos.x, pos.z, x - pos.x, z - pos.z, radius);
    return Math.hypot(res.x - x, res.z - z) < 0.03;
  }

  /** Candidate standing points next to an item (item-local sides), nearest first. */
  sidePoints(it, approach, radius, at = 0) {
    const gap = approach?.gap ?? 0.12, pts = [];
    for (const side of approach?.sides || ['front']) {
      const off = radius + gap;
      const add = (lx, lz, nx, nz) => {
        const [x, z] = localToWorld(it, lx, lz);
        pts.push({ p: [x, z], face: localYaw(it, -nx, -nz), side });
      };
      if (side === 'front' || side === 'back') {
        const s = side === 'front' ? 1 : -1;
        const xs = approach?.spread && it.w > 1.0 ? [at, at - it.w / 4, at + it.w / 4] : [at];
        for (const lx of xs) add(lx, s * (it.d / 2 + off), 0, s);
      } else {
        const s = side === 'left' ? 1 : -1;
        add(s * (it.w / 2 + off), 0, s, 0);
      }
    }
    return pts;
  }

  pickNearest(pts, pos, radius, range) {
    const ok = pts.filter((q) => this.valid(q.p, pos, radius, range));
    ok.sort((a, b) => Math.hypot(a.p[0] - pos.x, a.p[1] - pos.z) - Math.hypot(b.p[0] - pos.x, b.p[1] - pos.z));
    return ok[0] || null;
  }

  resolve(t, action, ctx, pos, radius) {
    const range = t.spec.range + 0.01;
    if (t.kind === 'fixture') {
      const f = t.fixture, inward = wallInward(f.wall);
      const u = action.along ? action.along(f) : f.u;
      const p = wallPoint(this.room, f.wall, u, radius + (action.depth ?? 0.35));
      const face = yawOf(-inward[0], -inward[1]);
      return this.valid(p, pos, radius, range) ? { approach: p, face } : null;
    }
    const it = t.item;
    switch (action.kind) {
      case 'toggle': case 'stand': case 'timed': {
        const at = action.at ? action.at(it).x : 0;
        const q = this.pickNearest(this.sidePoints(it, action.approach, radius, at), pos, radius, range);
        return q && { approach: q.p, face: q.face };
      }
      case 'floor': {
        const [lx, lz] = worldToLocal(it, pos.x, pos.z);
        if (Math.abs(lx) > it.w / 2 - 0.15 || Math.abs(lz) > it.d / 2 - 0.15) return null;
        if (this.collision.clearance(pos.x, pos.z, radius + 0.15).d < 0) return null; // room to sit
        return { approach: [pos.x, pos.z], face: null, seat: [pos.x, pos.z], seatY: 0 };
      }
      case 'lie': {
        const q = this.pickNearest(this.sidePoints(it, action.approach, radius), pos, radius, range);
        if (!q) return null;
        // sit on the nearest edge (side or foot end) with your back to the bed, then lie back
        const [ex, ez, nx, nz] = q.side === 'front' ? [0, it.d / 2 - 0.3, 0, 1]
          : q.side === 'left' ? [it.w / 2 - 0.26, 0.05, 1, 0] : [-(it.w / 2 - 0.26), 0.05, -1, 0];
        const edge = localToWorld(it, ex, ez);
        return {
          approach: q.p, face: localYaw(it, nx, nz),
          edge, edgeYaw: localYaw(it, nx, nz), seatY: it.h,
          lie: localToWorld(it, 0, -it.d / 2 + 0.98), lieYaw: it.rot, lieY: it.h,
        };
      }
      case 'sit': {
        const r = action.squeeze ? Math.min(radius, action.squeeze) : radius;
        const res = this.resolveSit(it, action, ctx, pos, r, range);
        return res && { ...res, radius: r };
      }
      default: return null;
    }
  }

  resolveSit(it, action, ctx, pos, radius, range) {
    // Desk: pull the paired chair up to the desk and sit facing it.
    if (action.pairedChair) {
      const chair = ctx.pairedChair; if (!chair) return null;
      const seatL = [0, it.d / 2 + 0.3];
      const seat = localToWorld(it, ...seatL), seatYaw = it.rot + Math.PI;
      const pts = [[0.62, seatL[1]], [-0.62, seatL[1]], [0, seatL[1] + 0.62]].map(([lx, lz]) => ({ p: localToWorld(it, lx, lz), face: seatYaw }));
      const q = this.pickNearest(pts, pos, radius, range); if (!q) return null;
      const cs = seatsOf(chair)[0] || { y: 0.5 };
      return { approach: q.p, face: seatYaw, seat, seatYaw, seatY: cs.y, chair, chairPose: { x: seat[0], z: seat[1], rot: seatYaw } };
    }
    // Dining table: use the nearest chair at the table.
    if (action.viaChair) {
      const chairs = this.items.filter((c) => CHAIRS.includes(c.type) && this.chairAtTable(c, it))
        .sort((a, b) => Math.hypot(a.x - pos.x, a.z - pos.z) - Math.hypot(b.x - pos.x, b.z - pos.z));
      for (const c of chairs) {
        const r = this.resolveSit(c, { ...REGISTRY[c.type].actions[0], pullOut: true }, {}, pos, radius, range + 0.4);
        if (r) return { ...r, chair: c };
      }
      return null;
    }
    // Generic seat furniture.
    let best = null;
    for (const s of seatsOf(it)) {
      let pull = 0;
      if (action.pullOut) {
        const table = this.items.find((tb) => tb.type === 'dining_table' || tb.type === 'desk' ? signedBoxDistance({ ...tb, hw: tb.w / 2, hd: tb.d / 2 }, ...localToWorld(it, 0, it.d / 2)) < 0.12 : false);
        if (table) pull = 0.3;
      }
      const seat = localToWorld(it, s.x, s.z - pull), seatYaw = it.rot;
      const approach = it.type === 'sofa' ? { sides: ['front'], gap: 0.04 } : action.approach;
      const pts = this.sidePoints(it, approach, radius, s.x).map((q) => {
        // shift side/back points along with a pulled-out chair
        const [lx, lz] = worldToLocal(it, ...q.p);
        return { ...q, p: localToWorld(it, lx, lz - pull), face: seatYaw };
      });
      const q = this.pickNearest(pts, pos, radius, range);
      if (!q) continue;
      const d = Math.hypot(q.p[0] - pos.x, q.p[1] - pos.z);
      if (!best || d < best.d) {
        best = { d, approach: q.p, face: seatYaw, seat, seatYaw, seatY: s.y, chair: CHAIRS.includes(it.type) ? it : null,
          chairPose: pull ? (() => { const [x, z] = localToWorld(it, 0, -pull); return { x, z, rot: it.rot }; })() : null };
      }
    }
    if (best) { best.tv = action.watchTv ? this.tvFor(best.seat, best.seatYaw) : null; delete best.d; }
    return best;
  }
}
