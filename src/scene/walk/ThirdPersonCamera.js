// Third-person follow camera for Walk Mode.
//
// ROOT CAUSE of the old "character turns upside down / tilts" bug lived here:
// the previous camera called lookAt() and then clamped camera.rotation.x and
// zeroed camera.rotation.z. Camera Euler angles are XYZ-ordered, so a camera
// looking along +Z (pressing W) decomposes to x≈π, z≈π — clamping those values
// flipped the whole view upside down; looking along ±X (A/D) or backwards (S)
// produced rolled, tilted views. The character itself was upright; the view
// was not.
//
// This camera never touches Euler angles. Its orientation comes exclusively
// from Matrix4.lookAt(position, target, WORLD_UP), and the geometry guarantees
// the target is never directly above/below the camera, so the result can never
// roll or flip.
//
// Placement:
//   camYaw   → damped towards the character's facing yaw
//   position = character - forward(camYaw) * distance + up * height
//   target   = character + up * lookHeight + forward(charYaw) * lookAhead
// The distance shrinks immediately when walls/furniture would come between the
// camera and the character and eases back out once the obstruction clears.
import * as THREE from 'three';
import { wrapAngle } from './CharacterController.js';

const WORLD_UP = new THREE.Vector3(0, 1, 0);
const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

export class ThirdPersonCamera {
  constructor(camera, opts = {}) {
    this.camera = camera;
    Object.assign(this, {
      distance: 2.5,      // follow distance behind the character (m)
      height: 1.85,       // camera height above the floor (m)
      lookHeight: 1.2,    // look-at height on the character (m)
      lookAhead: 0.5,     // look slightly ahead in the direction of travel (m)
      yawSmooth: 4.5,     // 1/s, how fast the camera swings behind the character
      followSmooth: 14,   // 1/s, position/target damping
      minDistance: 0.2,   // never closer than this (horizontally) to the character
      introDuration: 1.1, // s, editor-camera → follow-camera transition
    }, opts);

    this.camYaw = 0;
    this.curDistance = this.distance;
    this.pos = new THREE.Vector3();
    this.target = new THREE.Vector3();
    this._desiredPos = new THREE.Vector3();
    this._desiredTarget = new THREE.Vector3();
    this._pivot = new THREE.Vector3();
    this._m = new THREE.Matrix4();
    this.intro = null;
    this.camera.up.copy(WORLD_UP);
  }

  /** Heading the camera looks along on the floor plane (used for input basis). */
  heading() { return this.camYaw; }

  reset(charPos, charYaw, { collision, ceiling, fromPosition, fromTarget } = {}) {
    this.camYaw = charYaw;
    this.curDistance = this.distance;
    this.computeDesired(charPos, charYaw, collision, ceiling, 0, true);
    this.pos.copy(this._desiredPos);
    this.target.copy(this._desiredTarget);
    this.intro = fromPosition
      ? { t: 0, fromPos: fromPosition.clone(), fromTarget: (fromTarget || this._desiredTarget).clone() }
      : null;
    this.apply(this.intro ? this.intro.fromPos : this.pos, this.intro ? this.intro.fromTarget : this.target);
  }

  computeDesired(charPos, charYaw, collision, ceiling, dt, snap = false, override = null) {
    const fx = Math.sin(this.camYaw), fz = Math.cos(this.camYaw);
    const ax = Math.sin(charYaw), az = Math.cos(charYaw);
    const ahead = override ? 0 : this.lookAhead, lookH = override?.lookHeight ?? this.lookHeight;
    this._desiredTarget.set(charPos.x + ax * ahead, lookH, charPos.z + az * ahead);

    // Camera collision: cast from the character's upper body to the ideal spot.
    const pivot = this._pivot.set(charPos.x, Math.min(this.height, lookH + 0.25), charPos.z);
    const ideal = this._desiredPos.set(charPos.x - fx * this.distance, this.height, charPos.z - fz * this.distance);
    let allowed = this.distance;
    if (collision) {
      const t = collision.segmentHit(pivot, ideal, 0.12, ceiling ?? Infinity);
      const len = pivot.distanceTo(ideal);
      allowed = Math.max(this.minDistance, Math.min(this.distance, t * len - 0.05));
    }
    // Pull in instantly (never show the inside of a wall), ease back out slowly.
    if (snap || allowed < this.curDistance) this.curDistance = allowed;
    else this.curDistance += (allowed - this.curDistance) * (1 - Math.exp(-dt * 3));

    // When pulled in (tight corner), rise and look over the character's head
    // so it stays visible instead of filling the screen.
    const k = this.curDistance / this.distance;
    const top = Math.min((ceiling ?? Infinity) - 0.3, this.height + 0.55);
    const h = this.height + Math.max(0, top - this.height) * (1 - k);
    this._desiredPos.set(charPos.x - fx * this.curDistance, h, charPos.z - fz * this.curDistance);
  }

  /**
   * @param override optional { yaw, lookHeight } used during interactions
   *   (e.g. a front three-quarter view of the character sitting on a sofa).
   */
  update(dt, { charPos, charYaw, collision, ceiling, override = null }) {
    // Swing behind the character's facing direction — only yaw is followed.
    const want = override?.yaw ?? charYaw;
    const rate = override?.yaw != null ? 2.5 : this.yawSmooth;
    this.camYaw = wrapAngle(this.camYaw + wrapAngle(want - this.camYaw) * (1 - Math.exp(-dt * rate)));
    this.computeDesired(charPos, charYaw, collision, ceiling, dt, false, override);

    const k = 1 - Math.exp(-dt * this.followSmooth);
    this.pos.lerp(this._desiredPos, k);
    this.target.lerp(this._desiredTarget, k);
    // If collision pulled the camera in, don't let smoothing leave it in a wall.
    const horiz = Math.hypot(this.pos.x - charPos.x, this.pos.z - charPos.z);
    if (horiz > this.curDistance + 0.02) {
      const s = this.curDistance / horiz;
      this.pos.x = charPos.x + (this.pos.x - charPos.x) * s;
      this.pos.z = charPos.z + (this.pos.z - charPos.z) * s;
    }

    if (this.intro) {
      this.intro.t = Math.min(1, this.intro.t + dt / this.introDuration);
      const e = easeInOut(this.intro.t);
      const p = this.intro.fromPos.clone().lerp(this.pos, e);
      const tg = this.intro.fromTarget.clone().lerp(this.target, e);
      this.apply(p, tg);
      if (this.intro.t >= 1) this.intro = null;
      return;
    }
    this.apply(this.pos, this.target);
  }

  /** Orientation from lookAt with world-up only. No Euler edits, ever. */
  apply(position, target) {
    const cam = this.camera;
    cam.position.copy(position);
    // Guard against a degenerate (vertical) view direction.
    if (Math.hypot(target.x - position.x, target.z - position.z) < 1e-3) target = target.clone().add(new THREE.Vector3(0, 0, 1e-3));
    this._m.lookAt(position, target, WORLD_UP);
    cam.quaternion.setFromRotationMatrix(this._m);
    cam.up.copy(WORLD_UP);
    cam.updateMatrixWorld();
  }
}
