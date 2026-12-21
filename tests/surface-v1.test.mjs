import {migrateLensLimits} from '../data/lens-constraints.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runLocal} from '../tools/local/model.mjs';
import {asCsv} from '../tools/cli/csv.mjs';
import {surfaceRows} from '../src/analysis/surface-csv.mjs';
import {runSavedAnalysis} from '../src/analysis/saved-design.mjs';
import {invokeSurface} from '../src/analysis/surface-v1.mjs';
import {surfaceOperations,openSurfaceProject,saveSurfaceProject,requireLegacy} from '../src/analysis/surface-contract.mjs';
import {setShape,restoreShape,localGradient,editorSettings,defaultEditorState} from '../src/analysis/surface-edit.mjs';
import {projectSurfaceShape,surfaceSource} from '../src/analysis/surface-model.mjs';
import {zoneLens,nd} from './fixtures/zone-lens.mjs';
import {commonXY,cookeXY} from './fixtures/cooke-xy.mjs';
import {serializePrescriptionProject,isCurrentProject} from '../data/project-format.ts';

const input='tests/fixtures/surface-e1.json',cooke='Examples/Cooke Triplet Start.json';
const read=f=>JSON.parse(readFileSync(f,'utf8').replace(/^\uFEFF/,''));
const close=(a,b,t=1e-10)=>assert.ok(Math.abs(a-b)<=t,a+' vs '+b);
const run=(model,conditions)=>runSavedAnalysis({model,op:'surface',conditions});
const row=(result,id)=>result.rows.find(r=>r.id===id);
const A={op:'traceWithJacobian'};

test('groove density and order belong only to existing reflective gratings in row prescriptions',async()=>{
  const {supportsLensField}=await import('../data/configuration-lens-values.ts');
  const row={surfType:'Spherical',material:'AIR'};
  const grating={...row,interaction:'reflect',groovesPerMm:300,diffractionOrder:0};
  for (const field of ['groovesPerMm','diffractionOrder']) {
    assert.equal(supportsLensField(row,field),false);
    assert.equal(supportsLensField({...row,groovesPerMm:0,diffractionOrder:0},field),false);
    assert.equal(supportsLensField({...row,interaction:'reflect'},field),false);
    assert.equal(supportsLensField(grating,field),true);
    assert.equal(supportsLensField({...grating,interaction:'transmit'},field),false);
    assert.equal(supportsLensField({...grating,'object type':'Image'},field),false);
    assert.equal(supportsLensField({...grating,surfType:'Freeform v1'},field),false);
  }
});

test('a lone XY term labels the signed amplitude separately from both powers',async()=>{
  const {sagEquations}=await import('../src/ui/components/surface-equations.ts');
  const {default:katex}=await import('katex');
  const xy={kind:'xy',Lx:7,Ly:9,terms:[{i:2,j:1,a:-1.25e-8}]};
  const face={kind:'graph',base:{kind:'conic',c:0,k:0},deformations:[xy]};
  const parts=sagEquations(face);
  assert.equal(parts.at(-2),'\\Delta z_{1}=A\\left(x/L_x\\right)^{2}\\left(y/L_y\\right)');
  assert.equal(parts.at(-1),'A=-1.25\\times 10^{-8}\\,\\mathrm{mm}');
  assert.ok(sagEquations(face,true).at(-1).includes('-1.25\\times 10^{-8}'));
  xy.terms[0].a=0;
  assert.equal(sagEquations(face).at(-1),'A=0\\,\\mathrm{mm}');
  xy.terms.push({i:0,j:3,a:1.25});
  const pair=sagEquations(face).at(-1);
  assert.ok(pair.includes('A_{2,1}')&&pair.includes('A_{0,3}'));
  for (const line of [...parts,pair]) assert.match(katex.renderToString(line,{output:'mathml',strict:'error'}),/<math/);
});

test('changing a spherical preset transfers reversible radius bounds to independent curvatures',async()=>{
  const {curvatureVariables}=await import('../src/analysis/surface-presets.mjs');
  const r=read(cooke).configurations.configurations[0].opticalSubsystems[0].rows[1];
  const variable={id:'triplet-s1.base.c',lower:1/32,upper:1/20};
  for(const type of ['Conic','Radial','XY','Chebyshev','Zernike RMS','Forbes Qcon','Forbes Qbfs','Forbes Q2D','NURBS H'])
    assert.deepEqual(curvatureVariables(r,1,type),[variable]);
  assert.deepEqual(curvatureVariables(r,1,'Biconic'),['x','y'].map(axis=>({...variable,id:variable.id+axis})));
  assert.deepEqual(curvatureVariables(r,1,'Toroidal Y').map(v=>v.id),['triplet-s1.base.a','triplet-s1.base.b']);
  for(const type of ['NURBS XYZ','Plane','Qcon'])assert.deepEqual(curvatureVariables(r,1,type),[]);
  const rule=r.lensCellControls.radius;
  Object.assign(rule,{min:-32,max:-20,scale:2});
  r.radius=-25;
  assert.deepEqual(curvatureVariables(r,1,'XY'),[{id:variable.id,lower:-1/20,upper:-1/32,scale:2/625}]);
  rule.max=20;
  assert.deepEqual(curvatureVariables(r,1,'XY'),[]);
  delete r.lensCellControls.radius;
  assert.deepEqual(curvatureVariables(r,1,'XY'),[]);
});

test('flat XYZ retains all 72 V flags and regains every in-plane column when Z varies',async()=>{
  const {listDesignVariables}=await import('../optimization/design-variables.ts');
  const {selectPatchXY,controlNet}=await import('../src/analysis/surface-net.mjs');
  const config=read(cooke).configurations.configurations[0],g=config.opticalSubsystems[0];
  const r=g.rows[1],net=controlNet('nurbsPatch',9);
  setShape(r,net);
  g.surfaceV1={optimization:{variables:[]}};
  selectPatchXY(g.surfaceV1,net,'triplet-s1');
  const before=structuredClone(config);
  const count=optical=>listDesignVariables(config,optical).filter(v=>v.key.startsWith('shape/')).length;
  assert.equal(count(false),72);
  assert.equal(count(true),0);
  assert.deepEqual(config,before);
  net.points[2][2][2]=0.001;
  assert.equal(count(true),72);
  net.points[2][2][2]=0;
  g.surfaceV1.optimization.variables.push({id:'triplet-s1.patch.2.2.z'});
  assert.equal(count(true),73);
});

test('curvature start fits paraxial power only through explicit independent variables',async()=>{
  const {listDesignVariables,setDesignVariableValue,designVariableOptions}=await import('../optimization/design-variables.ts');
  const {curvatureStart}=await import('../optimization/sqp-curvature-start.ts');
  const {primaryTraceRows}=await import('../data/optical-subsystems.ts');
  const {config,group}=surfaceSource(commonXY().project,1);
  const s=group.rows[1].shape;
  s.base.c=0;
  s.deformations[0].terms[0].a=0;
  const settings=group.surfaceV1.optimization;
  const limits=[['EFL','>=',49.95],['EFL','<=',50.05],['FNO_IMG','=',4.6]].map(([operand,op,target])=>
    ({req:{enabled:true,operand,op,target}}));
  const setup=()=>{
    const vars=listDesignVariables(config);
    const start=vars.map(v=>v.value);
    const project=values=>{
      const next=structuredClone(config);
      values.forEach((value,i)=>assert.ok(setDesignVariableValue(next,vars[i].id,value)));
      return {test:primaryTraceRows(next)};
    };
    const bounds=vars.map(()=>({min:null,max:null}));
    // Synthetic powers have a known zero-curvature pole. The first
    // two *finite* samples must recover either sign, without a saved radius.
    const measure=(_,rows)=>{
      const c=rows[1].shape.base.c;
      return {EFL:c?2/c:0,BFL:41,FNO_IMG:23/rows[5].semidia};
    };
    return {vars,start,project,bounds,config:'test',measure,limits};
  };
  assert.equal(curvatureStart(setup()),null);
  settings.variables.push({id:'triplet-s1.base.c'});
  const q=setup();
  const name=suffix=>q.vars.findIndex(v=>decodeURIComponent(v.key).endsWith(suffix));
  const c=name('.base.c'),a=name('.xy.2.1'),p=name('semidia');
  const gap=q.vars.findLastIndex(v=>v.key==='thickness');
  assert.ok([a,c,gap,p].every(i=>i>=0));
  const scale=i=>designVariableOptions(config,q.vars[i].id).optimize.scale;
  close(scale(c),.5/9); close(scale(a),.09);
  settings.variables.at(-1).scale=.00024;
  close(scale(c),.00024);
  const z=curvatureStart(q);
  close(z[c],.04); close(z[gap],41); close(z[p],5);
  for (let i=0;i<z.length;i++) if(![c,gap,p].includes(i))assert.equal(z[i],q.start[i]);
  const diverging=curvatureStart({...q,limits:[{req:{enabled:true,operand:'EFL',op:'=',target:-50}}]});
  close(diverging[c],-.04);close(diverging[p],q.start[p]);
  q.bounds[c].max=.025; q.bounds[gap].min=42; q.bounds[p].max=4.9;
  const capped=curvatureStart(q);
  close(capped[c],.025); close(capped[gap],42); close(capped[p],4.9);
  assert.equal(q.start[c],0);
  assert.equal(s.base.c,0);
  assert.equal(curvatureStart({...q,limits:limits.slice(2)}),null);
  assert.equal(curvatureStart({...q,measure:()=>({EFL:60})}),null);
  assert.equal(curvatureStart({...q,project:values=>{
    const r=q.project(values);r.test[0].thickness=500;return r;
  }}),null);
});

test('signed spot model respects weights, active limits, packing and column scales',async()=>{
  const {spotNormalMatrix}=await import('../optimization/spot-jacobian.ts');
  const {withColumnDamping}=await import('../optimization/adaptive-sqp-damping.ts');
  const req={operand:'SPOT_SIZE_ANNULAR',target:0,op:'<=',param3:'rms',weight:2};
  const a={req,scenarioWeight:3},b={req:{operand:'EFL',op:'>='}};
  const items=[a,b],values=new Map([[a,{normal:[4,-2,9]}]]);
  const J=[[1,1],[3,-2]],limit=row=>row===b.req;
  const build=()=>spotNormalMatrix(items,values,J,limit);
  const model=build();
  assert.deepEqual(model,[[33,-18],[-18,58]]);
  assert.deepEqual(withColumnDamping(model,29,58),[[49.5,-18],[-18,87]]);
  assert.deepEqual(model,[[33,-18],[-18,58]]);
  for(const normal of [[1,2],[NaN,1,2],null]){
    values.set(a,{normal});assert.equal(build(),null);
  }
  values.set(a,{normal:[4,-2,9]});
  assert.equal(spotNormalMatrix(items,values,J,()=>true),null);
  assert.equal(spotNormalMatrix(items,values,J.map(()=>Array(17).fill(1)),limit),null);
});

