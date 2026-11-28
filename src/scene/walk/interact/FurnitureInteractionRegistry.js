// Furniture interaction metadata — one entry per catalogue type (core/catalog.js)
// plus room fixtures. Pure data + small geometry helpers; no scene access.
//
// Action fields
//   id        unique per type
//   key       'F' primary / 'E' secondary (G always gets up / stops)
//   label     (state, ctx) => prompt text (state = channel values of THIS instance)
//   kind      'toggle'  — walk up, gesture, flip a channel (reversible by pressing again)
//             'sit'     — sit on a seat anchor; locked until G
//             'lie'     — lie on the bed; locked until G
//             'floor'   — sit on the floor where you stand; locked until G
//             'stand'   — stand at the object performing a looping pose; locked until G
//             'timed'   — stand performing a pose for `duration` s, then finish by itself
//   channel   furniture state channel toggled ('toggle') or held on while active
//   persist   channel stays set after the action ends (e.g. a watered plant)
//   gesture   pose used for the toggle reach ('reach' | 'reachLow')
//   pose      looping pose while active (see CharacterPoses)
//   approach  { sides: ['front'|'back'|'left'|'right'], gap, spread } — where to stand
//   seat      (item) => [{ x, z, y }] seat anchors in item-local coords (y = seat height)
//   available (ctx) => boolean — action only offered when its preconditions hold
//   occupies  marks the instance as occupied while active
//   squeeze   body radius allowed for the last step of a seat approach (people turn
//             sideways to step between a sofa and its coffee table)
// Type fields
//   range     max distance (m) from the character to the object to show a prompt
import { CATALOG } from '../../../core/catalog.js';

const on = (st, ch) => (st[ch] || 0) > 0.5;
const toggle = (channel, [offLabel, onLabel], extra = {}) => ({
  kind: 'toggle', channel, label: (st) => (on(st, channel) ? onLabel : offLabel), gesture: 'reach', ...extra,
});
const FRONT = { sides: ['front'], gap: 0.12, spread: true };
const FRONT_SIDES = { sides: ['front', 'left', 'right'], gap: 0.1 };
const AROUND = { sides: ['front', 'back', 'left', 'right'], gap: 0.12 };

/** Seat anchors (item-local) — mirror the geometry in scene/furniture.js. */
const SEATS = {
  sofa: (it) => {
    const arm = 0.16, n = it.w > 1.8 ? 3 : 2, cw = (it.w - 2 * arm) / n;
    return Array.from({ length: n }, (_, i) => ({ x: -it.w / 2 + arm + cw * (i + 0.5), z: 0.06, y: 0.45 }));
  },
  armchair: () => [{ x: 0, z: 0.05, y: 0.52 }],
  dining_chair: (it) => [{ x: 0, z: 0.0, y: 0.48 }],
  office_chair: () => [{ x: 0, z: 0.0, y: 0.54 }],
  toilet: (it) => [{ x: 0, z: it.d * 0.1, y: 0.43 }],
};

