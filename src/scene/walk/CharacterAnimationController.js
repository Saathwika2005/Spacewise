// Character animation for Walk Mode.
//
// GLBAnimator (rigged character) — one THREE.AnimationMixer, two layers:
//   locomotion: motion-captured idle / walk / run, weighted by the character's
//               ACTUAL ground speed (after collision). Walk/run playback rate is
//               speed / clip's natural speed, where the natural speed is measured
//               from the clip itself (planted-foot velocity), so feet don't skate.
//               On stopping, the walk keeps cycling at ≥70% rate while it fades
//               into idle, so the step completes instead of freezing mid-stride.
//   pose:       interaction poses (sit, lie, type, reach…) from CharacterPoses,
//               cross-faded with smoothstep weights; the locomotion layer gets
//               whatever weight the pose layer leaves (they always sum to 1).
// Root motion is stripped (hips drift removed), so only the movement controller
// moves the character, and clips can't rotate it (the controller owns yaw).
//
// ProceduralAnimator — distance-driven gait for the fallback humanoid, with
// simple joint-angle versions of the interaction poses.
import * as THREE from 'three';

const clamp01 = (v) => Math.max(0, Math.min(1, v));
const smooth = (t) => t * t * (3 - 2 * t);
const damp = (cur, want, rate, dt) => cur + (want - cur) * (1 - Math.exp(-rate * dt));

export class GLBAnimator {
  constructor(model, clips, poseClips = new Map()) {
    this.model = model;
    this.mixer = new THREE.AnimationMixer(model);
    const find = (re) => clips.find((c) => re.test(c.name));
    const prep = (clip) => (clip ? sanitizeClip(clip, model) : null);
    this.clips = { idle: prep(find(/idle/i)), walk: prep(find(/walk/i)), run: prep(find(/run/i)) };
    if (!this.clips.walk) throw new Error('Character has no walk clip');
    this.actions = {};
    for (const [k, clip] of Object.entries(this.clips)) {
      if (!clip) continue;
      const a = this.mixer.clipAction(clip);
      a.setEffectiveWeight(k === 'idle' ? 1 : 0); a.play();
      this.actions[k] = a;
    }
    this.poses = new Map();
    for (const [name, clip] of poseClips) {
      const a = this.mixer.clipAction(clip);
      a.setEffectiveWeight(0); a.play();
      this.poses.set(name, { action: a, w: 0 });
    }
    this.pose = null;
    this.fade = 0.45;
    this.walkNatural = 1.4;
    this.runNatural = 3.2;
    this.smoothSpeed = 0;
    this.walkRate = 1;
  }

  hasPose(name) { return this.poses.has(name); }

  /** Cross-fade to an interaction pose (null = back to locomotion). */
  setPose(name, fade = 0.45) {
    if (name && !this.poses.has(name)) name = this.poses.has('stand') ? 'stand' : null;
    if (name !== this.pose) {
      const p = name && this.poses.get(name);
      if (p && p.w === 0) p.action.time = 0;
    }
    this.pose = name;
    this.fade = Math.max(0.05, fade);
  }

  poseIdle() {
    for (const [k, a] of Object.entries(this.actions)) { a.time = 0; a.setEffectiveWeight(k === 'idle' || (!this.actions.idle && k === 'walk') ? 1 : 0); }
    for (const p of this.poses.values()) { p.w = 0; p.action.setEffectiveWeight(0); }
    this.pose = null;
    this.mixer.update(0);
  }

  /**
   * Natural ground speed of a locomotion clip = speed of the planted foot
   * relative to the body (median over frames where the foot is at its lowest).
   */
  calibrate(holder) {
    // heel (foot bone) and toe contacts together: the foot rolls heel→toe during
    // stance, so averaging both lands on the speed with the least visible slip
    const feet = [];
    this.model.traverse((o) => { if (o.isBone && /(left|right).?(toe.?base|foot)$/i.test(o.name)) feet.push(o); });
    if (!feet.length) return;
    const measure = (key, lo, hi, fallback) => {
      const a = this.actions[key]; if (!a) return fallback;
      for (const [k, b] of Object.entries(this.actions)) b.setEffectiveWeight(k === key ? 1 : 0);
      const T = a.getClip().duration, N = 90, P = feet.map(() => []);
      const v = new THREE.Vector3();
      for (let i = 0; i <= N; i++) {
        a.time = (T * i) / N; this.mixer.update(0); holder.updateMatrixWorld(true);
        feet.forEach((f, k) => P[k].push(f.getWorldPosition(v).clone()));
      }
      const speeds = [];
      for (const path of P) {
        const ymin = Math.min(...path.map((p) => p.y));
        for (let i = 0; i < N; i++) {
          if (path[i].y < ymin + 0.012 && path[i + 1].y < ymin + 0.012) speeds.push(-(path[i + 1].z - path[i].z) / (T / N));
        }
      }
      speeds.sort((x, y) => x - y);
      const m = speeds[speeds.length >> 1];
      return m > lo && m < hi ? m : fallback;
    };
    this.walkNatural = measure('walk', 0.5, 2.6, 1.4);
    this.runNatural = measure('run', 1.5, 6, 3.2);
    this.poseIdle();
  }

