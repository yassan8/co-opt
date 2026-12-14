import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { cases, shapes, run } from './coopt.mjs';
import { runPrimary, spec } from './primary.mjs';
import { signature, primarySignature } from './optalix.mjs';
import { saveReport } from './report.mjs';

const json = file => JSON.parse(readFileSync(file, 'utf8'));
export const baseline = json(new URL('optiland-0.6.3.json',import.meta.url));
export const diffraction = json(new URL('primary-0.6.3.json',import.meta.url));
const published = json(new URL('published.json',import.meta.url));
const ids = Object.keys(cases.systems);
const tol = cases.tolerance;

function vector(v,n,label) {
  assert.ok(Array.isArray(v) && v.length === n && v.every(Number.isFinite), 'Invalid '+label);
}

function checkGeometry(id, system) {
  const c = cases.systems[id];
  vector(system.first,cases.columns.length,id+' paraxial');
  vector(system.seidel,c.waves.length === 1 ? 5 : 7,id+' Seidel');
  assert.equal(system.rays.length,cases.realRaysHyPxPy.length);
  for (const a of system.rays) vector(a,4,id+' ray');
  assert.deepEqual(system.transmitted,cases.realRaysHyPxPy.map(([,x,y]) =>
    Math.hypot(x,y)*system.first[1]/2 >= (c.obscurationRadius ?? 0)));
  for (const list of [system.spots,system.primarySpots]) {
    assert.equal(list.length,c.fields.length*c.waves.length);
    list.forEach((a,i)=>{
      vector(a,5,id+' spots');
      assert.deepEqual(a.slice(0,3),[c.fields[Math.floor(i/c.waves.length)],c.waves[i%c.waves.length],id==='hubble'?126:127]);
      assert.ok(a[3] >= 0 && a[4] >= a[3], 'Invalid spot radius');
    });
  }
}

function checkPrimary(id, s, rings) {
  const c = cases.systems[id], freq = spec.frequenciesLpMm[id];
  vector(s.edge,3,id+' max field');
  vector(s.fringe,37,id+' Fringe');
  for (const n of rings) {
    const count = 1+3*n*(n+1);
    for (const k of ['wave','illuminated']) {
      const w = s[k][n];
      assert.equal(w?.length,c.fields.length,'Missing '+k+' grid '+n);
      for (const a of w) {
        vector(a,3,k);
        assert.ok(a[1] > 0 && a[2] >= 0, 'Bad reference or RMS');
        const blocked = k==='illuminated' && c.obscurationRadius ? Math.ceil(c.obscurationRadius*2*n/c.epd)-1 : -1;
        assert.equal(a[0],count-(blocked>=0 ? 1+3*blocked*(blocked+1) : 0));
      }
    }
  }
  if (freq.length) for (const k of ['fftDefault','fftExplicit']) {
    const fft = s[k];
    assert.equal(fft.pupil, k==='fftExplicit' ? spec.fftPupil : 64);
    assert.equal(fft.grid,spec.fftGrid);
    assert.equal(fft.values.length,c.fields.length*freq.length);
    fft.values.forEach((a,i)=>{
      vector(a,4,id+' FFT MTF');
      assert.deepEqual(a.slice(0,2),[c.fields[Math.floor(i/freq.length)],freq[i%freq.length]]);
      assert.ok(a.slice(2).every(v=>v>=0 && v<=1));
    });
  }
}

