import test from 'node:test';
import assert from 'node:assert/strict';
import { tsImport } from 'tsx/esm/api';

test('WKWebView keeps the optical command in its owning main frame', async t => {
  const {hasOpticalHost,invokeOptics} = await tsImport('../../src/desktop/ipc/optical-invoke.ts', import.meta.url);
  assert.equal(hasOpticalHost(), false);
  const calls=[];
  const main = {location:new URL('tauri://localhost/'),
    __TAURI_INTERNALS__: {async invoke(command,args){calls.push([command,args]);return 42;}}};
  const frame = {
    top:main,parent:main,frameElement: {hasAttribute:k=>k==='data-coopt-window'},
  };
  globalThis.location = new URL('tauri://localhost/?coopt_analysis=optimize');
  globalThis.window = frame;
  t.after(() => {delete globalThis.location;delete globalThis.window;});
  assert.ok(hasOpticalHost());
  assert.equal(await invokeOptics('run_optimizer_spot_kernel',{request:{count:8}}),42);
  assert.deepEqual(calls,[['run_optimizer_spot_kernel',{request:{count:8}}]]);
  await assert.rejects(async()=>invokeOptics('read_text_file',{req:{}}));
  assert.equal(calls.length,1);
  globalThis.location = new URL('tauri://localhost/?coopt_analysis_window=1&coopt_analysis=mtf');
  assert.equal(await invokeOptics('run_physical_mtf',{fields:[1,2]}),42);
  assert.deepEqual(calls.pop(),['run_physical_mtf',{fields:[1,2]}]);
  frame.frameElement={hasAttribute:()=>false};
  assert.equal(hasOpticalHost(),false);
  frame.frameElement={hasAttribute:k=>k==='data-coopt-window'};
  globalThis.location = new URL('https://example.org/');
  assert.equal(hasOpticalHost(),false);
  globalThis.location = main.location;
  frame.frameElement=null;
  assert.equal(hasOpticalHost(),false);
  frame.__TAURI_INTERNALS__={async invoke(){return 17;}};
  assert.equal(await invokeOptics('run_optimizer_spot_kernel'),17);
  assert.equal(calls.length,1);
});
