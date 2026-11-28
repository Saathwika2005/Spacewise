// Runtime tests for the Walk Mode interaction system. Drives the real
// Walkthrough (procedural body), real furniture meshes (with their parts) and
// the real room shell (doors / windows / light switch) through simulated frames.
import './helpers/domStub.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { Walkthrough } from '../src/scene/walkthrough.js';
import { createFurniture } from '../src/scene/furniture.js';
import { buildRoom } from '../src/scene/roomBuilder.js';
import { CATALOG, makeItem } from '../src/core/catalog.js';
import { localToWorld } from '../src/engine/geometry.js';
import { missingTypes } from '../src/scene/walk/interact/FurnitureInteractionRegistry.js';
import { signedBoxDistance } from '../src/scene/walk/CharacterCollision.js';

const DT = 1 / 60;

function world(room, items) {
  const scene = new THREE.Scene();
  const meshes = new Map();
  for (const it of items) { const m = createFurniture(it); scene.add(m); meshes.set(it.id, m); }
  const roomObj = buildRoom(room); scene.add(roomObj.group); roomObj.setMode('walk');
  const w = new Walkthrough(null, null, scene, { loadModel: false });
  w.getWorldRefs = () => ({ meshes, fixtures: roomObj.fixtures });
  const prompts = []; w.onPrompt = (p) => prompts.push(p);
  w.enter(room, items);
  return { w, meshes, roomObj, prompts, scene };
}

const frames = (w, n, keys = []) => { w.keys = new Set(keys); for (let i = 0; i < n; i++) w.update(DT); w.keys = new Set(); };
const place = (w, x, z, yaw = 0) => { w.character.root.position.set(x, 0, z); w.character.setYaw(yaw); w.character.vel.set(0, 0, 0); w.interact.scan(0, true); };
const prompt = (w) => w.interact.prompt;
const labelOf = (w, key) => prompt(w)?.actions.find((a) => a.key === key)?.label;
const press = (w, code) => w.interact.handleKey(code);
function until(w, pred, max = 600) { for (let i = 0; i < max; i++) { if (pred()) return true; w.update(DT); } return pred(); }
const snapshot = (items) => JSON.stringify(items.map(({ id, x, z, rot, w, d, h }) => ({ id, x, z, rot, w, d, h })));

function assertFree(w, msg) {
  const p = w.character.position;
  const c = w.character.collision.clearance(p.x, p.z, w.character.radius());
  assert.ok(c.d >= -1e-6, `${msg}: character overlaps ${c.name} (${c.d.toFixed(3)})`);
}
function assertUpright(w) {
  const up = new THREE.Vector3(0, 1, 0).applyQuaternion(w.avatar.quaternion);
  assert.ok(Math.abs(up.y - 1) < 1e-9, 'root stays upright');
}
function canWalkAgain(w) {
  const p0 = w.character.position.clone();
  for (const k of ['KeyW', 'KeyS', 'KeyA', 'KeyD']) {
    frames(w, 20, [k]); frames(w, 15);
    if (w.character.position.distanceTo(p0) > 0.1) return true;
  }
  return false;
}

/** Scenario for each catalogue type: the item + context + where to stand + expectations. */
function scenario(type, rot = 0) {
  const room = { width: 6, length: 6, height: 2.7, doors: [{ wall: 'S', offset: 4.6, width: 0.9 }], windows: [] };
  const it = makeItem(type, { id: 'main', x: 3, z: 3, rot });
  const items = [it];
  let stand = localToWorld(it, 0, it.d / 2 + 0.5);
  if (type === 'desk') {
    const [cx, cz] = localToWorld(it, 0, it.d / 2 + 0.4);
    items.push(makeItem('office_chair', { id: 'chair', x: cx, z: cz, rot: rot + Math.PI }));
    stand = localToWorld(it, it.w / 2 + 0.15, it.d / 2 + 0.2);
  }
  if (type === 'dining_table') {
    const [cx, cz] = localToWorld(it, it.w / 2 + 0.15, 0);
    items.push(makeItem('dining_chair', { id: 'chair', x: cx, z: cz, rot: rot - Math.PI / 2 }));
    stand = localToWorld(it, it.w / 2 - 0.15, it.d / 2 + 0.45);
  }
  if (type === 'sofa' || type === 'armchair') {
    const [tx, tz] = localToWorld(it, 0, 2.4);
    items.push(makeItem('tv_stand', { id: 'tv', x: tx, z: tz, rot: rot + Math.PI }));
    stand = localToWorld(it, 0, it.d / 2 + 0.45);
  }
  if (type === 'rug') stand = [it.x, it.z];
  return { room, items, stand };
}

