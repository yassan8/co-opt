// Independent limits for the public examples. No reference program, glass
// spectra or vendor model is needed. Geometry in mm, wavelength in nm.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fieldRevisionRows} from '../data/field-position.ts';
import {launch} from '../src/analysis/surface-model.mjs';
import {runSavedAnalysis} from '../src/analysis/saved-design.mjs';
import {physicalMerit} from '../src/analysis/physical-merit.ts';
import {parseCoatingCsv,coatingHeader} from '../data/coating-csv.ts';
import {coatingGrid,exportFilmTransfer,readFilmTransfer,replaceStack,transferredStack} from '../data/coating-transfer.ts';
import {physicalVariables} from '../data/physical-fit.ts';
import {getRefractiveIndex,requirementParaxialMetrics} from '../raytracing/core/ray-paraxial.ts';
import {preloadRustRayTracingWasm} from '../rust-wasm/ts/raytracing/rust-raytracing-wasm.ts';
import {traceRayHitPointBatch,traceRayHitPoint,traceRayEvalBatchSummary,traceRay} from '../raytracing/core/ray-tracing.ts';

const read=name=>JSON.parse(readFileSync('Examples/'+name+'.json','utf8').replace(/^\uFEFF/,''));
const sample=doc=>{
  const config=(doc.project??doc).configurations.configurations[0];
  const rows=config.opticalSubsystems[0].rows;
  return {config,rows};
};
const run=async(model,conditions)=>(await runSavedAnalysis({model,op:'surface',conditions})).result;
const trace=(model,conditions={})=>run(model,{op:'physicalTrace',summaryOnly:true,waveMap:null,...conditions});
const compare=(a,b,eps=2e-11)=>assert.ok(Number.isFinite(a)&&Math.abs(a-b)<=eps,`${a} vs ${b} (±${eps})`);
const readKernel=preloadRustRayTracingWasm();
const flux=(source,operand,param={})=>readKernel.then(kernel=>
  physicalMerit(source,operand,{operand,...param},source,getRefractiveIndex,kernel).value);

test('polarization and flux for an identical optical state share one trace, but changing it recomputes',async()=>{
  const s=sample(read('Polarizers and Quarter Wave Plate'));
  const api=await readKernel;
  let n=0;
  const kernel={surface_v1_wasm_json(text){
    const request=JSON.parse(text);
    assert.equal(request.op,'physicalTrace');
    assert.equal(request.summaryOnly,true);
    assert.ok(!request.waveMap);
    n++;
    return api.surface_v1_wasm_json(text);
  }};
  // Saved operands explicitly request the plate's design wavelength.
  const get=key=>physicalMerit(s,key,{operand:key,param1:'550'},s,getRefractiveIndex,kernel).value;
  compare(get('POL_DOP'),1);
  compare(get('POL_Q'),-1);
  compare(get('RX_EFF'),.25);
  assert.equal(n,1);
  s.rows[2].physical.plate.retardanceDeg=0;
  compare(get('RX_EFF'),0);
  assert.equal(n,2);
});

test('A dielectric mirror agrees with the exact quarter-wave stack at 1, 6 and 64 pairs, not a product of surface powers',async()=>{
  const model=read('Dielectric Mirror 12 Layers');
  const src=sample(model),first=src.rows[1].physical.film;
  const pair=first.layers.slice(0,2);
  for(const count of [1,6,64]){
    first.layers=Array.from({length:count},()=>structuredClone(pair)).flat();
    const y=1.52*(2.25/1.45)**(2*count);
    const exact=((1-y)/(1+y))**2;
    const {samples:[v]}=await run(model,{op:'filmSpectrum',surfaceIndex:1});
    compare(v.r,exact);compare(v.t+v.r,1);
    compare(await flux(src,'FILM_R',{param3:1}),exact);
    const r=await trace(model,{emitter:{samples:32}});
    compare(r.probes[0].exitDirection[2],-1);
    compare(r.efficiency,exact);
    compare(r.sensor.receivedMw,r.inputMw*exact);
  }
  first.layers.push(pair[0]);
  await assert.rejects(run(model,{op:'filmSpectrum',surfaceIndex:1}),/128/);
});

