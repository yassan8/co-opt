import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareTrialLimits} from '../optimization/trial-limits.ts';
import {applyDistortionHorizontalOffset} from '../evaluation/aberrations/distortion-display.ts';
import {edgeProjection,followsAperture,restoreTracedEdges} from '../optimization/auto-edge-limits.ts';
import {spotJacobian,differenceRows} from '../optimization/spot-jacobian.ts';
import {constraintInputs, stabilizeProjectedDirection} from '../optimization/sqp-feasibility.ts';

test('scaled projection directions agree across reduction noise at an active box face', () => {
  const scales=[100,10,10,1e-12];
  const a=[-25.0267404,11.123456,-4.4139556918021486e-14,1.2e-13];
  const b=[a[0]+3e-10,a[1]-2e-12,-2.9426371278682063e-14,a[3]];
  const original=a.slice();
  stabilizeProjectedDirection(a,scales);
  stabilizeProjectedDirection(b,scales);
  assert.deepEqual(a,b);
  assert.equal(a[2],0);
  assert.notEqual(a[3],0);
  for(let i=0;i<a.length;i++) assert.ok(Math.abs(a[i]-original[i])<=scales[i]*2**-31);
  const again=a.slice();
  stabilizeProjectedDirection(again,scales);
  assert.deepEqual(a,again);
});

test('constraint probes follow nested row references without evaluating unrelated objectives',()=>{
  const row=(id,operand,props={},scenarioId='a')=>({req:{id,operand,...props},scenarioId});
  const hard=r=>r.sqpRole==='constraint';
  const entries=[row(1,'SPOT_SIZE_ANNULAR'),row(1,'SPOT_SIZE_ANNULAR',{},'b'),
    row(1,'SPOT_SIZE_ANNULAR'),row(2,'ZERN_COEFF'),row(3,'CTCT'),
    row(4,'REQMATH',{param1:' 1 ',param3:'3'}),row(5,'MTFA'),
    row(6,'REQMATH',{param1:'2',param3:'5'}),
    row(7,'REQMATH',{param1:'4',param3:'1',sqpRole:'constraint'}),
    row(8,'EFL',{sqpRole:'constraint'},'b')];
  assert.deepEqual(constraintInputs(entries,hard),[0,2,4,5,8,9].map(i=>entries[i]));
  assert.deepEqual(constraintInputs(entries,()=>false),[]);
  const forward=[row(1,'REQMATH',{sqpRole:'constraint',param1:'2',param3:'9'}),row(2,'CTCT')];
  assert.deepEqual(constraintInputs(forward,hard),[forward[0]]);
});


const edge={operand:'ALL_EDGE_ELEMENT',param1:'MIN',op:'>=',target:0.5};
test('an underflowing aperture backtracks but a regular missing measurement still requests a full trace',async()=>{
  const trial=prepareTrialLimits([2],{
    config:'1',variables:[{id:'d',key:'semidia'}],
    project:([d])=>({1:[{'object type':'Object'},{'object type':'Stop',semidia:d},{'object type':'Image'}]}),
    limits:[{req:{operand:'FNO_IMG',enabled:true,op:'=',target:1.4,weight:1}}],
    measure:()=>null,distortion:async()=>NaN,
  });
  assert.deepEqual(await trial([Number.MIN_VALUE]),[]);
  assert.equal(await trial([2]),null);
  assert.equal(await trial([1e-10]),null);
});
test('missing chief rays stay missing in the distortion fit and cannot satisfy a limit',async()=>{
  const original=[null,3,null,7,0,null];
  const [curve]=applyDistortionHorizontalOffset([{fieldValues:[0,1,2,3,4,5],distortionPercent:original}]);
  assert.deepEqual(curve.distortionPercent,[null,2,null,6,-1,null]);
  assert.deepEqual(original,[null,3,null,7,0,null]);
  const trial=prepareTrialLimits([2],{
    config:'1',variables:[{id:'t',key:'thickness'}],
    project:([t])=>({1:[{'object type':'Object'},{surfType:'Spherical',thickness:t},{'object type':'Image'}]}),
    limits:[{req:{operand:'DIST',enabled:true,op:'<=',target:5,weight:1}}],
    measure:()=>null,distortion:async()=>NaN,
  });
  assert.ok(trial);
  const missing=await trial([2]);
  assert.deepEqual(missing,[]);
  const band={index:0,scale:1,req:edge};
  assert.deepEqual(edgeProjection(missing,[band],()=>[4,6]).values,[]);
  const restored=await restoreTracedEdges([2],[band],[1],[{}],new Set(),trial,()=>true,()=>[4,6]);
  assert.equal(restored,null);
});

