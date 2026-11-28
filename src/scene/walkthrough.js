// Walk Mode manager: third-person exploration of the exact room in the editor.
//
// Runs inside the Viewer's single render loop (Viewer.frame → update/render).
// It shares the Viewer's scene — the same room shell and furniture meshes —
// and only adds the character and its own camera. Collision uses the editor's
// live item data, so what you walk around is exactly what you arranged.
//
//   CharacterController  input → swept, collision-aware motion, Y-only yaw
//   ThirdPersonCamera    damped follow camera, lookAt(world up) only
//   CharacterModel       rigged GLB (Mixamo skeleton) + procedural fallback
//   CharacterAnimation…  speed-driven idle/walk/run blending + interaction poses
//   InteractionManager   furniture interactions (see walk/interact/)
import * as THREE from 'three';
import { AnaglyphEffect } from 'three/examples/jsm/effects/AnaglyphEffect.js';
import { createCharacterRoot, createProceduralHumanoid, loadRiggedCharacter } from './walk/CharacterModel.js';
import { CharacterController } from './walk/CharacterController.js';
import { ThirdPersonCamera } from './walk/ThirdPersonCamera.js';
import { InteractionManager, INTERACT_KEYS } from './walk/interact/InteractionManager.js';

export const PERSONAS = {
  adult: { label: 'Standing adult', eye: 1.62, radius: 0.22, scale: 1 },
  wheelchair: { label: 'Wheelchair user', eye: 1.2, radius: 0.38, scale: 1 },
  child: { label: 'Child (7 yrs)', eye: 1.05, radius: 0.18, scale: 0.7 },
};

const BLOCK_REPEAT_MS = 1400;

export class Walkthrough {
  constructor(renderer, dom, scene, { loadModel = true } = {}) {
    this.renderer = renderer;
    this.scene = scene;
    this.dom = dom;
    this.camera = new THREE.PerspectiveCamera(66, 1, 0.05, 60);
    this.camera.up.set(0, 1, 0);
    this.persona = 'adult';
    this.stereo = 'off';
    this.anaglyph = renderer ? new AnaglyphEffect(renderer) : null;

    const { root, visual } = createCharacterRoot();
    this.avatar = root;
    this.visual = visual;
    this.avatar.visible = false;
    scene.add(root);
    this.setBody(createProceduralHumanoid());
    if (loadModel) {
      loadRiggedCharacter().then((body) => this.setBody(body)).catch((e) => console.warn('[walk] rigged character unavailable, using procedural humanoid:', e?.message || e));
    }

    this.character = new CharacterController({ root, personas: PERSONAS });
    this.follow = new ThirdPersonCamera(this.camera);
    this.interact = new InteractionManager({
      controller: this.character, collision: this.character.collision,
      root, visual, getBody: () => this.body, scene,
    });
    this.interact.onPrompt = (p) => this.onPrompt?.(p);
    this.interact.onMessage = (m) => this.onMessage?.(m);
    this.getWorldRefs = () => ({ meshes: new Map(), fixtures: [] }); // set by the Viewer

    this.keys = new Set();
    this.active = false;
    this.last = { moving: false, blocked: '' };
    this.blockLog = new Map(); // name -> last time shown

    this._kd = (e) => {
      const t = e.target;
      if (t && t.matches?.('input, textarea, select, [contenteditable="true"]')) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (INTERACT_KEYS[e.code]) {
        if (!e.repeat && this.interact.handleKey(e.code)) e.preventDefault();
        return;
      }
      this.keys.add(e.code);
      if (/^(Arrow|Key[WASD]$|Space)/.test(e.code)) e.preventDefault();
    };
    this._ku = (e) => this.keys.delete(e.code);
    this._clear = () => this.keys.clear();
    this._vis = () => { if (document.hidden) this.keys.clear(); };
  }

  /** Swap the visual body (procedural → GLB once loaded). */
  setBody(body) {
    if (this.body) { this.visual.remove(this.body.model); this.body.animator.stop?.(); }
    this.body = body;
    this.visual.add(body.model);
    this.bodyMats = [];
    body.model.traverse((o) => { if (o.isMesh) for (const m of [].concat(o.material)) { m.userData.baseOpacity ??= m.opacity; this.bodyMats.push(m); } });
    this.bodyOpacity = 1;
    this.applyPersonaScale();
  }

  applyPersonaScale() { this.visual.scale.setScalar(PERSONAS[this.persona].scale); }