test('Multi-angle response predicts specular throughput, diattenuation and the signed reflected probe',async()=>{
  const model=read('Dielectric Mirror 12 Layers');
  const a=6*Math.PI/180;
  const {samples:[v]}=await run(model,{op:'filmSpectrum',surfaceIndex:1,samples:[{wavelengthNm:550,angleDeg:6}]});
  const r=await trace(model,{fieldNumber:2,probe:[0,0]});
  assert.ok(v.rs>v.rp);
  compare(r.efficiency,(v.rs+v.rp)/2);
  compare(r.probes[0].polarization.dop,(v.rs-v.rp)/(v.rs+v.rp));
  compare(r.probes[0].sensorMm[1],30*Math.tan(a),1e-9);
  compare(r.probes[0].exitDirection[2],-Math.cos(a));
  compare(r.probes[0].exitDirection[1],Math.sin(a));
});

test('Dispersion, reversed layers and absorbing films obey reciprocity and power balance',async()=>{
  const model=read('Multilayer AR Lens');
  const film=sample(model).rows[1].physical.film;
  const measure=async (surfaceIndex,wavelengthNm,angleDeg,stack=film)=>{
    const {samples:[r]}=await run(model,{op:'filmSpectrum',surfaceIndex,film:stack,samples:[{wavelengthNm,angleDeg}]});
    return r;
  };
  const n=getRefractiveIndex(sample(model).rows[1],.55);
  const inc=37,sub=Math.asin(Math.sin(inc*Math.PI/180)/n)*180/Math.PI;
  const a=await measure(1,550,inc);
  const b=await measure(2,550,sub,{layers:[...film.layers].reverse()});
  for(const k of ['rs','rp','ts','tp'])compare(a[k],b[k]);
  const l=film.layers[1];
  l.dispersion=[[500,2.2,0],[600,1.96,0]];
  compare((await measure(1,550,inc)).r,a.r);
  await assert.rejects(measure(1,650,inc),/outside/);
  delete l.dispersion;l.k=1.2;
  const c=await measure(1,550,inc);
  assert.ok(c.absorptionS>0&&c.absorptionP>0);
  compare(c.rs+c.ts+c.absorptionS,1);
  compare(c.rp+c.tp+c.absorptionP,1);
});

test('a film grid uses angle-major rows and resolved wavelengths, with strict power and size checks',async()=>{
  const model=read('Dielectric Mirror 12 Layers');
  const nm=[450,515,550,688.42];
  const options={op:'filmSpectrum',surfaceIndex:1,samples:nm.map(wavelengthNm=>({wavelengthNm}))};
  const anglesDeg=[0,25.42,65,82];
  const {angleMap:g}=await run(model,{...options,angleMap:{anglesDeg,engine:'cpu'}});
  assert.deepEqual(g.anglesDeg,anglesDeg);
  assert.deepEqual(g.wavelengthsNm,nm);
  assert.equal(g.engine.backend,'cpu');
  assert.equal(g.rs.length,nm.length*anglesDeg.length);
  for(const [j,angleDeg] of anglesDeg.entries()){
    const obs=await run(model,{...options,samples:nm.map(wavelengthNm=>({wavelengthNm,angleDeg}))});
    for(const [i,row] of obs.samples.entries()){
      const k=j*nm.length+i;
      for(const key of ['rs','rp','ts','tp'])compare(g[key][k],row[key]);
      compare(g.rs[k]+g.ts[k],1);
      compare(g.rp[k]+g.tp[k],1);
    }
  }
  for(const order of [[],[0,0],[30,2],[0,90],[0,-1],Array.from({length:1026},(_,i)=>i/20)])
    await assert.rejects(run(model,{...options,angleMap:{anglesDeg:order}}));
  await assert.rejects(run(model,{...options,samples:[...options.samples].reverse(),angleMap:{anglesDeg}}));
  await assert.rejects(run(model,{...options,angleMap:{anglesDeg,engine:'fake'}}));
  const check={op:'physicalTrace',validateOnly:true,summaryOnly:true};
  const valid=await run(model,check);
  assert.equal(valid.validated,true);
  assert.equal(valid.detected,undefined);
  await assert.rejects(run(model,{...check,emitter:{samples:0}}));
  await assert.rejects(run(read('Pattern Projection'),{...check,waveMap:{pointNumber:20,grid:33,widthUm:80}}));
});

