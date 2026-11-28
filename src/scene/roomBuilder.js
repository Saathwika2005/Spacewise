// Room shell: extruded walls with real openings for doors/windows, floor, ceiling.
import * as THREE from 'three';
import { wallLength, wallInward } from '../engine/geometry.js';

export const WALL_T = 0.12;
const DOOR_H = 2.05;

let floorTex;
function plankTexture() {
  if (floorTex) return floorTex;
  const c = document.createElement('canvas'); c.width = 512; c.height = 512;
  const g = c.getContext('2d');
  const rows = 8, ph = 512 / rows;
  for (let r = 0; r < rows; r++) {
    let x = -Math.random() * 300;
    while (x < 512) {
      const len = 200 + Math.random() * 220;
      const base = 168 + Math.random() * 30;
      g.fillStyle = `rgb(${base},${base * 0.74},${base * 0.5})`; g.fillRect(x, r * ph, len, ph);
      for (let k = 0; k < 14; k++) {
        g.strokeStyle = `rgba(90,55,30,${0.05 + Math.random() * 0.08})`; g.lineWidth = 1 + Math.random();
        const yy = r * ph + Math.random() * ph; g.beginPath(); g.moveTo(x, yy);
        g.bezierCurveTo(x + len * 0.3, yy + 3, x + len * 0.6, yy - 3, x + len, yy); g.stroke();
      }
      g.fillStyle = 'rgba(60,35,20,0.55)'; g.fillRect(x, r * ph, 2, ph);
      x += len;
    }
    g.fillStyle = 'rgba(60,35,20,0.5)'; g.fillRect(0, r * ph, 512, 2);
  }
  floorTex = new THREE.CanvasTexture(c);
  floorTex.colorSpace = THREE.SRGBColorSpace; floorTex.wrapS = floorTex.wrapT = THREE.RepeatWrapping; floorTex.anisotropy = 8;
  return floorTex;
}

function wallTransform(mesh, room, wall) {
  if (wall === 'S') mesh.position.set(0, 0, -WALL_T);
  if (wall === 'N') mesh.position.set(0, 0, room.length);
  if (wall === 'W') { mesh.rotation.y = -Math.PI / 2; mesh.position.set(0, 0, 0); }
  if (wall === 'E') { mesh.rotation.y = -Math.PI / 2; mesh.position.set(room.width + WALL_T, 0, 0); }
}

