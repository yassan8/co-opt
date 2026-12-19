// Run with node --experimental-strip-types diagnostics/optimizer-loop-smoke.mjs
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {boundedAlStep} from '../optimization/al-gauss-newton.ts';
import {initSync, OptimizerLoop as Core, EscapeSearch, solve_spd_linear_system} from '../rust-wasm/pkg/surface_origins.js';
import {iterations, factors, updateColumns, rustBoxStep} from '../optimization/optimizer-control.ts';
import {boundedDifferenceStep,restoreSqpFeasibility} from '../optimization/sqp-feasibility.ts';
import {updateAdaptiveSqpDamping} from '../optimization/adaptive-sqp-damping.ts';

initSync({module:readFileSync(new URL('../rust-wasm/pkg/surface_origins_bg.wasm',import.meta.url))});
const indices = it => Array.from(it, ({index}) => index);
assert.deepEqual(indices(iterations(Core,4)),[0,1,2,3]);
let stop = false;
for(const {index} of iterations(Core,9,()=>stop)){
  assert.equal(index,0);
  stop = true;
}
assert.deepEqual(indices(iterations(Core,6,()=>false,()=>10,10)),[]);
for(const {run} of iterations(Core,1)){
  const trial = (accepted, lookahead) => factors(run,4,true,accepted,lookahead);
  assert.deepEqual([...trial(()=>false,()=>false)],[1,0.5,0.25,0.125]);
  let accepted = false;
  const a = trial(()=>accepted,()=>accepted);
  assert.equal(a.next().value,1);
  accepted = true;
  assert.deepEqual([...a],[1.5,2]);
}
for (const bounds of [{min:2,max:2},{min:2,max:2.01},{min:-2,max:2},{}]){
  for (const h of [0.5,1e-7,1e-18]){
    assert.equal(Core.bounded_step(2,h,bounds.min??-Infinity,bounds.max??Infinity),boundedDifferenceStep(2,h,bounds));
  }
}
for (const accepted of [true,false]){
  for (const gainRatio of [-1,0,0.125,0.5,0.75,1,2,NaN]){
    const {damping} = updateAdaptiveSqpDamping({damping:0.03,rejectMultiplier:2},{accepted,gainRatio,hessianScale:1});
    assert.ok(Math.abs(Core.damping(0.03,1,accepted,gainRatio)-damping)<1e-15);
  }
}
for (const kernel of [undefined,Core]){
  const J = [[9,9,9],[9,9,9],[9,9,9]];
  updateColumns(kernel,J,[1,2,3],[1.25,3,2],[0.5,0,-0.5],[0,2],[[0,2],[],[1]]);
  assert.deepEqual(J, [[0.5,9,9],[9,9,-2],[-2,9,9]]);
}
const qp=rustBoxStep(Core,[0,0],[{max:1},{}],[[1,0],[0,1]],[-2,-3],[],[],[{row:[0,1],offset:-2}],1e-8);
assert.ok(qp.dx.every((d,i)=>Math.abs(d-1-i)<1e-8));
assert.equal(Core.accept(10,10,1,1,1,1,true,false,true,false,true,20),false);
assert.equal(Core.accept(10,10,0,1,1,0,true,true,true,true,false,20),true);
assert.equal(Core.accept(10,10,0,1,11,0,true,true,true,true,false,20),false);
assert.deepEqual(Array.from(Core.broyden([1,2,0,1],[0,1],[4,5])),[1,4,0,5]);
assert.equal(Core.lm_accept(0,0),false);
assert.equal(Core.prefer(true,0,12,false,1,1),true);
assert.deepEqual(Array.from(Core.al_update([1,-1],[0,1],4,2,0)),[4,0,4.8]);
assert.deepEqual(Array.from(Core.recovery_probe(1,1.1,0.5,0.25)),[-1,(1.1-0.5)/0.5]);
assert.equal(Core.relinearize([1],[2],[1],[3]),false);
// Compare the two small dense Rust solvers to their reference paths on
// seeded scaled boxes and equality pairs. All inputs are synthetic.
let seed=7352;
const random=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296)-0.5;
const dense=(a,b)=>Array.from(solve_spd_linear_system(a.flat(),b.length,b));
const close=(a,b,tag)=>{
  if (!a || !b) return assert.equal(a,b,tag);
  assert.equal(a.length,b.length,tag);
  a.forEach((v,i)=>assert.ok(Math.abs(v-b[i])<1e-10*(1+Math.abs(v)),tag+' / '+i+' '+v+' '+b[i]));
};
for(let k=0;k<64;k++){
  const n=2+k%9;
  const x=Array.from({length:n},()=>random());
  const bounds=x.map(v=>({min:v-0.1-Math.abs(random()),max:v+0.1+Math.abs(random())}));
  const g=x.map(()=>random()*10);
  const h=x.map((_,i)=>x.map((_,j)=>(i===j?1+Math.abs(random()):0)+g[i]*g[j]/n));
  const row=x.map(random);
  const j=[row,row.map(v=>-v),x.map(random),x.map(random)];
  const c=[0.025,-0.025,0.04,-0.1];
  const eq=new Set([0]);
  const ref=boundedAlStep(x,bounds,h,g,1e-4,j,c,eq,dense);
  const got=boundedAlStep(x,bounds,h,g,1e-4,j,c,eq,dense,Core.bounded_al);
  close(got,ref,'AL '+k);
  const scales=x.map((_,i)=>0.1+i),radius=0.07;
  const peak=Math.max(...h.map((r,i)=>r[i]));
  const damped=h.map((r,i)=>r.map((v,j)=>i===j?v+0.001*v/peak:v));
  const correction=boundedAlStep(x,bounds,damped,g,1e-12,j,c,eq,dense);
  const factor=correction?Math.min(1,radius/Math.max(...correction.map((v,i)=>Math.abs(v/scales[i])))):1;
  const alt=Core.sqp_recovery(x,bounds.flatMap(b=>[b.min,b.max]),h.flat(),g,1e-4,j.flat(),c,[0],scales,radius);
  close(alt.length?Array.from(alt):null,correction?.map(v=>factor*v)??null,'SQP recovery '+k);
  const limits=async y=>j.map((a,r)=>a.reduce((v,f,i)=>v+(y[i]-x[i])*f,c[r]));
  const options=[x,j,x.map(()=>1+random()),bounds,limits,eq,6];
  const a=await restoreSqpFeasibility(...options);
  const b=await restoreSqpFeasibility(...options,Core.project_limits);
  close(a,b,'SQP '+k);
}
// Global and local fit use the same Rust ABI on Web and Desktop.
const seeds=(i)=>Core.global_start_pool([0,2],[1,2],[10,2],[-5,5,2,2],0.2,[i,42]);
assert.ok(seeds(1).length>0);
assert.deepEqual(seeds(1),seeds(1));
assert.notDeepEqual(seeds(1),seeds(2));
assert.deepEqual(Array.from(Core.global_start_choice([1],[0],[0,1,2,3],[1,10,10.1,10.3])),[2,2]);
const search = new EscapeSearch(2,4,0);
try {
  assert.equal(search.next_budget(false),4);
  assert.equal(search.penalty([2]),0);
  assert.ok(search.complete(4,10,false));
  assert.ok(search.remember([2],[1],1,10,0.1,1));
  assert.equal(search.next_budget(false),4);
  assert.equal(search.penalty([2]),1);
  assert.ok(Math.abs(search.penalty([3])-Math.exp(-1))<1e-15);
  const [score,r] = search.terms([3],false);
  const [,dr] = search.terms([3],true);
  assert.ok(Math.abs(score - r*r)<1e-15 && Math.abs(dr + r)<1e-15);
  assert.ok(search.departure([2],[1,3],0)[0]>2);
  assert.equal(search.complete(4,12,false),false);
  assert.equal(search.next_budget(false),0);
} finally {
  search.free();
}
console.log('Optimizer WebAssembly control checks passed');
