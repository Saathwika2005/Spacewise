// Runs one interaction as a sequence of steps:
//
//   walk   → auto-walk to the validated approach point (normal swept collision)
//   turn   → face the object / turn your back to the seat
//   tween  → pose cross-fade + root/visual-offset interpolation (sitting down,
//            lying down…). Only these short in-place transitions move the
//            character without collision, and only between validated anchors.
//   active → locked in the pose until the player presses G (or a timer ends)
//   exit   → the reverse transition back to a free standing point
//
// Movement keys during the approach cancel it; while locked they are ignored
// (except A/D swivelling an office chair).
import * as THREE from 'three';
import { wrapAngle } from '../CharacterController.js';

const smooth = (t) => t * t * (3 - 2 * t);
const lerpAngle = (a, b, k) => a + wrapAngle(b - a) * k;
const HIP_ABOVE_SEAT = 0.1;   // pelvis joint above the seat surface
const HIP_ABOVE_BED = 0.12;   // pelvis joint above the mattress when lying
const MOVE_CODES = ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'];

export class InteractionController {
  constructor({ controller, states, collision, root, visual, getBody, scene }) {
    Object.assign(this, { controller, states, collision, root, visual, getBody, scene });
    this.run = null;      // current interaction
    this.camera = null;   // { yaw, lookHeight } override for the follow camera
    this.props = this.makeProps();
  }

  get busy() { return !!this.run; }
  get phase() { return this.run?.phase || 'free'; }
  get body() { return this.getBody(); }
  hipH() { return this.body.hipHeight * this.visual.scale.y; }

  // ------------------------------------------------------------------ start
  start(target, option, extra = {}) {
    if (this.run) return false;
    const a = option.action;
    const run = { target, option, action: a, phase: 'enter', steps: [], i: 0, t: 0, stepState: null, exitReq: false, extra };
    run.steps = this.plan(run);
    this.run = run;
    this.onChange?.();
    return true;
  }

