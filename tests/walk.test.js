// Runtime tests for Walk Mode: drives the real controller, camera, collision
// system and procedural character through simulated frames.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { CharacterController } from '../src/scene/walk/CharacterController.js';
import { ThirdPersonCamera } from '../src/scene/walk/ThirdPersonCamera.js';
import { createCharacterRoot, createProceduralHumanoid } from '../src/scene/walk/CharacterModel.js';
import { makeItem } from '../src/core/catalog.js';
import { SAMPLES } from '../src/samples.js';

const PERSONAS = { adult: { radius: 0.22 }, wheelchair: { radius: 0.38 } };
const UP = new THREE.Vector3(0, 1, 0);
const DT = 1 / 60;

function rig(room, items = []) {
  const { root, visual } = createCharacterRoot();
  const body = createProceduralHumanoid();
  visual.add(body.model);
  const scene = new THREE.Scene(); scene.add(root);
  const ctrl = new CharacterController({ root, personas: PERSONAS });
  ctrl.setWorld(room, items);
  const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.05, 60);
  scene.add(cam);
  const follow = new ThirdPersonCamera(cam);
  return { root, body, ctrl, cam, follow, scene };
}

function step(r, keys, room, n = 1) {
  let st;
  for (let i = 0; i < n; i++) {
    st = r.ctrl.update(keys, DT, r.follow.heading());
    r.body.animator.update(DT, st.speed);
    r.follow.update(DT, { charPos: r.root.position, charYaw: r.ctrl.yaw, collision: r.ctrl.collision, ceiling: room.height });
    assertUpright(r);
  }
  return st;
}

function assertUpright(r) {
  r.root.updateMatrixWorld(true);
  // character root: up stays world-up; Euler pitch/roll exactly 0
  const up = UP.clone().applyQuaternion(r.root.quaternion);
  assert.ok(Math.abs(up.y - 1) < 1e-9, `root tilted: ${up.toArray()}`);
  const e = new THREE.Euler().setFromQuaternion(r.root.quaternion, 'YXZ');
  assert.ok(Math.abs(e.x) < 1e-9 && Math.abs(e.z) < 1e-9, `root euler x/z = ${e.x}, ${e.z}`);
  // camera: never rolled (its right axis is horizontal) and never upside down
  const right = new THREE.Vector3(1, 0, 0).applyQuaternion(r.cam.quaternion);
  const camUp = new THREE.Vector3(0, 1, 0).applyQuaternion(r.cam.quaternion);
  assert.ok(Math.abs(right.y) < 1e-6, `camera rolled: right=${right.toArray()}`);
  assert.ok(camUp.y > 0.4, `camera inverted/steep: up=${camUp.toArray()}`);
}

const emptyRoom = () => ({ width: 8, length: 8, height: 2.7, doors: [] });
const center = (r) => { r.root.position.set(4, 0, 4); r.ctrl.setYaw(0); r.follow.reset(r.root.position, 0, { collision: r.ctrl.collision, ceiling: 2.7 }); };

const DIRS = {
  W: [['KeyW'], [0, 1]], S: [['KeyS'], [0, -1]], A: [['KeyA'], [1, 0]], D: [['KeyD'], [-1, 0]],
  'W+A': [['KeyW', 'KeyA'], [1, 1]], 'W+D': [['KeyW', 'KeyD'], [-1, 1]],
  'S+A': [['KeyS', 'KeyA'], [1, -1]], 'S+D': [['KeyS', 'KeyD'], [-1, -1]],
  ArrowUp: [['ArrowUp'], [0, 1]], ArrowRight: [['ArrowRight'], [-1, 0]],
};

for (const [name, [keys, [ex, ez]]] of Object.entries(DIRS)) {
  test(`8-direction: ${name} moves the right way, faces it, stays upright`, () => {
    const room = emptyRoom(); const r = rig(room); center(r);
    // Camera starts behind a +Z-facing character, so screen-forward = +Z and screen-right = -X.
    const p0 = r.root.position.clone();
    step(r, new Set(keys), room, 60);
    const d = r.root.position.clone().sub(p0);
    const len = Math.hypot(ex, ez);
    const cos = (d.x * ex + d.z * ez) / (Math.hypot(d.x, d.z) * len);
    assert.ok(cos > 0.999, `${name}: moved ${d.x.toFixed(3)},${d.z.toFixed(3)}`);
    const dist = Math.hypot(d.x, d.z);
    assert.ok(dist > 1.1 && dist < 1.36, `${name}: 1 s of walking covered ${dist.toFixed(3)} m (diagonals must not be faster)`);
    const face = [Math.sin(r.ctrl.yaw), Math.cos(r.ctrl.yaw)];
    assert.ok((face[0] * ex + face[1] * ez) / len > 0.999, `${name}: faces travel direction`);
    // release → short glide (last step lands), then fully stopped within 0.3 s
    const p1 = r.root.position.clone();
    const st = step(r, new Set(), room, 18);
    assert.ok(r.root.position.distanceTo(p1) < 0.12, `glide ${r.root.position.distanceTo(p1).toFixed(3)} m`);
    assert.equal(st.moving, false);
  });
}