test('surface equations keep sparse orders, signed coefficients and dense sums readable',async()=>{
  const {sagEquations}=await import('../src/ui/components/surface-equations.ts');
  const {default:katex}=await import('katex');
  const render=line=>katex.renderToString(line,{output:'mathml',throwOnError:true,trust:false,strict:'error'});
  const series=['radial','xy','chebyshev','zernikeRMS','qcon','qbfs','q2d'].map(kind=>({
    kind,L:4,Lx:3,Ly:5,terms:[0,1,2,3].map((n,j)=>({p:2*n+2,i:n,j:3-j,n,m:n,
      component:n===1?'sin':'cos',a:j===1?-1.25e-8:.001})),
  }));
  const shape={kind:'graph',base:{kind:'conic',c:-.02,k:-1},deformations:series};
  const formulas=sagEquations(shape);
  assert.equal(formulas.filter(t=>t.includes('\\sum_')).length,series.length);
  assert.ok(formulas.some(t=>t.includes('(i,j)\\in I_{2}')));
  const numeric=sagEquations(shape,true);
  assert.equal(numeric.filter(t=>t.includes('-1.25\\times 10^{-8}')).length,series.length);
  const dense={...shape,deformations:Array.from({length:65},()=>({
    kind:'xy',Lx:4,Ly:4,terms:Array.from({length:10},(_,i)=>({i,j:0,a:1e-5})),
  }))};
  const list=sagEquations(dense);
  assert.ok(list.at(-1).includes('I_{65}'));
  const sparse={...shape,deformations:[{...series[0],terms:[{p:4,a:1e-5},{p:12,a:-1e-9}]}]};
  const orders=sagEquations(sparse).at(-1);
  assert.ok(orders.includes('A_{4}')&&orders.includes('A_{12}')&&!orders.includes('A_{6}'));
  for(const line of [...formulas,...numeric,list.at(-1),orders])assert.match(render(line),/<math/);
});

test('editing a saved gradient keeps Jv, step and scales bound to the original variables',()=>{
  const variables=['S1.base.c','S2.base.c'];
  const gradient={mode:'finiteDifferenceCheck',variables,direction:[0.03,0.05],scales:[0.01,0.02],step:1e-6};
  const group={surfaceV1:{version:1,gradient}};
  const {settings}=defaultEditorState({surfaceV1:group.surfaceV1},group);
  assert.deepEqual(editorSettings(settings).gradient,gradient);
  assert.deepEqual(localGradient(settings,['S2']),{...gradient,variables:[variables[1]],direction:[0.05],scales:[0.02]});
  settings.optimization.variables.reverse();
  assert.deepEqual(editorSettings(settings).gradient,{...gradient,variables:[...variables].reverse(),direction:[0.05,0.03],scales:[0.02,0.01]});
  group.surfaceV1.optimization={variables:[{id:'S2.base.c'}]};
  const separate=defaultEditorState({},group);
  assert.deepEqual(editorSettings(separate.settings).gradient,gradient);
});

test('the nine reference rejection contracts run against the product WASM kernel',async t=>{
  const {nurbs,reject}=read('tests/fixtures/surface-v1.json').groups;
  const patch={version:1,kind:'nurbsPatch',degreeU:1,degreeV:1,U:nurbs.U,V:nurbs.V,orientation:1,points:nurbs.points};
  const point=shape=>({version:1,op:'evalXY',surfaceId:'S1',shape,x:.25,y:.5});
  const gauss={version:1,kind:'gaussDisk',rings:3};
  const pupil={version:1,op:'samplePupil',pupilRule:gauss};
  const negative=structuredClone(patch);
  negative.points[1][1][3]=-1;
  const tangent={...point({version:1,kind:'graph',base:{kind:'plane'},deformations:[
    {kind:'xy',id:'d',Lx:1,Ly:1,terms:[{i:2,j:0,a:1}]}]}),
    op:'intersect',range:[0,4],ray:{o:[-2,0,0],d:[1,0,0]},
    gradient:{mode:'adRequired',variables:['S1.d.xy.2.0']}};
  const requests={
    negativeNurbsWeight:point(negative),
    knotLengthMismatch:point({...patch,U:nurbs.U.slice(1)}),
    ringCountZero:{...pupil,pupilRule:{...gauss,rings:0}},
    sagOutsideRadicand:point({version:1,kind:'graph',base:{kind:'conic',c:10,k:0}}),
    allRaysBlocked:{version:1,op:'reduceMetrics',spotReference:'centroid',samples:[{id:0,weight:1,status:'blocked'}]},
    tangentRootAD:tangent,
    heightQueryFoldedProjection:point({...patch,degreeU:2,U:[0,0,0,1,1,1],points:[
      [[1,0,0,1],[-1,0,.5,1],[1,0,1,1]],[[1,1,0,1],[-1,1,.5,1],[1,1,1,1]]]}),
    fftGridWithGauss:{...pupil,samplingTarget:'fft'},
    unknownShapeVersion:point({...patch,version:2}),
  };
  assert.deepEqual(Object.keys(requests).sort(),reject.map(([k])=>k).sort());
  for(const [name,code] of reject)await t.test(name,async()=>{
    if(name==='tangentRootAD') {
      const {result}=await invokeSurface(requests[name]);
      close(result.tMm,2,1e-9);
      assert.equal(result.issue.code,code);
      assert.equal(row(result,'t').derivatives[0],null);
    } else {
      await assert.rejects(invokeSurface(requests[name]),e=>e.code===code&&e.diagnostic?.code===code);
    }
  });
});

test('inspect, capability parity, E1 sensitivities, replay and CSV',async()=>{
  const info=await runLocal('inspect',input);
  const cfg=info.configurations[0];
  assert.equal(cfg.savedReferenceSphereRadiusMm,null);
  assert.deepEqual(cfg.wavelengthsNm,[550]);
  const caps=(await runLocal('surface',input,{op:'capabilities'})).result;
  assert.deepEqual([...caps.operations].sort(),[...surfaceOperations].sort());
  const data=await runLocal('surface',input,A);
  assert.equal(data.model.documentSha256,info.documentSha256);
  assert.equal(data.model.prescriptionSha256,cfg.prescriptionSha256);
  const r=data.result,s=row(r,'spotRmsUm');
  assert.equal(r.passed,48);
  assert.equal(r.auxiliaryCount,1);
  close(s.value,554.1624906463,1e-6);
  close(s.derivatives[0],-55837.93099246,1e-6);
  close(s.derivatives[1],-2377223.424748,1e-5);
  assert.equal(data.conditions.backend,'rust-wasm');
  const copy=JSON.parse(JSON.stringify(data.conditions.resolved));
  assert.deepEqual((await invokeSurface(copy)).result,r);
  const csv=asCsv('surface',data);
  assert.match(csv,/metricId,unit,value,variableId,variableUnit,method,derivative/);
  assert.match(csv,/spotRmsUm,um,554\.162.*?,S1\.base\.c,1\/mm,forwardAD,-55837\.93/);
  assert.match(csv,/S1\.a\.radial\.4,mm\^-3,forwardAD,-2377223/);
  assert.match(csv,new RegExp(info.documentSha256));
  const more=(await runLocal('surface',input,{...A,pupilRule:{rings:4}})).result;
  assert.equal(more.pointCount,80);
  const pupil=(await runLocal('surface',input,{op:'samplePupil',pupilRule:{innerRatio:.3},derivatives:true})).result;
  assert.equal(pupil.points.length,48);
  assert.equal(pupil.auxiliary[0].weight,0);
  close(pupil.areaMm2,Math.PI*16*.91);
  close(pupil.points.reduce((a,p)=>a+p.weight,0),1,1e-13);
});

test('a singular map column does not flag valid spot or curvature cells in CSV',async()=>{
  const model=read(input);
  model.surfaces[0].shape.deformations[0].terms[0].p=3;
  const data=await run(model,{...A,firstOrder:{azimuthRad:0},gradient:{mode:'adRequired',variables:['S1.base.c','S1.origin.x']}});
  const cells=[...surfaceRows(data)];
  const select=(id,v)=>cells.find(cell=>cell.metricId===id&&cell.variableId===v);
  assert.equal(select('firstOrder.C','S1.origin.x').valid,false);
  assert.equal(select('firstOrder.C','S1.origin.x').issue,'NONSMOOTH');
  assert.equal(select('firstOrder.C','S1.base.c').issue,undefined);
  assert.equal(select('spotRmsUm','S1.origin.x').issue,undefined);
});

test('old surfaces enter the new path only by request and keep their original sag and numbering',async()=>{
  for(const [r,x,y,h] of [
    [{surfType:'Toric',radiusX:100,radiusY:100},10,10,1.0025125786760092],
    [{surfType:'Qcon',radius:-100,conic:-.5,coef1:.02,coef2:-.04,qconNrad:10,qconOffset:.11},4,0,.0346329535967982],
    [{surfType:'Aspheric odd',radius:50,conic:-1,coef1:.0001,higherOdd:{23:1e-10}},2,0,.041638860800000004],
    [{surfType:'Aspheric even',radius:50,conic:-1,coef0:.005,coef1:-.0002,higherEven:{24:1e-10}},2,0,.0584777216],
  ]){
    const {result}=await invokeSurface({version:1,op:'evalXY',surfaceId:'S',shape:projectSurfaceShape(r),x,y});
    close(result.z??result.zMm??row(result,'z')?.value,h,1e-11);
  }
  assert.throws(()=>projectSurfaceShape({surfType:'Coord Break'}),/UNSUPPORTED_SHAPE/);
  assert.throws(()=>projectSurfaceShape({shape:{version:2}}),/UNSUPPORTED_SHAPE_VERSION/);
});

