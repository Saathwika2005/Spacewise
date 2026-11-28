// Procedural interaction poses for a Mixamo-style humanoid rig.
//
// These are AUTHORED KEY POSES (not motion capture). Each pose lists joint
// rotations in the character frame (+Z forward, +Y up, +X = character's left),
// applied in order about fixed axes; children inherit their parent's rotation.
// Left-side joints are mirrored to the right automatically (x kept, y/z
// negated) unless a pose gives the right side explicitly. Looping poses are
// functions of phase p ∈ [0, 1). Poses are baked into AnimationClips with
// RigFrame and cross-faded by the AnimationMixer like any other clip.
//
// Reference directions in this frame:
//   thigh  x −90  → leg points forward (sitting);  shin  x +90 → knee bend
//   arm    z −80  → left arm hangs down (T-pose arm is horizontal)
//   arm    y −80  → left arm points forward;  right arm y +80
//   forearm y −a  → left elbow flexes forward;  spine x +a → lean forward
import * as THREE from 'three';

const S = Math.sin, TAU = Math.PI * 2;
const sym = (L) => L; // marker for readability

const ARMS_DOWN = {
  LeftShoulder: [], LeftArm: [['z', -76], ['x', -6]], LeftForeArm: [['y', -14]], LeftHand: [['z', -6]],
};
const SEATED_LEGS = {
  LeftUpLeg: [['x', -88], ['y', 4]], LeftLeg: [['x', 92]], LeftFoot: [['x', -6]],
};

/** name → { loop?: seconds, bones: spec | (p) => spec } */
export const POSES = {
  stand: { bones: sym({ ...ARMS_DOWN }) },

  // --- sitting ------------------------------------------------------------
  crouch: { bones: {
    ...ARMS_DOWN, LeftUpLeg: [['x', -62]], LeftLeg: [['x', 96]], LeftFoot: [['x', -32]],
    Spine: [['x', 20]], Spine1: [['x', 8]], LeftArm: [['z', -66], ['x', -34]], LeftForeArm: [['y', -30]],
  } },
  sit: { loop: 4, bones: (p) => ({
    ...SEATED_LEGS, Spine: [['x', 3 + 1.2 * S(p * TAU)]], Neck: [['x', 4]],
    LeftArm: [['z', -74], ['x', -34]], LeftForeArm: [['y', -42]], LeftHand: [['z', -10]],
  }) },
  watch: { loop: 6, bones: (p) => ({
    ...SEATED_LEGS, Spine: [['x', -6]], Spine1: [['x', -3]], Head: [['x', 2], ['y', 4 * S(p * TAU)]],
    LeftArm: [['z', -72], ['x', -26]], LeftForeArm: [['y', -50]],
  }) },
  type: { loop: 0.9, bones: (p) => ({
    ...SEATED_LEGS, Spine: [['x', 10]], Neck: [['x', 6]], Head: [['x', 4]],
    LeftArm: [['z', -78], ['x', -42], ['y', 8]], LeftForeArm: [['y', -78 + 3 * S(p * TAU)]], LeftHand: [['z', 8 * S(p * TAU * 2)]],
    RightArm: [['z', 78], ['x', -42], ['y', -8]], RightForeArm: [['y', 78 - 3 * S(p * TAU + 1.7)]], RightHand: [['z', -8 * S(p * TAU * 2 + 1.7)]],
  }) },
  // knees up, feet flat on the floor, forearms resting on the knees
  floorSit: { loop: 5, bones: (p) => ({
    LeftUpLeg: [['x', -118], ['y', 9]], LeftLeg: [['x', 50]], LeftFoot: [['x', 40]],
    Spine: [['x', 6 + 1.5 * S(p * TAU)]], Neck: [['x', 4]],
    LeftArm: [['z', -62], ['x', -52]], LeftForeArm: [['y', -38]], LeftHand: [['z', -10]],
  }) },

  // --- lying (on the back; head towards character −Z) ----------------------
  lie: { loop: 4.5, bones: (p) => ({
    Hips: [['x', -90]], LeftUpLeg: [['x', -4]], LeftLeg: [['x', 6]], LeftFoot: [['x', -40]],
    Spine1: [['x', 1.5 * S(p * TAU)]], Head: [['x', -6], ['y', 14]],
    LeftArm: [['z', -84], ['x', 2]], LeftForeArm: [['y', -4]], LeftHand: [['z', -4]],
  }) },

  // --- standing gestures -----------------------------------------------------
  reach: { bones: {
    ...ARMS_DOWN, Spine: [['x', 6]], Head: [['x', 4]],
    RightArm: [['y', 76], ['x', 18]], RightForeArm: [['y', 22]], RightHand: [['z', -8]],
  } },
  reachLow: { bones: {
    ...ARMS_DOWN, Spine: [['x', 22]], Spine1: [['x', 10]], Head: [['x', 10]],
    LeftUpLeg: [['x', -14]], LeftLeg: [['x', 24]], LeftFoot: [['x', -10]],
    RightArm: [['y', 72], ['x', 46]], RightForeArm: [['y', 18]],
  } },
  inspect: { loop: 3.5, bones: (p) => ({
    ...ARMS_DOWN, Spine: [['x', 12]], Neck: [['x', 10]], Head: [['x', 12], ['y', 10 * S(p * TAU)]],
    LeftArm: [['z', -74], ['x', -36]], LeftForeArm: [['y', -60]],
  }) },
  browse: { loop: 4, bones: (p) => ({
    ...ARMS_DOWN, Spine: [['y', 6 * S(p * TAU)]], Head: [['x', -4 + 8 * S(p * TAU + 1)], ['y', 8 * S(p * TAU)]],
    RightArm: [['y', 72], ['x', 6 + 22 * S(p * TAU)], ['z', 6]], RightForeArm: [['y', 28]], RightHand: [['z', -10]],
  }) },
  wash: { loop: 1, bones: (p) => ({
    ...ARMS_DOWN, Spine: [['x', 16]], Neck: [['x', 8]],
    LeftArm: [['z', -78], ['x', -40]], LeftForeArm: [['y', -64 + 8 * S(p * TAU)]],
    RightArm: [['z', 78], ['x', -40]], RightForeArm: [['y', 64 + 8 * S(p * TAU + Math.PI)]],
  }) },
  cook: { loop: 1.6, bones: (p) => ({
    ...ARMS_DOWN, Spine: [['x', 9]], Head: [['x', 12]],
    LeftArm: [['z', -74], ['x', -24]], LeftForeArm: [['y', -40]],
    RightArm: [['y', 66], ['x', 34 + 6 * S(p * TAU)], ['y', 10 * Math.cos(p * TAU)]], RightForeArm: [['y', 30]],
  }) },
  water: { loop: 1.4, bones: (p) => ({
    ...ARMS_DOWN, Spine: [['x', 14]], Head: [['x', 14]],
    RightArm: [['y', 70], ['x', 34]], RightForeArm: [['y', 14]], RightHand: [['z', -24 + 8 * S(p * TAU)]],
  }) },
  drink: { loop: 3, bones: (p) => ({
    ...ARMS_DOWN, Head: [['x', -6 * Math.max(0, S(p * TAU))]],
    RightArm: [['z', 70], ['x', -32]], RightForeArm: [['y', 128 + 6 * Math.max(0, S(p * TAU))]], RightHand: [['z', 10]],
  }) },
  wipe: { loop: 1.2, bones: (p) => ({
    ...ARMS_DOWN, Spine: [['x', 26]], Head: [['x', 10]],
    RightArm: [['y', 70], ['x', 42], ['y', 14 * S(p * TAU)]], RightForeArm: [['y', 14]],
  }) },
};

