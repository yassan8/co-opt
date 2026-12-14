import assert from 'node:assert/strict';
import { runWorkspace } from '../../tools/local/workspace.mjs';
import { verifyAnalysis } from './workspace-cases.mjs';

const names = ['mtf', 'field-mtf'];

// Compare the unrounded results from the two real controls. The field view
// must supply the weighted complex sum as well as each monochromatic curve.
export function compareMtfPoints(desktop, web) {
  let compared = 0, mono = 0, ideal = 0, maxDelta = 0, maxPositionMm = 0;
  function check(a,b,tolerance,label) {
    assert.ok(Number.isFinite(a) && Number.isFinite(b), label+' missing number');
    const delta = Math.abs(a-b);
    assert.ok(delta <= tolerance, label+' '+a+' vs '+b+' (limit '+tolerance+')');
    return delta;
  }
  function curve(a,b,label) {
    assert.ok(Array.isArray(a) && a.length > 0 && a.length === b?.length, label+' shape');
    for (const [i,v] of a.entries()) maxDelta = Math.max(maxDelta,check(v,b[i],1e-9,label+'['+i+']'));
    return a.length;
  }
  for (const name of names) {
    const a=desktop[name], b=web[name];
    assert.equal(a.backend,'rust-physical-pupil');
    assert.equal(b.backend,a.backend);
    for (const key of ['grid','axisMode','removeDefocus']) assert.equal(a[key],b[key],name+' '+key);
    assert.equal(a.grid,32);
    assert.equal(a.removeDefocus,false);
    assert.equal(a.spectrum.length,3);
    assert.deepEqual(a.spectrum.map(s=>[s.wavelength,s.weight]),b.spectrum.map(s=>[s.wavelength,s.weight]));
    assert.deepEqual(a.frequencies,name==='mtf'?Array.from({length:21},(_,i)=>5*i):[10,20,40]);
    assert.deepEqual(a.frequencies,b.frequencies);
    assert.equal(a.xAxis.length,21);
    assert.equal(b.xAxis.length,a.xAxis.length);
    for(const [i,v] of a.xAxis.entries()) check(v,b.xAxis[i],1e-12,name+' x');
    assert.equal(a.points.length,name==='mtf'?1:21);
    assert.equal(b.points.length,a.points.length);
    for(const [i,p] of a.points.entries()) {
      const q=b.points[i], desc=name+' '+i+' ';
      for(const [j,v] of p.field.entries()) check(v,q.field[j],1e-12,desc+'field');
      for(const key of ['tangential','sagittal']) {
        compared+=curve(p[key],q[key],desc+key);
      }
      for(const key of ['idealTangential','idealSagittal']) {
        ideal+=curve(p[key],q[key],desc+key);
      }
      assert.equal(p.lines.length,3);
      assert.equal(q.lines.length,p.lines.length);
      for(const [j,line] of p.lines.entries()) {
        const ref=q.lines[j];
        assert.equal(line.wavelengthUm,ref.wavelengthUm);
        assert.equal(line.hits,ref.hits,desc+'hits');
        assert.equal(line.samples,ref.samples,desc+'samples');
        assert.ok(line.hits>0 && line.hits<=line.samples);
        for(const axis of [0,1]) {
          mono+=curve(line.mtf[axis],ref.mtf[axis],desc+'line '+j);
          maxPositionMm=Math.max(maxPositionMm,check(line.chief[axis],ref.chief[axis],1e-8,desc+'chief'));
        }
      }
    }
    // 10, 20 and 40 lp/mm appear in both windows at field zero.
    for(const [i,f] of a.frequencies.entries()) {
      const fi=desktop.mtf.frequencies.indexOf(f);
      for(const axis of ['tangential','sagittal']) {
        check(a.points[0][axis][i],desktop.mtf.points[0][axis][fi],1e-9,'same on-axis MTF');
      }
    }
  }
  assert.equal(compared,168);
  assert.equal(ideal,168);
  assert.equal(mono,504);
  return {compared,mono,ideal,maxDelta,maxPositionMm};
}

export async function verifyPhysicalMtf(models, native) {
  const results = {};
  for (const [key,model] of Object.entries(models)) {
    const steps = [{op:'command',text:'OPTION PUPIL 32'}, ...names.map(name=>({op:'analyze',name}))];
    const reply=await runWorkspace('workflow', model, {}, {detail:'full',steps});
    const web={};
    for (const [i,name] of names.entries()) {
      const data=reply.results[i+1].data;
      verifyAnalysis(name,data);
      assert.ok(data.execution.rustWasm && !data.execution.nativeRust);
      web[name]=data.responses[0].result;
    }
    const wide = key === 'wide';
    const field = web['field-mtf'];
    assert.equal(field.axisMode, wide ? 'height' : 'angle');
    for (const [i,x] of field.xAxis.entries()) {
      assert.ok(Math.abs(x - i * (wide ? 21.633 : 1) / 20) < 1e-12, key+' field '+i);
    }
    const expected = wide ? [[0.4861327,1/3],[0.5875618,1/3],[0.6562725,1/3]]
                          : [[0.5875618,0.5],[0.4861327,0.25],[0.6562725,0.25]];
    for (const name of names) {
      assert.deepEqual(web[name].spectrum.map(s=>[s.wavelength,s.weight]),expected,key+' spectrum');
    }
    results[key]=compareMtfPoints(native[key],web);
  }
  return results;
}