test('sequential mixed project, saved settings, multi-wavelength stop aiming, full precision and unsupported paths',async()=>{
  const model=read(cooke);
  const cfg=model.configurations.configurations[0],group=cfg.opticalSubsystems.find(g=>g.id==='sequential');
  const original=structuredClone(model);
  assert.equal(saveSurfaceProject(model),model);
  const first=await run(model,A);
  assert.deepEqual(model,original);
  close(first.conditions.resolved.wavelengthNm,587.5618);
  assert.equal(first.result.pointCount,48);
  assert.equal(first.result.blocked,16);
  close(first.result.spotRmsUm,3223.2500783329,1e-6);
  const s=group.rows[1],shape=projectSurfaceShape(s);
  shape.deformations.push({id:'a',kind:'xy',Lx:9,Ly:9,terms:[{i:2,j:1,a:.003141592653589793}]});
  Object.assign(s,{surfType:'Freeform v1',shape});
  group.surfaceV1={version:1,pupilRule:{kind:'gaussDisk',version:1,domain:'stop',rings:2},
    gradient:{mode:'adRequired',variables:['triplet-s1.a.xy.2.1']}};
  const before=await run(model,A),saved=saveSurfaceProject(serializePrescriptionProject(structuredClone(model)));
  assert.equal(before.result.pointCount,24);
  assert.equal(before.result.passed,24);
  assert.equal(saved.configurations,undefined);
  assert.equal(saved.readerRequirements.surface,1);
  const copy=JSON.parse(JSON.stringify(saved));
  assert.ok(isCurrentProject(copy));
  assert.ok(!isCurrentProject({...copy,version:2}));
  const info=await runSavedAnalysis({op:'inspect',model:copy});
  assert.equal(info.configurations[0].surfaceV1.shapes[0].id,'triplet-s1');
  const after=await run(copy,A);
  assert.equal(info.configurations[0].prescriptionSha256,after.model.prescriptionSha256);
  assert.deepEqual(before.result,after.result);
  assert.equal(before.conditions.requestSha256,after.conditions.requestSha256);
  assert.equal(after.conditions.resolved.surfaces[0].shape.deformations[0].terms[0].a,.003141592653589793);
  const override=await run(copy,{...A,pupilRule:{rings:3},fieldNumber:2});
  assert.equal(override.result.pointCount,48);
  assert.notEqual(override.conditions.requestSha256,after.conditions.requestSha256);
  assert.notEqual(override.result.spotRmsUm,after.result.spotRmsUm);
  const multi=await run(copy,{...A,spectrum:[{id:'F',wavelengthNm:486.1327},{id:'C',wavelengthNm:656.2725}]});
  const [blue,red]=multi.conditions.resolved.spectrum;
  assert.ok(blue.indices['triplet-s1']>red.indices['triplet-s1']);
  const mod=openSurfaceProject(copy);
  assert.throws(()=>requireLegacy(group.rows,'ZMX'),/triplet-s1.*UNSUPPORTED_SHAPE/);
  const p=await runSavedAnalysis({op:'calculate',model:mod,conditions:{name:'paraxial'}});
  close(p.result.metrics.TSL,80);
  const {results:[wave]}=await runSavedAnalysis({op:'wavefront-rms',model:mod,conditions:{field:1,wavelengthNm:550,gridSize:33}});
  assert.equal(wave.conditions.referenceSphere.mode,'exit-pupil');
  assert.ok(Number.isFinite(wave.rms.value));
  await assert.rejects(runSavedAnalysis({op:'wavefront-rms',model:mod,conditions:{
    field:1,wavelengthNm:550,gridSize:33,referenceMode:'optalix-direct',
  }}),/sphere radius/i);
  await assert.rejects(run(copy,{...A,pupilRule:{domain:'entrance'},fieldNumber:2}),/sampling plane/);
  await assert.rejects(run(copy,{...A,samplingTarget:'fft'}));
  await assert.rejects(run(copy,{...A,surfaces:[]}));
  await assert.rejects(run(copy,{...A,wavefront:{reference:{kind:'sphere'}}}),/REFERENCE_UNAVAILABLE/);
  await assert.rejects(run(copy,{...A,gradient:{mode:'adRequired',variables:['invalid']}}));
});

test('SQP updates a separate design, with full re-evaluation and convergence',async()=>{
  const original=read(input),model=structuredClone(original);
  const {result}=await run(model,{op:'optimize',optimization:{iterations:5,minimumThroughput:.98,
    variables:[{id:'S1.base.c',lower:.039,upper:.055,scale:.01}],targets:[{id:'spotRmsUm',target:0,scale:100}]}});
  assert.deepEqual(model,original);
  assert.equal(result.accepted,5);
  assert.ok(result.result.spotRmsUm<1);
  const again=await run(JSON.parse(JSON.stringify(result.design)),A);
  close(again.result.spotRmsUm,result.result.spotRmsUm,1e-9);
  assert.equal(result.decision,'verifiedCandidate');
  assert.ok(result.convergence.tests.length>=2);
});

test('old variables are reversible and conversion never discards pickups',()=>{
  const r=read(cooke).configurations.configurations[0].opticalSubsystems[0].rows[1];
  migrateLensLimits(r);
  const original=structuredClone(r);
  setShape(r,projectSurfaceShape(r));
  assert.equal(r.lensCellControls.radius,undefined);
  assert.equal(r.lensCellControls.thickness.mode,'V');
  assert.deepEqual(r.surfaceOriginal.lensCellControls.radius,original.lensCellControls.radius);
  assert.deepEqual(r.surfaceOriginal.lensConstraints.radius,{min:20,max:32});
  assert.equal(r.lensConstraints.radius,undefined);
  assert.deepEqual(r.lensConstraints.thickness,{min:3.8,max:6});
  restoreShape(r);
  assert.deepEqual(r,original);
  r.lensCellControls.radius={mode:'S',kind:'pickup',sourceId:'triplet-s2',scale:-1,offset:0};
  assert.throws(()=>setShape(r,projectSurfaceShape(r)),/pickup/);
  assert.equal(r.surfType,'Spherical');
});

test('the physical stop on a powered surface keeps the same ID, power, aperture, and plane convention',async()=>{
  const model=read(cooke);
  const cfg=model.configurations.configurations[0],g=cfg.opticalSubsystems[0];
  const s=g.rows[1];
  s.__commandStop=true;
  s.__commandStopSemidia=3;
  s.radius=-50;
  g.rows[5]['object type']='';
  const stop={pupilRule:{domain:'stop'}};
  const {conditions:{resolved:q},result:r}=await run(model,{...A,...stop,
    traceRayIds:[0],gradient:{mode:'adRequired',variables:['triplet-s1.base.c']}});
  assert.equal(q.surfaces.length,g.rows.length-2);
  assert.equal(q.stopSurfaceId,'triplet-s1');
  assert.equal(q.surfaces[0].interaction,'refract');
  assert.equal(q.surfaces[0].shape.base.c,-.02);
  assert.ok(q.surfaces[0].nOut>1.5);
  assert.equal(q.pupilRadiusMm,3);
  assert.equal(q.surfaces[0].aperture.outerRadiusMm,3);
  assert.ok(r.rays[0].events[0].local.pointMm[2]<0);
  assert.ok(Math.abs(row(r,'spotRmsUm').derivatives[0])>1e-6);
  const {result:p}=await run(model,{op:'samplePupil',...stop});
  close(p.points[0].xyMm[0],r.rays[0].events[0].local.pointMm[0],1e-12);
  assert.equal(s.__commandStop,true);
  g.rows.at(-1).radius=50;
  await assert.rejects(run(model,A),/UNSUPPORTED_SHAPE.*detector/);
});

test('analysis and optimization select v1 explicitly, never combine FFT or UI controls',async()=>{
  const direct=await runLocal('surface',input,A);
  const alias=await runLocal('analyze',input,{name:'spot-diagram',surfaceV1:{}});
  assert.deepEqual(alias,direct);
  const wp={wavefront:{reference:{kind:'detector'},remove:['piston']}};
  const opd=await runLocal('analyze',input,{name:'opd',surfaceV1:wp});
  close(opd.result.waveRms,16.1239937341177,1e-10);
  await assert.rejects(runLocal('analyze',input,{name:'opd',surfaceV1:{}}),/REFERENCE_UNAVAILABLE/);
  await assert.rejects(runLocal('analyze',input,{name:'psf',surfaceV1:{}}),/UNSUPPORTED_SAMPLING/);
  await assert.rejects(runLocal('analyze',input,{name:'spot-diagram',pupilGrid:32,surfaceV1:{}}));
  await assert.rejects(runLocal('optimize',input,{method:'lm',surfaceV1:{}}));
  const {result}=await runLocal('analyze',input,{name:'spot-diagram',surfaceV1:{firstOrder:{azimuthRad:0}}});
  close(result.firstOrder.along[0][1],42.,1e-11);
  close(row(result,'firstOrder.C').derivatives[0],-1/3,1e-12);
  await assert.rejects(runLocal('surface',input,{op:'inspectSystem',optimization:{
    variables:[{id:'S1.base.c',upper:.01}],targets:[{id:'spotRmsUm',target:0,scale:1}]}}),/Initial variable/);
});

test('changing settings changes the prescription hash, conflicting shape sources fail on open',async()=>{
  const m=read(cooke);
  const cfg=m.configurations.configurations[0],g=cfg.opticalSubsystems[0],s=g.rows[1];
  setShape(s,projectSurfaceShape(s));
  g.surfaceV1={version:1,pupilRule:{rings:3}};
  const doc=saveSurfaceProject(m);
  const inspect=async()=> (await runSavedAnalysis({op:'inspect',model:doc})).configurations[0].prescriptionSha256;
  const before=await inspect();
  g.surfaceV1.pupilRule.rings=4;
  assert.notEqual(await inspect(),before);
  s.coef1=.1;
  assert.throws(()=>openSurfaceProject(doc),/triplet-s1.*Conflicting/);
  assert.equal(isCurrentProject(doc),false);
});

function cookePair() {
  const model=read(cooke);
  const configs=model.configurations.configurations;
  configs.push({...structuredClone(configs[0]),id:2});
  const link='triplet-s1.base.c';
  const options={...A,pupilRule:{rings:3,spokes:16},fieldNumber:1,pupilRadiusMm:3,
    configurationSet:[{id:'wide',configurationId:1},{id:'tele',configurationId:2,
      conditions:{pupilRadiusMm:2,pupilRule:{rings:4}}}],sharedParameters:[link],
    gradient:{mode:'adRequired',variables:['shared.'+link,'config.tele.pupil.radius']}};
  return {model,options,configs};
}

test('a linked Cooke pair keeps separate optical conditions and replays through a standalone design',async()=>{
  const {model,options}=cookePair();
  const original=structuredClone(model);
  const out=await run(model,options);
  assert.equal(out.model.configurationId,'set');
  assert.deepEqual(out.model.configurations.map(c=>c.configurationId),[1,2]);
  const [a,b]=out.result.configurationSet;
  assert.equal(a.result.pointCount,48);
  assert.equal(b.result.pointCount,80);
  assert.equal(row(out.result,'config.wide.spotRmsUm').derivatives[1],0);
  assert.ok(Math.abs(row(out.result,'config.tele.spotRmsUm').derivatives[1])>0);
  for(const r of surfaceRows(out))assert.equal(r.configurationId,r.metricId.startsWith('config.wide.')?1:2);
  const changed=await run(model,{...options,op:'applyParameters',
    updates:{'shared.triplet-s1.base.c':.002,'config.tele.pupil.radius':1.5}});
  const {design,result}=changed.result;
  assert.deepEqual(design.configurationSet.map(c=>c.design.surfaces[0].shape.base.c),[.002,.002]);
  assert.deepEqual(design.configurationSet.map(c=>c.design.pupilRadiusMm),[3,1.5]);
  const info=await runSavedAnalysis({op:'inspect',model:design});
  assert.deepEqual(info.configurations.map(c=>c.configurationKey),['wide','tele']);
  assert.deepEqual(info.configurations.map(c=>c.wavelengthsNm[0]),[.5875618*1000,.5875618*1000]);
  assert.deepEqual((await run(JSON.parse(JSON.stringify(design)),A)).result,result);
  assert.deepEqual(model,original);
  await assert.rejects(runSavedAnalysis({op:'analyze',model,conditions:{name:'opd',surfaceV1:options}}),/REFERENCE_UNAVAILABLE/);
});