test('each signed lower/upper edge limit keeps the other constraint indices and weights',()=>{
  const band={index:1,scale:2,req:edge};
  assert.equal(followsAperture(edge),true);
  assert.equal(followsAperture({...edge,param2:'4'}),false);
  const a=edgeProjection([-1,1,-2],[band],()=>[1,0,3]);
  assert.deepEqual(a.values,[-1,-1,-2,1,-5]);
  assert.deepEqual(a.edges.map(b=>b.index),[1,3,4]);
  const upper={...band,req:{...edge,param1:'MAX',op:'<=',tol:0.25}};
  assert.deepEqual(edgeProjection([0,4.5],[upper],()=>[1,0,3]).values,[0,0.5,-1.5,4.5]);
  for(const change of [{param1:'MAX'},{op:'<='},{op:'='}]) {
    const unchanged=edgeProjection([0,1],[{...band,req:{...edge,...change}}],()=>[1,0,3]);
    assert.deepEqual(unchanged.values,[0,1]);
  }
});

test('retrace both limiting elements before accepting, including switching minima',async()=>{
  let rim=[1,1], count=0;
  const thickness=x=>rim.map((radius,i)=>x[i]-radius);
  const evaluate=async x=>[0.5-Math.min(...thickness(x))];
  const result=await restoreTracedEdges([1,1.1],[{index:0,scale:1,req:edge}],[1,1],[{},{}],
    new Set(),evaluate,()=>{rim=[1.1,1.65]; count++;return true;},thickness);
  assert.ok(result && count>=2);
  assert.ok(thickness(result).every(v=>v>=0.5));
});

test('a stale edge batch is discarded before the gradient calculation',async()=>{
  let batches=0;
  const solve=async(mode)=>{
    const thickness=([t,u])=>[t+0.1*u,u];
    const evaluate=async x=>[0.5-Math.min(...thickness(x))];
    if (mode!=='direct') evaluate.edgeBatch=async points=>{
      batches++;
      if(mode==='missing') return null;
      const rows=points.map(x=>thickness(x).map(t=>0.5-t));
      if (mode==='stale') {rows[0][1]+=0.001;rows[1][0]=57;}
      return rows;
    };
    return restoreTracedEdges([0,0.1],[{index:0,scale:1,req:edge}],[1,1],[{},{}],
      new Set(),evaluate,()=>true,thickness);
  };
  const expected=await solve('direct');
  assert.ok(expected);
  for (const mode of ['batch','stale','missing']) {
    batches=0;
    assert.deepEqual(await solve(mode),expected);
    assert.ok(batches>0);
  }
});

test('an infeasible box or failed trace cannot produce an accepted edge',async()=>{
  const solve=(max,trace)=>restoreTracedEdges([0],[{index:0,scale:1,req:edge}],[1],[{max}],
    new Set(),async x=>[0.5-x[0]],trace,x=>x);
  assert.equal(await solve(0.2,()=>true),null);
  assert.equal(await solve(1,()=>false),null);
  const near=await solve(0.51,()=>true);
  assert.ok(near && near[0]>=0.5 && near[0]<=0.51);
});

test('spot AD and scalar differences retain interleaved residuals and both signs of equality',async()=>{
  const spot={req:{operand:'SPOT_SIZE_ANNULAR',enabled:true,weight:4,op:'<=',target:1}};
  const scalar={req:{operand:'THIC',enabled:true,weight:1,op:'=',target:1}};
  const elements={req:{...edge,enabled:true,weight:1}};
  const calls=[];
  const options={vars:[{id:'surface.thickness',key:'thickness'}],x:[4],config:'1',
    project:([t])=>({1:[{'object type':'Object'},{surfType:'Spherical',thickness:t},{'object type':'Image'}]}),
    items:[scalar,spot,elements],groups:[[{item:spot}]],pool:null,
    editor:{usesSurfaceSpot:()=>true,surfaceSpotGradient:()=>({value:3,gradient:[7]})},
    r0:[3,4,0,3,-3,-3.5],limit:r=>r.operand!==spot.req.operand,steps:()=>[-0.125],
    otherRows:async([t],items)=>{calls.push(items);return [t-1,0,t-1,1-t,0.5-t];}};
  const z=await spotJacobian(options);
  assert.deepEqual(z.jacobian.map(row=>row.map(v=>v===0?0:v)),[[1],[14],[0],[1],[-1],[-1]]);
  assert.equal(z.adSpotRows,1);
  assert.equal(z.fdScalarRows,5);
  assert.deepEqual(calls,[[scalar,elements],[scalar,elements]]);
  assert.equal((await spotJacobian({...options,r0:[3,9,0,3,-3,-3.5]})).reason,'nominal-mismatch');
  assert.equal(await differenceRows([4],[.1],[1],async()=>[3]),null);
  assert.equal(await differenceRows([4],[.1],[1],async([t])=>[t===4?1:NaN]),null);
});

