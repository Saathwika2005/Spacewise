// Per-instance furniture / fixture state for Walk Mode.
//
// State is keyed by (instance id, channel): opening one wardrobe never touches
// another. Values tween 0 → 1 and are applied to the parts each model
// registered on that channel (hinges, slides, lights, glows, visibility…).
//
// Persistence policy: interaction state is TRANSIENT. It lives for one Walk
// Mode session and reset() restores every part to its editor look when Walk
// Mode exits. Nothing here ever writes to the layout (item x/z/rot/w/d/h);
// transient moves of a whole object (chair pulled out) are applied to the
// mesh's inner group, never to the item data.
import * as THREE from 'three';
import { localToWorld } from '../../../engine/geometry.js';
import { CATALOG } from '../../../core/catalog.js';

const smooth = (t) => t * t * (3 - 2 * t);

export class FurnitureStateManager {
  constructor() {
    this.channels = new Map(); // key -> { id, ch, parts, cur, target, dur }
    this.offsets = new Map();  // id -> { inner, from, to, t, dur }
    this.meshes = new Map();
    this.fixtures = [];
    this.items = [];
  }

  bind({ meshes, fixtures = [], items = [] }) {
    this.meshes = meshes || new Map();
    this.fixtures = fixtures;
    this.items = items;
  }

  partsOf(id) {
    const m = this.meshes.get(id);
    if (m) return m.userData.parts || {};
    return this.fixtures.find((f) => f.id === id)?.parts || {};
  }

  /** Current target value of a channel (0..1). */
  get(id, ch) { return this.channels.get(`${id}|${ch}`)?.target || 0; }
  /** All channel targets of one instance — the `state` passed to prompt labels. */
  stateOf(id) {
    const out = {};
    for (const c of this.channels.values()) if (c.id === id) out[c.ch] = c.target;
    return out;
  }

  set(id, ch, value, dur = 0.6) {
    const key = `${id}|${ch}`;
    let c = this.channels.get(key);
    if (!c) { c = { id, ch, cur: 0, target: 0, dur }; this.channels.set(key, c); }
    c.target = value; c.dur = Math.max(0.01, dur);
    const ps = this.partsOf(id)[ch];
    c.parts = Array.isArray(ps) ? ps : [];
    return c;
  }

  toggle(id, ch, dur) { return this.set(id, ch, this.get(id, ch) > 0.5 ? 0 : 1, dur); }

  /** Move a whole piece of furniture visually (e.g. pull a chair out). World pose target. */
  setVisualPose(id, item, pose, dur = 0.5) {
    const m = this.meshes.get(id); if (!m) return;
    const inner = m.userData.inner || m.children[0];
    // target local transform of `inner` inside the item root
    const dx = pose.x - item.x, dz = pose.z - item.z, c = Math.cos(item.rot), s = Math.sin(item.rot);
    const to = { x: dx * c - dz * s, z: dx * s + dz * c, rot: pose.rot - item.rot };
    const prev = this.offsets.get(id);
    const from = { x: inner.position.x, z: inner.position.z, rot: inner.rotation.y };
    this.offsets.set(id, { inner, from, to, t: 0, dur, base: prev?.base || { x: 0, z: 0, rot: 0 } });
  }

  clearVisualPose(id, dur = 0.5) {
    const o = this.offsets.get(id); if (!o) return;
    this.offsets.set(id, { ...o, from: { x: o.inner.position.x, z: o.inner.position.z, rot: o.inner.rotation.y }, to: { x: 0, z: 0, rot: 0 }, t: 0, dur, clearing: true });
  }

  update(dt) {
    for (const c of this.channels.values()) {
      if (c.cur === c.target && !c.dirty) continue;
      const step = dt / c.dur;
      c.cur = c.target > c.cur ? Math.min(c.target, c.cur + step) : Math.max(c.target, c.cur - step);
      for (const p of c.parts) applyPart(p, smooth(c.cur));
      c.dirty = false;
    }
    for (const [id, o] of this.offsets) {
      o.t = Math.min(1, o.t + dt / o.dur);
      const k = smooth(o.t);
      o.inner.position.x = o.from.x + (o.to.x - o.from.x) * k;
      o.inner.position.z = o.from.z + (o.to.z - o.from.z) * k;
      o.inner.rotation.y = o.from.rot + (o.to.rot - o.from.rot) * k;
      if (o.clearing && o.t >= 1) this.offsets.delete(id);
    }
  }

  /** Collision boxes for opened doors (wardrobe, fridge, cupboards) so you can't walk through them. */
  dynamicObstacles() {
    const out = [];
    for (const c of this.channels.values()) {
      if (c.cur < 0.15) continue;
      const item = this.items.find((i) => i.id === c.id);
      if (!item) continue;
      for (const p of c.parts) {
        if (p.kind !== 'rot' || !p.panel || p.axis !== 'y') continue;
        const a = p.node.rotation.y, { len, dir, thick, h } = p.panel;
        const cx = p.node.position.x + 0.5 * len * dir * Math.cos(a), cz = p.node.position.z - 0.5 * len * dir * Math.sin(a);
        const [wx, wz] = localToWorld(item, cx, cz);
        out.push({ x: wx, z: wz, rot: item.rot + a, hw: len / 2, hd: thick / 2 + 0.01, h, label: `${CATALOG[item.type].label} door`, item: { id: item.id } });
      }
    }
    return out;
  }

  /** Restore every part and offset to its editor look (end of the Walk Mode session). */
  reset() {
    for (const c of this.channels.values()) for (const p of c.parts || []) applyPart(p, 0);
    this.channels.clear();
    for (const o of this.offsets.values()) { o.inner.position.set(0, 0, 0); o.inner.rotation.set(0, 0, 0); }
    this.offsets.clear();
    for (const m of this.meshes.values()) { if (m.userData.parts?.swivel) m.userData.parts.swivel.rotation.y = 0; }
  }
}

const tmpColor = new THREE.Color();
export function applyPart(p, v) {
  switch (p.kind) {
    case 'rot': p.node.rotation[p.axis] = p.from + (p.to - p.from) * v; break;
    case 'pos': p.node.position[p.axis] = p.from + (p.to - p.from) * v; break;
    case 'scale': p.node.scale[p.axis] = p.from + (p.to - p.from) * v; break;
    case 'emissive': p.mat.emissiveIntensity = p.from + (p.to - p.from) * v; break;
    case 'emissiveColor':
      p.mat.emissive.copy(tmpColor.copy(p.from).lerp(p.to, v));
      p.mat.emissiveIntensity = p.fromI + (p.toI - p.fromI) * v; break;
    case 'color': p.mat.color.copy(tmpColor.copy(p.from).lerp(p.to, v)); break;
    case 'light': p.light.intensity = p.from + (p.to - p.from) * v; break;
    case 'visible': p.node.visible = v > 0.02; break;
    default: break;
  }
}
