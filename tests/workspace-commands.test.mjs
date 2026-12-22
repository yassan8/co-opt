import { after, test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmdirSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
import { workspaceCases, verifyAnalysis, verifyExecution } from '../diagnostics/ci/workspace-cases.mjs';
import { runLocal } from '../tools/local/model.mjs';
import { calculators } from '../src/analysis/calculator-schema.mjs';

mkdirSync('.tmp',{recursive:true});
const dir=mkdtempSync(resolve('.tmp','analysis-'));
const file=join(dir,'singlet.json');
execFileSync(process.execPath,['--import','tsx','diagnostics/web-commands-fixture.mjs',dir],{windowsHide:true});
const original=readFileSync(file);
after(()=>{
  assert.ok(readFileSync(file).equals(original),'The original lens was modified.');
  unlinkSync(file);
  rmdirSync(dir);
});
const catalog=await runLocal('catalog');
const number=(v,key)=>assert.ok(Number.isFinite(v),key+' returned '+v);
const close=(a,b,tol,name)=>assert.ok(Math.abs(a-b)<=tol,name+' '+a+' vs '+b);

test('Every saved calculator returns a numerical optical result, including the 1 degree field',async()=>{
  const info=await runLocal('inspect',file);
  assert.equal(info.configurations[0].fieldCount,2);
  assert.equal(info.configurations[0].wavelengthsNm.length,3);
  const n=16;const matrix=Array.from({length:n},(_,i)=>Array.from({length:n},(_,j)=>+(i===n/2&&j===n/2)));
  const opd={gridSize:17,wavelengthUm:.5875618,objectIndex:0};
  const mtf={steps:3,wavelengths:[.5875618],samplingSize:32,zeroPadTo:64,pixelSizeUm:2,method:'legacy-otf-axis'};
  const opts={spot:{rayCount:128,wavelengthMode:'primary'},'spherical-aberration':{rayCount:65},astigmatism:{pointCount:5,rayCount:65},'opd-map':opd,'opd-rms':opd,psf:{gridOpd:matrix,pupilMask:matrix.map(row=>row.map(()=>true)),wavelengthUm:.5875618,zeroPadTo:64},mtf:{psfData:matrix,pixelSizeUm:2,directEvalOnly:true,sampleFrequenciesLpmm:[0,20],method:'legacy-otf-axis'},'through-focus-mtf':mtf,'field-mtf':{...mtf,fieldMin:0,fieldMax:1},distortion:{fieldSamples:[0,1]},'grid-distortion':{gridSize:5},'lateral-color':{fieldSamples:[0,1],wavelengths:[.4861327,.5875618,.6562725]}};
  opts['angular-psf']={gridSize:32,wavelengths:[.5875618],objectIndex:0};
  opts['angular-mtf']={...opts['angular-psf'],method:'geometric',frequenciesCyclesPerMrad:[0,0.1]};
  const checks={
    'angular-psf':r=>r.pixelSizeMrad,'angular-mtf':r=>r.tangential[1],
    spot:r=>r.series[1].rmsUm,
    'spherical-aberration':r=>r.meridionalData[0].points[0].longitudinalAberration,
    'chief-ray-angle':r=>r.chiefRayAngleDeg,paraxial:r=>r.metrics.EFL,seidel:r=>r.totals.I,
    astigmatism:r=>r.data[0].sagittalDeviation,
    transverse:r=>r.meridionalData[0].points[0].transverseAberration,
    'transverse-rms':r=>r.rmsUm,'opd-map':r=>r.displayOpdGrid[8][8],'opd-rms':r=>r.rmsWaves,
    psf:r=>r.metrics.fwhm.average,mtf:r=>r.sampledMtfTangential[1],
    'through-focus-mtf':r=>r.series[0].mtfTangential[1],'field-mtf':r=>r.series[0].sagittalFirst[0],
    distortion:r=>r.distortionPercent[1],'grid-distortion':r=>r.realX[0],
    'lateral-color':r=>r.dataByWavelength.find(d=>d.wavelength===.5875618).imageHeights[1],
  };
  const result={};
  assert.deepEqual(Object.keys(checks).sort(),Object.keys(calculators).sort());
  assert.deepEqual(catalog.calculators,Object.keys(calculators));
  for(const name of Object.keys(calculators)){
    const response=await runLocal('calculate',file,{ name,parameters:opts[name] });
    assert.equal(response.model.documentSha256,info.documentSha256);
    number(checks[name](response.result),name);
    result[name]=response.result;
  }
  close(result.paraxial.metrics.EFL,49.2129957616001,1e-8,'EFL (mm)');
  close(result.spot.series[1].chiefPointUm.yUm/1000,checks['lateral-color'](result['lateral-color']),1e-8,'chief image height (mm)');
  close(result.mtf.sampledMtfTangential[0],1,1e-10,'MTF(0)');
  assert.ok(result.spot.series.every(s=>s.points.length>0));
  assert.deepEqual(result.psf.psfData.shape,[64,64]);
});

test('Invalid units, rows, array shapes and non-allowlisted inputs fail before dispatch',async()=>{
  for(const conditions of [
    {name:'opd-map',parameters:{wavelengthNm:550}},{name:'other'},
    {name:'spot',parameters:{opticalSystemRows:[]}},{name:'spot',parameters:{surfaceIndex:99}},
    {name:'psf',parameters:{gridOpd:[[1]],pupilMask:[[true,true]],wavelengthUm:0.55}},
    {name:'field-mtf',parameters:{weights:[1,0],wavelengths:[.55]}},
  ]) await assert.rejects(runLocal('calculate',file,conditions));
  for(const steps of [
    [{op:'file',input:'data',target:'input',path:'external'}],
    [{op:'compute',name:'read_text_file'}],
    [{op:'analyze',name:'psf',runControl:'button'}],
  ]) await assert.rejects(runLocal('workflow',file,{steps}));
});

test('Every Web analysis works from disk, including multi-field PSF and coherent signals', {timeout:360000},async()=>{
  const { ids,steps,michelson }=workspaceCases(catalog);
  const workflow=await runLocal('workflow',file,{timeoutMs:300000,steps:[{op:'command',text:'OPTION PUPIL 32'},...steps]});
  const model=resolve('Examples/Michelson_Interferometer.json');
  const info=await runLocal('inspect',model);
  close(info.configurations[0].wavelengthsNm[0],632.8,1e-8,'Michelson wavelength (nm)');
  const interferometer=await runLocal('analyze',model,{configurationId:1,name:michelson});
  const entries=workflow.results.slice(1).map(({data},i)=>[steps[i].name,data]);
  entries.push([michelson,interferometer.result]);
  assert.equal(entries.length,ids.length);
  for(const [name,d] of entries){
    verifyAnalysis(name,d);
  }
});

test('mixed workflow generates two complete rows and verifies global LM without a hidden checkbox', {timeout:115000},async()=>{
  const {singlet}=await import('./discrete-group-fixtures.ts');
  const model=join(dir,'mixed.json');
  const lens=singlet();
  const table=lens.configurations.configurations[0].discreteGroups[0];
  const plan={id:table.id,mode:'replace',blocks:[{
    columns:table.columns.map(c=>c.groupId+'/'+c.surfaceId+'.'+c.field),
    rows:table.candidates.slice(0,2).map(r=>r.values),
  }]};
  const {writeFileSync}=await import('node:fs');
  writeFileSync(model,JSON.stringify(lens),{flag:'wx'});
  try {
    const flow=await runLocal('workflow',model,{steps:[{op:'discrete-groups',generate:plan,exportCsv:table.id},{op:'save'}],detail:'full',timeoutMs:45000});
    const {groups,csv}=flow.results[0].data;
    assert.deepEqual(groups[0].candidates,table.candidates.slice(0,2));
    assert.match(csv,/45-087/);
    writeFileSync(model,JSON.stringify(flow.results[1].data));
    const run=await runLocal('optimize',model,{method:'global-lm',grid:8,rounds:2,maxIterations:3,
      inequalityConstraints:true,discrete:{maxChanges:1,maxCandidates:1},detail:'full',includeModel:true,timeoutMs:60000});
    const report=run.result.responses.find(r=>r.command==='optimize').result.discrete;
    assert.equal(report.failedFits,0);
    assert.equal(report.rounds,4);
    assert.ok(report.feasible);
    assert.equal(run.optimizedModel.configurations.configurations[0].discreteGroups[0].current,report.selection[0]);
    assert.deepEqual(JSON.parse(readFileSync(model,'utf8')),flow.results[1].data);
  } finally {unlinkSync(model);}
});

test('KKT-SQP updates a private copy and keeps linked radii', {timeout:120000},async()=>{
  const run=await runLocal('optimize',file,{method:'kkt-sqp',maxIterations:3,grid:32,autoDiff:true,includeModel:true});
  verifyExecution('optimize',run.result);
  const summary=run.result.responses.find(r=>r.command==='optimize').result;
  assert.equal(summary.method,'kkt-sqp');
  number(summary.score,'score');
  assert.ok(summary.iterations>0 && summary.iterations<=3);
  const rows=run.optimizedModel.configurations.configurations[0].opticalSubsystems[0].rows;
  assert.ok(Math.abs(Number(rows[1].radius)-50)>1e-4);
  close(Number(rows[2].radius),-Number(rows[1].radius),1e-6,'linked radii (mm)');
});

test('SLSQP uses the shared Rust solver on a singlet with linked radii', {timeout:120000},async()=>{
  const run=await runLocal('optimize',file,{method:'slsqp',maxIterations:12,grid:32,includeModel:true});
  verifyExecution('optimize',run.result);
  const summary=run.result.responses.find(r=>r.command==='optimize').result;
  assert.equal(summary.method,'slsqp');
  assert.equal(summary.slsqp.engine,'rust-wasm');
  assert.equal(summary.converged,true);
  assert.ok(summary.iterations>0 && summary.iterations<=12);
  const cfg=run.optimizedModel.configurations;
  assert.equal(cfg.optimizationRules.runSettings.method,'slsqp');
  const rows=cfg.configurations[0].opticalSubsystems[0].rows;
  assert.ok(Math.abs(Number(rows[1].radius)-50)>1e-4);
  close(Number(rows[2].radius),-Number(rows[1].radius),1e-6,'linked radii (mm)');
});
