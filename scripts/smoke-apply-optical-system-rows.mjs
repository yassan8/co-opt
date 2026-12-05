// Smoke test for apply_optical_system_rows
// Runs in Node without external dependencies by stubbing minimal browser globals.

class MemoryLocalStorage {
  constructor() { this._m = new Map(); }
  getItem(k) { return this._m.has(String(k)) ? this._m.get(String(k)) : null; }
  setItem(k, v) { this._m.set(String(k), String(v)); }
  removeItem(k) { this._m.delete(String(k)); }
  clear() { this._m.clear(); }
}

function storageGetItem(key) {
  try { return globalThis.localStorage?.getItem(String(key)) ?? null; } catch (_) { return null; }
}

function storageSetItem(key, value) {
  try { globalThis.localStorage?.setItem(String(key), String(value)); } catch (_) {}
}

function storageClear() {
  try { globalThis.localStorage?.clear(); } catch (_) {}
}

function installBrowserStubs() {
  globalThis.window = globalThis;
  globalThis.localStorage = new MemoryLocalStorage();

  // Minimal document stub (most code paths won’t touch this in the smoke test).
  globalThis.document = {
    addEventListener() {},
    removeEventListener() {},
    getElementById() { return null; },
    querySelector() { return null; },
    createElement() {
      return {
        style: {},
        setAttribute() {},
        appendChild() {},
        addEventListener() {},
        removeEventListener() {},
      };
    },
    body: {
      insertAdjacentHTML() {},
      appendChild() {},
    }
  };

  globalThis.addEventListener = () => {};

}

installBrowserStubs();
const events = new EventTarget();
globalThis.addEventListener = events.addEventListener.bind(events);
globalThis.dispatchEvent = events.dispatchEvent.bind(events);
const config = {id:'cfg_smoke', name:'Smoke', opticalSubsystems:[], metadata:{}};
storageSetItem('systemConfigurations', JSON.stringify({activeConfigId:config.id, configurations:[config], systemRequirements:[]}));
const { __debug_apply_optical_system_rows } = await import('../ai/ai-assistant.ts');
const { strict: assert } = await import('node:assert');
const surfaces = [
  {id:0, 'object type':'Object', radius:'INF', thickness:100, material:'AIR'},
  {id:1, surfType:'Spherical', radius:50, thickness:5, semidia:10, material:'N-BK7'},
  {id:2, surfType:'Spherical', radius:-50, thickness:30, semidia:10, material:'AIR'},
  {id:3, 'object type':'Image', radius:'INF', thickness:0, material:'AIR'},
];
const result = await __debug_apply_optical_system_rows({rows:surfaces});
const saved = JSON.parse(storageGetItem('systemConfigurations')).configurations[0];
assert.ok(result.ok);
assert.deepEqual(saved.opticalSubsystems[0].rows.map(r=>String(r.radius)), ['INF','50','-50','INF']);
assert.equal(saved.opticalSubsystems[0].id, 'sequential');
