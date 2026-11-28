// Walk Mode character: node hierarchy and model loading.
//
//   root    (world position + Y-only yaw — written ONLY by CharacterController)
//   └─ visual  (persona scale; vertical/forward offset while seated or lying)
//      └─ holder (one-time forward-axis correction, height scale, floor offset)
//         └─ model (GLB scene or procedural humanoid; animated internally)
//
// Body:   public/models/Michelle.glb — realistic casual human, Mixamo skeleton.
// Motion: public/models/Xbot.glb — Mixamo motion-captured idle / walk / run
//         (same bone names), retargeted onto Michelle in world space at load.
//         The Xbot walk was chosen over the Soldier walk after measuring both:
//         the Soldier's gait is asymmetric (right-foot ground contact 27% of the
//         cycle vs 47% left), which reads as halting individual steps.
// Poses:  sit / lie / reach / type / … are procedural key poses
//         (CharacterPoses.js) baked onto the same skeleton.
// Fallbacks: Xbot as the body if Michelle fails; procedural humanoid if both fail.
//
// Mixamo exports are authored Z-up: their top node carries a ±90° X rotation
// and a 0.01 scale. That node is never touched; the model's facing is measured
// from its shoulder bones and corrected once about Y on `holder`.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { GLBAnimator, ProceduralAnimator } from './CharacterAnimationController.js';
import { RigFrame, facingCorrection, poseWithClip, retargetClips } from './CharacterRetarget.js';
import { buildPoseClips } from './CharacterPoses.js';

export const CHARACTER_HEIGHT = 1.72;
const BASE = (typeof import.meta !== 'undefined' && import.meta.env?.BASE_URL) || '/';
const BODY_URL = `${BASE}models/Michelle.glb`;
const MOTION_URL = `${BASE}models/Xbot.glb`;

export function createCharacterRoot() {
  const root = new THREE.Group();
  root.name = 'walk-character';
  const visual = new THREE.Group();
  visual.name = 'walk-character-visual';
  root.add(visual);
  return { root, visual };
}

const loadGLB = (url) => new Promise((res, rej) => new GLTFLoader().load(url, res, undefined, rej));

/** Resolves to a body { model, animator, source, hipHeight, hand } or rejects. */
export async function loadRiggedCharacter() {
  const [body, motion] = await Promise.allSettled([loadGLB(BODY_URL), loadGLB(MOTION_URL)]);
  if (motion.status !== 'fulfilled') throw motion.reason;
  const wanted = ['idle', 'walk', 'run'].map((k) => motion.value.animations.find((c) => c.name.toLowerCase() === k)).filter(Boolean);
  const src = new RigFrame(wrap(motion.value));
  if (body.status === 'fulfilled') {
    try {
      const dst = new RigFrame(wrap(body.value));
      return finish(dst, retargetClips(src, dst, wanted), 'glb:michelle');
    } catch (e) {
      console.warn('[walk] retarget failed, using the motion rig as the body:', e);
    }
  }
  return finish(src, wanted, 'glb:xbot');
}

/** Holder + T-pose + one-time facing correction (model faces +Z inside holder). */
function wrap(gltf) {
  const model = gltf.scene;
  const holder = new THREE.Group();
  holder.add(model);
  const tpose = gltf.animations.find((c) => /t-?pose/i.test(c.name)) || null; // Xbot: bind pose is the T-pose
  if (tpose) poseWithClip(model, tpose).stopAllAction();
  holder.updateMatrixWorld(true);
  holder.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), facingCorrection(model));
  holder.updateMatrixWorld(true);
  return { holder, model, tpose };
}

function finish(rig, clips, source) {
  const { holder, model } = rig;
  model.traverse((o) => {
    if (o.isMesh) {
      o.castShadow = true; o.receiveShadow = false;
      o.frustumCulled = false; // skinned bounds don't follow the animation
    }
  });
  const poses = buildPoseClips(rig);
  const animator = new GLBAnimator(model, clips, poses);
  animator.poseIdle();

  // scale to human height and stand on the floor (measured in the idle pose)
  holder.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(model, true);
  const h = box.max.y - box.min.y;
  holder.scale.setScalar(h > 1e-6 ? CHARACTER_HEIGHT / h : 1);
  holder.updateMatrixWorld(true);
  holder.position.y -= new THREE.Box3().setFromObject(model, true).min.y;
  holder.updateMatrixWorld(true);

  animator.calibrate(holder);
  // Hip-joint height used by the pose clips (they keep the T-pose hip position),
  // in final character metres: needed to seat / lay the body at the right height.
  holder.updateMatrixWorld(true);
  const hipHeight = rig.hipParent.localToWorld(rig.hipsRestLocal.clone()).y;
  return { model: holder, animator, source, hipHeight, hand: rig.bones.get(rig.bone('RightHand')) };
}

