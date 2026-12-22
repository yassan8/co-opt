import { existsSync, realpathSync } from 'node:fs';
import { resolve, relative, isAbsolute, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { workspaceJob } from './operations.mjs';

// The headless session receives model data, never a path or a URL. No loopback
// listener, user profile, Tauri filesystem bridge or persistent browser state.
const site = 'https://co-opt.invalid';
const packaged = typeof __COOPT_PACKAGED__ !== 'undefined' && __COOPT_PACKAGED__;
const root = fileURLToPath(new URL(packaged ? '../../workspace/' : '../../dist-desktop/',import.meta.url));
const wasm = fileURLToPath(new URL(packaged ? '../../pkg/' : '../../rust-wasm/pkg/',import.meta.url));

function asset(url) {
  const { origin,pathname } = new URL(url);
  if (origin !== site) return;
  const module = /^\/rust-wasm\/pkg\/surface_origins(?:\.js|_bg\.wasm)$/.test(pathname);
  if (!module && !/^\/(?:assets\/[a-zA-Z0-9_.-]+|vendor\/(?:tabulator\.min\.(?:css|js)|lz-string\.min\.js)|themes\/dark\.css|index\.html|manual\/co-opt-logo\.svg)$/.test(pathname)) return;
  const folder = module ? wasm : root;
  const path = resolve(folder, module ? pathname.split('/').at(-1) : pathname.slice(1));
  if (!existsSync(path)) return;
  const file = realpathSync(path);
  const child = relative(realpathSync(folder),file);
  if (child && !isAbsolute(child) && child !== '..' && !child.startsWith('..' + sep)) return file;
}

async function launch(signal) {
  const { chromium } = await import('playwright-core');
  const channels = process.platform === 'win32' ? ['msedge','chrome',undefined] :
    process.platform === 'darwin' ? ['chrome','msedge',undefined] : [undefined,'chrome','msedge'];
  const errors = [];
  for (const channel of channels) {
    signal.throwIfAborted();
    try {
      return await chromium.launch({ channel, headless:true, chromiumSandbox:true,timeout:15000 });
    } catch (error) {
      errors.push((channel ?? 'Chromium') + ' ' + error.message.split('\n')[0].slice(0,160));
    }
  }
  throw new Error('Workspace needs a local sandboxed Edge, Chrome or Playwright Chromium. ' + errors.join(' / '));
}

// This function is sent as fixed code. The model and the steps are structured data.
// Compact before crossing the browser pipe, especially for multi-field PSFs.
async function execute({ job, detail, includeModel }) {
  const reply = await window.coopt.run(job);
  if (!reply.ok) throw new Error(reply.error || 'Workspace operation failed.');
  if (detail === 'full') return reply;
  function summary(value,depth = 0) {
    if (typeof value === 'string' && value.length > 2048) return { characters:value.length, preview:value.slice(0,256) };
    if (!value || typeof value !== 'object') return value;
    if (value.__cooptBinary === 1) return { dtype:value.dtype,shape:value.shape,omitted:true };
    if (depth > 12) return { omitted:true };
    if (Array.isArray(value)) {
      if (value.length > 32 || (value.length > 8 && Array.isArray(value[0]) && value[0].length > 8)) {
        if (value.every(x => typeof x === 'number' || x == null)) {
          let min=Infinity,max=-Infinity,count=0;
          for (const x of value) if (Number.isFinite(x)) { min=Math.min(x,min); max=Math.max(x,max); count++; }
          return { length:value.length,finite:count,min:count ? min : null,max:count ? max : null,omitted:true };
        }
        return { length:value.length,first:summary(value[0],depth+1),omitted:true };
      }
      return value.map(v=>summary(v,depth+1));
    }
    return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,summary(v,depth+1)]));
  }
  for (const row of reply.results) {
    const step = job.steps[row.index];
    if (step.pick || (includeModel && step.op === 'save')) continue;
    if (step.output) reply.files[step.output]=summary(reply.files[step.output]);
    else row.data=summary(row.data);
  }
  return reply;
}

export async function runWorkspace(op,model,identity,conditions,external,nativeCall) {
  const steps = workspaceJob(op,conditions);
  const timeoutMs = conditions.timeoutMs ?? 180000;
  return withOfflinePage(async (page,browser)=>{
    if (nativeCall) await page.exposeBinding('__cooptNumerics',({frame},packet)=>{
      const main = page.mainFrame();
      const allowed = main.url()===site+'/index.html' && (frame===main ||
        (frame.parentFrame()===main && frame.url()===site+'/index.html?coopt_optimize_window=1&coopt_command_view=1'));
      if (!allowed) throw Error('Unexpected CLI workspace origin.');
      return nativeCall(packet);
    });
    const job = { ...steps,model,timeoutMs };
    const response = await page.evaluate(execute,{ job,detail:conditions.detail,includeModel:conditions.includeModel });
    const session = { runtime:'offline-web',browser:browser.version() };
    const output = { apiVersion:'1',model:identity,conditions,session };
    if (op === 'workflow') return { ...output,results:response.results,files:response.files };
    const result = response.results.find(row=>row.op===op).data;
    if (op === 'optimize' && conditions.includeModel) output.optimizedModel=response.results.at(-1).data;
    return { ...output,result };
  },timeoutMs,external);
}

// Internal test entry point. Jobs and models cannot supply executable code.
export async function withOfflinePage(run,timeoutMs=180000,external) {
  if (!asset(site + '/index.html')) throw new Error('Offline workspace missing. Build with npm run build:desktop-ui or use the complete kit.');
  const deadline = AbortSignal.timeout(timeoutMs);
  const signal = external ? AbortSignal.any([deadline,external]) : deadline;
  const browser = await launch(signal);
  const stop = () => { void browser.close().catch(()=>{}); };
  try {
    signal.throwIfAborted();
    signal.addEventListener('abort',stop,{ once:true });
    const context = await browser.newContext({ locale:'en-US',viewport:{ width:1440,height:1024 },
      offline:true, serviceWorkers:'block', acceptDownloads:false, permissions:[] });
    await context.route('**/*',async route => {
      const request = route.request();
      const path = request.method() === 'GET' && asset(request.url());
      if (!path) return route.abort();
      return route.fulfill({ path });
    });
    await context.routeWebSocket('**/*',socket => socket.close());
    const page = await context.newPage();
    page.on('dialog',dialog => { void dialog.dismiss().catch(()=>{}); });
    context.on('page',popup => { void popup.close().catch(()=>{}); });
    await page.goto(site + '/index.html',{ waitUntil:'domcontentloaded' });
    await page.waitForFunction(()=>window.coopt?.version===1 && window.getWASMSystem?.()?.isWASMReady);
    return await run(page,browser);
  } catch (error) {
    signal.throwIfAborted();
    throw error;
  } finally {
    signal.removeEventListener('abort',stop);
    await browser.close();
  }
}