test('Stack table import is strict, ranges are physical, only explicit V layers enter the lens optimization',()=>{
  const h=coatingHeader.join(',')+'\r\n';
  const s='"L, 1",1.38,0,80,1,40,100,"[[400,1.4,0],[700,1.37,0]]"\r\nH,2.1,0,60,0,5,160,[]';
  const film={layers:parseCoatingCsv('\uFEFF'+h+s)};
  assert.equal(film.layers[0].name,'L, 1');
  assert.equal(film.layers[0].dispersion[1][1],1.37);
  assert.deepEqual([...physicalVariables({film})],[]);
  const candidates=[...physicalVariables({film,fit:['coating']})];
  assert.equal(candidates.length,1);
  assert.equal(candidates[0].set(140),false);
  assert.equal(candidates[0].set(81),true);
  assert.deepEqual(film.layers.map(l=>l.thicknessNm),[81,60]);
  for(const invalid of [s.replace('700,','400,'),s.replace('H,2.1','H,0'),s.replace('100,','70,'),s.replace('80,1','80,-1')])
    assert.throws(()=>parseCoatingCsv(h+invalid),/CSV/);
});

test('Kinoform agreement across single, batched, path-length and first-order calculations',async()=>{
  await readKernel;
  const model=read('Kinoform 8 Levels'),{rows}=sample(model);
  const ray=(x,wavelength)=>({pos:{x,y:0,z:-10},dir:{x:0,y:0,z:1},wavelength});
  const rays=[ray(.5,.55),ray(.5,.45)];
  // Generalized Snell, normal incidence, hyperbolic reference phase.
  const sx=-.5/Math.hypot(.5,100)*.45/.55;
  const x=.5+100*sx/Math.sqrt(1-sx*sx);
  const hits=traceRayHitPointBatch(rows,rays,1,2);
  compare(hits[0].x,0);compare(hits[1].x,x);
  compare(traceRayHitPoint(rows,rays[0],1,2).x,0);
  compare(traceRay(rows,rays[1],1).at(-1).x,x);
  const paths=traceRayEvalBatchSummary(rows,rays,1,2);
  compare(paths[0].oplMicrons,110_000,1e-7);
  compare(paths[1].hitPoint.x,x);
  const info=await runSavedAnalysis({op:'calculate',model,conditions:{name:'paraxial',parameters:{}}});
  for(const calc of [info.result.metrics,info.result.axisMetrics.x,info.result.axisMetrics.y,requirementParaxialMetrics(rows,.55)]){
    compare(calc.EFL,100);compare(calc.BFL,100);compare(calc.EXPP,-100);
  }
  compare(requirementParaxialMetrics(rows,.45).EFL,100*550/450);
  const q=await trace(model,{waveMap:{engine:'cpu',grid:65,widthUm:134.16}});
  const efficiency=(Math.sin(Math.PI/8)/(Math.PI/8))**2;
  compare(q.efficiency,efficiency);
  compare(q.waveMap.peak,efficiency,6e-5);
  // Full width at half maximum of a circular aperture (1.02899 lambda F/#).
  for(const w of q.waveMap.fwhmUm)compare(w,1.02899*.55*50,.12);
});

test('Changing the saved wavelength and an active layer invalidates a warmed merit cache',async()=>{
  const s=sample(read('Polarizers and Quarter Wave Plate'));
  const settings=s.config.physicalOptics;
  settings.spectralMode='single';settings.wavelengthNm=550;
  compare(await flux(s,'RX_EFF'),.25);
  settings.wavelengthNm=660;
  compare(await flux(s,'RX_EFF'),.5*Math.sin((Math.PI/4)*550/660)**2);
  compare(await flux(s,'RX_EFF',{param1:550}),.25);
  s.rows[2].physical.plate.retardanceDeg=0;
  compare(await flux(s,'RX_EFF'),0);
  await assert.rejects(flux(s,'POL_Q'),/measurable|受光/);
  const m=sample(read('Multilayer AR Lens'));
  const f=()=>flux(m,'FILM_R',{param3:1,param1:550});
  const before=await f();
  m.rows[1].physical.film.layers[0].thicknessNm=75;
  assert.ok(Math.abs(await f()-before)>.01);
  m.rows[1].physical.film.layers[0].thicknessNm=95;
  compare(await f(),before);
});

test('Collected energy, pixel-averaged electrons and QE follow the same input lines',async()=>{
  const model=read('Linear Grating Spectrum');
  const sensor={qeCurve:[[400,.2],[700,.8]],fillFactor:.82,exposureMs:.05};
  const r=await trace(model,{sensor,summaryOnly:false});
  const sum=a=>a.reduce((x,y)=>x+y,0);
  assert.equal(r.spectrum.length,3);
  const {widthMm,heightMm,binsX,binsY,maps,pixelsPerBin}=r.sensor;
  const mw=sum(maps.irradiance)*widthMm*heightMm/(1000*binsX*binsY);
  compare(mw,r.sensor.receivedMw);
  const electrons=sum(r.spectrum.map(l=>{
    const qe=.2+(l.wavelengthNm-400)*.002;
    compare(qe,l.qe);
    return l.received.powerMw*1e-3*sensor.exposureMs*1e-3*qe*sensor.fillFactor*
      l.wavelengthNm*1e-9/(6.62607015e-34*299792458);
  }));
  compare(sum(maps.electrons)*pixelsPerBin/electrons,1,2e-10);
  await assert.rejects(trace(model,{sensor:{qeCurve:[[500,.3],[620,.5]]}}),/wavelength|QE|outside/i);
});