test('camera settles behind the character and looks the way it walks', () => {
  const room = emptyRoom(); const r = rig(room); center(r);
  step(r, new Set(['KeyD']), room, 120); // walk "right" for 2 s
  const f = new THREE.Vector3(Math.sin(r.ctrl.yaw), 0, Math.cos(r.ctrl.yaw));
  const toChar = r.root.position.clone().sub(r.cam.position).setY(0).normalize();
  assert.ok(toChar.dot(f) > 0.95, `camera behind: ${toChar.dot(f)}`);
  const look = r.cam.getWorldDirection(new THREE.Vector3()).setY(0).normalize();
  assert.ok(look.dot(f) > 0.95, `camera looks along travel: ${look.dot(f)}`);
  // character in frame, at or below screen centre
  const ndc = r.root.position.clone().setY(1.0).project(r.cam);
  assert.ok(Math.abs(ndc.x) < 0.2 && ndc.y < 0.1 && ndc.y > -0.9, `character on screen: ${ndc.x}, ${ndc.y}`);
});

test('direction transitions and a long random walk stay upright and never jitter-flip', () => {
  const room = emptyRoom(); const r = rig(room); center(r);
  const seq = [['KeyW'], ['KeyS'], ['KeyA'], ['KeyD'], ['KeyW'], ['KeyA'], ['KeyW'], ['KeyD'], ['KeyW', 'KeyD'], ['KeyS', 'KeyA'], ['KeyS', 'KeyD'], ['KeyW', 'KeyA'], []];
  for (const k of seq) step(r, new Set(k), room, 25);
  let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const all = ['KeyW', 'KeyA', 'KeyS', 'KeyD'];
  for (let i = 0; i < 200; i++) {
    const keys = new Set(all.filter(() => rnd() < 0.4));
    step(r, keys, room, 1 + Math.floor(rnd() * 20));
    const p = r.root.position;
    assert.ok(p.x > 0 && p.x < room.width && p.z > 0 && p.z < room.length);
  }
});

test('sample bedroom: spawn is valid (not trapped by the wardrobe next to the door)', () => {
  const s = SAMPLES.bedroom(); const r = rig(s.room, s.items);
  r.ctrl.spawn(s.room);
  const c = r.ctrl.collision.clearance(r.root.position.x, r.root.position.z, 0.22);
  assert.ok(c.d >= 0, `spawn overlaps ${c.name}`);
  r.follow.reset(r.root.position, r.ctrl.yaw, { collision: r.ctrl.collision, ceiling: s.room.height });
  const p0 = r.root.position.clone();
  step(r, new Set(['KeyW']), s.room, 30);
  assert.ok(r.root.position.distanceTo(p0) > 0.2, 'can walk away from spawn');
});

function walkInto(label, items, from, dirKeys, room = { width: 5, length: 5, height: 2.7, doors: [] }) {
  const r = rig(room, items);
  r.root.position.set(from[0], 0, from[1]); r.ctrl.setYaw(0);
  r.follow.reset(r.root.position, 0, { collision: r.ctrl.collision, ceiling: room.height });
  let blocked = '';
  for (let i = 0; i < 240; i++) {
    const st = step(r, new Set(dirKeys), room, 1);
    blocked ||= st.blocked;
    const c = r.ctrl.collision.clearance(r.root.position.x, r.root.position.z, 0.22);
    assert.ok(c.d >= -1e-9, `${label}: penetrated ${c.name} by ${c.d}`);
    // camera stays inside the room and outside furniture
    const cp = r.cam.position;
    assert.ok(cp.x > 0 && cp.x < room.width && cp.z > 0 && cp.z < room.length && cp.y < room.height, `${label}: camera left room ${cp.toArray()}`);
  }
  const c = r.ctrl.collision.clearance(r.root.position.x, r.root.position.z, 0.22);
  assert.ok(c.d < 0.01, `${label}: stopped at the boundary (gap ${c.d})`);
  return blocked;
}