// ----------------------------------------------------------------------------
// Procedural fallback humanoid (used until / unless the GLB loads). Connected,
// tapered body parts with joints; faces +Z; ~1.75 m tall; feet at y = 0.
export function createProceduralHumanoid() {
  const M = (color, rough = 0.8) => new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: 0.02 });
  const skin = M(0xe5b899, 0.7), shirt = M(0x3f6fb0, 0.75), pants = M(0x2d3445), shoe = M(0x1c1f27, 0.6), hairM = M(0x2a1f17, 0.9), belt = M(0x1f1a17, 0.5);
  const mesh = (g, m) => { const o = new THREE.Mesh(g, m); o.castShadow = true; return o; };
  const group = (x = 0, y = 0, z = 0) => { const g = new THREE.Group(); g.position.set(x, y, z); return g; };
  const limb = (rTop, rBot, len, m) => { const o = mesh(new THREE.CylinderGeometry(rTop, rBot, len, 14), m); o.position.y = -len / 2; return o; };
  const joint = (r, m) => mesh(new THREE.SphereGeometry(r, 14, 10), m);

  const model = new THREE.Group();
  const hips = group(0, 0.95, 0); model.add(hips);

  // pelvis + torso as lathe profiles (smooth waist, chest, shoulders)
  const pelvisShape = mesh(new THREE.LatheGeometry([
    new THREE.Vector2(0.0, -0.1), new THREE.Vector2(0.12, -0.09), new THREE.Vector2(0.16, -0.03), new THREE.Vector2(0.155, 0.05), new THREE.Vector2(0.14, 0.09),
  ], 20), pants);
  pelvisShape.scale.set(1, 1, 0.72); hips.add(pelvisShape);
  const beltM = mesh(new THREE.CylinderGeometry(0.142, 0.145, 0.03, 20), belt); beltM.scale.set(1, 1, 0.72); beltM.position.y = 0.085; hips.add(beltM);

  const spine = group(0, 0.09, 0); hips.add(spine);
  const torso = mesh(new THREE.LatheGeometry([
    new THREE.Vector2(0.135, 0.0), new THREE.Vector2(0.13, 0.08), new THREE.Vector2(0.145, 0.2), new THREE.Vector2(0.17, 0.32),
    new THREE.Vector2(0.175, 0.39), new THREE.Vector2(0.15, 0.44), new THREE.Vector2(0.07, 0.47), new THREE.Vector2(0.0, 0.47),
  ], 22), shirt);
  torso.scale.set(1.08, 1, 0.68); spine.add(torso);

  const neck = mesh(new THREE.CylinderGeometry(0.045, 0.055, 0.1, 12), skin); neck.position.y = 0.5; spine.add(neck);
  const headP = group(0, 0.56, 0); spine.add(headP);
  const head = mesh(new THREE.SphereGeometry(0.1, 24, 18), skin); head.scale.set(0.9, 1.15, 1); head.position.y = 0.09; headP.add(head);
  const jaw = mesh(new THREE.SphereGeometry(0.075, 16, 12), skin); jaw.scale.set(0.95, 0.8, 1); jaw.position.set(0, 0.035, 0.018); headP.add(jaw);
  const hair = mesh(new THREE.SphereGeometry(0.104, 22, 14, 0, Math.PI * 2, 0, Math.PI * 0.55), hairM); hair.scale.set(0.92, 1.12, 1.04); hair.position.set(0, 0.105, -0.008); headP.add(hair);
  const nose = mesh(new THREE.ConeGeometry(0.016, 0.04, 8), skin); nose.rotation.x = Math.PI / 2; nose.position.set(0, 0.08, 0.1); headP.add(nose);
  for (const sx of [-1, 1]) {
    const ear = mesh(new THREE.SphereGeometry(0.02, 8, 8), skin); ear.scale.set(0.5, 1, 0.8); ear.position.set(sx * 0.09, 0.085, 0); headP.add(ear);
    const eye = mesh(new THREE.SphereGeometry(0.011, 8, 8), M(0x1a1a1a, 0.3)); eye.position.set(sx * 0.035, 0.105, 0.088); headP.add(eye);
  }

  const rig = { hips, spine, headP };
  for (const [side, sx] of [['L', 1], ['R', -1]]) {
    // arm chain: shoulder → upper arm → elbow → forearm → wrist → hand
    const sh = group(sx * 0.19, 0.4, 0); spine.add(sh);
    sh.add(joint(0.058, shirt));
    sh.add(limb(0.052, 0.042, 0.29, shirt));
    const el = group(0, -0.29, 0); sh.add(el);
    el.add(joint(0.041, skin));
    el.add(limb(0.04, 0.032, 0.25, skin));
    const wr = group(0, -0.25, 0); el.add(wr);
    const hand = mesh(new THREE.SphereGeometry(0.045, 12, 10), skin); hand.scale.set(0.55, 1.2, 0.95); hand.position.y = -0.045; wr.add(hand);
    const thumb = mesh(new THREE.CapsuleGeometry(0.012, 0.035, 4, 6), skin); thumb.position.set(-sx * 0.012, -0.03, 0.03); thumb.rotation.x = -0.5; wr.add(thumb);

    // leg chain: hip → thigh → knee → shin → ankle → foot
    const hp = group(sx * 0.09, -0.04, 0); hips.add(hp);
    hp.add(joint(0.075, pants));
    hp.add(limb(0.075, 0.055, 0.44, pants));
    const kn = group(0, -0.44, 0); hp.add(kn);
    kn.add(joint(0.055, pants));
    kn.add(limb(0.054, 0.04, 0.42, pants));
    const an = group(0, -0.42, 0); kn.add(an);
    an.add(joint(0.038, shoe));
    const foot = mesh(new THREE.CapsuleGeometry(0.045, 0.16, 4, 10), shoe);
    foot.rotation.x = Math.PI / 2; foot.scale.set(1, 1, 0.75); foot.position.set(0, -0.02, 0.06); an.add(foot);
    Object.assign(rig, { [`shoulder${side}`]: sh, [`elbow${side}`]: el, [`wrist${side}`]: wr, [`hip${side}`]: hp, [`knee${side}`]: kn, [`ankle${side}`]: an });
  }

  // Thigh 0.44 + shin 0.42 + ankle→sole 0.09 = 0.95 → soles at y≈0.
  const holder = new THREE.Group(); holder.add(model);
  return { model: holder, animator: new ProceduralAnimator(rig), source: 'procedural', hipHeight: 0.95, hand: rig.wristR };
}