  update(dt, speed) {
    this.smoothSpeed = damp(this.smoothSpeed, speed, speed > this.smoothSpeed ? 10 : 7, dt);
    const s = this.smoothSpeed;
    const { idle, walk, run } = this.actions;

    // pose layer (smoothstep cross-fade; weights of fading-in/out poses sum to 1)
    let poseTotal = 0;
    for (const [name, p] of this.poses) {
      const target = name === this.pose ? 1 : 0;
      const step = dt / this.fade;
      p.w = target > p.w ? Math.min(target, p.w + step) : Math.max(target, p.w - step);
      const w = smooth(p.w);
      p.action.setEffectiveWeight(w);
      poseTotal += w;
    }
    const loco = Math.max(0, 1 - poseTotal);

    // locomotion layer
    const moveW = smooth(clamp01(s / 0.5));
    const runStart = this.walkNatural * 1.15, runFull = Math.max(runStart + 0.3, Math.min(this.runNatural, 2.5));
    const runW = run ? smooth(clamp01((s - runStart) / (runFull - runStart))) : 0;
    idle?.setEffectiveWeight(loco * (1 - moveW));
    walk.setEffectiveWeight(loco * (idle ? moveW : 1) * (1 - runW));
    // keep the cycle rolling while fading out so the step completes naturally
    const wantRate = s / this.walkNatural;
    this.walkRate = Math.max(0.7, Math.min(1.8, wantRate > 0.05 ? wantRate : this.walkRate));
    walk.setEffectiveTimeScale(this.walkRate);
    if (run) {
      run.setEffectiveWeight(loco * moveW * runW);
      run.setEffectiveTimeScale(Math.max(0.6, Math.min(2, s / this.runNatural)));
      if (runW > 0 && runW < 1) run.time = (walk.time / walk.getClip().duration) * run.getClip().duration;
    }
    this.mixer.update(dt);
  }

  stop() { this.smoothSpeed = 0; this.walkRate = 1; this.poseIdle(); }
}

/**
 * Clone a clip keeping bone rotations plus the hips position with its net drift
 * removed (in-place locomotion). Scale tracks and tracks on the model's own
 * top node are dropped so a clip can't move, rotate or rescale the character.
 */
function sanitizeClip(clip, model) {
  const c = clip.clone();
  const topName = model.name;
  let hipsName = null;
  model.traverse((o) => { if (!hipsName && o.isBone && /hips|pelvis/i.test(o.name)) hipsName = o.name; });
  c.tracks = c.tracks.filter((t) => {
    const [node, prop] = splitTrack(t.name);
    if (topName && node === topName) return false;
    if (prop === 'scale') return false;
    if (prop === 'position') return node === hipsName;
    return true;
  });
  for (const t of c.tracks) {
    const [node, prop] = splitTrack(t.name);
    if (prop !== 'position' || node !== hipsName) continue;
    const v = t.values, n = t.times.length;
    if (n < 2) continue;
    const t0 = t.times[0], T = t.times[n - 1] - t0 || 1;
    const d = [v[(n - 1) * 3] - v[0], v[(n - 1) * 3 + 1] - v[1], v[(n - 1) * 3 + 2] - v[2]];
    for (let i = 0; i < n; i++) {
      const f = (t.times[i] - t0) / T;
      for (let k = 0; k < 3; k++) v[i * 3 + k] -= d[k] * f;
    }
  }
  return c;
}

function splitTrack(name) {
  const i = name.lastIndexOf('.');
  return [name.slice(0, i), name.slice(i + 1)];
}

// ----------------------------------------------------------------------------
// Fallback humanoid: distance-driven gait + simple joint-angle poses.
const PROC_POSES = {
  stand: {},
  crouch: { hip: -1.0, knee: 1.6, ankle: -0.6, spine: 0.35, arm: -0.4, elbow: -0.5 },
  sit: { hip: -1.55, knee: 1.6, spine: 0.05, arm: -0.5, elbow: -0.7 },
  watch: { hip: -1.55, knee: 1.6, spine: -0.1, arm: -0.4, elbow: -0.9 },
  type: { hip: -1.55, knee: 1.6, spine: 0.15, arm: -0.8, elbow: -1.2 },
  floorSit: { hip: -1.45, knee: 0.4, spine: -0.1, arm: 0.5, elbow: 0 },
  lie: { body: -Math.PI / 2, arm: 0, elbow: -0.3 },
  reach: { armR: -1.3, elbowR: -0.3, spine: 0.1 },
  reachLow: { armR: -0.9, elbowR: -0.2, spine: 0.4, hip: -0.25, knee: 0.4 },
  inspect: { spine: 0.25, arm: -0.6, elbow: -1.0 },
  browse: { armR: -1.6, elbowR: -0.4, head: -0.15 },
  wash: { spine: 0.3, arm: -0.7, elbow: -1.1 },
  cook: { armR: -1.0, elbowR: -0.6, spine: 0.15 },
  water: { armR: -1.0, elbowR: -0.2, spine: 0.25 },
  drink: { armR: -0.5, elbowR: -2.2 },
  wipe: { armR: -0.9, elbowR: -0.2, spine: 0.45 },
};