  plan(run) {
    const { option: o, action: a, target } = run;
    const id = target.id, S = this.states;
    const walk = { type: 'walk', to: o.approach, radius: o.radius }, turn = (yaw) => ({ type: 'turn', yaw });
    const steps = [];
    const seatOff = (y) => y + HIP_ABOVE_SEAT - this.hipH();
    switch (a.kind) {
      case 'toggle':
        steps.push(walk, turn(o.face),
          { type: 'tween', dur: 0.38, pose: a.gesture || 'reach' },
          { type: 'call', fn: () => S.toggle(id, a.channel, 0.8) },
          { type: 'wait', dur: 0.4 },
          { type: 'tween', dur: 0.42, pose: null });
        break;
      case 'stand': case 'timed':
        steps.push(walk, turn(o.face));
        if (a.holds) steps.push({ type: 'tween', dur: 0.55, pose: a.enterPose || 'reachLow', cam: 'stand' }, { type: 'call', fn: () => this.grab(target, a.holds) });
        if (a.props) steps.push({ type: 'call', fn: () => this.showProp(a.props, target) });
        steps.push({ type: 'tween', dur: 0.5, pose: a.pose, cam: 'stand' });
        if (a.channel) steps.push({ type: 'call', fn: () => S.set(id, a.channel, 1, a.kind === 'timed' ? a.duration * 0.8 : 0.7) });
        steps.push({ type: 'active', pose: a.pose, timer: a.kind === 'timed' ? a.duration : 0 });
        break;
      case 'sit': {
        const mid = [(o.approach[0] + o.seat[0]) / 2, (o.approach[1] + o.seat[1]) / 2];
        const chairId = o.chair?.id;
        steps.push(walk, turn(o.seatYaw));
        if (o.chairPose && chairId) {
          steps.push({ type: 'tween', dur: 0.35, pose: 'reachLow' },
            { type: 'call', fn: () => S.setVisualPose(chairId, o.chair, o.chairPose, 0.55) },
            { type: 'wait', dur: 0.55 });
        }
        steps.push(
          { type: 'tween', dur: 0.45, pose: 'crouch', pos: mid, yaw: o.seatYaw, offY: seatOff(o.seatY) * 0.55, cam: 'sit' },
          { type: 'tween', dur: 0.5, pose: 'sit', pos: o.seat, yaw: o.seatYaw, offY: seatOff(o.seatY) },
          { type: 'call', fn: () => { S.set(id, 'occupied', 1); if (chairId) S.set(chairId, 'occupied', 1); if (a.channel) S.set(id, a.channel, 1, 0.8); } },
          { type: 'active', pose: a.pose || 'sit' });
        run.exitSteps = () => [
          { type: 'call', fn: () => { if (a.channel) S.set(id, a.channel, 0, 0.6); } },
          { type: 'tween', dur: 0.45, pose: 'crouch', pos: mid, yaw: this.controller.yaw, offY: seatOff(o.seatY) * 0.55 },
          { type: 'tween', dur: 0.45, pose: null, pos: this.freePoint(o.approach, o.seat, o.radius), offY: 0 },
          { type: 'settle', radius: o.radius },
          { type: 'call', fn: () => { S.set(id, 'occupied', 0); if (chairId) { S.set(chairId, 'occupied', 0); S.clearVisualPose(chairId, 0.55); } this.resetSwivel(); } },
        ];
        break;
      }
      case 'lie': {
        const mid = [(o.approach[0] + o.edge[0]) / 2, (o.approach[1] + o.edge[1]) / 2];
        const edgeOff = seatOff(o.seatY), lieOff = o.lieY + HIP_ABOVE_BED - this.hipH();
        steps.push(walk, turn(o.edgeYaw),
          { type: 'tween', dur: 0.45, pose: 'crouch', pos: mid, offY: edgeOff * 0.55, cam: 'lie' },
          { type: 'tween', dur: 0.5, pose: 'sit', pos: o.edge, offY: edgeOff },
          { type: 'tween', dur: 1.1, pose: 'lie', pos: o.lie, yaw: o.lieYaw, offY: lieOff },
          { type: 'call', fn: () => { S.set(id, 'occupied', 1); S.set(id, 'covers', 1, 0.9); } },
          { type: 'active', pose: 'lie' });
        run.exitSteps = () => [
          { type: 'call', fn: () => S.set(id, 'covers', 0, 0.7) },
          { type: 'wait', dur: 0.35 },
          { type: 'tween', dur: 1.0, pose: 'sit', pos: o.edge, yaw: o.edgeYaw, offY: edgeOff },
          { type: 'tween', dur: 0.45, pose: 'crouch', pos: mid, offY: edgeOff * 0.55 },
          { type: 'tween', dur: 0.45, pose: null, pos: this.freePoint(o.approach, o.edge), offY: 0 },
          { type: 'call', fn: () => S.set(id, 'occupied', 0) },
        ];
        break;
      }
      case 'floor': {
        const off = 0.19 - this.hipH(); // hips bone 0.19 m: sitting bones on the floor
        steps.push({ type: 'tween', dur: 0.5, pose: 'crouch', offY: off * 0.45, cam: 'floor' },
          { type: 'tween', dur: 0.7, pose: a.pose, offY: off },
          { type: 'active', pose: a.pose });
        run.exitSteps = () => [
          { type: 'tween', dur: 0.6, pose: 'crouch', offY: off * 0.45 },
          { type: 'tween', dur: 0.5, pose: null, offY: 0 },
        ];
        break;
      }
      default: break;
    }
    if (!run.exitSteps && (a.kind === 'stand' || a.kind === 'timed')) {
      run.exitSteps = () => {
        const ex = [];
        if (a.channel && !a.persist) ex.push({ type: 'call', fn: () => S.set(id, a.channel, 0, 0.6) });
        if (a.props) ex.push({ type: 'call', fn: () => this.hideProps() });
        if (a.holds) ex.push({ type: 'tween', dur: 0.55, pose: a.enterPose || 'reachLow' }, { type: 'call', fn: () => this.release() });
        ex.push({ type: 'tween', dur: 0.45, pose: null });
        return ex;
      };
    }
    return steps;
  }

