// Skeleton frame + clip baking for a humanoid rig.
//
// RigFrame captures a rig's T-pose ("rest") in a shared character frame
// (+Z forward, +Y up, +X = character's left) and bakes AnimationClips from
// per-bone rotations expressed relative to that rest pose:
//
//   world(b) = D(b) · rest(b)          D = rotation applied to the bone,
//   local(b) = world(parent)⁻¹ · world(b)      measured in the character frame
//
// Two producers use it:
//   * retargetClips(): D(b) = sourceWorld(b) · sourceRest(b)⁻¹ — moves
//     motion-captured clips between rigs with different rest conventions.
//   * CharacterPoses: D(b) = D(parent) · R(b) — hand-authored poses where
//     R(b) is a joint rotation in the character frame (e.g. "thigh −90° about X").
import * as THREE from 'three';

const UP = new THREE.Vector3(0, 1, 0);
const IDENTITY = new THREE.Quaternion();

export function bonesByName(model) {
  const map = new Map();
  model.traverse((o) => { if (o.isBone) map.set(o.name, o); });
  return map;
}

/** Pose a model with a clip at time t (via a throwaway mixer). */
export function poseWithClip(model, clip, t = 0) {
  const mixer = new THREE.AnimationMixer(model);
  const a = mixer.clipAction(clip); a.play(); a.time = t; mixer.update(0);
  return mixer;
}

/** Facing of a posed model: forward = left × up. Returns yaw that turns it to +Z. */
export function facingCorrection(model) {
  const find = (re) => { let f = null; model.traverse((o) => { if (!f && o.isBone && re.test(o.name)) f = o; }); return f; };
  const L = find(/left.?(arm|shoulder)$/i) || find(/left.?up.?leg$/i);
  const R = find(/right.?(arm|shoulder)$/i) || find(/right.?up.?leg$/i);
  if (!L || !R) return 0;
  const left = L.getWorldPosition(new THREE.Vector3()).sub(R.getWorldPosition(new THREE.Vector3()));
  left.y = 0;
  if (left.lengthSq() < 1e-12) return 0;
  const fwd = new THREE.Vector3().crossVectors(left.normalize(), UP);
  return -Math.atan2(fwd.x, fwd.z);
}

export class RigFrame {
  /**
   * @param rig { holder, model, tpose } — holder unparented, unscaled, at the
   *   origin, already yaw-corrected so the model faces +Z. tpose may be null
   *   when the bind pose is the T-pose.
   */
  constructor({ holder, model, tpose }) {
    this.holder = holder; this.model = model;
    this.bones = bonesByName(model);
    const depth = (b) => { let d = 0; for (let p = b.parent; p; p = p.parent) d++; return d; };
    this.names = [...this.bones.keys()].sort((a, b) => depth(this.bones.get(a)) - depth(this.bones.get(b)));
    this.parent = new Map();
    for (const n of this.names) {
      let p = this.bones.get(n).parent;
      while (p && !this.bones.has(p.name)) p = p.parent;
      this.parent.set(n, p ? p.name : null);
    }
    this.hipsName = this.names.find((n) => /hips|pelvis/i.test(n));
    this.prefix = this.hipsName ? this.hipsName.replace(/hips|pelvis/i, '') : '';

    const mixer = tpose ? poseWithClip(model, tpose) : null;
    holder.updateMatrixWorld(true);
    this.rest = new Map(this.names.map((n) => [n, this.bones.get(n).getWorldQuaternion(new THREE.Quaternion())]));
    this.restInv = new Map([...this.rest].map(([n, q]) => [n, q.clone().invert()]));
    const hips = this.bones.get(this.hipsName);
    this.hipsRestWorld = hips.getWorldPosition(new THREE.Vector3());
    this.hipParent = hips.parent;
    this.hipsRestLocal = hips.parent.worldToLocal(this.hipsRestWorld.clone());
    this.staticParentQ = new Map();
    for (const n of this.names) {
      if (!this.parent.get(n)) this.staticParentQ.set(n, this.bones.get(n).parent.getWorldQuaternion(new THREE.Quaternion()));
    }
    mixer?.stopAllAction();
  }

