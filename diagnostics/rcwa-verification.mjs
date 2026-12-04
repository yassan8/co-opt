import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import { defaultRcwaGrating,solveRcwa,solveRcwaVerified } from '../analysis/rcwa-grating.ts';
import { materialPermittivity } from '../analysis/metal-optical-constants.ts';
import { cadd,cdiv,cmul,csqrt } from '../analysis/rcwa-matrix.ts';
import { createReflectionGratingSetup, gratingSetupDocument } from '../analysis/grating-setups.ts';
import { runPortRoutedTrace } from '../analysis/port-routed-trace.ts';
import { buildHybridAssemblyFromConfiguration } from '../analysis/hybrid-design.ts';
globalThis.window??={};
const {applyHybridDesignToConfiguration}=await import('../data/coherent-config-store.ts');
const near=(a,b,tol=2e-9)=>assert.ok(Math.abs(a-b)<tol,`${a} != ${b} (tol ${tol})`);
const base=defaultRcwaGrating();
const input=(g,wl=650,angle=-11.2)=>({grating:g,wavelengthNm:wl,densityLinesPerMm:600,incidenceDeg:angle});
const oracle=JSON.parse(readFileSync(new URL('./fixtures/rcwa-grcwa-reference.json',import.meta.url),'utf8'));
let independentMaxError=0;
for(const c of oracle.cases){
  const g={...base,profile:c.profile,halfOrders:c.halfOrders,slices:c.slices,film:{model:'constant',n:Math.sqrt((Math.hypot(40,12)-40)/2),k:Math.sqrt((Math.hypot(40,12)+40)/2)}};
  const r=solveRcwa(input(g,c.wavelengthNm));
  independentMaxError=Math.max(independentMaxError,Math.abs(r.reflectance-c.reflectance),...c.orders.map(o=>Math.abs(r.orders.find(p=>p.order===o.order).efficiency-o.efficiency)));
}
assert.ok(independentMaxError<1e-6,`Independent grcwa mismatch: ${independentMaxError}`);
// Independent closed-form Fresnel/Airy thin-film answer, NOT the matrix solver.
function airy(g,wl,angle){
  const kx=Math.sin(angle*Math.PI/180),eps=[[1,0],materialPermittivity(g.film,wl),materialPermittivity(g.substrate,wl)];
  const q=eps.map(e=>csqrt([e[0]-kx*kx,e[1]])),y=q.map((v,i)=>g.polarization==='TE'?v:cdiv(v,eps[i]));
  const diff=(a,b)=>[a[0]-b[0],a[1]-b[1]],r01=cdiv(diff(y[0],y[1]),cadd(y[0],y[1])),r12=cdiv(diff(y[1],y[2]),cadd(y[1],y[2]));
  const p=4*Math.PI*g.filmThicknessUm/(wl*1e-3),e=[Math.exp(-p*q[1][1])*Math.cos(p*q[1][0]),Math.exp(-p*q[1][1])*Math.sin(p*q[1][0])];
  return cdiv(cadd(r01,cmul(r12,e)),cadd([1,0],cmul(cmul(r01,r12),e)));
}
let planar=0;
for(const polarization of ['TE','TM'])for(const model of ['Al-LD','Au-LD','Ag-LD'])for(const wavelength of [450,650,1550,2400])for(const angle of [0,32])for(const thickness of [.01,.2,2]){
  const g={...base,polarization,film:{model},depthUm:0,filmThicknessUm:thickness,halfOrders:1},r=solveRcwa(input(g,wavelength,angle)),a=airy(g,wavelength,angle),zero=r.orders.find(o=>o.order===0);
  near(zero.amplitudeRe,a[0]);near(zero.amplitudeIm,a[1]);near(zero.efficiency,a[0]**2+a[1]**2);assert.ok(r.absorptance>=-1e-10);planar++;
}
// Lossless patterned layers: R+T=1, ± order symmetry at normal incidence, distinct TE/TM.
for(const polarization of ['TE','TM'])for(const profile of ['rectangular','blazed']){
  const r=solveRcwa(input({...base,polarization,profile,halfOrders:7,slices:8,film:{model:'constant',n:2,k:0}},650,0));
  near(r.reflectance+r.transmittance,1,2e-10);
  if(profile==='rectangular')near(r.orders.find(o=>o.order===1).efficiency,r.orders.find(o=>o.order===-1).efficiency);
}
const te=solveRcwaVerified(input(base)),tm=solveRcwaVerified(input({...base,polarization:'TM'}));
assert.ok(te.converged&&tm.converged);assert.ok(Math.abs(te.reflectance-tm.reflectance)>.01);
assert.equal(solveRcwaVerified(input({...base,halfOrders:1,tolerance:1e-5})).converged,false);
// Translation/reversal invariance: reversing sawtooth and incidence swaps diffraction orders.
const forward=solveRcwa(input({...base,profile:'blazed',halfOrders:9,slices:16},650,-12));
const reverse=solveRcwa(input({...base,profile:'blazed',blazeDirection:-1,halfOrders:9,slices:16},650,12));
for(const o of forward.orders)near(o.efficiency,reverse.orders.find(p=>p.order===-o.order).efficiency,2e-9);
assert.throws(()=>materialPermittivity({model:'Al-LD'},100),/limited/);
const table={model:'nk-table',provenance:'synthetic diagnostic',points:[{wavelengthNm:500,n:1,k:2},{wavelengthNm:700,n:2,k:4}]};
near(materialPermittivity(table,600)[0],-6.75);near(materialPermittivity(table,600)[1],9);
assert.throws(()=>materialPermittivity(table,701),/does not cover/);
assert.throws(()=>solveRcwa(input({...base,filmThicknessUm:.01})),/thickness/);
// Real adapter + route: per-encounter RCWA amplitude / power and unchanged geometrical OPL.
let routeChecks=0;
for(const layout of ['littrow','littman']){
  const config=createReflectionGratingSetup({layout,wavelengthNm:650,densityLinesPerMm:600,order:1,incidenceAngleDeg:30,profile:{kind:'rectangular',dutyCycle:.5,depthUm:.15,blazeAngleDeg:0,reflectivity:1}});
  const block=config.blocks.find(b=>b.blockType==='ReflectionGrating');block.parameters.gratingResponseModel='rcwa';block.parameters.rcwaGrating={...base,halfOrders:21};
  const design=buildHybridAssemblyFromConfiguration(config),roundtrip=structuredClone(config);applyHybridDesignToConfiguration(roundtrip,design);
  assert.deepEqual(buildHybridAssemblyFromConfiguration(roundtrip).components.find(c=>c.kind==='reflection-grating').rcwaGrating,block.parameters.rcwaGrating);
  const progress=[];
  const trace=await runPortRoutedTrace(config,{spatialSamples:1,spectralSamples:1,renderRayLimit:100,onProgress:p=>progress.push(p)});
  assert.ok(progress.some(p=>p.message.startsWith('RCWA')));
  assert.ok(progress.every((p,i)=>i===0||p.percent>=progress[i-1].percent));
  assert.equal(trace.routeMetrics[0].valid,true);assert.ok(trace.routeMetrics[0].receivedPowerW>0);
  near(trace.routeMetrics[0].oplMm,layout==='littrow'?400:500,1e-6);
  const alpha=layout==='littrow'?Math.asin(.39/2)*180/Math.PI:30;
  const beta=Math.asin(.39-Math.sin(alpha*Math.PI/180))*180/Math.PI;
  const first=solveRcwaVerified(input(block.parameters.rcwaGrating,650,-alpha));
  const second=layout==='littman'?solveRcwaVerified(input(block.parameters.rcwaGrating,650,-beta)):null;
  const efficiency=first.orders.find(o=>o.order===1).efficiency*(second?.orders.find(o=>o.order===1).efficiency??1);
  near(trace.routeMetrics[0].receivedPowerW,.001*.25*efficiency,1e-10);routeChecks++;
  const phase=r=>{const o=r.orders.find(o=>o.order===1);return Math.atan2(o.amplitudeIm,o.amplitudeRe);};
  near(trace.detectors[0].spectralFields[0].coatingPhaseRad,phase(first)+(second?phase(second):0),1e-8);
  await assert.rejects(runPortRoutedTrace(config,{isCancelled:()=>true}),/cancelled/);
  let cancelled=false;
  await assert.rejects(runPortRoutedTrace(config,{spatialSamples:1,spectralSamples:1,onProgress:p=>{if(p.message.startsWith('RCWA'))cancelled=true;},isCancelled:()=>cancelled}),/cancelled/);
  const conical=structuredClone(config);conical.blocks.find(b=>b.blockType==='ReflectionGrating').parameters.grooveDirectionX=.1;
  await assert.rejects(runPortRoutedTrace(conical,{spatialSamples:1,spectralSamples:1}),/in-plane/);
  block.parameters.rcwaGrating.halfOrders=1;block.parameters.rcwaGrating.tolerance=1e-5;
  await assert.rejects(runPortRoutedTrace(config,{spatialSamples:1,spectralSamples:1}),/not converged/);
}
if(process.argv.includes('--write-example')){
  const configs=[];
  for(const polarization of ['TE','TM']){
    const config=createReflectionGratingSetup({layout:'littrow',wavelengthNm:650,minWavelengthNm:640,maxWavelengthNm:660,densityLinesPerMm:600,order:1,profile:{kind:'rectangular',dutyCycle:.5,depthUm:.15,blazeAngleDeg:0,reflectivity:1}});
    config.id=configs.length+1;config.name=`RCWA · Al etched rectangle · ${polarization} · 640–660 nm`;
    const grating=config.blocks.find(b=>b.blockType==='ReflectionGrating');grating.name=grating.label=`RCWA Al grating · ${polarization}`;grating.parameters.gratingResponseModel='rcwa';grating.parameters.rcwaGrating={...base,polarization};
    const result=await runPortRoutedTrace(config,{spatialSamples:1,renderRayLimit:100});
    assert.equal(result.routeMetrics[0].reachedRays,33);assert.ok(result.routeMetrics[0].receivedPowerW>0);
    configs.push(config);
  }
  writeFileSync(new URL('../Examples/Reflection_Grating_RCWA.json',import.meta.url),JSON.stringify(gratingSetupDocument(configs),null,2)+'\n');
}
console.log(JSON.stringify({ok:true,independentCases:oracle.cases.length,independentMaxError,planarFresnelCases:planar,routeChecks,teReflectance:te.reflectance,tmReflectance:tm.reflectance,teConvergence:te.convergenceError,tmConvergence:tm.convergenceError,scope:'1-D in-plane etched film. Independent TE grcwa reference at the same truncation; Fresnel reference, lossless flux, parity, convergence, route and persistence. No experimental accuracy certification.'},null,2));