test('a satisfied, weighted spot still supplies its unweighted value and derivative to a formula',async()=>{
  const spot={req:{id:1,operand:'SPOT_SIZE_ANNULAR',enabled:true,weight:4,op:'<=',target:100}};
  const zone={req:{id:2,operand:'ZONE_POWER',enabled:true,weight:1,op:'=',target:0}};
  const formula={req:{id:3,operand:'REQMATH',enabled:true,param1:' 1 ',param2:'-',param3:'2',weight:1,op:'=',target:0}};
  const probes=[];
  const result=await spotJacobian({
    vars:[{id:'surface.thickness',key:'thickness'}],x:[4],config:'1',
    project:([t])=>({1:[{'object type':'Object'},{surfType:'Spherical',thickness:t},{'object type':'Image'}]}),
    items:[spot,zone,formula],groups:[[{item:spot}]],pool:null,
    editor:{usesSurfaceSpot:()=>true,surfaceSpotGradient:()=>({value:3,gradient:[7]}),
      powerOperand:()=>({value:1,gradient:[2]})},
    r0:[0,1,2],limit:()=>false,steps:()=>[0.125],
    otherRows:async(_,items,refine,refs)=>{
      assert.deepEqual(items,[formula]);
      probes.push(refs);
      return [refs.get(spot)-refs.get(zone)];
    },
  });
  assert.deepEqual(result.jacobian,[[0],[2],[5]]);
  assert.equal(result.adPowerRows,1);
  assert.equal(result.adSpotRows,1);
  assert.equal(result.fdScalarRows,1);
  assert.deepEqual(probes.map(m=>[m.get(spot),m.get(zone)]),[[3,1],[3.875,1.25]]);
  assert.notEqual(probes[0],probes[1]);
});

test('one unsupported optical derivative falls back locally and the scalar values must still match',async()=>{
  const spot={req:{operand:'SPOT_SIZE_ANNULAR',enabled:true,weight:1,op:'=',target:0}};
  const zone={req:{operand:'ZONE_POWER',enabled:true,weight:1,op:'=',target:0}};
  const options={vars:[{id:'surface.thickness',key:'thickness'}],x:[4],config:'1',
    project:([t])=>({1:[{'object type':'Object'},{surfType:'Spherical',thickness:t},{'object type':'Image'}]}),
    items:[zone,spot],groups:[[{item:spot}]],pool:null,r0:[2,3],limit:()=>false,steps:()=>[0.125],
    editor:{usesSurfaceSpot:()=>true,powerOperand:()=>({value:2,gradient:[5]}),
      surfaceSpotGradient:()=>({value:3,gradient:[7]})},
    otherRows:async([t],items)=>items.map(it=>it===spot?3+7*(t-4):2+5*(t-4))};
  const joint=await spotJacobian(options);
  assert.deepEqual(joint.jacobian,[[5],[7]]);
  assert.equal(joint.adSpotRows,1);
  assert.equal(joint.adPowerRows,1);
  const zoneOnly=await spotJacobian({...options,
    editor:{...options.editor,surfaceSpotGradient:()=>({value:3.1,gradient:[-20]})}});
  assert.equal(zoneOnly.adSpotRows,0);
  assert.equal(zoneOnly.adPowerRows,1);
  assert.equal(zoneOnly.fdSpotRows,1);
  assert.deepEqual(zoneOnly.jacobian,[[5],[7]]);
  const unavailable={...options,editor:{...options.editor,powerOperand:()=>{throw Error('Missing power derivative');}}};
  const spotOnly=await spotJacobian(unavailable);
  assert.equal(spotOnly.adSpotRows,1);
  assert.equal(spotOnly.adPowerRows,0);
  assert.deepEqual(spotOnly.jacobian,[[5],[7]]);
  const stale=await spotJacobian({...unavailable,otherRows:async()=>[10]});
  assert.equal(stale.reason,'scalar-mismatch');
  const stopped=Object.assign(Error('stop'),{__cooptStop:true});
  await assert.rejects(spotJacobian({...options,editor:{...options.editor,powerOperand:()=>{throw stopped;}}}),stopped);
});