test('joint requests validate nested saved conditions and reject ambiguous links',async()=>{
  const {model,options,configs}=cookePair();
  await assert.rejects(run(model,{...options,configurationId:1}),/Choose one configuration/);
  await assert.rejects(run(model,{...options,op:'manufacturing'}),/joint system operation/);
  await assert.rejects(run(model,{...A,sharedParameters:[]}),/require configurationSet/);
  const local=options.configurationSet[1];
  for(const key of ['surfaces','design','configurationId','configurationSet','op','optimization','gradient','updates'])
    await assert.rejects(run(model,{...options,configurationSet:[options.configurationSet[0],
      {...local,conditions:{[key]:[]}}]}),/Unrecognized key/);
  local.configurationId=3;
  await assert.rejects(run(model,options),/Unknown configuration/);
  local.configurationId=2;
  configs[1].opticalSubsystems.find(g=>g.id==='sequential').rows[1].radius=100;
  await assert.rejects(run(model,options),e=>e.code==='INVALID_SHAPE'&&e.diagnostic?.configurationKey==='tele');
});

test('transmitted area and throughput are distinct, replayable measurements',async()=>{
  const model=read(input);
  model.surfaces[0].aperture={innerRadiusMm:1,outerRadiusMm:3};
  model.surfaces[0].transmission=.4;
  model.pupilRule={...model.pupilRule,boundary:'transmitted',radialScan:10,radialVariable:'radius'};
  model.geometricChief=true;
  const params={...A,returnRays:true,rayDetail:'intercepts',gradient:{mode:'adRequired',variables:['S1.outerRadius']}};
  const data=await run(model,params);
  const r=data.result,b=r.pupilBoundary;
  assert.equal(b.kind,'transmitted');
  assert.equal(b.radialVariable,'radius');
  assert.equal(b.radialScan,10);
  assert.equal(b.scannedSpokes,1);
  assert.equal(b.integrationTraces,48);
  assert.equal(b.intervals[0].from.edge,'inner');
  assert.deepEqual(b.limitingSurfaceIds,['S1']);
  close(r.throughput,.2);
  close(b.clearFraction,.5);
  close(row(r,'clearAreaMm2').value,8*Math.PI);
  close(row(r,'throughput').derivatives[0],.15);
  close(row(r,'clearFraction').derivatives[0],.375);
  close(r.rays.reduce((v,q)=>v+q.weight,0),.5);
  assert.equal(r.passed,48);
  assert.equal(r.blocked,0);
  assert.match(asCsv('surface',data),/clearAreaMm2,mm\^2,/);
  assert.deepEqual((await invokeSurface(data.conditions.resolved)).result,r);
  const old=await run(model,{...A,pupilRule:{boundary:'fixed'}});
  assert.equal(old.result.pupilBoundary,undefined);
  assert.equal(old.conditions.resolved.pupilRule.radialScan,undefined);
  assert.equal(old.conditions.resolved.pupilRule.radialVariable,undefined);
  assert.notEqual(data.conditions.requestSha256,old.conditions.requestSha256);
  await assert.rejects(run(model,{op:'samplePupil'}),/UNSUPPORTED_SAMPLING/);
  for (const pupilRule of [{boundary:'outerDisk'},{radialScan:2},{radialScan:257},{radialVariable:'other'}])
    await assert.rejects(run(model,{...A,pupilRule}));
});

test('boundaries follow the selected saved configuration without leaking into fixed members',async()=>{
  const {model,options}=cookePair();
  const a=await run(model,{...options,pupilRule:{...options.pupilRule,boundary:'transmitted',radialScan:12,radialVariable:'radius'},
    configurationSet:[options.configurationSet[0],{id:'tele',configurationId:2,conditions:{pupilRule:{boundary:'fixed',rings:4},pupilRadiusMm:2}}]});
  const [one,two]=a.result.configurationSet.map(c=>c.result);
  assert.equal(one.pupilBoundary.radialScan,12);
  assert.equal(one.pupilBoundary.radialVariable,'radius');
  assert.equal(two.pupilBoundary,undefined);
  assert.equal(two.pointCount,80);
  assert.equal(row(a.result,'config.wide.clearAreaMm2').derivatives[1],0);
  assert.ok(Number.isFinite(row(a.result,'config.wide.spotRmsUm').derivatives[0]));
});

test('a centred entrance uses only the selected field and can be replayed independently',async()=>{
  const {centerEntrance,resetEntranceCenter}=await import('../src/analysis/surface-entrance.mjs');
  const model=read('Examples/WO2023090050A1_NIKKOR_Z_28-400mm_f4-8_VR_Estimated.json');
  const config=model.configurations.configurations[0],group=config.opticalSubsystems.find(g=>g.id==='sequential');
  const s=defaultEditorState(config,group).settings;
  Object.assign(s,{fieldNumber:2,originZMm:-10,pupilRule:{...s.pupilRule,domain:'entrance',boundary:'transmitted',
    rings:12,spokes:52,radialVariable:'radius'},wavefront:{reference:{kind:'detector'},sign:'rayMinusChief',remove:['piston']}});
  const calibrated=await centerEntrance(config,group.rows,s,invokeSurface);
  assert.equal(s.pupilPose,undefined);
  assert.equal(calibrated.editor.centerFromStop,true);
  close(calibrated.pupilPose.originMm[1],-4.9792988094,1e-8);
  group.surfaceV1=editorSettings(calibrated);
  const doc=saveSurfaceProject(model);
  const a=await run(doc,{...A,configurationId:config.id});
  assert.equal(a.result.pupilBoundary.arcCount,2);
  assert.equal(a.result.pupilBoundary.reflectedNodes,312);
  close(a.result.waveRms,.9302612224,1e-8);
  const same=await run(doc,{...A,configurationId:config.id,fieldNumber:2});
  assert.equal(a.result.spotRmsUm,same.result.spotRmsUm);
  const axis=await run(doc,{...A,configurationId:config.id,fieldNumber:1});
  assert.equal(axis.conditions.resolved.pupilPose,undefined);
  assert.deepEqual(axis.conditions.resolved.field.xyMm,[0,0]);
  assert.equal(axis.result.pupilBoundary.rotationalSymmetry,true);
  resetEntranceCenter(calibrated);
  assert.equal(calibrated.originZMm,-10);
  assert.equal(calibrated.field,undefined);
  assert.equal(calibrated.pupilPose,undefined);
});

test('XY design variables retain coefficient limits and keep the original lens controls isolated',async()=>{
  const {designVariableOptions,listDesignVariables,getDesignVariableValue,setDesignVariableValue}=
    await import('../optimization/design-variables.ts');
  const {surfaceColumns}=await import('../optimization/spot-jacobian.ts');
  const {primaryTraceRows}=await import('../data/optical-subsystems.ts');
  const doc=cookeXY();
  const {config:c,group:g}=surfaceSource(doc.project??doc,1);
  const first=g.rows[1],original=structuredClone(first.surfaceOriginal);
  const opt=g.surfaceV1.optimization;
  Object.assign(opt.variables[0],{lower:-0.1,upper:0.1,scale:0.02});
  const vars=listDesignVariables(c);
  assert.equal(vars.length,14);
  const shape=vars.find(v=>v.key.startsWith('shape/'));
  assert.equal(decodeURIComponent(shape.key.slice(6)),opt.variables[0].id);
  assert.equal(getDesignVariableValue(c,shape.id),shape.value);
  assert.deepEqual(designVariableOptions(c,shape.id).optimize,{min:-0.1,max:0.1,scale:0.02,scope:'perConfig'});
  assert.equal(setDesignVariableValue(c,shape.id,NaN),false);
  assert.equal(setDesignVariableValue(c,shape.id,0.008),true);
  assert.equal(first.shape.deformations[0].terms[0].a,0.008);
  assert.equal(setDesignVariableValue(c,shape.id,shape.value),true);
  assert.deepEqual(first.surfaceOriginal,original);
  assert.ok(!vars.some(v=>v.blockId===shape.blockId&&v.key==='radius'));
  const project=values=>{
    const changed=structuredClone(c);
    values.forEach((x,i)=>assert.ok(setDesignVariableValue(changed,vars[i].id,x)));
    return {trial:primaryTraceRows(changed)};
  };
  const point=vars.map(v=>v.key==='radius'?-50:v.value);
  const plan=surfaceColumns(vars,point,project(point).trial,'trial',project);
  assert.equal(plan.names.length,14);
  assert.ok(plan.names.includes('pupil.radius'));
  assert.equal(plan.names[vars.indexOf(shape)],opt.variables[0].id);
  vars.forEach(({key},i)=>assert.equal(plan.factors[i],key==='radius'?-1/2500:1));
  // A plane radius cannot use dc/dR. Forward AD must defer that projection.
  const flat=vars.map(v=>v.value);
  assert.equal(surfaceColumns(vars,flat,project(flat).trial,'trial',project),null);
  restoreShape(first);
  const restored=listDesignVariables(c).filter(v=>v.blockId===shape.blockId);
  assert.ok(restored.some(v=>v.key==='radius'));
  assert.ok(!restored.some(v=>v.key.startsWith('shape/')));
});

test('NURBS weights use the logarithmic parameter with fixed first weight in both estimators',async()=>{
  const {surfaceVariables}=await import('../src/analysis/surface-variables.mjs');
  const first={id:1,shape:{kind:'nurbsPatch',points:[[[0,0,0,1],[1,0,0,2]]]}};
  for(const [kind,part,key] of [['patch',first.shape,3],['d1.nurbsHeight',{kind:'nurbsHeight',id:'d1',points:[[[0,1],[0,2]]]},1]]){
    const row=kind==='patch'?first:{id:1,shape:{kind:'graph',base:{kind:'conic',c:0,k:0},deformations:[part]}};
    const settings={optimization:{variables:[0,1].map(i=>({id:'S1.'+kind+'.'+i+'.0.logW'}))}};
    const bindings=()=>Array.from(surfaceVariables(row,1,settings));
    assert.equal(bindings().length,1);
    const [variable]=bindings();
    assert.equal(variable.name,settings.optimization.variables[1].id);
    assert.equal(variable.value,Math.log(2));
    assert.equal(variable.set(1000),false);
    assert.equal(variable.set(-1000),false);
    assert.equal(variable.set(Math.log(3)),true);
    close(part.points[0][1][key],3);
    assert.equal(part.points[0][0][key],1);
    assert.ok(bindings()[0].set(variable.value));
    assert.equal(part.points[0][1][key],2);
  }
});