  enter(room, items, opts = {}) {
    this.active = true;
    this.room = room;
    this.items = items;
    this.keys.clear();
    addEventListener('keydown', this._kd);
    addEventListener('keyup', this._ku);
    addEventListener('blur', this._clear);
    document.addEventListener('visibilitychange', this._vis);

    this.character.setPersona(this.persona);
    this.character.setWorld(room, items);
    this.interact.reset();
    this.interact.setWorld({ room, items, ...this.getWorldRefs() });
    this.character.spawn(room);
    this.visual.position.set(0, 0, 0);
    this.body.animator.stop?.();
    this.avatar.visible = true;

    this.follow.reset(this.avatar.position, this.character.yaw, {
      collision: this.character.collision,
      ceiling: room.height,
      fromPosition: opts.fromCamera,
      fromTarget: opts.fromTarget,
    });
    this.last = { moving: false, blocked: '' };
    this.blockLog.clear();
    this.onState?.({ moving: false, blocked: '', label: 'Ready', keys: this.keys });
  }

  exit() {
    if (!this.active) return;
    this.active = false;
    this.keys.clear();
    removeEventListener('keydown', this._kd);
    removeEventListener('keyup', this._ku);
    removeEventListener('blur', this._clear);
    document.removeEventListener('visibilitychange', this._vis);
    this.character.vel.set(0, 0, 0);
    this.interact.reset(); // stand up, close everything, restore chairs — layout untouched
    this.visual.position.set(0, 0, 0);
    this.body.animator.stop?.();
    this.avatar.visible = false;
    this.onState?.({ moving: false, blocked: '', label: 'Exited', keys: this.keys });
  }

  setItems(items) {
    this.items = items;
    if (this.active) {
      this.character.setWorld(this.room, items);
      this.interact.setWorld({ room: this.room, items, ...this.getWorldRefs() });
    }
  }

  setPersona(name) {
    if (!PERSONAS[name]) return;
    this.persona = name;
    this.character.setPersona(name);
    this.applyPersonaScale();
  }

  resize(w, h) {
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.anaglyph?.setSize(w, h);
  }

  update(dt) {
    if (!this.active || !this.room) return;
    const ist = this.interact.update(dt, this.keys);
    let st;
    if (this.interact.busy || ist) {
      st = { moving: !!ist?.moving, speed: ist?.speed || 0, blocked: '', active: false };
    } else {
      st = this.character.update(this.keys, dt, this.follow.heading());
      this.interact.scan(dt);
    }
    this.body.animator.update(dt, st.speed);
    this.interact.postAnimate();
    this.follow.update(dt, {
      charPos: this.avatar.position,
      charYaw: this.character.yaw,
      collision: this.character.collision,
      ceiling: this.room.height,
      override: this.interact.cameraOverride,
    });

    this.fadeForCamera();

    // Blocked notifications: once when contact starts, not every frame.
    if (st.blocked && st.blocked !== this.last.blocked) {
      const now = performance.now();
      if (now - (this.blockLog.get(st.blocked) || -1e9) > BLOCK_REPEAT_MS) {
        this.blockLog.set(st.blocked, now);
        this.onBlocked?.(st.blocked);
      }
    }
    const activity = this.interact.activityLabel();
    if (st.moving !== this.last.moving || st.blocked !== this.last.blocked || st.active !== this.last.active || activity !== this.last.activity) {
      this.onState?.({
        moving: st.moving, blocked: st.blocked, active: st.active, keys: this.keys,
        label: activity || (st.blocked ? `Blocked by ${st.blocked}` : st.moving ? (st.speed > 1.8 ? 'Running' : 'Walking') : 'Idle'),
      });
    }
    this.last = { moving: st.moving, blocked: st.blocked, active: st.active, activity };
  }

  /** Fade the character when the camera is squeezed right up against it. */
  fadeForCamera() {
    const p = this.avatar.position, c = this.camera.position;
    const d = Math.hypot(c.x - p.x, c.z - p.z);
    const o = Math.round(Math.max(0.3, Math.min(1, (d - 0.3) / 0.45)) * 20) / 20;
    if (o === this.bodyOpacity) return;
    this.bodyOpacity = o;
    for (const m of this.bodyMats) {
      m.transparent = o < 1 || m.userData.baseOpacity < 1;
      m.opacity = m.userData.baseOpacity * o;
      m.depthWrite = o >= 1;
      m.needsUpdate = true;
    }
  }

  render(scene) {
    if (this.stereo === 'anaglyph' && this.anaglyph) this.anaglyph.render(scene, this.camera);
    else this.renderer.render(scene, this.camera);
  }
}