test('collision: wardrobe, bed, desk, dining table and walls block with the right name', () => {
  // character at z=1 walking +Z (W) into an object centred at z=2.5
  for (const type of ['wardrobe', 'bed', 'desk', 'dining_table', 'office_chair', 'sofa', 'bookshelf']) {
    const it = makeItem(type, { x: 2.5, z: 3, rot: 0.4 });
    const name = walkInto(type, [it], [2.5, 0.8], ['KeyW']);
    assert.equal(name, { wardrobe: 'Wardrobe', bed: 'Bed', desk: 'Desk', dining_table: 'Dining table', office_chair: 'Desk chair', sofa: 'Sofa', bookshelf: 'Bookshelf' }[type]);
  }
  assert.equal(walkInto('wall', [], [2.5, 2.5], ['KeyW']), 'Wall');
  assert.equal(walkInto('wall-diag', [], [2.5, 2.5], ['KeyS', 'KeyA']), 'Wall');
});

test('collision: rugs are walkable', () => {
  const room = { width: 5, length: 5, height: 2.7, doors: [] };
  const r = rig(room, [makeItem('rug', { x: 2.5, z: 2.5 })]);
  r.root.position.set(2.5, 0, 1); r.follow.reset(r.root.position, 0, {});
  const st = step(r, new Set(['KeyW']), room, 60);
  assert.equal(st.blocked, '');
  assert.ok(r.root.position.z > 2);
});

test('collision: no tunnelling through a thin object at a huge frame step', () => {
  const room = { width: 5, length: 5, height: 2.7, doors: [] };
  const thin = makeItem('bookshelf', { x: 2.5, z: 2.5, w: 2, d: 0.05, rot: 0 });
  const r = rig(room, [thin]);
  r.root.position.set(2.5, 0, 1.5);
  r.ctrl.vel.set(0, 0, 40); // absurd velocity, one 0.1 s frame
  const res = r.ctrl.collision.sweep(2.5, 1.5, 0, 4, 0.22);
  assert.equal(res.blocked, 'Bookshelf');
  assert.ok(res.z < 2.5 - 0.025 - 0.22 + 1e-6, `stopped before the shelf: z=${res.z}`);
});

test('collision: a character overlapping furniture (e.g. persona grew) can always walk out', () => {
  const room = { width: 5, length: 5, height: 2.7, doors: [] };
  const r = rig(room, [makeItem('wardrobe', { x: 2.5, z: 2.5, rot: 0 })]);
  r.root.position.set(2.5, 0, 2.5 + 0.3 + 0.1); // touching front face, inside radius
  r.ctrl.setYaw(0); r.follow.reset(r.root.position, 0, {});
  const before = r.root.position.z;
  step(r, new Set(['KeyW']), room, 60); // W = +Z = away from the wardrobe front
  assert.ok(r.root.position.z > before + 0.5, 'escaped');
});

test('camera pulls in instead of entering a wall when the character backs into a corner', () => {
  const room = { width: 3, length: 3, height: 2.7, doors: [] };
  const r = rig(room);
  r.root.position.set(1.5, 0, 0.6); r.ctrl.setYaw(0);
  r.follow.reset(r.root.position, 0, { collision: r.ctrl.collision, ceiling: 2.7 });
  step(r, new Set(), room, 30);
  assert.ok(r.cam.position.z > 0.1, `camera z ${r.cam.position.z}`);
  const toChar = r.root.position.clone().sub(r.cam.position).setY(0);
  assert.ok(toChar.z > 0, 'still behind the character');
});

test('procedural humanoid stands on the floor, faces +Z and has full anatomy', () => {
  const { model, animator } = createProceduralHumanoid();
  animator.update(DT, 0);
  model.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(model);
  assert.ok(Math.abs(box.min.y) < 0.03, `feet at ${box.min.y}`);
  assert.ok(box.max.y > 1.65 && box.max.y < 1.85, `height ${box.max.y}`);
  let meshes = 0; model.traverse((o) => o.isMesh && meshes++);
  assert.ok(meshes > 30, `body parts: ${meshes}`);
  // walking moves the legs (and they alternate)
  for (let i = 0; i < 20; i++) animator.update(DT, 1.35);
  assert.ok(Math.abs(animator.rig.hipL.rotation.x + animator.rig.hipR.rotation.x) < 1e-9);
  assert.ok(Math.abs(animator.rig.hipL.rotation.x) > 0.05);
});