test('Projection targets refuse a clipped pattern, incomplete points never count as zero blur',async()=>{
  const p=sample(read('Pattern Projection'));
  const rms=await flux(p,'PROJ_RMS',{param3:128});
  assert.ok(rms>0&&rms<200);
  Object.assign(p.config.physicalOptics.sensor,{widthMm:1.8,heightMm:1.8});
  for(const k of ['PROJ_RMS','PROJ_WIDTH','PROJ_MTF','PROJ_DIST']){
    await assert.rejects(flux(p,k,{param3:128}),/Missing pattern points/);
  }
});

test('a shifted detector rejects the beam when its optical axis is outside the active width',async()=>{
  const model=read('Gaussian Laser Focus');
  const sensor={defocusMm:2,tiltYDeg:3};
  const on=await trace(model,{sensor:{...sensor,shiftXMm:.03}});
  const off=await trace(model,{sensor:{...sensor,shiftXMm:.3}});
  assert.ok(on.detected>0 && off.passed>0);
  assert.equal(off.detected,0);
  assert.equal(off.outsideSensor,off.passed);
  assert.equal(off.sensor.receivedMw,0);
  compare(on.transmission,off.transmission);
});

test('exporting a substrate for co-film sends no prescription and never flattens ambient dispersion',async()=>{
  const lines=[400,500,600].map(w=>({wavelengthNm:w,nIn:1.7-w/5000,nOut:1,kOut:0,angleDeg:20,r:.04}));
  const first={n:2.1,name:'H',thicknessNm:56,privateKey:14};
  const film={layers:[first,{n:1.4,name:'L',thicknessNm:76}],privateCatalog:'secret'};
  assert.throws(()=>exportFilmTransfer(film,lines,false,false),/constant incident/);
  const report=exportFilmTransfer(film,lines,false,true);
  assert.equal(report.samples[0].nOut,lines[0].nIn);
  assert.equal(report.samples[2].nOut,lines[2].nIn);
  assert.equal(report.samples[0].nIn,1);
  assert.equal(report.samples[0].r,undefined);
  assert.deepEqual(report.film.layers.map(l=>l.name),['L','H']);
  assert.deepEqual(film.layers[0],first);
  assert(!JSON.stringify(report).includes('private'));
  assert.throws(()=>exportFilmTransfer(film,lines,true,true),/mirror/);
  assert.throws(()=>exportFilmTransfer(film,lines.map((l,i)=>({...l,nOut:1+i*.02})),false,true),/constant incident/);
  assert.throws(()=>exportFilmTransfer(film,lines.map(l=>({...l,kOut:.02})),false,true),/Absorbing/);
  assert.throws(()=>coatingGrid({count:0}),/range/);
  const samples=coatingGrid({start:411,end:710,count:3,angle:35},
    {backing:{dispersion:[[350,1.4,0],[422,1.6,0],[777,1.5,0]]}});
  assert.deepEqual(samples.map(s=>s.wavelengthNm),[411,422,560.5,710]);
  const lens=JSON.parse(readFileSync('Examples/Dielectric Mirror 12 Layers.json'));
  const data=sample(lens).rows[1].physical.film;
  data.backing={n:1.5,dispersion:[[400,1.6,.01],[750,1.42,.13]]};
  const response=await run(lens,{op:'filmSpectrum',surfaceIndex:1,samples});
  const reflect=exportFilmTransfer(data,response.samples,true,false);
  const after=await run(lens,reflect);
  for(const [i,r] of response.samples.entries()){
    compare(after.samples[i].r,r.r);compare(after.samples[i].kOut,r.kOut);
    compare(r.kOut,.01+.12*(r.wavelengthNm-400)/350);
  }
});