  /** Exit standing point: the approach point if still free, else the nearest free spot. */
  freePoint(pref, anchor, prefRadius) {
    const r = this.controller.radius();
    // the approach point is fine if it was free for the (possibly squeezed) approach radius;
    // the collision system lets her step out of a slight overlap afterwards
    if (this.collision.clearance(pref[0], pref[1], prefRadius ?? r).d >= 0) return pref;
    for (let rad = 0.1; rad < 1.6; rad += 0.1) {
      for (let k = 0; k < 16; k++) {
        const a = (k / 16) * Math.PI * 2, x = anchor[0] + Math.cos(a) * rad, z = anchor[1] + Math.sin(a) * rad;
        if (this.collision.clearance(x, z, r).d >= 0.02) return [x, z];
      }
    }
    return pref;
  }

  /** Nearest point within maxR that is free at full body radius (null if already free / none). */
  nearestFree(p, maxR) {
    const r = this.controller.radius();
    if (this.collision.clearance(p.x, p.z, r).d >= 0) return null;
    for (let rad = 0.04; rad <= maxR; rad += 0.04) {
      let best = null;
      for (let k = 0; k < 24; k++) {
        const a = (k / 24) * Math.PI * 2, x = p.x + Math.cos(a) * rad, z = p.z + Math.sin(a) * rad;
        const d = this.collision.clearance(x, z, r).d;
        if (d >= 0.01 && (!best || d > best.d)) best = { x, z, d };
      }
      if (best) return [best.x, best.z];
    }
    return null;
  }

  // ------------------------------------------------------------------ input
  /** G (stop / get up). Returns true if consumed. */
  requestExit() {
    const run = this.run; if (!run) return false;
    if (run.phase === 'active') { this.beginExit(); return true; }
    return true; // ignore while transitioning (prevents double activation)
  }

  /** Secondary key while seated (e.g. TV). */
  secondary(code) {
    const run = this.run;
    if (!run || run.phase !== 'active') return false;
    const tv = run.option.tv;
    if (code === 'KeyE' && tv) {
      this.states.toggle(tv.id, 'screen', 0.6);
      this.body.animator.setPose(this.states.get(tv.id, 'screen') > 0.5 ? 'watch' : (run.action.pose || 'sit'), 0.8);
      this.onChange?.();
      return true;
    }
    return false;
  }

  beginExit() {
    const run = this.run;
    run.phase = 'exit';
    run.steps = run.exitSteps ? run.exitSteps() : [{ type: 'tween', dur: 0.4, pose: null }];
    run.i = 0; run.t = 0; run.stepState = null;
    this.onChange?.();
  }

  cancel() {
    if (!this.run) return;
    this.controller.vel.set(0, 0, 0);
    this.run = null; this.camera = null;
    this.onChange?.();
  }

  /** Immediate reset (Walk Mode exit while interacting). */
  reset() {
    this.release(true); this.hideProps(); this.resetSwivel();
    this.run = null; this.camera = null;
    this.visual.position.set(0, 0, 0);
  }

  resetSwivel() {
    const id = this.run?.option.chair?.id || this.run?.target.id;
    const sw = this.states.meshes.get(id)?.userData.parts?.swivel;
    if (sw) sw.rotation.y = 0;
  }

  // ------------------------------------------------------------------ update
  /** Drive the character while an interaction runs. Returns locomotion info for the animator. */
  update(dt, keys) {
    const run = this.run;
    if (!run) return { speed: 0, moving: false };
    let speed = 0;
    // guard against runaway loops: at most a few instant steps per frame
    for (let guard = 0; guard < 8 && this.run === run; guard++) {
      const step = run.steps[run.i];
      if (!step) { this.finish(); break; }
      const res = this.tick(step, dt, keys, run);
      speed = res.speed || speed;
      if (!res.done) break;
      run.i++; run.t = 0; run.stepState = null;
      if (res.consumed) dt = 0; // later steps start next frame-time
    }
    return { speed, moving: speed > 0.05 };
  }