const EXPECT = {
  bed: { F: 'Sleep', kind: 'lie' }, nightstand: { F: 'Open drawer', E: 'Turn lamp on', ch: 'drawer' },
  wardrobe: { F: 'Open wardrobe', ch: 'doors' }, dresser: { F: 'Open drawers', ch: 'drawers' },
  desk: { F: 'Sit and work', kind: 'sit', ch: 'screen' }, office_chair: { F: 'Sit', kind: 'sit' },
  bookshelf: { F: 'Browse books', kind: 'stand', ch: 'book' }, sofa: { F: 'Sit', kind: 'sit' }, armchair: { F: 'Sit', kind: 'sit' },
  coffee_table: { F: 'Have a drink', kind: 'stand' }, tv_stand: { F: 'Turn TV on', ch: 'screen' },
  rug: { F: 'Sit on the rug', kind: 'floor' }, plant: { F: 'Water plant', kind: 'timed', ch: 'watered' },
  dining_table: { F: 'Sit at the table', E: 'Wipe the table', kind: 'sit' }, dining_chair: { F: 'Sit', kind: 'sit' },
  kitchen_counter: { F: 'Wash hands', E: 'Open cupboards', kind: 'stand', ch: 'water' }, fridge: { F: 'Open fridge', ch: 'door' },
  stove: { F: 'Cook', E: 'Open oven', kind: 'stand', ch: 'burners' }, toilet: { F: 'Sit', kind: 'sit' },
};

test('every catalogue type has interaction metadata', () => {
  assert.deepEqual(missingTypes(), []);
  assert.deepEqual(Object.keys(EXPECT).sort(), Object.keys(CATALOG).sort());
});

for (const type of Object.keys(CATALOG)) {
  for (const rot of [0, 0.7, Math.PI]) {
    test(`${type} (rot ${rot.toFixed(2)}): prompt → action → state → exit → walk again`, () => {
      const { room, items, stand } = scenario(type, rot);
      const before = snapshot(items);
      const { w } = world(room, items);
      const ex = EXPECT[type];
      place(w, stand[0], stand[1], rot + Math.PI);
      assert.equal(prompt(w)?.title, CATALOG[type].label, `${type}: prompt for the right object`);
      assert.equal(labelOf(w, 'F'), ex.F);
      if (ex.E) assert.equal(labelOf(w, 'E'), ex.E);

      assert.ok(press(w, 'KeyF'), 'F accepted');
      assert.equal(press(w, 'KeyF'), false, 'second F ignored while busy (no double activation)');
      const kind = ex.kind || 'toggle';
      if (kind === 'toggle') {
        assert.ok(until(w, () => !w.interact.busy), 'toggle finishes');
        frames(w, 60);
        assert.ok(w.interact.states.get('main', ex.ch) > 0.5, `${ex.ch} switched on`);
        assert.equal(labelOf(w, 'F'), ex.F.replace('Open', 'Close').replace('Turn TV on', 'Turn TV off'), 'prompt reflects the new state');
        assertFree(w, `${type} after toggle`);
        // and back
        press(w, 'KeyF'); until(w, () => !w.interact.busy); frames(w, 60);
        assert.ok(w.interact.states.get('main', ex.ch) < 0.5, 'reversible');
      } else {
        assert.ok(until(w, () => w.interact.exec.phase === 'active' || !w.interact.busy, 900), 'reaches the active pose');
        if (kind === 'timed') {
          assert.ok(until(w, () => !w.interact.busy, 900), 'timed action ends by itself');
          assert.ok(w.interact.states.get('main', ex.ch) > 0.5, 'state persists (watered)');
        } else {
          assert.equal(w.interact.exec.phase, 'active');
          assert.equal(prompt(w)?.actions[0].key, 'G', 'active prompt offers G');
          const run = w.interact.exec.run, o = run.option;
          if (kind === 'sit') {
            const p = w.character.position;
            assert.ok(Math.hypot(p.x - o.seat[0], p.z - o.seat[1]) < 0.02, `${type}: seated on the anchor`);
            assert.ok(w.visual.position.y < -0.25, `${type}: body lowered onto the seat`);
            // seat anchor is on the seat furniture, never inside another object
            const seatItem = o.chair || items.find((i) => i.id === 'main');
            for (const other of items) {
              if (other === seatItem || CATALOG[other.type].collide === false) continue;
              const d = signedBoxDistance({ ...other, hw: other.w / 2, hd: other.d / 2 }, p.x, p.z);
              assert.ok(d > 0.05, `${type}: seat anchor is not inside the ${other.type} (${d.toFixed(3)})`);
            }
          }
          if (kind === 'lie') assert.ok(w.interact.states.get('main', 'covers') > 0.5, 'covers pulled up');
          if (ex.ch) assert.ok(w.interact.states.get('main', ex.ch) > 0.5, `${ex.ch} on while active`);
          // movement keys are ignored while locked
          const p0 = w.character.position.clone();
          frames(w, 30, ['KeyW']);
          if (!run.action.swivel) assert.ok(w.character.position.distanceTo(p0) < 1e-6, 'locked in place');
          press(w, 'KeyG');
          assert.ok(until(w, () => !w.interact.busy, 900), 'gets up / stops');
          if (ex.ch && kind !== 'timed') { frames(w, 60); assert.ok(w.interact.states.get('main', ex.ch) < 0.5, 'state released on exit'); }
        }
        assert.ok(Math.abs(w.visual.position.y) < 1e-6, 'standing again');
      }
      assertFree(w, `${type} after exit`);
      assertUpright(w);
      assert.ok(canWalkAgain(w), `${type}: can walk away afterwards`);
      assert.equal(snapshot(items), before, 'layout untouched');
    });
  }
}

