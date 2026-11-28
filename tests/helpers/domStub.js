// Minimal DOM / canvas stand-ins so scene builders (canvas textures) run under Node.
const ctx = new Proxy({}, {
  get: (_, k) => (k === 'createLinearGradient' || k === 'createRadialGradient' ? () => ({ addColorStop() {} }) : () => {}),
  set: () => true,
});
const canvas = () => ({ width: 0, height: 0, style: {}, getContext: () => ctx, addEventListener() {} });
globalThis.document ??= { createElement: canvas, createElementNS: canvas, addEventListener() {}, removeEventListener() {}, hidden: false };
globalThis.addEventListener ??= () => {};
globalThis.removeEventListener ??= () => {};
