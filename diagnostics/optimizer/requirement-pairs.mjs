// Offline stress test of the production Web bundle. The default test
// suite covers all 86 scalar scores and one mixed sequential prescription.
import {createHash} from 'node:crypto';
import {appendFileSync,mkdirSync,mkdtempSync,readFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {chromium} from '@playwright/test';
import {preview} from 'vite';
import {measureRequirements,compareRequirements,measureMixedRequirements} from '../ci/requirement-cases.mjs';

const {values:args}=parseArgs({options:{
  method:{type:'string',default:'both'},first:{type:'string',default:'1'},
  count:{type:'string'},dist:{type:'string',default:'dist'},
}});
const methods=args.method==='both'?['kkt-sqp','al-gn']:[args.method];
if (methods.some(m=>!['kkt-sqp','al-gn'].includes(m))) throw Error('Use kkt-sqp, al-gn or both');
const root=resolve(args.dist);
const sha=file=>createHash('sha256').update(readFileSync(file)).digest('hex');
const input='Examples/Double Gauss F2 Reference Start.json';
const model=JSON.parse(readFileSync(input,'utf8'));
const michelson=JSON.parse(readFileSync('Examples/Michelson_Interferometer.json','utf8'));
const sequentialCount=70;
const pairCount=sequentialCount*(sequentialCount-1)/2;
const first=Number(args.first);
const count=args.count===undefined?pairCount+1-first:Number(args.count);
if (!Number.isInteger(first)||first<1||!Number.isInteger(count)||count<1||first+count>pairCount+1) {
  throw Error('Choose a 1-based range within 1..'+pairCount);
}
const hashes={model:sha(input),index:sha(join(root,'index.html')),wasm:sha(join(root,'rust-wasm/pkg/surface_origins_bg.wasm'))};
mkdirSync('.tmp',{recursive:true});
const dir=mkdtempSync(resolve('.tmp/requirement-pairs-'));
const file=join(dir,'evaluations.jsonl');
const log=(event,data)=>appendFileSync(file,JSON.stringify({event,...data})+'\n');
console.log(file);
log('settings',{first,count,methods,hashes,grid:16,radii:[1,3,7,10],maxIterations:1,deadlineMs:299500});
const server=await preview({configFile:false,root,base:'/co-opt/',build:{outDir:root},
  preview:{host:'127.0.0.1',port:0},logLevel:'error'});
const url='http://127.0.0.1:'+server.httpServer.address().port+'/co-opt/?coopt_analytics=off';
const channel=process.platform==='win32' && process.env.COOPT_CHROMIUM!=='1'?'msedge':undefined;
let cases,pairs,active;
let completed=0,failed=0;
async function runGroup(method,offset,size) {
  const browser=await chromium.launch({channel,headless:true});
  try {
    const page=await browser.newPage({serviceWorkers:'block',locale:'ja-JP'});
    page.on('dialog',d=>d.accept());
    await page.exposeFunction('__cooptPairProgress',data=>log('progress',{...active,...data}));
    await page.goto(url,{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>window.getWASMSystem?.()?.isWASMReady && window.OptimizationMVP?.run
      && window.meritFunctionEditor && window.__loadAllDataObjectIntoApp && window.__cooptEvaluateCommittedRequirements);
    if (!cases) {
      const reference=await page.evaluate(measureRequirements,michelson);
      log('anchors',compareRequirements(reference,false));
      cases=reference.cases;
      const names=Object.keys(cases);
      pairs=names.flatMap((a,i)=>names.slice(i+1).map((b,j)=>({names:[a,b],serial:i*names.length+i+1+j})));
      if (pairs.length!==pairCount) throw Error('Review the sequential operand list');
    }
    for (let i=offset;i<offset+size;i++) {
      const {names,serial}=pairs[i];
      // Both directions of every pair, spread across the two solvers.
      const k=serial+Number(method==='al-gn');
      const pair={names,hard:names[k%2],op:['<=','>=','='][k%3]};
      active={id:i+1,method,...pair};
      log('start',active);
      let expired=false;
      const timeout=setTimeout(()=>{
        expired=true;
        log('timeout',active);
        void browser.close().catch(()=>{});
      },299500);
      try {
        const result=await page.evaluate(measureMixedRequirements,{model,cases,method,pair});
        log('result',{...active,...result});
        completed++;
      } catch (error) {
        failed++;
        log('error',{...active,message:String(error)});
        if (expired || !browser.isConnected()) throw error;
      } finally {
        clearTimeout(timeout);
      }
    }
  } finally {
    await browser.close();
  }
}
try {
  for (const method of methods) {
    for (let at=first-1;at<first-1+count;at+=120) {
      await runGroup(method,at,Math.min(120,first-1+count-at));
      console.log(method,{completed,failed});
    }
  }
  log('summary',{completed,failed});
  if (failed || completed!==count*methods.length) process.exitCode=1;
} finally {
  await server.close();
}
