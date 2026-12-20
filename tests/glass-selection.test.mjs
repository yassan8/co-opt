import test from 'node:test';
import assert from 'node:assert/strict';
import { parseOptimization } from '../src/commands/optimization-command.ts';
import { readFileSync } from 'node:fs';
import { guardGlassShortlist, matchedInterfaces, recheckGlass, shortlistGlass } from '../optimization/glass-selection.ts';
import { initSync, OptimizerLoop, run_native_distortion_wasm_json } from '../rust-wasm/pkg/surface_origins.js';
import { workspaceJob, localOperations, toolConditions } from '../tools/local/operations.mjs';

const model=()=>[
  { material:'AIR', 'object type':'Object', radius:'INF', thickness:'INF' },
  { material:'AIR', 'object type':'Stop', radius:'INF', thickness:2, semidia:10 },
  { material:'N-BK7', radius:60, thickness:6, semidia:11, lensCellControls:{radius:{mode:'V'}} },
  { material:'N-F2', radius:-40, thickness:3, semidia:12 },
  { material:'AIR', radius:-130, thickness:94, semidia:13 },
  { material:'AIR', 'object type':'Image', radius:'INF', thickness:0 },
];
const names=['N-LAK10','N-BAK4','N-SK16','N-F2','N-SF11','N-SF6','S-FPL53'];

test('top five are selected by descending scores, preserving the original order and ties',()=>{
  const rows=model();
  const core={glass_scores:(r,c,i,s)=>{
    assert.equal(r.length,rows.length*7);
    assert.equal(r[7*i+3],1/60); assert.equal(r[7*i+6],1);
    assert.equal(i,2); assert.equal(s,1);
    assert.ok(c[0]>c[1] && c[1]>c[2]);
    assert.equal(c.length,names.length*3);
    return Float64Array.from([-2,0,0,3,2,1,0]);
  }};
  const before=structuredClone(rows);
  assert.deepEqual(shortlistGlass(core,rows,rows[2],'N-BK7',names),names.slice(1,6));
  assert.deepEqual(rows,before);
  assert.deepEqual(matchedInterfaces(rows,rows[2],names),['N-F2']);
});

test('automatic cemented surfaces cover the missing sign of the index step once',()=>{
  const rows=model(),front=rows[2],joint=rows[3];
  joint.lensCellControls={semidia:{mode:'A'}};
  const lower=['N-BAK4','N-BAK2','S-FPL53','N-K5','K-BK7'];
  const pool=[...lower,'N-F2','N-SF11','N-LAK10'];
  assert.deepEqual(guardGlassShortlist(rows,front,pool,lower),
    {selected:[...lower,'N-F2','N-LAK10'],matched:1,boundary:1});
  const covered=[...lower.slice(0,4),'N-SF11'];
  assert.deepEqual(guardGlassShortlist(rows,front,pool,covered),
    {selected:[...lower.slice(0,4),'N-F2','N-SF11'],matched:1,boundary:0});
  joint.lensCellControls={};
  assert.deepEqual(guardGlassShortlist(rows,front,pool,lower).selected,[...lower,'N-F2']);
});

test('steep automatic spherical caps include real power-preserving seeds in catalog order',()=>{
  const rows=model(),front=rows[2];
  rows[3].material='AIR';
  front.semidia=59; front.radius=-60;
  front.lensCellControls.semidia={mode:'A'};
  const pool=[...names,'S-FPL55'];
  const top=names.slice(0,5);
  assert.deepEqual(guardGlassShortlist(rows,front,pool,top),{selected:names.slice(0,6),matched:0,boundary:1});
  front.semidia=10;
  assert.deepEqual(guardGlassShortlist(rows,front,pool,top).selected,top);
  front.semidia=59;front.lensCellControls.radius.mode='F';
  assert.deepEqual(guardGlassShortlist(rows,front,pool,top).selected,top);
});