test('Qcon S6 keeps the outer fields and rejects ray 248 at the real S3 aperture',async()=>{
  const {evaluateSurfaceSpot,surfaceSpotRequest}=await import('../src/analysis/surface-spot.mjs');
  const {invokeSurfaceSync}=await import('../src/analysis/surface-kernel.mjs');
  const {getRefractiveIndex}=await import('../raytracing/core/ray-paraxial.ts');
  const {preloadRustRayTracingWasm}=await import('../rust-wasm/ts/raytracing/rust-raytracing-wasm.ts');
  const kernel=await preloadRustRayTracingWasm();
  const doc=read('Examples/20260802_optimize_qcon_surf.json');
  const {config:c,rows}=surfaceSource(doc.project??doc,1);
  const fields=c.fieldSets?.[0]?.rows??c.object,waves=c.sourceSets?.[0]?.rows??doc.source;
  assert.deepEqual(fields.slice(-2).map(r=>Number(r.yHeightAngle)),[19.47,21.63]);
  assert.deepEqual(waves.map(r=>Number(r.wavelength)),[.475,.55,.625]);
  // Independent sphere/plane intersections and Snell refraction, coefficients zero.
  const reference=[
    [[1128.296120687,939.645764419],[1246.532016593,1107.882412617]],
    [[1129.253447720,940.720159299],[1252.746551554,1111.639544351]],
    [[1124.332217311,936.621945045],[1250.603269617,1109.002191352]],
  ];
  const opts={rayCount:256,ringCount:10,metric:'rms',targetSurfaceIndex:rows.length-1};
  for(const [i,source] of waves.entries())for(const [j,objectRow] of fields.slice(-2).entries()){
    for(const [p,pattern] of ['grid','annular'].entries()){
      const request=surfaceSpotRequest(rows,{...opts,objectRow,wavelength:Number(source.wavelength),pattern},getRefractiveIndex);
      const {result}=invokeSurfaceSync({...request,returnRays:true},kernel);
      assert.equal(result.failed,0);
      assert.equal(result.passed,[[171,227],[146,206]][j][p]);
      assert.equal(result.passed+result.blocked,256);
      close(result.spotRmsUm,reference[i][j][p],1e-6);
      if(i===0&&j===0&&p===1){
        const ray=result.intercepts[248];
        close(ray.offsetMm[0],-1.6273465171553925);
        close(ray.offsetMm[1],-6.602404358497153);
        assert.equal(ray.xyMm,null);
      }
    }
  }
  const single={...opts,objectRow:fields[9],wavelength:.475,pattern:'annular'};
  const variables=[12,13].flatMap(s=>[0,1,2].map(n=>'sequential-s'+s+'.original.qcon.'+n));
  const ad=evaluateSurfaceSpot(rows,{...single,variables},getRefractiveIndex,kernel);
  const h=1e-6;
  for(const i of variables.keys()){
    const shifted=step=>{
      const copy=structuredClone(rows);
      copy[12+Math.floor(i/3)]['coef'+(i%3+1)]=step;
      return evaluateSurfaceSpot(copy,single,getRefractiveIndex,kernel);
    };
    const plus=shifted(h),minus=shifted(-h);
    assert.equal(plus.result.passed,227);
    assert.equal(minus.result.passed,227);
    close(ad.gradient[i],(plus.value-minus.value)/(2*h),5e-5);
  }
});

test('XY annular requirements keep 10 rings, chief and physical clipping across the spectrum',async()=>{
  const {evaluateSurfaceSpot,surfaceSpotRequest}=await import('../src/analysis/surface-spot.mjs');
  const {getRefractiveIndex}=await import('../raytracing/core/ray-paraxial.ts');
  const {preloadRustRayTracingWasm}=await import('../rust-wasm/ts/raytracing/rust-raytracing-wasm.ts');
  const kernel=await preloadRustRayTracingWasm();
  const doc=cookeXY();
  const {config:c,rows,group:g}=surfaceSource(doc.project??doc,1);
  const fields=c.fieldSets[0].rows,waves=c.sourceSets[0].rows;
  const opts={pattern:'annular',rayCount:1024,ringCount:10,metric:'rms',targetSurfaceIndex:rows.length-1};
  let pass=0,blocked=0,sum=0;
  for(const objectRow of fields)for(const {wavelength} of waves){
    const {value,result:r}=evaluateSurfaceSpot(rows,{...opts,objectRow,wavelength},getRefractiveIndex,kernel);
    assert.equal(r.failed,0);
    assert.equal(r.passed+r.blocked,1024);
    assert.equal(value,r.spotRmsUm);
    pass+=r.passed;blocked+=r.blocked;sum+=value*value;
  }
  assert.equal(pass,24141);
  assert.equal(blocked,435);
  close(Math.sqrt(sum/24),2786.276588391508,1e-6);
  const single={...opts,objectRow:fields[7],wavelength:waves[2].wavelength};
  const diameter=evaluateSurfaceSpot(rows,{...single,metric:'diameter'},getRefractiveIndex,kernel);
  assert.equal(diameter.value,diameter.result.diameterUm);
  close(diameter.result.spotRmsUm,2642.25162060360,1e-6);
  const variables=g.surfaceV1.optimization.variables.map(x=>x.id);
  const ad=evaluateSurfaceSpot(rows,{...single,variables},getRefractiveIndex,kernel);
  const shifted=step=>{
    const changed=structuredClone(rows);
    changed[1].shape.deformations[0].terms[0].a+=step;
    return evaluateSurfaceSpot(changed,single,getRefractiveIndex,kernel);
  };
  const h=1e-6,plus=shifted(h),minus=shifted(-h);
  assert.equal(plus.result.activeSetId,minus.result.activeSetId);
  close(ad.gradient[0],(plus.value-minus.value)/(2*h),2e-5);
  assert.throws(()=>surfaceSpotRequest(rows,{...single,targetSurfaceIndex:rows.length},getRefractiveIndex),/target surface/);
});

test('optimizer scores keep pending rows distinct from a measured zero and ignore display metadata',async()=>{
  const {requirementTableScore,requirementInputs}=await import('../optimization/requirement-score.ts');
  const {project}=commonXY({zero:true});
  const rows=project.systemRequirements, projectConfig=project.configurations;
  const key=requirementInputs(projectConfig,rows);
  assert.ok(Number.isNaN(requirementTableScore(rows).score));
  for(const row of rows) Object.assign(row,{current:0,status:'OK',_contribution:0,score:0});
  assert.equal(requirementTableScore(rows).score,0);
  rows[0]._contribution=2;
  rows[2].current=rows[2]._contribution=9;
  assert.equal(requirementTableScore(rows).score,11);
  assert.equal(requirementTableScore(rows,true).score,9);
  assert.equal(requirementTableScore(rows,true).measuredRms,true);
  assert.ok(!requirementTableScore(rows,false).measuredRms);
  assert.ok(!requirementTableScore([...rows,{...rows[2],id:'other'}],true).measuredRms);
  assert.equal(requirementInputs(projectConfig,rows),key);
  rows[2].status='FAIL';
  assert.ok(!requirementTableScore(rows,true).measuredRms);
  assert.ok(Number.isNaN(requirementTableScore(rows).score));
  rows[2].param4='81';
  assert.notEqual(requirementInputs(projectConfig,rows),key);
  rows[2].param4='1024';
  assert.equal(requirementInputs(projectConfig,rows),key);
  projectConfig.configurations[0].opticalSubsystems.find(g=>g.id==='sequential').rows[1].shape.base.c=0;
  assert.notEqual(requirementInputs(projectConfig,rows),key);
});

test('the matrix and optimizer share unrounded weighted limits and pooled RMS',async()=>{
  const {requirementProgress}=await import('../optimization/requirement-snapshot.ts');
  const {requirementTableScore}=await import('../optimization/requirement-score.ts');
  const base={id:'spot',operand:'SPOT_SIZE_ANNULAR',enabled:true,weight:2,op:'<=',target:10};
  const measure=(row,a,b)=>requirementProgress([a,b].map((_,i)=>({
    req:{...base,...row,conditionIndex:i,param1:'1',param2:String(i+1)}
  })),new Float64Array([...a,...b]));
  const upper=measure({},[12,2],[13,3]);
  assert.equal(upper.requirementScore,10);
  assert.equal(upper.requirementSnapshots[0].current,13);
  assert.equal(upper.requirementSnapshots[0].amount,3);
  assert.equal(measure({op:'>='},[7,3],[9,1]).requirementScore,8);
  assert.equal(measure({op:'='},[9,1],[13,3]).requirementScore,8);
  assert.equal(measure({op:'=',target:0},[3,3],[4,4]).requirementScore,2*Math.sqrt(12.5));
  assert.equal(measure({},[8,0],[9,0]).requirementScore,0);
  const failed=measure({},[NaN,NaN],[15,5]);
  assert.equal(failed.requirementSnapshots[0].contribution,null);
  assert.equal(failed.requirementSnapshots[0].ok,false);
  assert.ok(Number.isNaN(failed.requirementScore));
  assert.ok(Number.isNaN(requirementTableScore([{...base,_contribution:null,score:10}]).score));
  const grouped=requirementProgress([
    {req:base},{req:{...base,conditionIndex:1}},{req:base,scenarioWeight:0.25},
    {req:{...base,id:'off',enabled:false}},{req:{...base,id:'zero',weight:0}}
  ],new Float64Array([11,1,14,4,18,8,NaN,NaN,12,2]));
  assert.equal(grouped.requirementSnapshots.length,1);
  assert.equal(grouped.requirementSnapshots[0].result.cells.length,2);
  assert.equal(grouped.requirementScore,12);
  assert.deepEqual(requirementProgress([{req:base}],new Float64Array([2])),{});
  assert.equal(requirementTableScore([{...base,_contribution:12},
    {...base,rowType:'memo',_contribution:11}]).score,grouped.requirementScore);
});

test('only structured optical trial failures permit line search backtracking',async()=>{
  const {rejectedSpotTrial}=await import('../optimization/optimizer-spot-pool.ts');
  for (const code of ['AIM_FAILED','NO_HIT','REFERENCE_UNAVAILABLE','TOTAL_INTERNAL_REFLECTION']) assert.ok(rejectedSpotTrial({diagnostic:{code}}));
  for (const code of ['INVALID_INPUT','UNSUPPORTED_SAMPLING','INVALID_RESPONSE','UNRESOLVED_ROOT']) assert.ok(!rejectedSpotTrial({diagnostic:{code}}));
  assert.ok(!rejectedSpotTrial(new Error('AIM_FAILED')));
  assert.ok(!rejectedSpotTrial(new Error('TOTAL_INTERNAL_REFLECTION')));
});