test('two wardrobes: opening one leaves the other closed', () => {
  const room = { width: 6, length: 5, height: 2.7, doors: [], windows: [] };
  const a = makeItem('wardrobe', { id: 'A', x: 1.5, z: 0.35 }), b = makeItem('wardrobe', { id: 'B', x: 4.5, z: 0.35 });
  const { w } = world(room, [a, b]);
  place(w, 1.5, 1.3, Math.PI);
  press(w, 'KeyF'); until(w, () => !w.interact.busy); frames(w, 60);
  assert.ok(w.interact.states.get('A', 'doors') > 0.5);
  assert.equal(w.interact.states.get('B', 'doors'), 0);
  const doorA = w.interact.states.partsOf('A').doors[0].node, doorB = w.interact.states.partsOf('B').doors[0].node;
  assert.ok(Math.abs(doorA.rotation.y) > 1.5 && Math.abs(doorB.rotation.y) < 1e-6, 'only A visibly opened');
  // open doors are solid
  assert.ok(w.character.collision.dynamic.length === 2, 'two door leaves become obstacles');
});

test('no prompt when there is no room to stand (wardrobe facing a wall)', () => {
  const room = { width: 5, length: 5, height: 2.7, doors: [], windows: [] };
  const it = makeItem('wardrobe', { id: 'W', x: 2.5, z: 0.3, rot: Math.PI }); // front pressed against the S wall
  const { w } = world(room, [it]);
  place(w, 2.5, 1.2, Math.PI);
  assert.equal(prompt(w), null);
});

test('no prompt through a table (approach must be reachable)', () => {
  const room = { width: 6, length: 6, height: 2.7, doors: [], windows: [] };
  const table = makeItem('dining_table', { id: 'T', x: 3, z: 3, w: 2.4, d: 1.2 });
  const shelf = makeItem('bookshelf', { id: 'S', x: 3, z: 2.0, rot: Math.PI, w: 0.6 }); // front faces -Z, back to the table
  const { w } = world(room, [table, shelf]);
  place(w, 3, 4.1, Math.PI); // other side of the table
  assert.notEqual(prompt(w)?.title, 'Bookshelf');
});

test('prompt hides when walking away; nearest object wins', () => {
  const room = { width: 7, length: 5, height: 2.7, doors: [], windows: [] };
  const { w } = world(room, [makeItem('fridge', { id: 'F', x: 1, z: 0.36 }), makeItem('stove', { id: 'S', x: 6, z: 0.33 })]);
  place(w, 1, 1.4, Math.PI);
  assert.equal(prompt(w)?.title, 'Refrigerator');
  place(w, 3.5, 3.5);
  assert.equal(prompt(w), null);
  place(w, 6, 1.3, Math.PI);
  assert.equal(prompt(w)?.title, 'Stove / oven');
});