export class ProceduralAnimator {
  constructor(rig) {
    this.rig = rig;
    this.phase = 0;
    this.smoothSpeed = 0;
    this.legLen = 0.86;
    this.pose = null;
    this.poseW = 0;
    this.poseFrom = {};
    this.cur = {};
    this.fade = 0.45;
  }

  hasPose(name) { return name in PROC_POSES; }
  setPose(name, fade = 0.45) {
    if (name && !(name in PROC_POSES)) name = 'stand';
    if (name !== this.pose) { this.poseFrom = { ...this.cur }; this.poseW = 0; }
    this.pose = name; this.fade = Math.max(0.05, fade);
  }

  update(dt, speed) {
    const r = this.rig;
    this.smoothSpeed = damp(this.smoothSpeed, speed, speed > this.smoothSpeed ? 12 : 9, dt);
    const s = this.smoothSpeed;
    const gait = clamp01(s / 1.35), runK = clamp01((s - 1.6) / 0.9);
    const A = 0.08 + gait * 0.34 + runK * 0.18;
    const stride = 4 * this.legLen * Math.sin(A);
    if (s > 0.02) this.phase += (2 * Math.PI * s * dt) / stride;
    else this.phase = damp(this.phase, Math.round(this.phase / Math.PI) * Math.PI, 6, dt);
    const p = this.phase, sp = Math.sin(p), cp = Math.cos(p);
    const live = clamp01(s / 0.2);

    // locomotion angles
    const loco = {
      hipL: -A * sp * live, hipR: A * sp * live,
      kneeL: live * (0.08 + (0.55 + runK * 0.5) * Math.max(0, cp)), kneeR: live * (0.08 + (0.55 + runK * 0.5) * Math.max(0, -cp)),
      armL: A * 0.75 * live * sp, armR: -A * 0.75 * live * sp,
      elbowL: -0.12 - live * 0.3, elbowR: -0.12 - live * 0.3, spine: 0.04 * gait, body: 0, head: 0,
    };
    // pose target (joint-angle approximation of the GLB poses)
    const P = this.pose ? PROC_POSES[this.pose] : null;
    this.poseW = Math.min(1, this.poseW + dt / this.fade);
    const k = smooth(this.poseW);
    const tgt = P ? {
      hipL: P.hip ?? 0, hipR: P.hip ?? 0, kneeL: P.knee ?? 0, kneeR: P.knee ?? 0,
      armL: P.arm ?? 0, armR: P.armR ?? P.arm ?? 0, elbowL: P.elbow ?? -0.12, elbowR: P.elbowR ?? P.elbow ?? -0.12,
      spine: P.spine ?? 0, body: P.body ?? 0, head: P.head ?? 0,
    } : loco;
    for (const key of Object.keys(loco)) {
      const from = this.poseFrom[key] ?? loco[key];
      this.cur[key] = P || this.poseW < 1 ? from + (tgt[key] - from) * k : loco[key];
    }
    if (!P && this.poseW >= 1) this.poseFrom = {};
    const c = this.cur;
    r.hipL.rotation.x = c.hipL; r.hipR.rotation.x = c.hipR;
    r.kneeL.rotation.x = c.kneeL; r.kneeR.rotation.x = c.kneeR;
    r.ankleL.rotation.x = -0.5 * (c.hipL + c.kneeL); r.ankleR.rotation.x = -0.5 * (c.hipR + c.kneeR);
    r.shoulderL.rotation.x = c.armL; r.shoulderR.rotation.x = c.armR;
    r.shoulderL.rotation.z = 0.06; r.shoulderR.rotation.z = -0.06;
    r.elbowL.rotation.x = c.elbowL; r.elbowR.rotation.x = c.elbowR;
    r.hips.rotation.x = c.body;
    r.hips.position.y = 0.95 - live * (0.012 + runK * 0.02) * (1 - Math.abs(cp)) * (P ? 0 : 1);
    r.hips.rotation.y = P ? 0 : 0.07 * sp * live;
    r.spine.rotation.y = P ? 0 : -0.12 * sp * live;
    r.spine.rotation.x = c.spine + runK * 0.1;
    r.headP.rotation.x = c.head;
  }

  stop() { this.smoothSpeed = 0; this.phase = 0; this.pose = null; this.poseW = 1; this.poseFrom = {}; this.update(0.016, 0); }
}