test('the standard spot, fan and grid analyses use the current surface, including wavelength-specific refractive indices',async()=>{
  const model=commonXY().project;
  const face=model.configurations.configurations[0].opticalSubsystems.find(g=>g.id==='sequential').rows[1];
  const analyze=async(name,parameters)=> (await runSavedAnalysis({op:'calculate',model,conditions:{name,parameters}})).result;
  const grid=()=>analyze('grid-distortion',{gridSize:5});
  const spot=()=>analyze('spot',{rayCount:101,wavelengthMode:'all',ringCount:10,pattern:'annular'});
  const astig=()=>analyze('astigmatism',{pointCount:5,rayCount:65});
  const series=await spot();
  assert.equal(series.series.length,24);
  assert.ok(series.series.every(s=>s.points.length>0 && Number.isFinite(s.rmsUm)));
  // Common Cooke, S1 R=23 + 0.003141592653589793 (x/9)^2 (y/9) mm.
  // Independent Cartesian intersections and tangential wave-vector
  // continuity, using the same launch rays and catalogue indices.
  for (const [i,n,rms] of [[0,101,20.79802546074947],[5,101,28.14362464732822],[23,96,143.02463632739446]]) {
    assert.equal(series.series[i].points.length,n);
    close(series.series[i].rmsUm,rms,1e-4);
  }
  const asym=await grid();
  assert.equal(asym.meta.exactWasmChiefRayCount,25);
  assert.ok(Math.abs(asym.realX[0]-asym.realX[20])>.001);
  const saved=face.shape.deformations[0].terms[0].a;
  face.radius=12345; // the inactive legacy radius is never a trace prescription
  assert.deepEqual((await grid()).realX,asym.realX);
  face.shape.deformations[0].terms[0].a=0;
  const base=await grid();
  assert.ok(Math.abs(base.realX[0]-base.realX[20])<1e-7);
  const baseSpot=await spot(),baseFan=await astig();
  const beam=await analysisBeam(model,null,{rayCount:101,wavelengthMode:'all',ringCount:10,pattern:'annular'});
  assert.ok(Math.abs(baseSpot.series[5].rmsUm-series.series[5].rmsUm)>.01);
  face.shape.deformations[0].terms[0].a=saved;
  assert.deepEqual((await grid()).realX,asym.realX);
  face.surfType='Spherical';face.radius=23;delete face.shape;
  // New surfaces resolve the rim from inside at a tighter tolerance. Test
  // geometric equivalence on identical rays, including all marginal rays.
  const {runNativeSpotRaytrace}=await import('../src/desktop/ipc/client.ts');
  const {primaryTraceRows}=await import('../data/optical-subsystems.ts');
  const {designConfigurations}=await import('../src/analysis/configurations.mjs');
  const rows=primaryTraceRows(designConfigurations(model)[0]);
  assert.equal(rows[1].shape,undefined);
  const sphereSpot=await runNativeSpotRaytrace({...beam,opticalSystemRows:rows});
  const sphereFan=await astig(),sphereGrid=await grid();
  assert.equal(sphereSpot.series.length,24);
  for(const [i,s] of sphereSpot.series.entries()){
    assert.equal(baseSpot.series[i].points.length,s.points.length);
    close(baseSpot.series[i].rmsUm,s.rmsUm,1e-4);
  }
  for(const [i,d] of sphereFan.data.entries())for(const field of ['sagittalDeviation','meridionalDeviation']){
    assert.ok(Number.isFinite(baseFan.data[i][field])&&Number.isFinite(d[field]));
    close(baseFan.data[i][field],d[field],1e-6);
  }
  for(const [i,x] of sphereGrid.realX.entries())close(base.realX[i],x,1e-5);
});

const analysisBeam = async (model, objectRows, sampling) => {
  const {designConfigurations}=await import('../src/analysis/configurations.mjs');
  const {primaryTraceRows}=await import('../data/optical-subsystems.ts');
  const {prepareSpotSeries}=await import('../evaluation/spot-input.ts');
  const c=designConfigurations(model)[0];
  const req={opticalSystemRows:primaryTraceRows(c),objectRows:objectRows??c.object,sourceRows:c.source,...sampling};
  return {...req,raySeries:await prepareSpotSeries(req)};
};

test('off-axis grids preserve the solved image height and clip the final ray, not the Newton trial',async()=>{
  const {selectPrescription}=await import('../src/analysis/surface-presets.mjs');
  const {runNativeSpotRaytrace}=await import('../src/desktop/ipc/client.ts');
  const {preloadRustRayTracingWasm}=await import('../rust-wasm/ts/raytracing/rust-raytracing-wasm.ts');
  await preloadRustRayTracingWasm();
  const model=commonXY();
  const group=model.project.configurations.configurations[0].opticalSubsystems.find(g=>g.id==='sequential');
  const face=group.rows[1];
  face.surfType='Spherical';
  delete face.shape;
  delete group.surfaceV1;
  selectPrescription(face,1,'Plane',undefined);
  // Independent solution on S1, followed by physical clipping at S1..S7.
  // The same 1024-point grid includes the centre, so the last shell is partial.
  const expected=[
    [0,21.633,786],[0,-21.633,786],[21.633,0,787],[-21.633,0,787],[0,0,796],
    [-21.633,21.633,424],[-21.633,-21.633,424],
  ];
  const fields=expected.map(([x,y])=>({position:'ImageHeight',xHeightAngle:x,yHeightAngle:y}));
  const beam=await analysisBeam(model,fields,{wavelengthUm:.5875618,wavelengthMode:'primary',pattern:'grid',rayCount:1024});
  const result=await runNativeSpotRaytrace(beam);
  assert.equal(result.series.length,expected.length);
  for (const [i,series] of result.series.entries()) {
    const [x,y,hits]=expected[i];
    assert.equal(series.points.length,hits);
    close(series.chiefPointUm.xUm,x*1000,.002);
    close(series.chiefPointUm.yUm,y*1000,.002);
    assert.ok(Number.isFinite(series.rmsUm));
  }
});

test('a Biconic spot has the same launch rays after a different prescription',async()=>{
  const {selectPrescription}=await import('../src/analysis/surface-presets.mjs');
  const {clearRayRendererCaches}=await import('../optical/ray-renderer.ts');
  const {preloadRustRayTracingWasm}=await import('../rust-wasm/ts/raytracing/rust-raytracing-wasm.ts');
  await preloadRustRayTracingWasm();
  const make=label=>{
    const model=commonXY();
    const group=model.project.configurations.configurations[0].opticalSubsystems.find(g=>g.id==='sequential');
    const face=group.rows[1];
    face.surfType='Spherical';
    delete face.shape;
    delete group.surfaceV1;
    selectPrescription(face,1,label,undefined);
    if(label==='Biconic') Object.assign(face.shape.base,{cx:1/25,cy:1/24});
    if(label==='Conic') face.shape.base.k=-.23;
    return model;
  };
  const sample=async label=>{
    clearRayRendererCaches();
    const beam=await analysisBeam(make(label),null,{rayCount:101,wavelengthMode:'all',pattern:'annular',ringCount:10});
    return beam.raySeries.map(s=>[s.rays[0].startP,s.rays[0].dir,s.rays.at(-1).startP]);
  };
  try {
    const first=await sample('Biconic');
    await sample('Plane');
    await sample('Conic');
    assert.deepEqual(await sample('Biconic'),first);
  } finally {
    clearRayRendererCaches();
  }
});

test('XY, Biconic and a rear NURBS correction keep directional pupils in requirements and saved analyses',async()=>{
  const {selectPrescription}=await import('../src/analysis/surface-presets.mjs');
  const {requirementParaxialMetrics}=await import('../raytracing/core/ray-paraxial.ts');
  const {designConfigurations}=await import('../src/analysis/configurations.mjs');
  const {primaryTraceRows}=await import('../data/optical-subsystems.ts');
  const model=commonXY();
  const group=model.project.configurations.configurations[0].opticalSubsystems.find(g=>g.id==='sequential');
  selectPrescription(group.rows[3],3,'Biconic',group.surfaceV1);
  Object.assign(group.rows[3].shape.base,{cx:-1/32,cy:-1/32.5,kx:-.06,ky:-.03});
  selectPrescription(group.rows[6],6,'NURBS H',group.surfaceV1);
  group.rows[6].shape.deformations[0].points[3][3][0]=.004;
  const {result}=await runSavedAnalysis({op:'calculate',model,conditions:{name:'paraxial',parameters:{}}});
  const rows=primaryTraceRows(designConfigurations(model)[0]);
  // Independent reduced-angle matrices at 587.5618 nm. The estimated
  // entrance diameter is the physical stop diameter divided by |A|.
  for (const [section,reported,efl,pupil,fno] of [
    ['average',result.metrics,51.25650550419639,10.83608994626477,4.730166116964048],
    ['sagittal',result.axisMetrics.x,51.52228769054014,10.83007827748148,4.757332899215349],
    ['tangential',result.axisMetrics.y,50.99345136586623,10.842108292789964,4.703278180663168],
  ]) {
    for (const metrics of [reported,requirementParaxialMetrics(rows,.5875618,section)]) {
      close(metrics.EFL,efl,1e-8);
      close(metrics.ENPD,pupil,1e-8);
      close(metrics.FNO_IMG,fno,1e-9);
    }
  }
  rows[3].decenterY=.02;
  assert.throws(()=>requirementParaxialMetrics(rows,.5875618),/decentered first-order/);
});

test('the image-height solution for a special surface is independent of prior field order',async()=>{
  const {preloadRustRayTracingWasm}=await import('../rust-wasm/ts/raytracing/rust-raytracing-wasm.ts');
  const {designConfigurations}=await import('../src/analysis/configurations.mjs');
  const {primaryTraceRows}=await import('../data/optical-subsystems.ts');
  const {clearRayRendererCaches,convertImageHeightToEffectiveObject}=await import('../optical/ray-renderer.ts');
  await preloadRustRayTracingWasm();
  const config=designConfigurations(commonXY())[0];
  const rows=primaryTraceRows(config);
  const fields=config.object;
  try {
    for (const w of [0.4861327,0.5875618,0.6562725]) {
      const aim=field=>{
        const result=convertImageHeightToEffectiveObject(field,rows,w,'infinite',{validationTraceBackend:'rust'});
        return [result.xHeightAngle,result.yHeightAngle,result.__cooptImageHeightSolve.hit.y];
      };
      clearRayRendererCaches();
      const alone=aim(fields.at(-1));
      close(alone[2],21.633,1e-6);
      clearRayRendererCaches();
      assert.deepEqual(fields.map(aim).at(-1),alone);
      clearRayRendererCaches();
      for (const i of [2,5,0,6,3]) aim(fields[i]);
      assert.deepEqual(aim(fields.at(-1)),alone);
    }
  } finally {
    clearRayRendererCaches();
  }
});

test('PSF-only scaling uses the physical image-height field or the supplied detector',async()=>{
  const {imageHeightPsfExtent}=await import('../src/app/multi-field-psf-model.ts');
  const model=cookeXY().project;
  const rows=model.configurations.configurations[0].object;
  const extent=imageHeightPsfExtent(rows);
  close(extent.widthMm,21.633*Math.SQRT2);
  close(extent.maxYmm,21.633/Math.SQRT2);
  assert.equal(imageHeightPsfExtent([rows[0]]),null);
  assert.equal(imageHeightPsfExtent([{position:'Angle',yHeightAngle:17}]),null);
  assert.deepEqual(imageHeightPsfExtent(rows,36,24),
    {widthMm:36,heightMm:24,minXmm:-18,maxXmm:18,minYmm:-12,maxYmm:12});
});

