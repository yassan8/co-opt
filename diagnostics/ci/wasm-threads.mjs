import {chromium} from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import ts from 'typescript';
import { buildThreadedPackage } from '../../scripts/wasm-threaded.mjs';

const dir = path.resolve('.tmp/wasm-rayon-test');
buildThreadedPackage(dir);
const base='http://127.0.0.1/check-rayon-test/';
const channel=process.platform==='win32' && process.env.COOPT_CHROMIUM!=='1'?'msedge':undefined;
const browser=await chromium.launch({channel, headless:true});
try{
 const ctx=await browser.newContext();
 const headers={'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp','Cross-Origin-Resource-Policy':'same-origin'};

 const assets=new Map(), modules=new Map();
 for (const name of ['execution','kernel-observation']) {
   const tsSource=fs.readFileSync('src/shared/'+name+'.ts','utf8');
   const code=ts.transpileModule(tsSource,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText;
   modules.set(base+name,code);
 }
 for(const k of ['standard','threaded']){
   const res=k==='threaded'?dir:path.resolve('rust-wasm/pkg');
   for(const f of fs.readdirSync(res,{recursive:true})){
     if(/\.(js|wasm)$/.test(f))assets.set(base+'check-rayon/'+k+'/'+f.replaceAll('\\','/'),path.join(res,f));
   }
 }
 await ctx.route('**/*',route=>{
   const u=route.request().url();
   if(u===base+'check-rayon/')return route.fulfill({headers,body:'<!DOCTYPE html><title>MTF</title>',contentType:'text/html'});
   if(modules.has(u))return route.fulfill({body:modules.get(u),headers,contentType:'text/javascript'});
   const file=assets.get(u);
   return file?route.fulfill({path:file,headers,contentType:file.endsWith('.js')?'text/javascript':'application/wasm'}):route.abort();
 });
 const page=await ctx.newPage(); page.on('pageerror',e=>console.log('page',String(e).slice(0,150)));page.on('console',m=>{if(m.type()==='error')console.log(m.text().slice(0,200))});
 await page.goto(base+'check-rayon/');
 const data=await Promise.race([page.evaluate(async base=>{
   if(!crossOriginIsolated)throw Error('not isolated');
   const {observeWasmApi}=await import(base+'kernel-observation');
   const {beginExecution,executionSnapshot}=await import(base+'execution');
   const req={displayOpdGrid:Array.from({length:65},(_,i)=>Array.from({length:65},(_,j)=>{const x=(i-32)/32,y=(j-32)/32;return x*x+y*y>1?null:0.08*x*x+0.03*x*y})),
     wavelengthUm:.55,fNumber:4,pupilRange:1,maxFrequencyLpmm:120,points:241,
     tangentialDir:{x:.8,y:.6},sagittalDir:{x:-.6,y:.8},malacaraCorrelationMode:'direct'};
   const out={};let prior=null;
   for(const name of ['standard','threaded']){
     const mod=await import('./'+name+'/surface_origins.js');await mod.default();
     const run=beginExecution('mtf');
     if (name==='standard') {
       if (typeof mod.initThreadPool==='function') throw Error('Rebuild the normal WASM package first');
     } else await mod.initThreadPool(3);
     if(executionSnapshot().steps.length)throw Error('pool init counted');
     const api=observeWasmApi({run_native_mtf_malacara_from_opd_wasm_json:mod.run_native_mtf_malacara_from_opd_wasm_json});
     const result=api.run_native_mtf_malacara_from_opd_wasm_json(JSON.stringify(req));
     run.finish();out[name]=executionSnapshot();
     const vector=result.mtfTangential.concat(result.mtfSagittal);
     if(!vector.every(Number.isFinite))throw Error('MTF invalid');
     if(prior){out.maxAbsDiff=Math.max(...vector.map((x,i)=>Math.abs(x-prior[i])));out.samples=vector.length;}
     prior=vector;
   }
   return out;
 },base),new Promise((_,reject)=>setTimeout(()=>reject(Error('timeout')),40000).unref())]);
 for(const report of [data.standard,data.threaded]) {
   assert.equal(report.rustWasm,true);
   assert.equal(report.nativeRust,false);
   assert.equal(report.cubecl,false);
   assert.equal(report.cuda,false);
   assert.equal(report.webWorkersObserved,0);
 }
 assert.equal(data.standard.rayon,false);
 assert.equal(data.threaded.rayon,true);
 assert.ok(data.threaded.rayonWorkersObserved>=1 && data.threaded.rayonWorkersObserved<=3);
 assert.ok(data.maxAbsDiff<=1e-12);
 assert.equal(data.samples,482);
 const hash = pkg => createHash('sha256').update(fs.readFileSync(path.join(pkg,'surface_origins_bg.wasm'))).digest('hex');
 const result = {browser: browser.version(), hashes:{standard:hash('rust-wasm/pkg'),threaded:hash(dir)}, ...data};
 fs.writeFileSync(path.join(dir,'comparison.json'), JSON.stringify(result,null,2)+'\n');
 console.log(JSON.stringify(result));
} finally { await browser.close(); }