test('moving a circular stop on a plane screen has an analytic transverse RMS slope', async()=>{
  const {preloadRustRayTracingWasm}=await import('../rust-wasm/ts/raytracing/rust-raytracing-wasm.ts');
  const wasm=await preloadRustRayTracingWasm();
  const meta=Int32Array.of(1,2,0,0, 0,2,0,0, 0,10,0,0);
  const p=new Float64Array(72), origins=Float64Array.of(0,0,0, 0,0,0, 0,0,20);
  const rot=Float64Array.from(Array(3).fill([1,0,0,0,1,0,0,0,1]).flat());
  for(const j of [0,24,48]) {
    p[j]=Infinity;
    p[j+12]=p[j+17]=4;
    p[j+20]=1;
  }
  // The five offsets on each axis are (-1, -.5, 0, .5, 1) * stop radius.
  const rms=(radius,steps)=>{
    p[24+12]=p[24+17]=radius;
    const h=wasm.transverse_rms_fans_with_meta(Float64Array.of(0),1,-5,2,5,steps,meta,p,origins,rot,rot,3);
    assert.equal(h[1]+h[3],10);
    return Math.sqrt((h[0]+h[2])/10);
  };
  const radius=.93714, step=1e-5;
  const coarse=rms(radius,12);
  assert.equal(rms(radius+step,12),coarse);
  const slope=(rms(radius+step,32)-rms(radius,32))/step;
  assert.ok(Math.abs(slope-Math.SQRT1_2)<1e-5);
  assert.equal(rms(radius,12),coarse);
});

test('fan differences use one rim precision per Jacobian and preserve the measured score',async()=>{
  const value=async ([x,y])=>[x+2*y];
  const fine=async ([x,y])=>[8*x+3*y+19];
  const args=[[3,5],[-.125,.5],[13],value,undefined];
  assert.deepEqual(await differenceRows(...args,fine),[[8,3]]);
  // A missing field even in the very last column invalidates ALL fine slopes.
  assert.deepEqual(await differenceRows(...args,p=>p[1]>5?[]:fine(p)),[[1,2]]);
  assert.equal(await differenceRows([3,5],[-.125,.5],[12],value,undefined,fine),null);
});

test('bounded differential batches preserve column order and only retry missing slots',async()=>{
  const singles=[];
  const J=await differenceRows([1,2,3],[-.25,0,.125],[6],async p=>{
    singles.push(p);
    return [p.reduce((s,v)=>s+v,0)];
  },async pts=>{
    assert.deepEqual(pts,[[.75,2,3],[1,2,3.125]]);
    return [[5.75],null];
  });
  assert.deepEqual(J,[[1,0,1]]);
  assert.deepEqual(singles,[[1,2,3],[1,2,3.125]]);
});