export function compare({ geometrical, primary, reference=baseline, refPrimary=diffraction, ot, full=false }) {
  const grids = full ? spec.waveRings : spec.waveRings.slice(0,1);
  assert.equal(reference.contract,baseline.contract);
  assert.deepEqual(reference.conditions,cases);
  assert.deepEqual(refPrimary.conditions,cases);
  assert.deepEqual(refPrimary.primary,spec);
  assert.equal(reference.optiland,refPrimary.optiland);
  assert.match(reference.optiland,/^\d+\.\d+\.\d+[A-Za-z.0-9+-]*$/);
  if (ot) {
    assert.match(ot.optalix,/^\d+\.\d+(?:\.\d+)?$/);
    assert.equal(ot.signature,signature);
    assert.equal(ot.primarySignature,primarySignature);
  }
  for (const suite of [geometrical.systems,primary,reference.systems,refPrimary.systems,...(ot?[ot.systems]:[])]) {
    assert.deepEqual(Object.keys(suite).sort(),[...ids].sort(),'Model inventory changed');
  }
  const rows = [];
  for (const id of ids) {
    const c = cases.systems[id], a = geometrical.systems[id], b = reference.systems[id], t = ot?.systems[id];
    const x = primary[id], y = refPrimary.systems[id], pub = published[id];
    for (const [k,v] of Object.entries(shapes[id])) assert.deepEqual(b[k],v,id+' prescription '+k);
    checkGeometry(id,a); checkGeometry(id,b);
    checkPrimary(id,x,grids); checkPrimary(id,y,spec.waveRings);
    if (ot) {
      assert.match(ot.hashes[id],/^[a-f0-9]{64}$/);
      checkGeometry(id,t);
      vector(t.edge,3,id+' OpTaliX edge');
      assert.equal(t.native.grid,128);
      vector(t.native.wave,c.fields.length,id+' OpTaliX wave');
      if (t.native.fringe) vector(t.native.fringe,36,id+' OpTaliX Fringe');
      assert.equal(t.native.mtf.length,c.fields.length*spec.frequenciesLpMm[id].length);
      t.native.mtf.forEach((v,i)=>{
        vector(v,4,id+' OpTaliX MTF');
        assert.deepEqual(v.slice(0,2),y.fftExplicit.values[i].slice(0,2));
      });
    }
    function add(metric,point,unit,value,ref,third,limit,printed=null,note='') {
      const hasThird = third != null;
      vector([value,ref,limit,...(hasThird?[third]:[])],3+Number(hasThird),id+' '+metric);
      const delta = value-ref, dt = hasThird ? third-ref : null, dc = hasThird ? value-third : null;
      const pass = Math.abs(delta)<=limit && (!hasThird || !!note || (Math.abs(dt)<=limit && Math.abs(dc)<=limit));
      // Published numbers are rounded and may have a different definition. Flag
      // these separately; never replace a failing live result with a printed one.
      const resolution = metric.startsWith('MTF') ? 5.00001e-5 : 5.00001e-7;
      const printDiff = printed == null ? null : ref-printed;
      rows.push({id,metric,point,unit,coopt:value,optiland:ref,optalix:third??null,delta,
        otMinusOptiland:dt,cooptMinusOt:dc,limit,pass,printed,printDiff,
        checkPrint:printDiff!=null && Math.abs(printDiff)>resolution,note:hasThird ? note : ''});
    }
    cases.columns.forEach((key,j)=>add('一次光学',key,key==='fno'?'1':'mm',
      a.first[j],b.first[j],t?.first[j],tol.firstRelative*Math.abs(b.first[j]),pub.first[j]));
    a.seidel.forEach((v,j)=>add('Seidel',['S1','S2','S3','S4','S5','LCA','TCA'][j],'mm',
      v,b.seidel[j],t?.seidel[j],tol.seidelRelative*Math.abs(b.seidel[j]),pub.seidel[j]));
    a.rays.forEach((ray,i)=>ray.forEach((v,j)=>add(j<2?'光線位置':'方向余弦',
      ['X','Y','L','M'][j]+' ['+cases.realRaysHyPxPy[i].join(',')+']'+(a.transmitted[i]?'':' 遮蔽内の幾何光線'),
      j<2?'mm':'1',v,b.rays[i][j],t?.rays[i][j],j<2?tol.interceptMm:tol.cosineAbsolute,pub.rays[i][j])));
    for (const k of ['spots','primarySpots']) a[k].forEach(([field,wl,n,rms,geo],i)=>{
      [rms,geo].forEach((v,j)=>{
        const w = b[k][i][3+j];
        add((k==='spots'?'各色主光線':'主波長主光線')+(j?' GEO':' RMS'),field+'° · '+wl+' µm · '+n+' rays','mm',
          v,w,t?.[k][i][3+j],tol.spotRelative*w,k==='primarySpots'?pub.spots[i][j]:null);
      });
    });
    x.edge.forEach((v,j)=>add('最大視野',['歪曲','接線焦点','サジタル焦点'][j],j?'mm':'%',
      v,y.edge[j],t?.edge[j],j?spec.tolerance.focusMm:tol.distortionPercentagePoints,pub.edge[j]));
    x.fringe.forEach((v,j)=>add('Fringe 37','Z'+(j+1),'λ',v,y.fringe[j],t?.native.fringe?.[j],
      spec.tolerance.fringeWaves,pub.fringe[j+1],'OpTaliXは36項・別の瞳格子'));
    for (const n of grids) x.wave[n].forEach(([,radius,rms],i)=>{
      const point = c.fields[i]+'° · '+n+' rings', ref = y.wave[n][i][2];
      const limit = z=>Math.max(tol.wavefrontAbsoluteWaves,Math.abs(z)*tol.wavefrontRelative);
      if (n===grids[0]) add('参照球半径',c.fields[i]+'°','mm',radius,y.wave[n][i][1],null,spec.tolerance.referenceRadiusMm);
      add('波面 RMS',point,'λ',rms,ref,n===1024?t?.native.wave[i]:null,limit(ref),
        n===1024?pub.wave[i]:null,'OpTaliX WAV・別の瞳格子と基準球');
      if (c.obscurationRadius) {
        const illuminated = y.illuminated[n][i][2];
        add('波面 RMS 透過部',point,'λ',x.illuminated[n][i][2],illuminated,null,limit(illuminated));
      }
    });
    for (const key of ['fftDefault','fftExplicit']) x[key]?.values.forEach(([field,f,tan,sag],i)=>{
      [tan,sag].forEach((v,j)=>add('MTF '+x[key].pupil,field+'° · '+f+' lp/mm · '+(j?'S':'T'),'1',
        v,y[key].values[i][j+2],key==='fftExplicit'?t?.native.mtf[i][j+2]:null,tol.mtfAbsolute,
        key==='fftDefault'?pub.fft[i][j]:null,'OpTaliX MTFT/MTFS・瞳と周波数の定義を未統一'));
    });
  }
  const checked = rows.filter(r=>r.optalix!=null && !r.note);
  const summary = {profile:full?'full':'quick',optiland:reference.optiland,optalix:ot?.optalix??null,
    models:ids.length,checks:rows.length,threeWay:checked.length,informational:rows.filter(r=>r.note).length,
    printWarnings:rows.filter(r=>r.checkPrint).length,failed:rows.filter(r=>!r.pass).length};
  return {summary,wasmSha256:geometrical.sha256,conditions:cases,primary:spec,prescriptions:shapes,
    versions:{python:reference.python,numpy:reference.numpy},opTalixListingHashes:ot?.hashes,rows};
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  const { values:v }=parseArgs({options:{
    full:{type:'boolean'},optalix:{type:'string'},optiland:{type:'string'},primary:{type:'string'},output:{type:'string'}
  }});
  assert.equal(!!v.optiland,!!v.primary,'Supply both Optiland files or neither');
  const result = compare({geometrical:run(),primary:runPrimary(v.full),full:v.full,
    ot:v.optalix?json(v.optalix):undefined,reference:v.optiland?json(v.optiland):baseline,
    refPrimary:v.primary?json(v.primary):diffraction});
  if (v.output) saveReport(result,v.output);
  console.log(result.summary);
  if (result.summary.failed) {
    console.error(result.rows.filter(r=>!r.pass).slice(0,10));
    process.exitCode=1;
  }
}