  tick(step, dt, keys, run) {
    const c = this.controller;
    switch (step.type) {
      case 'walk': {
        if (MOVE_CODES.some((k) => keys.has(k))) { this.cancel(); return { done: false }; }
        const st = (run.stepState ||= { stuck: 0, last: c.position.clone() });
        const r = c.moveToward(step.to[0], step.to[1], dt, c.walkSpeed, step.radius ?? c.radius());
        st.stuck = c.position.distanceTo(st.last) < 0.002 ? st.stuck + dt : 0;
        st.last.copy(c.position);
        if (r.blocked || st.stuck > 0.5) { this.onFail?.(`Can't reach the ${run.target.label.toLowerCase()}`); this.cancel(); return { done: false }; }
        return { done: r.arrived, speed: r.speed };
      }
      case 'turn': {
        if (MOVE_CODES.some((k) => keys.has(k))) { this.cancel(); return { done: false }; }
        if (step.yaw == null) return { done: true };
        return { done: c.turnTo(step.yaw, dt) };
      }
      case 'call': step.fn(); return { done: true };
      case 'settle': {
        // after a squeezed seat approach: step to the nearest spot free at full body width
        const st = (run.stepState ||= { to: this.nearestFree(c.position, 0.7) });
        if (!st.to) return { done: true };
        const r = c.moveToward(st.to[0], st.to[1], dt, c.walkSpeed * 0.6, step.radius ?? c.radius());
        run.t += dt;
        return { done: r.arrived || r.blocked || run.t > 1.5, speed: r.speed };
      }
      case 'wait': run.t += dt; return { done: run.t >= step.dur, consumed: true };
      case 'tween': {
        const st = (run.stepState ||= this.beginTween(step));
        run.t += dt;
        const k = smooth(Math.min(1, run.t / step.dur));
        if (step.pos) c.position.set(st.p0.x + (step.pos[0] - st.p0.x) * k, 0, st.p0.z + (step.pos[1] - st.p0.z) * k);
        if (step.yaw != null) c.setYaw(lerpAngle(st.yaw0, step.yaw, k));
        if (step.offY != null) this.visual.position.y = st.off0 + (step.offY - st.off0) * k;
        return { done: run.t >= step.dur, consumed: true };
      }
      case 'active': {
        if (!run.activeStarted) {
          run.activeStarted = true; run.phase = 'active';
          const tvOn = run.option.tv && this.states.get(run.option.tv.id, 'screen') > 0.5;
          this.body.animator.setPose(tvOn ? 'watch' : step.pose, 0.6);
          this.onChange?.();
        }
        if (run.action.swivel) this.swivel(dt, keys, run);
        if (step.timer) { run.t += dt; if (run.t >= step.timer) this.beginExit(); }
        return { done: false };
      }
      default: return { done: true };
    }
  }

  beginTween(step) {
    if ('pose' in step) this.body.animator.setPose(step.pose, step.fade ?? step.dur);
    if (step.cam) this.camera = this.bestView(step.cam);
    return { p0: this.controller.position.clone(), yaw0: this.controller.yaw, off0: this.visual.position.y };
  }

  finish() {
    const run = this.run;
    this.visual.position.y = run.phase === 'exit' || run.action.kind === 'toggle' ? 0 : this.visual.position.y;
    this.body.animator.setPose(null, 0.4);
    this.run = null; this.camera = null;
    this.onChange?.();
  }

  /** A/D swivel the office chair (seat + character turn together). */
  swivel(dt, keys, run) {
    const dir = (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0) - (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0);
    if (!dir) return;
    const sw = this.states.meshes.get(run.target.id)?.userData.parts?.swivel;
    const yaw = this.controller.yaw + dir * 1.5 * dt;
    this.controller.setYaw(yaw);
    if (sw) sw.rotation.y = wrapAngle(yaw - run.option.seatYaw);
  }

