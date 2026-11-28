// Walk Mode interaction system — wiring.
//
//   FurnitureInteractionRegistry  metadata: what each catalogue type can do
//   InteractionDetector           nearest valid target + resolved anchors
//   InteractionController         executes approach → pose → active → exit
//   FurnitureStateManager         per-instance object state (doors, lamps…)
//   prompt                        the single contextual prompt shown in the HUD
//
// Keys: F primary action, E secondary action, G get up / stop. Key repeats are
// ignored and keys are not accepted mid-transition, so one press = one action.
import { InteractionDetector } from './InteractionDetector.js';
import { InteractionController } from './InteractionController.js';
import { FurnitureStateManager } from './FurnitureStateManager.js';

export const INTERACT_KEYS = { KeyF: 'F', KeyE: 'E', KeyG: 'G' };

export class InteractionManager {
  constructor({ controller, collision, root, visual, getBody, scene }) {
    this.states = new FurnitureStateManager();
    this.detector = new InteractionDetector(collision);
    this.controller = controller;
    this.collision = collision;
    this.exec = new InteractionController({ controller, states: this.states, collision, root, visual, getBody, scene });
    this.exec.onChange = () => this.refreshPrompt(true);
    this.exec.onFail = (msg) => this.onMessage?.(msg);
    this.found = null;
    this.prompt = null;
    this.scanT = 0;
  }

  setWorld({ room, items, meshes, fixtures }) {
    this.room = room; this.items = items;
    this.states.bind({ meshes, fixtures, items });
    this.detector.setWorld(room, items, fixtures);
  }

  get busy() { return this.exec.busy; }
  get cameraOverride() { return this.exec.camera; }

  /** Free-roaming frame: rescan for nearby interactables (10 Hz). */
  scan(dt, force = false) {
    this.scanT -= dt;
    if (!force && this.scanT > 0) return;
    this.scanT = 0.1;
    const pos = this.controller.position;
    this.found = this.detector.find(pos, this.controller.radius(), this.states);
    this.refreshPrompt();
  }

  update(dt, keys) {
    this.states.update(dt);
    this.collision.setDynamic(this.states.dynamicObstacles());
    if (this.exec.busy) return this.exec.update(dt, keys);
    return null;
  }

  postAnimate() { this.exec.postAnimate(); }

  /** Returns true if the key was used by the interaction system. */
  handleKey(code) {
    const k = INTERACT_KEYS[code]; if (!k) return false;
    if (this.exec.busy) {
      if (k === 'G') return this.exec.requestExit();
      return this.exec.secondary(code);
    }
    if (k === 'G') return false;
    // re-validate right now (the character may have moved since the last scan)
    this.scan(0, true);
    const opt = this.found?.options.find((o) => o.action.key === k);
    if (!opt) return false;
    this.exec.start(this.found.target, opt);
    return true;
  }

  refreshPrompt(force) {
    const run = this.exec.run;
    let p = null;
    if (run) {
      const label = run.target.label;
      if (run.phase === 'active') {
        const acts = [{ key: 'G', label: run.action.exitLabel || 'Stop' }];
        if (run.option.tv) acts.push({ key: 'E', label: this.states.get(run.option.tv.id, 'screen') > 0.5 ? 'Turn TV off' : 'Turn TV on' });
        if (run.action.swivel) acts.push({ key: 'A/D', label: 'Swivel' });
        p = { title: label, actions: acts, active: true };
      } else p = { title: label, actions: [], status: run.phase === 'exit' ? '…' : '…' };
    } else if (this.found) {
      const st = this.states.stateOf(this.found.target.id);
      p = { title: this.found.target.label, actions: this.found.options.map((o) => ({ key: o.action.key, label: o.action.label(st) })) };
    }
    const sig = JSON.stringify(p);
    if (force || sig !== this.promptSig) {
      this.promptSig = sig; this.prompt = p;
      this.onPrompt?.(p);
    }
  }

  /** Short status for the HUD pill while an interaction runs ('' when free). */
  activityLabel() {
    const run = this.exec.run; if (!run) return '';
    const a = run.action, name = run.target.label.toLowerCase();
    if (run.phase === 'enter' && run.i < 2 && a.kind !== 'floor') return `Going to the ${name}`;
    if (run.phase === 'exit') return a.kind === 'lie' ? 'Getting up' : a.kind === 'sit' || a.kind === 'floor' ? 'Standing up' : 'Finishing';
    return { lie: 'Sleeping', sit: run.option.tv && this.states.get(run.option.tv.id, 'screen') > 0.5 ? 'Watching TV' : a.id === 'work' ? 'Working' : 'Sitting',
      floor: 'Sitting on the floor', toggle: a.label(this.states.stateOf(run.target.id)) }[a.kind] || a.label(this.states.stateOf(run.target.id));
  }

  reset() {
    this.exec.reset();
    this.states.reset();
    this.collision.setDynamic([]);
    this.found = null;
    this.refreshPrompt(true);
  }
}