test('verified Rust constraint probes track replacement automatic apertures and reject stale or invalid columns',async()=>{
  const {preloadRustRayTracingWasm}=await import('../rust-wasm/ts/raytracing/rust-raytracing-wasm.ts');
  const wasm=await preloadRustRayTracingWasm();
  assert.ok(wasm?.requirement_trials);
  const rows=['Object','','','Stop','Image'].map((role,id)=>({
    id,'object type':role,surfType:'Spherical',material:id===1?'1.5':'AIR',
    radius:[Infinity,50,-50,Infinity,Infinity][id],
    thickness:[Infinity,5,2,40,0][id],semidia:[20,8,10,4,12][id],
  }));
  rows[1].lensCellControls={semidia:{mode:'A'}};
  let active=rows;
  const project=([r,t])=>{
    const copy=active.map(s=>({...s}));
    copy[1].radius=r;
    copy[2].thickness=t;
    return {one:copy};
  };
  const dimensions=surfaces=>{
    const data=new Float64Array(16*surfaces.length);
    for(const {id,radius,thickness,semidia} of surfaces)
      data.set([[0,29,11,11,0][id],radius,thickness,thickness,semidia],16*id);
    return {data,elements:[1],select:()=>({op:8,start:0,end:0,maximum:false,height:0})};
  };
  const config={config:'one',variables:[{id:'r',key:'radius'},{id:'t',key:'thickness'}],
    project,limits:[{req:{...edge,enabled:true,weight:4}}],dimensions};
  const trace=prepareTrialLimits([50,2],config);
  const series={live:()=>active,bounds:[{min:-80,max:80},{}],count:()=>{},
    train:()=>({stop:3,media:Float64Array.of(1,1.5,1,1,1),fields:new Float64Array(),wavelength:.5875618})};
  // At h=8 the provisional R=6 has no real sag. The seed can be
  // shortened. The initial stop solver must still take the full path.
  const {traceableGlassSeed}=await import('../optimization/glass-candidates.ts');
  const misses=[];
  const glass=prepareTrialLimits([50,2],{...config,series:{...series,count:k=>misses.push(k)}});
  assert.equal(await trace([6,2]),null);
  assert.deepEqual(await trace([6,2],false,true),[]);
  const backedOff=await traceableGlassSeed([6,2],[50,2],async point=>(await glass(point,false,true))?.length>0);
  assert.deepEqual(backedOff,[28,2]);
  assert.equal(misses.filter(k=>k==='glassInvalidEdgeSeeds').length,1);
  assert.ok(!misses.includes('rustTrialMismatches'));
  assert.deepEqual(glass.batch([[28,2]]),[await trace([28,2])]);
  assert.deepEqual(await glass([6,2],false,true),[]);
  const unsupported=prepareTrialLimits([50,2],{...config,dimensions:()=>null});
  assert.equal(await unsupported([6,2],false,true),null);
  const inset=prepareTrialLimits([50,2],{...config,dimensions:surfaces=>({
    ...dimensions(surfaces),select:()=>({op:8,start:0,end:0,maximum:false,height:2})})});
  const measured=await inset([6,2],false,true);
  assert.equal(measured.length,1);
  assert.ok(measured.every(Number.isFinite));
  const run=prepareTrialLimits([50,2],{...config,series});
  const {restoreSqpFeasibility}=await import('../optimization/sqp-feasibility.ts');
  const correction=(r=17,steps=12)=>[[r,2],null,[50,2],series.bounds,new Set(),steps];
  assert.equal(run.restore(...correction()),undefined);
  assert.equal(run.batch([[50,2]]),null);
  const initial=await trace([50,2],true);
  assert.deepEqual(await run([50,2],true),initial);
  assert.equal(run.batch([[81,2]]),null);
  const probes=[[48,2],[55,-.5],[61,1]];
  const verified=()=>Promise.all(probes.map(p=>trace(p,true)));
  assert.deepEqual(run.batch(probes,true),await verified());
  const first=run.batch(probes);
  active=rows.map(r=>r.id===1?{...r,semidia:12}:r);
  assert.notDeepEqual(run.batch(probes),first);
  assert.deepEqual(run.batch(probes,true),await verified());
  assert.deepEqual(run.batch([[48,2],[1e-14,2],[61,1]]),
    [await trace([48,2]),null,await trace([61,1])]);
  const attempt=async (r,steps)=>{
    const [x,j,s,b,p,m]=correction(r,steps);
    const expected=await restoreSqpFeasibility(x,j,s,b,trace,p,m,wasm.OptimizerLoop.project_limits);
    const answer=run.restore(x,j,s,b,p,m);
    assert.deepEqual(answer,{point:expected});
    return answer.point;
  };
  assert.ok((await trace([17,2]))[0]>0);
  assert.equal(await attempt(17,1),null);
  const fixed=await attempt(17,12);
  assert.ok(fixed && fixed[0]>17 && (await trace(fixed))[0]<=0);
  assert.deepEqual(await attempt(60,12),[60,2]);
  assert.equal(run.restore(...correction(81)),undefined);
  assert.equal(run.restore(...correction(1e-14)),undefined);
  // A second element must appear after the remaining inequalities. Compare
  // the accelerated expansion against independently selected single edges.
  const both=surfaces=>{
    const {data}=dimensions(surfaces);
    data[32]|=4;
    return {data,elements:[1,2],select:req=>({
      op:req.operand==='EDGE'?3:8,start:req.operand==='EDGE'?Number(req.param1)-1:0,
      end:0,maximum:req.param1==='MAX',height:0,
    })};
  };
  const lower=config.limits[0].req;
  const upper={...lower,param1:'MAX',op:'<=',target:6,weight:9,tol:0.02};
  const other={...lower,param1:'MAX',op:'>='};
  const limit=req=>({req});
  const each=(q,n)=>({...q,operand:'EDGE',param1:String(n)});
  const split=prepareTrialLimits([50,2],{...config,dimensions:both,
    limits:[each(lower,2),other,each(upper,2),each(lower,3),each(upper,3)].map(limit)});
  const combined=prepareTrialLimits([50,2],{...config,dimensions:both,series,
    limits:[lower,other,upper].map(limit)});
  assert.equal(combined.batch(probes,false,true),null);
  await combined([50,2]);
  for (const all of [true,false])
    assert.deepEqual(combined.batch(probes,all,true),await Promise.all(probes.map(p=>split(p,all))));
  active[1].id=100;
  assert.equal(run.restore(...correction()),undefined);
  assert.equal(run.batch(probes),null);
});