  /** Camera yaw that sees the character from the front 3/4 without clipping walls/furniture. */
  bestView(kind) {
    const look = { sit: 0.95, lie: 0.85, floor: 0.6, stand: 1.25 }[kind] ?? 1.2;
    if (kind === 'stand') return { yaw: null, lookHeight: look };
    const face = this.run?.option.lieYaw != null && kind === 'lie' ? this.run.option.lieYaw : (this.run?.option.seatYaw ?? this.controller.yaw);
    const p = this.run?.option.lie && kind === 'lie' ? this.run.option.lie : (this.run?.option.seat || [this.controller.position.x, this.controller.position.z]);
    const prefs = kind === 'lie' ? [Math.PI / 2, -Math.PI / 2, Math.PI, 0.6, -0.6] : [Math.PI + 0.55, Math.PI - 0.55, Math.PI, Math.PI / 2, -Math.PI / 2, 0];
    const pivot = new THREE.Vector3(p[0], look + 0.3, p[1]);
    let best = null;
    for (const off of prefs) {
      const yaw = face + off; // camera looks along yaw; it sits behind that direction
      const ideal = new THREE.Vector3(p[0] - Math.sin(yaw) * 2.4, 1.85, p[1] - Math.cos(yaw) * 2.4);
      const t = this.collision.segmentHit(pivot, ideal, 0.12, this.collision.room?.height ?? 2.7);
      const dist = t * 2.4;
      if (!best || dist > best.dist + 0.25) best = { yaw, dist };
      if (dist > 1.7) { best = { yaw, dist }; break; }
    }
    return { yaw: wrapAngle(best.yaw), lookHeight: look };
  }

  // ------------------------------------------------------------------ props
  makeProps() {
    const can = new THREE.Group();
    const m = new THREE.MeshStandardMaterial({ color: 0x3f8f7a, roughness: 0.5, metalness: 0.2 });
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.07, 0.14, 16), m); can.add(body);
    const spout = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.012, 0.2, 8), m);
    spout.rotation.x = Math.PI / 2.6; spout.position.set(0, 0.03, 0.12); can.add(spout);
    const stream = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.01, 1, 8), new THREE.MeshStandardMaterial({ color: 0xbfe4ff, transparent: true, opacity: 0.55 }));
    can.visible = stream.visible = false;
    this.scene?.add(can, stream);
    return { can, stream, held: null, plant: null };
  }

  showProp(kind, target) {
    if (kind === 'wateringCan') { this.props.can.visible = true; this.props.plant = target.item; }
  }
  hideProps() { this.props.can.visible = false; this.props.stream.visible = false; this.props.plant = null; }

  grab(target, partName) {
    const node = this.states.meshes.get(target.id)?.userData.parts?.[partName];
    if (!node) return;
    this.props.held = { node, parent: node.parent, pos: node.position.clone(), rot: node.rotation.clone() };
  }
  release(instant) {
    const h = this.props.held; if (!h) return;
    h.node.position.copy(h.pos); h.node.rotation.copy(h.rot);
    this.props.held = null;
    void instant;
  }

  /** After the animator has posed the skeleton: keep held props in the hand. */
  postAnimate() {
    const hand = this.body?.hand; if (!hand) return;
    const held = this.props.held, can = this.props.can;
    if (!held && !can.visible) return;
    this.root.updateMatrixWorld(true);
    const hp = hand.getWorldPosition(new THREE.Vector3());
    if (held) {
      const p = held.parent.worldToLocal(hp.clone().add(new THREE.Vector3(0, -0.02, 0)));
      held.node.position.copy(p);
    }
    if (can.visible) {
      can.position.copy(hp).add(new THREE.Vector3(0, -0.07, 0));
      can.rotation.set(0, this.controller.yaw, 0);
      const plant = this.props.plant, s = this.props.stream;
      const pouring = this.run?.phase === 'active';
      s.visible = !!(plant && pouring);
      if (s.visible) {
        const tip = new THREE.Vector3(0, 0.07, 0.2).applyEuler(can.rotation).add(can.position);
        const soil = new THREE.Vector3(plant.x, plant.h * 0.3, plant.z);
        const d = soil.clone().sub(tip);
        s.position.copy(tip).addScaledVector(d, 0.5);
        s.scale.set(1, d.length(), 1);
        s.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize());
      }
    }
  }
}