export function buildRoom(room) {
  const group = new THREE.Group();
  const H = room.height;
  const walls = [];
  // Interactive room fixtures for Walk Mode (doors, windows, light switch).
  // Each has channels in the same format as furniture parts (see furniture.js).
  const fixtures = [];
  const fxPart = (P, ch, d) => ((P[ch] ||= []).push(d), d);

  // floor
  const tex = plankTexture().clone(); tex.needsUpdate = true; tex.repeat.set(room.width / 2.2, room.length / 2.2);
  const floorMatWood = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.62, metalness: 0.02 });
  const floorMatShadow = new THREE.ShadowMaterial({ opacity: 0.38 });
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(room.width, room.length), floorMatWood);
  floor.rotation.x = -Math.PI / 2; floor.position.set(room.width / 2, 0, room.length / 2);
  floor.receiveShadow = true; floor.name = 'floor';
  group.add(floor);

  // outer slab, so the cutaway room reads as a model
  const slab = new THREE.Mesh(new THREE.BoxGeometry(room.width + 2 * WALL_T, 0.08, room.length + 2 * WALL_T),
    new THREE.MeshStandardMaterial({ color: 0xd8d3cb, roughness: 0.9 }));
  slab.position.set(room.width / 2, -0.04 - 0.001, room.length / 2); slab.receiveShadow = true;
  group.add(slab);

  for (const wall of ['S', 'N', 'W', 'E']) {
    const len = wallLength(room, wall);
    const ext = wall === 'S' || wall === 'N' ? WALL_T : 0;
    const s = new THREE.Shape();
    s.moveTo(-ext, 0); s.lineTo(len + ext, 0); s.lineTo(len + ext, H); s.lineTo(-ext, H); s.closePath();
    const openings = [];
    for (const win of room.windows || []) if (win.wall === wall) openings.push({ kind: 'window', u0: win.offset, u1: win.offset + win.width, v0: win.sill, v1: Math.min(H - 0.05, win.sill + win.height) });
    for (const door of room.doors || []) if (door.wall === wall) openings.push({ kind: 'door', u0: door.offset, u1: door.offset + door.width, v0: 0.0, v1: Math.min(H - 0.1, DOOR_H) });
    for (const o of openings) {
      const hole = new THREE.Path();
      // door holes are cut 1 mm above the floor to keep the shape valid
      const v0 = o.kind === 'door' ? 0.001 : o.v0;
      hole.moveTo(o.u0, v0); hole.lineTo(o.u0, o.v1); hole.lineTo(o.u1, o.v1); hole.lineTo(o.u1, v0); hole.closePath();
      s.holes.push(hole);
    }
    const geo = new THREE.ExtrudeGeometry(s, { depth: WALL_T, bevelEnabled: false });
    const m = new THREE.MeshStandardMaterial({ color: 0xefeae2, roughness: 0.92 });
    const mesh = new THREE.Mesh(geo, m);
    wallTransform(mesh, room, wall);
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.name = 'wall-' + wall;
    group.add(mesh);

    // fixtures (frames, glass, door leaf) share the wall's local frame
    const fx = new THREE.Group(); wallTransform(fx, room, wall); group.add(fx);
    const frameMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.4 });
    for (const o of openings) {
      const w = o.u1 - o.u0, h = o.v1 - o.v0, cx = (o.u0 + o.u1) / 2;
      const rim = (bw, bh, x, y) => {
        const b = new THREE.Mesh(new THREE.BoxGeometry(bw, bh, WALL_T + 0.02), frameMat);
        b.position.set(x, y, WALL_T / 2); b.castShadow = true; fx.add(b);
      };
      const ft = 0.05;
      rim(ft, h, o.u0 - ft / 2 + 0.001, o.v0 + h / 2); rim(ft, h, o.u1 + ft / 2 - 0.001, o.v0 + h / 2);
      rim(w + 2 * ft, ft, cx, o.v1 + ft / 2);
      const inwardLocal = wall === 'S' || wall === 'E' ? 1 : -1; // wall-local +z into the room?
      if (o.kind === 'window') {
        rim(w + 2 * ft + 0.04, ft * 0.8, cx, o.v0 - ft * 0.4);
        // two casement sashes hinged at the jambs; they swing OUTWARD (away from the room)
        const glassMat = new THREE.MeshPhysicalMaterial({
          color: 0xcfe8ff, transparent: true, opacity: 0.18, roughness: 0.05, metalness: 0, side: THREE.DoubleSide, depthWrite: false,
        });
        const P = {};
        for (const side of [-1, 1]) {
          const hx = side < 0 ? o.u0 : o.u1, sw = w / 2;
          const sash = new THREE.Group(); sash.position.set(hx, o.v0, WALL_T / 2); fx.add(sash);
          const glass = new THREE.Mesh(new THREE.PlaneGeometry(sw - 0.02, h - 0.02), glassMat);
          glass.position.set(-side * sw / 2, h / 2, 0); sash.add(glass);
          const bar = (bw, bh, x, y) => { const b = new THREE.Mesh(new THREE.BoxGeometry(bw, bh, 0.04), frameMat); b.position.set(x, y, 0); b.castShadow = true; sash.add(b); };
          bar(0.03, h, -side * (sw - 0.015), h / 2); // meeting stile (replaces the old mullion)
          bar(sw, 0.03, -side * sw / 2, 0.015); bar(sw, 0.03, -side * sw / 2, h - 0.015);
          fxPart(P, 'window', { kind: 'rot', node: sash, axis: 'y', from: 0, to: -side * inwardLocal * 1.1 }); // swing outward
        }
        const mid = (o.u0 + o.u1) / 2;
        fixtures.push({ kind: 'window', id: `window-${wall}-${o.u0.toFixed(2)}`, wall, u: mid, width: w, sill: o.v0, parts: P, label: 'Window' });
      } else {
        // open door leaf, hinged at u0, swung 70deg into the room
        const leaf = new THREE.Mesh(new THREE.BoxGeometry(w - 0.02, h - 0.02, 0.04), new THREE.MeshStandardMaterial({ color: 0xf7f4ef, roughness: 0.5 }));
        const hinge = new THREE.Group();
        // wall-local +z points into the room for S/E walls, out of it for N/W
        hinge.position.set(o.u0, 0, inwardLocal > 0 ? WALL_T : 0);
        leaf.position.set((w - 0.02) / 2, (h - 0.02) / 2 + 0.01, 0.02 * inwardLocal);
        hinge.rotation.y = -inwardLocal * (70 * Math.PI) / 180;
        hinge.add(leaf); leaf.castShadow = true; fx.add(hinge);
        const knob = new THREE.Mesh(new THREE.SphereGeometry(0.03, 12, 12), new THREE.MeshStandardMaterial({ color: 0x999999, metalness: 0.9, roughness: 0.3 }));
        knob.position.set(w - 0.1, 1.0, 0.04 * inwardLocal); hinge.add(knob);
        // channel 'door': 0 = as built (open 70°), 1 = closed flush in the frame
        const P = {};
        fxPart(P, 'door', { kind: 'rot', node: hinge, axis: 'y', from: hinge.rotation.y, to: 0 });
        fixtures.push({ kind: 'door', id: `door-${wall}-${o.u0.toFixed(2)}`, wall, u: (o.u0 + o.u1) / 2, u0: o.u0, u1: o.u1, width: w, parts: P, label: 'Door' });
        // light switch beside the latch side of the door (controls the ceiling lamp)
        const plate = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.12, 0.012), new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.35 }));
        const su = o.u1 + 0.18 <= len - 0.1 ? o.u1 + 0.18 : o.u0 - 0.18;
        plate.position.set(su, 1.1, inwardLocal > 0 ? WALL_T + 0.006 : -0.006); fx.add(plate);
        const rocker = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.05, 0.01), new THREE.MeshStandardMaterial({ color: 0xe9e6df, roughness: 0.4 }));
        rocker.position.set(su, 1.1, (inwardLocal > 0 ? WALL_T + 0.006 : -0.006) + 0.008 * inwardLocal); fx.add(rocker);
        // the first door's switch controls the ceiling lamp ('light' channel on that door)
        if (!fixtures.some((f) => f.parts.light)) {
          fxPart(P, 'light', { kind: 'rot', node: rocker, axis: 'x', from: 0.25, to: -0.25 });
          fixtures[fixtures.length - 1].switchU = su;
        }
        rocker.rotation.x = 0.25;
      }
    }
    walls.push({ wall, mesh, fixtures: fx, inward: wallInward(wall), center: wallCenter(room, wall) });
  }

  const ceiling = new THREE.Mesh(new THREE.PlaneGeometry(room.width + 0.3, room.length + 0.3), new THREE.MeshStandardMaterial({ color: 0xfaf8f4, roughness: 1, side: THREE.DoubleSide }));
  ceiling.rotation.x = Math.PI / 2; ceiling.position.set(room.width / 2, H, room.length / 2);
  ceiling.visible = false; ceiling.name = 'ceiling';
  group.add(ceiling);

  const lamp = new THREE.PointLight(0xffe2b8, 0, 9, 1.6);
  lamp.position.set(room.width / 2, H - 0.25, room.length / 2);
  group.add(lamp);
  const lampShade = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.3, 0.18, 24, 1, true), new THREE.MeshStandardMaterial({ color: 0xf3ead9, emissive: 0xffd79a, emissiveIntensity: 0.0, side: THREE.DoubleSide }));
  lampShade.position.copy(lamp.position); lampShade.visible = false; group.add(lampShade);
  // ceiling lamp is on by default in Walk Mode; the switch channel turns it off
  const sw = fixtures.find((f) => f.parts.light);
  if (sw) {
    fxPart(sw.parts, 'light', { kind: 'light', light: lamp, from: 6, to: 0 });
    fxPart(sw.parts, 'light', { kind: 'emissive', mat: lampShade.material, from: 0.8, to: 0 });
  }

  /** Hide walls between camera and room (dollhouse cutaway) while keeping them in the shadow pass. */
  function setCutaway(camPos, enabled) {
    for (const w of walls) {
      const dx = camPos.x - w.center[0], dz = camPos.z - w.center[1];
      const outside = enabled && dx * w.inward[0] + dz * w.inward[1] < 0;
      w.mesh.material.colorWrite = !outside;
      w.mesh.material.depthWrite = !outside;
      w.fixtures.visible = !outside;
    }
  }
  function setMode(mode) {
    const ar = mode === 'ar';
    floor.material = ar ? floorMatShadow : floorMatWood;
    slab.visible = !ar;
    walls.forEach((w) => { w.mesh.visible = !ar; w.fixtures.visible = !ar; });
    ceiling.visible = mode === 'walk';
    lampShade.visible = mode === 'walk';
    lamp.intensity = mode === 'walk' ? 6 : 0;
    lampShade.material.emissiveIntensity = mode === 'walk' ? 0.8 : 0;
  }
  return { group, walls, floor, ceiling, setCutaway, setMode, fixtures };
}

function wallCenter(room, wall) {
  return { S: [room.width / 2, 0], N: [room.width / 2, room.length], W: [0, room.length / 2], E: [room.width, room.length / 2] }[wall];
}