  /** Full bone name from a short Mixamo-style name ("LeftArm"). */
  bone(short) { return this.bones.has(this.prefix + short) ? this.prefix + short : null; }

  /**
   * Bake a clip.
   * @param sample (t) => { mode: 'world'|'delta', q: Map<name, Quaternion>, hips?: Vector3 world offset }
   *   'world': q gives target world rotations (missing bones follow their parent rigidly)
   *   'delta': q gives joint rotations R(b), composed down the hierarchy
   */
  bake(name, duration, fps, sample) {
    const frames = duration > 0 ? Math.max(2, Math.round(duration * fps) + 1) : 2;
    const len = duration > 0 ? duration : 0.5;
    const times = new Float32Array(frames);
    const qv = new Map(this.names.map((n) => [n, new Float32Array(frames * 4)]));
    const pv = new Float32Array(frames * 3);
    const world = new Map(), D = new Map(), prev = new Map();
    const tmpP = new THREE.Vector3();
    for (let f = 0; f < frames; f++) {
      const t = (f / (frames - 1)) * len;
      times[f] = t;
      const s = sample(duration > 0 ? t : 0);
      for (const n of this.names) {
        const p = this.parent.get(n);
        let d;
        if (s.mode === 'world' && s.q.has(n)) d = s.q.get(n).clone().multiply(this.restInv.get(n));
        else if (s.mode === 'delta') d = (p ? D.get(p).clone() : new THREE.Quaternion()).multiply(s.q.get(n) || IDENTITY);
        else d = p ? D.get(p).clone() : new THREE.Quaternion();
        D.set(n, d);
        const w = d.clone().multiply(this.rest.get(n));
        world.set(n, w);
        const parentW = p ? world.get(p) : this.staticParentQ.get(n);
        const local = parentW.clone().invert().multiply(w).normalize();
        const pq = prev.get(n);
        if (pq && pq.dot(local) < 0) local.set(-local.x, -local.y, -local.z, -local.w);
        prev.set(n, local);
        local.toArray(qv.get(n), f * 4);
      }
      tmpP.copy(this.hipsRestWorld);
      if (s.hips) tmpP.add(s.hips);
      this.hipParent.worldToLocal(tmpP);
      tmpP.toArray(pv, f * 3);
    }
    const tracks = this.names.map((n) => new THREE.QuaternionKeyframeTrack(`${n}.quaternion`, times, qv.get(n)));
    tracks.push(new THREE.VectorKeyframeTrack(`${this.hipsName}.position`, times, pv));
    return new THREE.AnimationClip(name, len, tracks);
  }
}

/** Retarget motion clips from `src` rig onto `dst` (both RigFrames, sharing bone names). */
export function retargetClips(src, dst, clips, fps = 30) {
  const shared = dst.names.filter((n) => src.bones.has(n));
  const hipScale = Math.abs(src.hipsRestWorld.y) > 1e-6 ? dst.hipsRestWorld.y / src.hipsRestWorld.y : 1;
  const out = [];
  for (const clip of clips) {
    const mixer = new THREE.AnimationMixer(src.model);
    const action = mixer.clipAction(clip); action.play();
    const tmp = new THREE.Quaternion();
    out.push(dst.bake(clip.name, clip.duration, fps, (t) => {
      action.time = t; mixer.update(0); src.holder.updateMatrixWorld(true);
      const q = new Map();
      for (const n of shared) {
        const sw = src.bones.get(n).getWorldQuaternion(tmp).clone().multiply(src.restInv.get(n));
        q.set(n, sw.multiply(dst.rest.get(n)));
      }
      const hips = src.bones.get(src.hipsName).getWorldPosition(new THREE.Vector3()).sub(src.hipsRestWorld).multiplyScalar(hipScale);
      return { mode: 'world', q, hips };
    }));
    mixer.stopAllAction(); mixer.uncacheRoot(src.model);
  }
  return out;
}