test('finite-object Height and Rectangle are identical only for an equivalent field, including after a save',async()=>{
  const design=JSON.parse(readFileSync('Examples/Pattern Projection.json'));
  const {config,rows}=sample(design);
  const fields=config.object;
  const original={...fields[0],xHeightAngle:2,yHeightAngle:-1};
  const old={...original,position:'Height'};
  const v=fieldRevisionRows([original]);
  assert.equal(original.position,'Rectangle');
  assert.deepEqual(fieldRevisionRows([old]),v);
  assert.notDeepEqual(fieldRevisionRows([{...old,yHeightAngle:1}]),v);
  assert.notDeepEqual(fieldRevisionRows([{...old,position:'ImageHeight'}]),v);
  assert.equal(old.position,'Height');
  for(const position of ['Height','ObjectHeight','Rectangle']){
    const q=launch({object:[{...original,position}]},rows,1);
    assert.deepEqual(q,{kind:'object',objectMm:[2,-1,-Number(rows[0].thickness)]});
  }
  assert.throws(()=>launch({object:[{...old,position:'other'}]},rows,1),/Unsupported/);
  const opts={op:'physicalTrace',emitter:{mode:'pupil'},fieldNumber:1,summaryOnly:true,waveMap:null};
  const first=await run(design,opts);
  fields[0].position='Height';
  compare((await run(design,opts)).efficiency,first.efficiency);
});

test('co-film substrate interpolation, lens separation and transfer validation',async()=>{
  const raw={op:'filmSpectrum',film:{name:'blank',layers:[]},samples:[
    {wavelengthNm:450,angleDeg:0,nIn:1,nOut:1.6,kOut:.02},
    {wavelengthNm:650,angleDeg:0,nIn:1,nOut:1.4,kOut:0}]};
  const data=readFilmTransfer(raw);
  assert.equal(transferredStack(data,false,false).backing,undefined);
  const film=transferredStack(data,true,false);
  const expected=(.5**2+.01**2)/(2.5**2+.01**2);
  const model=read('Dielectric Mirror 12 Layers');
  sample(model).rows[1].physical.film=film;
  compare((await trace(model)).efficiency,expected);
  const options={op:'filmSpectrum',surfaceIndex:1};
  compare((await run(model,{...options,samples:[{wavelengthNm:550}]})).samples[0].r,expected);
  await assert.rejects(run(model,{...options,samples:[{wavelengthNm:700}]}),/outside/);
  assert.throws(()=>readFilmTransfer({project:raw}),/co-film/);
  assert.throws(()=>readFilmTransfer({...raw,film:{layers:[{thicknessNm:20,n:2,k:-1}]}}),/co-film/);
  const twice=readFilmTransfer({...raw,samples:[...raw.samples,{...raw.samples[0],nOut:1.7}]});
  assert.throws(()=>transferredStack(twice,true,false),/Inconsistent/);
  const fx=replaceStack({plate:{axisDeg:30},fit:['coating','axis']},film);
  assert.deepEqual(fx.fit,['axis']);
  assert.equal(fx.plate.axisDeg,30);
});

test('Gaussian beam FWHM and projection-point operands follow their saved and explicit coordinates',async()=>{
  const laser=read('Gaussian Laser Focus'), beam=sample(laser);
  const {waveMap:m}=await trace(laser,{waveMap:{...beam.config.physicalOptics.waveMap,engine:'cpu'}});
  // Intensity input diam. 0.8 mm at 1/e², 550 nm, f=100 mm.
  const fwhm=Math.sqrt(2*Math.log(2))*0.55*100/(Math.PI*0.4);
  compare(m.fwhmUm[0],fwhm,0.6);
  compare(await flux(beam,'WAVE_FWHM_Y'),m.fwhmUm[1]);
  await assert.rejects(flux(beam,'WAVE_FWHM_X',{param2:1}),/field/i);
  const model=read('Pattern Projection'), src=sample(model);
  const wm=src.config.physicalOptics.waveMap={engine:'cpu',grid:65,widthUm:120,heightUm:120,pointNumber:8};
  const center=(await trace(model,{waveMap:wm})).waveMap;
  const edge=(await trace(model,{waveMap:{...wm,pointNumber:1}})).waveMap;
  assert.equal(center.pointNumber,8);
  assert.equal(edge.pointNumber,1);
  assert.notEqual(center.mtf[0],edge.mtf[0]);
  compare(await flux(src,'WAVE_FWHM_X'),center.fwhmUm[0]);
  compare(await flux(src,'WAVE_MTF_X',{param2:1}),edge.mtf[0]);
  await assert.rejects(flux(src,'WAVE_MTF_X',{param2:16}),/point/i);
  await assert.rejects(flux(src,'WAVE_FWHM_X',{param2:0}),/positive integer/);
});