test('room fixtures: door, window and light switch', () => {
  const room = { width: 5, length: 5, height: 2.7, doors: [{ wall: 'S', offset: 1.0, width: 0.9 }], windows: [{ wall: 'N', offset: 2.0, width: 1.2, sill: 0.9, height: 1.2 }] };
  const { w, roomObj } = world(room, []);
  const door = roomObj.fixtures.find((f) => f.kind === 'door');
  place(w, 1.8, 0.75, Math.PI);
  assert.equal(prompt(w)?.title, 'Door');
  assert.equal(labelOf(w, 'F'), 'Close door');
  assert.equal(labelOf(w, 'E'), 'Turn lights off', 'light switch beside the door is its E action');
  press(w, 'KeyF'); until(w, () => !w.interact.busy); frames(w, 60);
  assert.ok(Math.abs(door.parts.door[0].node.rotation.y) < 1e-6, 'door leaf closed in its frame');
  press(w, 'KeyE'); until(w, () => !w.interact.busy); frames(w, 60);
  const lamp = door.parts.light.find((p) => p.kind === 'light').light;
  assert.equal(lamp.intensity, 0, 'ceiling lamp off');
  place(w, 2.6, 4.4, 0);
  assert.equal(labelOf(w, 'F'), 'Open window');
  press(w, 'KeyF'); until(w, () => !w.interact.busy); frames(w, 60);
  const sash = roomObj.fixtures.find((f) => f.kind === 'window').parts.window[0].node;
  assert.ok(Math.abs(sash.rotation.y) > 1, 'window sash swung open');
  // the sash's free edge swings OUT of the room (N wall: outside is z > length)
  sash.parent.updateMatrixWorld(true);
  const freeEdge = sash.localToWorld(new THREE.Vector3(0.6, 0.5, 0));
  assert.ok(freeEdge.z > room.length + 0.1, `sash opens outward (z=${freeEdge.z.toFixed(2)})`);
});

test('cancel approach with a movement key; exit Walk Mode mid-interaction resets everything', () => {
  const { room, items, stand } = scenario('bed');
  const { w } = world(room, items);
  place(w, stand[0], stand[1] + 0.6, Math.PI);
  press(w, 'KeyF');
  frames(w, 3, ['KeyS']);
  assert.equal(w.interact.busy, false, 'movement key cancelled the approach');
  place(w, stand[0], stand[1], Math.PI);
  press(w, 'KeyF');
  until(w, () => w.interact.exec.phase === 'active', 900);
  assert.equal(w.interact.exec.phase, 'active');
  w.exit();
  assert.equal(w.interact.busy, false);
  assert.equal(w.visual.position.y, 0);
  assert.equal(w.interact.states.get('main', 'covers'), 0);
  w.enter(room, items);
  place(w, stand[0], stand[1], Math.PI);
  assert.equal(labelOf(w, 'F'), 'Sleep', 'interactions work after re-entering');
});

test('sofa: TV can be switched on while seated and the pose changes to watching', () => {
  const { room, items, stand } = scenario('sofa');
  const { w } = world(room, items);
  place(w, stand[0], stand[1], Math.PI);
  press(w, 'KeyF'); until(w, () => w.interact.exec.phase === 'active', 900);
  assert.equal(prompt(w).actions.find((a) => a.key === 'E')?.label, 'Turn TV on');
  press(w, 'KeyE'); frames(w, 60);
  assert.ok(w.interact.states.get('tv', 'screen') > 0.5);
  assert.equal(w.body.animator.pose, 'watch');
});

test('office chair swivels with A/D while seated', () => {
  const { room, items, stand } = scenario('office_chair');
  const { w, meshes } = world(room, items);
  place(w, stand[0], stand[1], Math.PI);
  press(w, 'KeyF'); until(w, () => w.interact.exec.phase === 'active', 900);
  const y0 = w.character.yaw;
  frames(w, 30, ['KeyA']);
  assert.ok(Math.abs(w.character.yaw - y0) > 0.5);
  assert.ok(Math.abs(meshes.get('main').userData.parts.swivel.rotation.y) > 0.5, 'seat turned with her');
  press(w, 'KeyG'); until(w, () => !w.interact.busy, 900);
  assert.equal(meshes.get('main').userData.parts.swivel.rotation.y, 0, 'chair restored');
});

test('sofa with a coffee table at the catalogue clearance (0.45 m): she squeezes in, sits, and steps back out clear', () => {
  const room = { width: 6, length: 6, height: 2.7, doors: [], windows: [] };
  const sofa = makeItem('sofa', { id: 'main', x: 3, z: 1.2 });
  const table = makeItem('coffee_table', { id: 'tbl', x: 3, z: 1.2 + 0.45 + 0.45 + 0.3 }); // 0.45 m gap
  const { w } = world(room, [sofa, table]);
  place(w, 4.4, 2.0, -Math.PI / 2);
  assert.equal(prompt(w)?.title, 'Sofa');
  press(w, 'KeyF');
  assert.ok(until(w, () => w.interact.exec.phase === 'active', 900), 'seated');
  press(w, 'KeyG');
  assert.ok(until(w, () => !w.interact.busy, 900));
  assertFree(w, 'after standing up between sofa and table');
});