test('a tight F–C cluster gets at most one eligible alternative from the prescription',()=>{
  const rows=model(),front=rows[2];
  front.lensCellControls.semidia={mode:'A'};
  rows[3].material='AIR';
  rows.splice(4,0,{...rows[3],material:'N-F2'},{...rows[3],material:'N-BAK4'});
  const top=['J-BK7A','H-K9LA','H-K9L','BSC7','S-BSL7'];
  const check=pool=>guardGlassShortlist(rows,front,[...top,...pool],top);
  assert.deepEqual(check(['N-F2','N-BAK4','N-K5']),{selected:[...top,'N-BAK4'],matched:0,boundary:1});
  assert.deepEqual(check(['N-K5']).selected,top);
  assert.deepEqual(check(['N-F2','N-K5']).selected,[...top,'N-F2']);
  delete front.lensCellControls.semidia;
  assert.deepEqual(check(['N-F2']).selected,top);
});

test('incomplete rankings leave every filtered replacement eligible',()=>{
  const rows=model();
  const calc=(core,list=names)=>shortlistGlass(core,rows,rows[2],'N-BK7',list);
  const broken={glass_scores:()=>{throw Error('not a supported design')}};
  assert.equal(calc(null),null);
  assert.equal(calc(broken,names.slice(0,5)),null);
  assert.equal(calc(broken,[...names,'MISSING-GLASS']),null);
  assert.equal(calc({glass_scores:()=>Float64Array.of(0)}),null);
  assert.equal(calc({glass_scores:()=>new Float64Array(7).fill(NaN)}),null);
  rows[3].interaction='reflect';
  assert.equal(calc(broken),null);
});

const trials=[{name:'second',evaluation:2},{name:'first',evaluation:1},{name:'third',evaluation:3}];
function harness() {
  let glass='base',radius=4,retries=0;
  const seen=[];
  const checks={
    better:(a,b)=>a<b,stopped:()=>false,
    apply:trial=>{assert.equal(glass,'base');assert.equal(radius,4);glass=trial.name;seen.push(glass);},
    stage:()=>{radius=7;return {changed:true,rollback:()=>{radius=4}};},
    measure:async v=>v===1?10:v+0.1,
    acceptable:value=>value<4,
    restore:()=>{glass='base'},reject:()=>false,onRetry:()=>{retries++},
  };
  return {checks,seen,state:()=>[glass,radius,retries]};
}

test('aperture recheck rejects the preliminary winner and retains the next measured geometry',async()=>{
  const h=harness();
  assert.deepEqual(await recheckGlass(trials,h.checks),{name:'second',evaluation:2.1});
  assert.deepEqual(h.seen,['first','second']);
  assert.deepEqual(h.state(),['second',7,1]);
  assert.equal(trials[0].evaluation,2);
});

test('a failed aim and inadmissible edge can reach a later candidate, without publishing a rejection',async()=>{
  const h=harness();
  h.checks.measure=async v=>{if(v===1)throw Error('miss');return v===2?9:3};
  h.checks.reject=e=>e.message==='miss';
  assert.equal((await recheckGlass(trials,h.checks)).name,'third');
  assert.deepEqual(h.state(),['third',7,2]);
});

test('widen once only when all provisional improvements failed the aperture check',async()=>{
  const h=harness();
  let calls=0;
  h.checks.reserve=async()=>{calls++;assert.deepEqual(h.state(),['base',4,0]);return [trials[0]]};
  assert.equal(await recheckGlass([],h.checks),null);
  assert.equal(calls,0);
  assert.equal((await recheckGlass([trials[1]],h.checks)).name,'second');
  assert.equal(calls,1);
  const empty=harness();
  empty.checks.stage=()=>null;
  assert.equal(await recheckGlass(trials,empty.checks),null);
  assert.deepEqual(empty.state(),['base',4,2]);
});

