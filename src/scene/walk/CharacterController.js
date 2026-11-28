// Character movement for Walk Mode.
//
// Orientation contract (the root cause of the old "upside-down" bug was the
// camera, but this module enforces the character side of the contract too):
//   * The character ROOT only ever rotates about world +Y. Its quaternion is
//     always built with setFromAxisAngle(Y, yaw) — never lookAt(), never an
//     Euler with X/Z components.
//   * yaw = 0 means facing world +Z, matching the furniture convention in
//     core/catalog.js (front = (sin rot, cos rot)). Any model-specific forward
//     axis is corrected ONCE inside CharacterModel on a child node.
//
// Input → direction:
//   W/S/A/D (and arrows) form a 2D input vector, normalised so diagonals are
//   not faster. The vector is interpreted relative to the camera heading that
//   was current when the player STARTED moving (the "input basis"). The basis
//   is latched while any movement key stays held and re-latched once all keys
//   are released. This gives the intuitive "W = into the screen, D = screen
//   right" behaviour without the feedback loop you get from a follow camera
//   (pressing D would otherwise make the character run in circles as the
//   camera swings behind it).
import * as THREE from 'three';
import { CharacterCollisionSystem } from './CharacterCollision.js';
import { wallPoint, wallInward } from '../../engine/geometry.js';

const WORLD_UP = new THREE.Vector3(0, 1, 0);
const MOVE_KEYS = {
  fwd: ['KeyW', 'ArrowUp'],
  back: ['KeyS', 'ArrowDown'],
  left: ['KeyA', 'ArrowLeft'],
  right: ['KeyD', 'ArrowRight'],
};

export const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));

export class CharacterController {
  constructor({ root, personas, collision = new CharacterCollisionSystem() }) {
    this.root = root;
    this.personas = personas;
    this.persona = 'adult';
    this.collision = collision;

    this.walkSpeed = 1.35;      // m/s
    this.runSpeed = 2.5;        // m/s (Shift)
    this.accel = 18;            // 1/s, velocity response when keys are held
    this.decel = 16;            // 1/s, short glide when keys are released (~0.2 s)
    this.turnRate = 12;         // 1/s, exponential turn smoothing
    this.maxTurnSpeed = 10;     // rad/s cap so 180° turns stay visible

    this.yaw = 0;
    this.vel = new THREE.Vector3();
    this.speed = 0;             // actual achieved ground speed (m/s), drives animation
    this.inputBasis = 0;        // latched camera yaw
    this.hasInput = false;
    this.blocked = '';
    this.debugUpright = false;
    this._dir = new THREE.Vector3();
  }

  setPersona(name) { if (this.personas[name]) this.persona = name; }
  radius() { return this.personas[this.persona].radius; }

  setWorld(room, items) { this.room = room; this.collision.setWorld(room, items); }

  get position() { return this.root.position; }

  /** Place the character just inside the first door, facing into the room. */
  spawn(room) {
    const door = room.doors?.[0];
    let pref = [room.width / 2, room.length / 2], inward = [0, 1];
    if (door) {
      inward = wallInward(door.wall);
      pref = wallPoint(room, door.wall, door.offset + door.width / 2, 0.5);
    }
    const [x, z] = this.collision.findSpawn(pref, inward, this.radius());
    this.root.position.set(x, 0, z);
    // Face into the room (towards its centre if the door direction is blocked).
    let fx = inward[0], fz = inward[1];
    if (!door) { fx = room.width / 2 - x; fz = room.length / 2 - z; }
    this.setYaw(Math.atan2(fx, fz));
    this.inputBasis = this.yaw;
    this.vel.set(0, 0, 0);
    this.speed = 0;
    this.blocked = '';
  }

  /** The ONLY place the root's rotation is written. Pure yaw about +Y. */
  setYaw(yaw) {
    this.yaw = wrapAngle(yaw);
    this.root.quaternion.setFromAxisAngle(WORLD_UP, this.yaw);
  }

  /** Raw 2D input: x = right(+)/left(-), y = forward(+)/back(-). Normalised. */
  static readInput(keys) {
    const has = (list) => list.some((k) => keys.has(k));
    const x = (has(MOVE_KEYS.right) ? 1 : 0) - (has(MOVE_KEYS.left) ? 1 : 0);
    const y = (has(MOVE_KEYS.fwd) ? 1 : 0) - (has(MOVE_KEYS.back) ? 1 : 0);
    const l = Math.hypot(x, y);
    return l ? { x: x / l, y: y / l } : { x: 0, y: 0 };
  }