function mirror(list) { return list.map(([a, d]) => [a, a === 'x' ? d : -d]); }

function quatFrom(list) {
  const q = new THREE.Quaternion(), r = new THREE.Quaternion();
  const ax = { x: new THREE.Vector3(1, 0, 0), y: new THREE.Vector3(0, 1, 0), z: new THREE.Vector3(0, 0, 1) };
  for (const [a, deg] of list) { r.setFromAxisAngle(ax[a], (deg * Math.PI) / 180); q.premultiply(r); }
  return q;
}

/** Expand a pose spec (left side + explicit right overrides) into full bone → rotations. */
function expand(spec) {
  const out = {};
  for (const [k, v] of Object.entries(spec)) {
    out[k] = v;
    if (k.startsWith('Left')) { const r = 'Right' + k.slice(4); if (!(r in spec)) out[r] = mirror(v); }
  }
  return out;
}

/** Bake every pose for a RigFrame. Returns Map name → AnimationClip. */
export function buildPoseClips(rig, names = Object.keys(POSES)) {
  const clips = new Map();
  for (const name of names) {
    const def = POSES[name];
    const specAt = typeof def.bones === 'function' ? def.bones : () => def.bones;
    clips.set(name, rig.bake(`pose:${name}`, def.loop || 0, 20, (t) => {
      const p = def.loop ? t / def.loop : 0;
      const spec = expand(specAt(p));
      const q = new Map();
      for (const [short, list] of Object.entries(spec)) {
        const n = rig.bone(short);
        if (n) q.set(n, quatFrom(list));
      }
      return { mode: 'delta', q };
    }));
  }
  return clips;
}