test('cancellation and evaluation exceptions restore glass and aperture before leaving',async()=>{
  for (const kind of ['cancel','worker','no winner']) {
    const h=harness();
    let stop=false;
    h.checks.stopped=()=>stop;
    h.checks.measure=async()=>{if(kind==='worker')throw Error('worker');stop=kind==='cancel';return stop?0:9};
    if(kind==='worker')await assert.rejects(recheckGlass(trials,h.checks),/worker/);
    else assert.equal(await recheckGlass(trials,h.checks),null);
    assert.deepEqual(h.state(),['base',4,kind==='no winner'?2:0]);
  }
});

test('real Rust-WASM shortlist uses both interfaces of the cemented lens',()=>{
  initSync({module:readFileSync(new URL('../rust-wasm/pkg/surface_origins_bg.wasm',import.meta.url))});
  const rows=model();
  assert.deepEqual(shortlistGlass(OptimizerLoop,rows,rows[2],'N-BK7',names),
    ['N-LAK10','N-BAK4','N-SK16','N-F2','S-FPL53']);
});

test('a trial outside the aperture can converge to a transmitted chief ray',()=>{
  initSync({module:readFileSync(new URL('../rust-wasm/pkg/surface_origins_bg.wasm',import.meta.url))});
  // A positive meniscus, distances in mm. Image-height input for tan(w) = 0.5.
  const power=.6/35 - .6/50*(1-10/1.6*(.6/35));
  const field=.5/power;
  function run(semidia) {
    const opticalSystemRows=[
      {'object type':'Object',thickness:'INF',material:'AIR'},
      {radius:35,thickness:10,semidia,material:'1.6',__cooptResolvedRindex:1.6},
      {radius:50,thickness:25,semidia:20,material:'AIR'},
      {'object type':'Stop',radius:'INF',thickness:50,semidia:2,material:'AIR'},
      {'object type':'Image',radius:'INF',semidia:100,material:'AIR'},
    ].map(row=>({surfType:'Spherical',...row}));
    const response=run_native_distortion_wasm_json(JSON.stringify({
      opticalSystemRows,fieldSamples:[0,field/2,field],wavelength:.5875618,heightMode:true,
      objectRows:[{position:'ImageHeight',yHeightAngle:field}],distortionMetric:'chief-ray',
    }));
    return typeof response==='string'?JSON.parse(response):response;
  }
  // Direct sphere intersections and bisection at the stop give a height
  // of -19.990501204 at S1. The undamped trial would reach -20.03327.
  const close=run(20);
  assert.equal(close.meta.meridionalChiefCount,3);
  assert.equal(close.idealHeights.at(-1),field);
  assert.ok(Math.abs(close.realHeights.at(-1)-36.61966673023608)<1e-10);
  assert.ok(Math.abs(close.realHeights.at(-1)-run(25).realHeights.at(-1))<1e-10);
  assert.equal(run(16).realHeights.at(-1),null);
});

test('CLI and MCP use the same boolean control, including explicit off',()=>{
  for (const value of [true,false]) {
    const arg={method:'kkt-sqp',rankGlass:value};
    assert.equal(localOperations.optimize.conditions.parse(arg).rankGlass,value);
    assert.equal(toolConditions.optimize.parse(arg).rankGlass,value);
    assert.deepEqual(workspaceJob('optimize',arg).steps[0].options.at(-1),
      {target:'[data-coopt-optimize-rank-glass]',value});
  }
  assert.throws(()=>toolConditions.optimize.parse({rankGlass:'yes'}));
  assert.deepEqual(workspaceJob('optimize',{}).steps[0].options,[]);
  assert.throws(()=>workspaceJob('optimize',{method:'lm',rankGlass:true}));
});

test('console accepts explicit top five and all, leaving old requests unchanged',()=>{
  const parse=s=>parseOptimization(s.split(' '));
  assert.deepEqual(parse('SQP GLASS top5').options,{method:'kkt-sqp',rankGlass:true});
  assert.equal(parse('GLASS ALL AL').options.rankGlass,false);
  assert.deepEqual(parse('5 SQP').options,{method:'kkt-sqp',maxIterations:5});
  for (const bad of ['GLASS 5','GLASS','GLASS ALL GLASS TOP5','CD GLASS TOP5']) assert.throws(()=>parse(bad));
});