  /** World-space XZ direction for an input vector given a basis yaw. */
  static worldDirection(input, basisYaw, out = new THREE.Vector3()) {
    // forward f = (sin b, 0, cos b); screen-right r = f × up = (-cos b, 0, sin b)
    const s = Math.sin(basisYaw), c = Math.cos(basisYaw);
    return out.set(s * input.y - c * input.x, 0, c * input.y + s * input.x);
  }

  /**
   * @param keys   Set of KeyboardEvent.code currently held
   * @param dt     seconds
   * @param cameraYaw heading of the follow camera (used to latch the basis)
   */
  update(keys, dt, cameraYaw = this.yaw) {
    const input = CharacterController.readInput(keys);
    const active = input.x !== 0 || input.y !== 0;
    if (active && !this.hasInput) this.inputBasis = cameraYaw;
    this.hasInput = active;

    const run = keys.has('ShiftLeft') || keys.has('ShiftRight');
    const target = active ? (run ? this.runSpeed : this.walkSpeed) : 0;
    const dir = CharacterController.worldDirection(input, this.inputBasis, this._dir);

    if (active) {
      const k = 1 - Math.exp(-dt * this.accel);
      this.vel.lerp(dir.clone().multiplyScalar(target), k);
    } else {
      // brief deceleration so the last step lands instead of freezing mid-stride
      this.vel.multiplyScalar(Math.exp(-dt * this.decel));
      if (this.vel.lengthSq() < 0.0004) this.vel.set(0, 0, 0);
    }

    // Swept, collision-aware move: validated before commit.
    const p = this.root.position;
    const res = this.collision.sweep(p.x, p.z, this.vel.x * dt, this.vel.z * dt, this.radius());
    p.set(res.x, 0, res.z);
    this.blocked = active ? res.blocked : '';
    this.lastInputDir = active ? dir : null;
    if (res.blocked) this.vel.set(0, 0, 0);
    const achieved = dt > 0 ? res.moved / dt : 0;
    this.speed = achieved;

    // Face the direction of intended travel (Y rotation only, smoothed).
    if (active) {
      const want = Math.atan2(dir.x, dir.z);
      const diff = wrapAngle(want - this.yaw);
      let step = diff * (1 - Math.exp(-dt * this.turnRate));
      const cap = this.maxTurnSpeed * dt;
      step = Math.max(-cap, Math.min(cap, step));
      this.setYaw(this.yaw + step);
    }

    if (this.debugUpright) this.assertUpright();
    return { moving: achieved > 0.05, speed: achieved, blocked: this.blocked, yaw: this.yaw, active };
  }

  /**
   * Auto-walk towards a point (used to approach furniture). Same swept
   * collision as player movement; faces the direction of travel.
   */
  moveToward(tx, tz, dt, speed = this.walkSpeed, radius = this.radius()) {
    const p = this.root.position;
    const dx = tx - p.x, dz = tz - p.z, dist = Math.hypot(dx, dz);
    if (dist < 0.015) { this.vel.set(0, 0, 0); this.speed = 0; return { arrived: true, speed: 0, blocked: '' }; }
    const want = Math.min(speed, dist * 6 + 0.25); // ease into the stop point
    const k = 1 - Math.exp(-dt * this.accel);
    this.vel.lerp(this._dir.set(dx / dist, 0, dz / dist).multiplyScalar(want), k);
    let mx = this.vel.x * dt, mz = this.vel.z * dt;
    const ml = Math.hypot(mx, mz);
    if (ml > dist) { mx *= dist / ml; mz *= dist / ml; }
    const res = this.collision.sweep(p.x, p.z, mx, mz, radius);
    p.set(res.x, 0, res.z);
    this.speed = dt > 0 ? res.moved / dt : 0;
    if (dist > 0.08) this.turnTo(Math.atan2(dx, dz), dt);
    return { arrived: Math.hypot(tx - p.x, tz - p.z) < 0.02, speed: this.speed, blocked: res.blocked };
  }

  /** Smoothly turn to a yaw; returns true when facing it. */
  turnTo(yaw, dt) {
    const diff = wrapAngle(yaw - this.yaw);
    let step = diff * (1 - Math.exp(-dt * this.turnRate));
    const cap = this.maxTurnSpeed * dt;
    step = Math.max(-cap, Math.min(cap, step));
    if (Math.abs(diff) < 0.02) { this.setYaw(yaw); return true; }
    this.setYaw(this.yaw + step);
    return false;
  }

  /** Dev check: root's up axis must equal world up (no pitch / roll). */
  assertUpright() {
    const up = WORLD_UP.clone().applyQuaternion(this.root.quaternion);
    if (Math.abs(up.y - 1) > 1e-6) {
      console.error('[walk] character root tilted', up.toArray());
      this.setYaw(this.yaw);
    }
  }
}