test('every selectable special face reaches the standard geometric and wavefront plots',async()=>{
  const {selectPrescription,specialTypes}=await import('../src/analysis/surface-presets.mjs');
  for (const label of specialTypes) {
    const model=commonXY().project;
    const group=model.configurations.configurations[0].opticalSubsystems.find(g=>g.id==='sequential');
    const face=group.rows[1];
    face.surfType='Spherical';
    delete face.shape;
    delete group.surfaceV1;
    selectPrescription(face,1,label,undefined);
    const {base,deformations,points}=face.shape;
    const d=deformations?.[0];
    // A nonzero shape must survive modelling, aiming and propagation.
    if (base?.kind==='biconic') Object.assign(base,{cx:1/25,cy:1/24});
    if (base?.kind==='toroidalY') Object.assign(base,{a:1/24,b:1/25});
    if (base?.kind==='conic'&&!d) base.k=-0.23;
    if (d?.terms?.length) d.terms[0].a=d.kind==='radial'?1.5e-6:0.006;
    if (d?.points) d.points[3][3][0]=0.025;
    if (points) points[3][3][2]=0.025;
    const calculate=async(name,parameters)=>(await runSavedAnalysis({op:'calculate',model,conditions:{name,parameters}})).result;
    const spot=await calculate('spot',{rayCount:101,wavelengthMode:'all',ringCount:10,pattern:'annular'});
    assert.equal(spot.series.length,24,label);
    assert.ok(spot.series.every(s=>s.points.length>0 && Number.isFinite(s.rmsUm)),label);
    const map=await calculate('opd-map',{objectIndex:2,wavelengthUm:.5875618,gridSize:17});
    assert.ok(map.hitCount>0 && Number.isFinite(map.displayOpdGrid[9][10]),label);
  }
});

test('classical Seidel reports apply only to exact spherical equivalents of new surfaces',async()=>{
  const model=commonXY().project;
  const face=model.configurations.configurations[0].opticalSubsystems.find(g=>g.id==='sequential').rows[1];
  const compute=async()=> (await runSavedAnalysis({op:'calculate',model,conditions:{name:'seidel',parameters:{}}})).result.totals;
  await assert.rejects(compute,/classical Seidel/);
  face.radius=12345;
  face.shape.deformations[0].terms[0].a=0;
  const exact=await compute();
  assert.equal(face.radius,12345);
  assert.ok(Number.isFinite(exact.I));
  face.shape.base.k=-0.4;
  await assert.rejects(compute,/classical Seidel/);
  face.surfType='Spherical';face.radius=23;delete face.shape;
  assert.deepEqual(await compute(),exact);
});

test('off-axis NURBS XYZ image-height fields keep their detector scale and both fan directions',async()=>{
  const {selectPrescription}=await import('../src/analysis/surface-presets.mjs');
  const model=commonXY().project;
  const g=model.configurations.configurations[0].opticalSubsystems.find(g=>g.id==='sequential');
  selectPrescription(g.rows[1],1,'NURBS XYZ',g.surfaceV1);
  g.rows[1].shape.points[3][3][2]=.025;
  const {result}=await runSavedAnalysis({op:'calculate',model,conditions:{name:'astigmatism',parameters:{pointCount:5,rayCount:65}}});
  assert.equal(result.data.length,15);
  assert.ok(result.data.every(d=>Number.isFinite(d.sagittalDeviation)&&Number.isFinite(d.meridionalDeviation)));
  assert.ok(result.data[0].sagittalDeviation>10);
});

test('sensitivity studies can vary fixed XY terms without changing V or restoring an inactive radius',async()=>{
  const {listToleranceCandidates,getToleranceVariableValue,setToleranceVariableValue}=await import('../analysis/tolerance-study.ts');
  const sys=commonXY().project.configurations;
  const group=sys.configurations[0].opticalSubsystems.find(g=>g.id==='sequential');
  delete group.surfaceV1;
  const p=listToleranceCandidates(sys).find(c=>c.label.endsWith('.d1.xy.2.1'));
  assert.equal(p.unit,'mm');
  const initial=getToleranceVariableValue(sys,p.configId,p.id);
  close(initial,.003141592653589793);
  assert.equal(setToleranceVariableValue(sys,p.configId,p.id,initial+.001),true);
  assert.equal(group.rows[1].shape.deformations[0].terms[0].a,initial+.001);
  assert.equal(group.rows[1].radius,23);
  assert.equal(group.surfaceV1,undefined);
  assert.equal(getToleranceVariableValue(sys,p.configId,p.id+'-bad'),null);
  assert.equal(setToleranceVariableValue(sys,p.configId,p.id+'-bad',2),false);
});

test('SAG rows, axes and CLI CSV use the saved clear aperture and full-precision heights', async()=>{
  const project=read(cooke);
  const face=project.configurations.configurations[0].opticalSubsystems.find(g=>g.id==='sequential').rows[1];
  const q={op:'sagMap',surfaceIndex:1,gridSize:33};
  const saved=await runLocal('surface',cooke,q);
  const r=saved.result;
  assert.equal(r.sagMm.length,33**2);
  assert.equal(r.xMm[32],9);
  assert.equal(r.yMm[16],0);
  assert.equal(r.sagMm[0],null);
  assert.equal(r.sagMm[16],0);
  assert.equal(r.sagMm[16*33+16],0);
  assert.equal(r.minMm,0);
  assert.equal(r.maxMm,0);
  assert.equal(r.invalidIndices.length,0);
  assert.deepEqual((await invokeSurface(saved.conditions.resolved)).result,r);
  const lines=asCsv('surface',saved).trimEnd().split(/\r?\n/);
  assert.equal(lines.length,1090);
  assert.match(lines[0],/^surfaceId,xMm,yMm,sagMm,status,/);
  assert.match(lines[1],/,-9,-9,,outside,/);
  assert.match(lines[17],/,0,-9,0,ok,/);
  await assert.rejects(run(project,{...q,gridSize:32}),/odd/);
  await assert.rejects(run(project,{...q,surfaceIndex:500}),/surface/);
  const direct=await runLocal('surface',input,{...q,radiusMm:4});
  close(direct.result.sagMm[16],0.02*16+0.00001*256);
  const m=read(input);
  const {controlNet}=await import('../src/analysis/surface-net.mjs');
  const patch=controlNet('nurbsPatch',9);
  for (const p of patch.points.flat()) p[2]=0.12*p[0]-0.07*p[1]+0.1;
  m.surfaces[0].shape=patch;
  m.surfaces[0].aperture={outerRadiusMm:9};
  const z=(await run(m,{...q,surfaceId:'S1'})).result;
  assert.equal(z.invalidIndices.length,0);
  assert.equal(z.validCount,r.validCount);
  for (const [k,h] of z.sagMm.entries()) {
    if(h==null)continue;
    close(h,0.12*z.xMm[k%33]-0.07*z.yMm[Math.floor(k/33)]+0.1);
  }
  assert.equal(face.semidia,9);
});

test('SAG of the Cooke NURBS height correction includes its base, aperture and constant term',async()=>{
  const {selectPrescription}=await import('../src/analysis/surface-presets.mjs');
  const model=read(cooke);
  const face=model.configurations.configurations[0].opticalSubsystems.find(g=>g.id==='sequential').rows[1];
  selectPrescription(face,1,'NURBS H');
  face.shape.base.c=1/23;
  const points=face.shape.deformations[0].points;
  for(const row of points)for(const p of row)p[0]=0.025;
  points[2][2][0]+=0.65;
  const q={op:'sagMap',surfaceIndex:1,gridSize:65};
  const {result:r}=await run(model,q);
  close(r.sagMm[32*65+32],0.025+0.65*(15/32)**2);
  close(r.sagMm[32*65+64],0.025+23-Math.sqrt(529-81));
  close(r.sagMm[32],r.sagMm[32*65+64]);
  assert.ok(r.sagMm[32*65+16]>r.sagMm[32*65+48]);
  const request={op:'sagMap',surfaceId:r.surfaceId,sectionYMm:[-9,0,9]};
  const section=await run(model,request);
  const {surfaceRows}=await import('../src/analysis/surface-csv.mjs');
  const csv=[...surfaceRows({...section,conditions:{},model:{}})];
  assert.deepEqual(csv.map(k=>k.xMm),[0,0,0]);
  assert.deepEqual(csv.map(k=>k.yMm),request.sectionYMm);
  [32,32*65+32,64*65+32].forEach((j,i)=>close(csv[i].sagMm,r.sagMm[j]));
  const same=await run(model,{op:'sagMap',surfaceId:r.surfaceId});
  assert.deepEqual(r,same.result);
});

test('zonePower uses the selected surface and wavelength, splits area at joins and exports valid samples',async()=>{
  const model=zoneLens();
  const q={op:'zonePower',powerMode:'surface',surfaceIndex:1,wavelengthNm:587.5618};
  const data=await run(model,{...q,gradient:{mode:'adRequired',
    variables:['demo-s1.base.zone.z1.c','demo-s1.base.zone.z2.c']}});
  const mean=row(data.result,'meanDptr');
  assert.equal(data.conditions.units.power,'D');
  assert.deepEqual(data.result.joinsMm,[1.5]);
  close(mean.value,21.5);
  close(mean.derivatives[0],250*(nd-1));
  close(mean.derivatives[1],750*(nd-1));
  close(row(data.result,'spreadDptr').value,Math.sqrt(.75));
  const height=await run(model,{...q,powerMode:'system',innerMm:1.5,rings:32});
  // Independent Snell calculation in the meridional plane. Simpson quadrature
  // in r² checks the mean without using the Rust ray or quadrature routines.
  const inner=(nd-1)*1000/20,outer=(nd-1)*1000/22;
  const sag=(R,r)=>R-Math.sqrt(R*R-r*r);
  const offset=sag(inner,1.5)-sag(outer,1.5);
  const snell=r=>{
    const theta=Math.asin(r/(nd*outer))-Math.asin(r/outer);
    const y=r+(2-offset-sag(outer,r))*Math.tan(theta);
    return -1000*Math.tan(Math.asin(nd*Math.sin(theta)))/y;
  };
  let sum=0;
  for(let i=0;i<=128;i++)sum+=(i===0||i===128?1:i%2===0?2:4)*snell(Math.sqrt(2.25+6.75*i/128));
  close(sum/384,22.72833850476646,1e-10);
  close(row(height.result,'meanDptr').value,sum/384,1e-8);
  const shifted=await run(model,{...q,powerReference:'paraxial',innerMm:1.5});
  close(row(shifted.result,'meanDptr').value,2);
  const c=await run(model,{...q,innerMm:1.5,fit:{targetDptr:23}});
  close(c.result.curvature,23/(1000*(nd-1)));
  const profile=await run(model,{...q,profileSamples:5});
  const lines=[...surfaceRows(profile)];
  assert.equal(lines.length,6);
  close(lines[0].powerDptr,20);
  close(lines[5].powerDptr,22);
  assert.match(asCsv('surface',profile),/^surfaceId,powerMode,powerReference,wavelengthNm,radiusMm,powerDptr,status,/);
  assert.equal(lines[5].status,'ok');
  const blue=await run(model,{...q,wavelengthNm:486.1327});
  assert.ok(row(blue.result,'meanDptr').value>mean.value);
  await assert.rejects(run(model,{...q,powerMode:undefined}),/powerMode/);
  await assert.rejects(run(model,{...q,fieldNumber:1}),/monochromatic/);
  await assert.rejects(run(model,{...q,outerMm:3.1}),/clear radius/);
  await assert.rejects(run(model,{...q,fit:{targetDptr:22}}),/one zone/);
  await assert.rejects(run(model,{...q,profileSamples:30,fit:{targetDptr:22}}),/separately/);
});

