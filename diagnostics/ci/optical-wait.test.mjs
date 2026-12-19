import test from 'node:test';
import assert from 'node:assert/strict';
import { tsImport } from 'tsx/esm/api';

const wait = await tsImport('../../src/desktop/ipc/optical-wait.ts', import.meta.url);

function owner() {
  const timers = new Map();
  let id = 0;
  return Object.assign(new EventTarget(), {
    setInterval(callback) { timers.set(++id,callback); return id; },
    clearInterval(token) { timers.delete(token); },
    tick() { for (const callback of timers.values()) callback(); },
    pending: () => timers.size,
  });
}

function setup(t) {
  const host = Object.assign(owner(), {document:{}});
  const values = new Map();
  host.localStorage = {
    getItem: k => values.get(k) ?? null,
    setItem: (k,v) => values.set(k,v),
  };
  globalThis.window = Object.assign(owner(), { top:host });
  t.after(()=>{delete globalThis.window;});
  const header = new Uint32Array(8);
  const wakes = [];
  const install = () => wait.installNativeWait(host,header,()=>wakes.push(header[3]));
  return {host,header,install,wakes};
}

test('available only with the host, default off and sampled once per run', t=>{
  const {header,install,wakes}=setup(t);
  assert.equal(wait.readNativeWait(),undefined);
  assert.equal(wait.startNativeWait(),undefined);
  let changes=0;
  const unsubscribe=wait.subscribeNativeWait(()=>changes++);
  const close=install();
  assert.equal(wait.readNativeWait(),false);
  const end=wait.startNativeWait();
  wait.setNativeWait(true);
  window.tick();
  assert.equal(header[3],0);
  assert.equal(window.pending(),0);
  assert.deepEqual(wakes,[]);
  header[4]=5; header[6]=16;
  assert.deepEqual(end(),{active:false,packets:5,activePackets:0,parks:16,expirations:0});
  assert.equal(end(),undefined);
  close();
  assert.equal(changes,3);
  unsubscribe();
  const closeNext=install();
  assert.equal(wait.readNativeWait(),true);
  assert.equal(changes,3);
  closeNext();
});

test('overlapping owners, recycled packet counters and disappearing pages', t=>{
  const {host,header,install,wakes}=setup(t);
  const close=install();
  wait.setNativeWait(true);
  header[4]=0xffff_ffff;
  const end=wait.startNativeWait();
  const signal=header[3];
  assert.ok(signal);
  window.tick();
  assert.notEqual(header[3],signal);
  const child=owner();
  const finish=host.__cooptOpticalWait.start(child);
  assert.equal(wakes.length,2);
  wait.setNativeWait(false);
  header[4]=3; header[5]=4; header[7]=1;
  window.dispatchEvent(new Event('pagehide'));
  assert.equal(window.pending(),0);
  assert.equal(end(),undefined);
  assert.ok(header[3]);
  assert.deepEqual(finish(),{active:true,packets:4,activePackets:4,parks:0,expirations:1});
  assert.equal(header[3],0);
  assert.equal(child.pending(),0);
  wait.setNativeWait(true);
  const stopped=wait.startNativeWait();
  close();
  assert.equal(stopped(),undefined);
  assert.equal(header[3],0);
  assert.equal(window.pending(),0);
  assert.equal(wait.readNativeWait(),undefined);
});

test('with storage disabled, a session preference still ends on error',async t=>{
  const {header,host,install}=setup(t);
  Object.defineProperty(host,'localStorage',{get(){throw new Error('storage disabled');}});
  const close=install();
  assert.equal(wait.readNativeWait(),false);
  wait.setNativeWait(true);
  assert.equal(wait.readNativeWait(),true);
  await assert.rejects(async()=>{
    const end=wait.startNativeWait();
    try { throw Error('test failure'); } finally { end(); }
  },/test failure/);
  assert.equal(header[3],0);
  assert.equal(window.pending(),0);
  close();
});

test('a cross-origin web embed does not need access to its host', t=>{
  const top = new Proxy({}, {get(){throw new Error('cross-origin');}});
  globalThis.window={top};
  t.after(()=>{delete globalThis.window;});
  assert.equal(wait.readNativeWait(),undefined);
  assert.equal(wait.startNativeWait(),undefined);
  const close=wait.subscribeNativeWait(()=>assert.fail('Unexpected notification'));
  close();
});