export const REGISTRY = {
  bed: { range: 1.4, actions: [
    { id: 'sleep', key: 'F', kind: 'lie', label: () => 'Sleep', exitLabel: 'Get up', channel: 'covers', occupies: true,
      approach: { sides: ['left', 'right', 'front'], gap: 0.1 } },
  ] },
  nightstand: { range: 1.2, actions: [
    toggle('drawer', ['Open drawer', 'Close drawer'], { id: 'drawer', key: 'F', gesture: 'reachLow', approach: FRONT_SIDES }),
    toggle('lamp', ['Turn lamp on', 'Turn lamp off'], { id: 'lamp', key: 'E', approach: FRONT_SIDES }),
  ] },
  wardrobe: { range: 1.3, actions: [
    toggle('doors', ['Open wardrobe', 'Close wardrobe'], { id: 'doors', key: 'F', approach: FRONT }),
  ] },
  dresser: { range: 1.3, actions: [
    toggle('drawers', ['Open drawers', 'Close drawers'], { id: 'drawers', key: 'F', gesture: 'reachLow', approach: FRONT }),
  ] },
  desk: { range: 1.4, actions: [
    { id: 'work', key: 'F', kind: 'sit', label: () => 'Sit and work', exitLabel: 'Get up', pose: 'type', channel: 'screen',
      pairedChair: true, available: (c) => !!c.pairedChair, occupies: true },
    { id: 'check', key: 'F', kind: 'stand', label: () => 'Use computer', exitLabel: 'Stop', pose: 'inspect', channel: 'screen',
      available: (c) => !c.pairedChair, approach: { sides: ['front'], gap: 0.1 } },
  ] },
  office_chair: { range: 1.2, actions: [
    { id: 'sit', key: 'F', kind: 'sit', label: () => 'Sit', exitLabel: 'Get up', pose: 'sit', swivel: true, occupies: true, approach: FRONT_SIDES },
  ] },
  bookshelf: { range: 1.3, actions: [
    { id: 'browse', key: 'F', kind: 'stand', label: () => 'Browse books', exitLabel: 'Stop browsing', pose: 'browse', channel: 'book', approach: FRONT },
  ] },
  sofa: { range: 1.5, actions: [
    { id: 'sit', key: 'F', kind: 'sit', label: () => 'Sit', exitLabel: 'Stand up', pose: 'sit', watchTv: true, occupies: true, squeeze: 0.13,
      approach: { sides: ['front'], gap: 0.04 } },
  ] },
  armchair: { range: 1.3, actions: [
    { id: 'sit', key: 'F', kind: 'sit', label: () => 'Sit', exitLabel: 'Stand up', pose: 'sit', watchTv: true, occupies: true, squeeze: 0.13, approach: FRONT_SIDES },
  ] },
  coffee_table: { range: 1.3, actions: [
    { id: 'drink', key: 'F', kind: 'stand', label: () => 'Have a drink', exitLabel: 'Put the mug down', pose: 'drink',
      holds: 'mug', enterPose: 'reachLow', approach: AROUND },
  ] },
  tv_stand: { range: 1.6, actions: [
    toggle('screen', ['Turn TV on', 'Turn TV off'], { id: 'tv', key: 'F', approach: { sides: ['front'], gap: 0.35 } }),
  ] },
  rug: { range: 0, actions: [
    { id: 'floor', key: 'F', kind: 'floor', label: () => 'Sit on the rug', exitLabel: 'Stand up', pose: 'floorSit', onTop: true },
  ] },
  plant: { range: 1.1, actions: [
    { id: 'water', key: 'F', kind: 'timed', duration: 3.2, label: (st) => (on(st, 'watered') ? 'Water again' : 'Water plant'),
      pose: 'water', channel: 'watered', persist: true, props: 'wateringCan', approach: AROUND },
  ] },
  dining_table: { range: 1.4, actions: [
    { id: 'sitAt', key: 'F', kind: 'sit', label: () => 'Sit at the table', exitLabel: 'Get up', pose: 'sit', viaChair: true,
      available: (c) => !!c.tableChair, occupies: true },
    { id: 'wipe', key: 'E', kind: 'stand', label: () => 'Wipe the table', exitLabel: 'Stop', pose: 'wipe', approach: AROUND },
  ] },
  dining_chair: { range: 1.2, actions: [
    { id: 'sit', key: 'F', kind: 'sit', label: () => 'Sit', exitLabel: 'Get up', pose: 'sit', pullOut: true, watchTv: true, occupies: true,
      approach: { sides: ['front', 'left', 'right', 'back'], gap: 0.08 } },
  ] },
  kitchen_counter: { range: 1.3, actions: [
    { id: 'wash', key: 'F', kind: 'stand', label: () => 'Wash hands', exitLabel: 'Turn the tap off', pose: 'wash', channel: 'water',
      at: (it) => ({ x: it.w * 0.2 }), approach: { sides: ['front'], gap: 0.08 } },
    toggle('cabinets', ['Open cupboards', 'Close cupboards'], { id: 'cabinets', key: 'E', gesture: 'reachLow', approach: FRONT }),
  ] },
  fridge: { range: 1.3, actions: [
    toggle('door', ['Open fridge', 'Close fridge'], { id: 'door', key: 'F', approach: { sides: ['front'], gap: 0.2 } }),
  ] },
  stove: { range: 1.3, actions: [
    { id: 'cook', key: 'F', kind: 'stand', label: () => 'Cook', exitLabel: 'Stop cooking', pose: 'cook', channel: 'burners', approach: { sides: ['front'], gap: 0.08 } },
    toggle('oven', ['Open oven', 'Close oven'], { id: 'oven', key: 'E', gesture: 'reachLow', approach: { sides: ['front'], gap: 0.3 } }),
  ] },
  toilet: { range: 1.1, actions: [
    { id: 'sit', key: 'F', kind: 'sit', label: () => 'Sit', exitLabel: 'Stand up', pose: 'sit', occupies: true, approach: { sides: ['front'], gap: 0.08 } },
  ] },
};

/** Room fixtures (doors / windows / light switch) — approached from inside the room. */
export const FIXTURE_REGISTRY = {
  door: { range: 1.3, actions: [
    toggle('door', ['Close door', 'Open door'], { id: 'door', key: 'F', depth: 0.5, along: (f) => f.u1 - 0.15 }),
    // the wall switch beside the door (ceiling lamp)
    toggle('light', ['Turn lights off', 'Turn lights on'], { id: 'light', key: 'E', depth: 0.3, along: (f) => f.switchU, available: (c) => c.fixture?.switchU != null }),
  ] },
  window: { range: 1.3, actions: [toggle('window', ['Open window', 'Close window'], { id: 'window', key: 'F', depth: 0.38 })] },
};

export function seatsOf(item) { return (SEATS[item.type] || (() => []))(item); }
export function interactionsFor(type) { return REGISTRY[type] || null; }

/** Every catalogue type must have an entry — checked by the tests. */
export function missingTypes() { return Object.keys(CATALOG).filter((t) => !REGISTRY[t]); }