test('zone point targets match the spherical plot without cancelling opposite power errors',async()=>{
  const model=zoneLens();
  for (const powerMode of ['surface','lens','system']) {
    const query={op:'zonePower',powerMode,surfaceIndex:1,wavelengthNm:587.5618};
    const goal=(relation,targetDptr=21.5)=>({pointTarget:{relation,targetDptr,includeSamples:true}});
    const sample=async params=>(await run(model,{...query,...params})).result;
    const whole=await sample(goal('='));
    const values=whole.rows.slice(1).map(r=>r.value);
    assert.equal(whole.samples,130);
    assert.equal(whole.radiiMm.length,values.length);
    assert.equal(whole.measure,'pointwise');
    const lower=Math.min(...values),upper=Math.max(...values);
    close(row(await sample(goal('>=')),'zoneDptr').value,lower);
    close(row(await sample(goal('<=')),'zoneDptr').value,upper);
    close(row(whole,'zoneDptr').value,21.5-lower>upper-21.5?lower:upper);
    if(powerMode==='surface'){
      close(row(await sample({}),'meanDptr').value,21.5);
      close(row(whole,'zoneDptr').value,20);
      close(row(await sample(goal('=',20.5)),'zoneDptr').value,22);
    }
    for (const zoneId of ['z1','z2']){
      const check=await sample({...goal('='),zoneId});
      const plot=await sample({zoneId,profileSamples:65});
      for(const [i,{powerDptr,radiusMm}] of plot.points.entries()){
        close(check.radiiMm[i],radiusMm,1e-12);
        close(check.rows[i+1].value,powerDptr,1e-10);
      }
    }
  }
});

test('multi-zone aperture and moving joins have unique variables, bounds and area derivatives',async()=>{
  const {listDesignVariables,setDesignVariableValue,designVariableOptions}=await import('../optimization/design-variables.ts');
  const model=read('Examples/Multi-zone Asphere Optimization Start.json');
  const config=model.project.configurations.configurations[0],rows=config.opticalSubsystems[0].rows;
  rows[1].lensCellControls={semidia:{mode:'V'}};
  const params=listDesignVariables(config);
  assert.equal(params.length,6);
  assert.ok(params.some(p=>decodeURIComponent(p.id).endsWith('zone.z2.k')));
  const join=params.find(p=>p.id.endsWith('innerMm')).id;
  const rim=params.find(p=>p.id.endsWith('semidia')).id;
  const bounds=designVariableOptions(config,join).optimize;
  assert.equal(bounds.min,.6);
  assert.equal(bounds.max,2.4);
  assert.ok(designVariableOptions(config,rim).optimize.min>1.2);
  for(const bad of [0,3,4])assert.equal(setDesignVariableValue(config,join,bad),false);
  assert.equal(setDesignVariableValue(config,rim,1.2),false);
  assert.equal(setDesignVariableValue(config,join,1.5),true);
  const q={op:'zonePower',powerMode:'surface',surfaceIndex:1,
    gradient:{mode:'adRequired',variables:['demo-s1.base.zone.z2.innerMm','demo-s1.outerRadius']}};
  const value=async opts=>row((await run(model,opts)).result,'meanDptr');
  const c=rows[1].shape.base.zones[1].c;
  // k=-1 gives F(r) = (nd-1)*1000*c / sqrt(1+c² r²).
  const power=r=>(nd-1)*1000*c/Math.hypot(1,c*r);
  const annulus=2*(nd-1)*1000*c/(Math.hypot(1,c*1.5)+Math.hypot(1,c*3));
  const mean=19.5*.25+annulus*.75;
  const whole=await value(q);
  close(whole.value,mean,1e-9);
  close(whole.derivatives[0],(19.5-power(1.5))/3,1e-9);
  close(whole.derivatives[1],2*(power(3)-mean)/3,1e-9);
  close((await value({...q,zoneId:'z2'})).value,annulus,1e-9);
  await assert.rejects(run(model,{...q,zoneId:'z3'}),/Missing zone ID/);
  await assert.rejects(run(model,{...q,zoneId:'z2',innerMm:1.5}),/zone ID/);
  await assert.rejects(run(model,{...q,innerMm:1.5}),/NONSMOOTH_ZONE_LIMIT/);
});

test('multi-zone scalar lens, image and defocus powers follow saved distances and distinguish the back vertex',async()=>{
  const model=zoneLens();
  const scalar=async(powerMode,id,extra={})=>row((await run(model,{op:'zonePower',powerMode,...extra})).result,id).value;
  close(await scalar('equivalent','equivalentDptr',{surfaceIndex:1}),20);
  close(await scalar('image','imageDptr'),1000/46);
  close(await scalar('defocus','defocusDptr'),1000/46-1000/(50-2/nd));
  close(await scalar('lens','meanDptr',{surfaceIndex:1,zoneId:'z2'}),22.72833850476646,1e-8);
  await assert.rejects(scalar('equivalent','equivalentDptr',{surfaceIndex:2}),/front surface/);
  model.project.configurations.configurations[0].opticalSubsystems[0].rows[2].thickness=50-2/nd;
  close(await scalar('defocus','defocusDptr'),0);
});

test('stop role takes precedence over free text, with an exact legacy fallback for display',async()=>{
  const {firstStopIndex,stopIndices}=await import('../src/analysis/surface-contract.mjs');
  const rows=[{}, {comment:'L2 → STOP'}, {comment:'絞り位置'}, {comment:'STOP'}, {object:'', 'object type':'Stop'},{}];
  assert.deepEqual(stopIndices(rows),[4]);
  assert.equal(firstStopIndex(rows),4);
  rows[4]={};
  assert.deepEqual(stopIndices(rows),[]);
  assert.equal(firstStopIndex(rows),3);
  rows[3]={comment:'stop screw'};
  assert.equal(firstStopIndex(rows),-1);
  rows[1].surfType='Aperture Stop';
  assert.equal(firstStopIndex(rows),1);
  rows[4].stop=true;
  assert.deepEqual(stopIndices(rows),[4]);
});

test('axial real entrance diameter is the S1 span for both stop rims, independent of field rows',async()=>{
  const model=read(cooke);
  const config=model.configurations.configurations[0];
  // Compute the physical rim from a chosen incoming height and Snell's law
  // at one spherical interface. No paraxial approximations or inverse aiming.
  const h=5, R=20, t=8, n=1.5;
  const sag=R-Math.sqrt(R*R-h*h);
  const stop=h-(t-sag)*Math.tan(Math.asin(h/R)-Math.asin(h/(n*R)));
  const rows=[['Object','AIR','INF',15],['','1.5',t,8],['Stop','1.5',4,stop],['Image','AIR',0,15]]
    .map(([kind,material,thickness,semidia],id)=>({id,'object type':kind,material,thickness,semidia,
      radius:id===1?R:'INF',surfType:'Spherical',comment:id===1?'L2 → STOP':''}));
  config.opticalSubsystems[0].rows=rows;
  config.object=config.fieldSets[0].rows=model.object=[{position:'Angle',xHeightAngle:0,yHeightAngle:10}];
  const q={op:'entrancePupilDiameter',wavelengthNm:587.5618};
  const {result,conditions}=await run(model,q);
  close(row(result,'upperYMm').value,h,1e-8);
  close(row(result,'lowerYMm').value,-h,1e-8);
  close(row(result,'diameterMm').value,2*h,1e-8);
  assert.equal(conditions.resolved.stopSurfaceId,'S2');
  assert.deepEqual(conditions.resolved.field.direction,[0,0,1]);
  await assert.rejects(run(model,{...q,fieldNumber:1}),/entrancePupilDiameter/);
  await assert.rejects(run(model,{...q,stopXY:[0,0]}),/entrancePupilDiameter/);
  rows[0].thickness=100;
  await assert.rejects(run(model,q),/infinity/);
  rows[0].thickness='INF';
  rows[1].stop=true;
  await assert.rejects(run(model,q),/one physical stop/);
  delete rows[1].stop;
  rows[1].semidia=h-0.1;
  await assert.rejects(run(model,q),/BLOCKED_RAY/);
  rows[2]['object type']='';
  await assert.rejects(run(model,q),/physical stop/);
});

test('physical-stop ray coordinates use real Snell angles at each wavelength and fail on clipping',async()=>{
  const model=read(cooke);
  const config=model.configurations.configurations[0];
  const rows=[['Object','AIR','INF',15],['','N-BK7',8,8],['Stop','N-BK7',4,4],['Image','AIR',0,15]]
    .map(([kind,material,thickness,semidia],id)=>({id,'object type':kind,material,thickness,semidia,radius:'INF',surfType:'Spherical'}));
  config.opticalSubsystems[0].rows=rows;
  config.object=config.fieldSets[0].rows=model.object=[{position:'Angle',xHeightAngle:0,yHeightAngle:0},{position:'Angle',xHeightAngle:0,yHeightAngle:10}];
  const q={op:'rayCoordinate',surfaceIndex:1,fieldNumber:2,wavelengthNm:587.5618,stopXY:[0,1]};
  // Fixed N-BK7 indices, rounded to five decimal places.
  for (const [wave,n] of [[587.5618,1.51680],[486.1327,1.52238]]) {
    const {result,conditions}=await run(model,{...q,wavelengthNm:wave});
    const direction=Math.asin(Math.sin(Math.PI/18)/n);
    close(row(result,'yMm').value,4-8*Math.tan(direction),5e-6);
    close(row(result,'stopYMm').value,4);
    assert.ok(result.stopMissMm<1e-10);
    assert.equal(conditions.resolved.pupilRule.domain,'stop');
  }
  const get=async extra=>row((await run(model,{...q,fieldNumber:1,...extra})).result,'yMm').value;
  close(await get({stopXY:[0,-1]}),-4);
  close(await get({stopXY:[0,0]}),0);
  close(await get({stopXY:[0.6,0.8],surfaceIndex:2}),3.2);
  await assert.rejects(()=>get({stopXY:[0.1,1]}),/stop coordinates/);
  await assert.rejects(()=>get({fieldNumber:10}),/field number/);
  await assert.rejects(()=>get({pupilRadiusMm:2}),/rayCoordinate/);
  rows[1].semidia=2;
  await assert.rejects(()=>get({}),/BLOCKED_RAY/);
  rows[2]['object type']='';
  await assert.rejects(()=>get({}),/physical stop/);
});
