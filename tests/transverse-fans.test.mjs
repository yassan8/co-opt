import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {preloadRustRayTracingWasm} from '../rust-wasm/ts/raytracing/rust-raytracing-wasm.ts';
import {centeredTransverseFields,centeredTransverseRms} from '../evaluation/aberrations/transverse-rms.ts';
import {runNativeTransverseAberration} from '../src/desktop/ipc/client.ts';

const cooke=()=>{
  const data=JSON.parse(readFileSync(new URL('../Examples/Cooke Triplet Start.json',import.meta.url),'utf8').replace(/^\uFEFF/,''));
  const c=data.configurations.configurations[0];
  const rows=c.opticalSubsystems[0].rows;
  return {opticalSystemRows:rows,sourceRows:c.sourceSets[0].rows,objectRows:[c.object[6]],surfaceIndex:rows.length-1,
    rayCount:51,wavelength:0.5875618,pattern:'cross'};
};

test('the transverse chart and the RMS operand use the same real image-height chief',async()=>{
  const payload=cooke();
  const {opticalSystemRows:rows,objectRows:fields,wavelength}=payload;
  const height=Number(fields[0].yHeightAngle);
  const saved=structuredClone(fields);
  // The first use must work even if no earlier analysis loaded the Rust kernels.
  const plot=await runNativeTransverseAberration(payload,true);
  const [q]=centeredTransverseFields(rows,fields,wavelength);
  assert.equal(q.position,'Angle');
  assert.ok(Math.abs(q.__cooptImageHeightSolve.hit.y-height)<1e-9);
  const [v]=centeredTransverseRms([payload]);
  assert.ok(v);
  const m=plot.meridionalData[0], s=plot.sagittalData[0];
  assert.equal(m.fieldSetting.fieldAngle,q.yFieldAngle);
  assert.match(m.fieldSetting.displayName,/Image Height/);
  assert.equal(m.points.length,v.meridionalCount);
  assert.equal(s.points.length,v.sagittalCount);
  const pts=[...m.points,...s.points];
  const rms=1e3*Math.sqrt(pts.reduce((sum,p)=>sum+p.transverseAberration**2,0)/pts.length);
  assert.ok(Math.abs(rms-v.rmsUm)<0.001,JSON.stringify({rms,v}));
  assert.deepEqual(fields,saved);
});

test('a fixed object angle is preserved across colours, while unsupported fans return to the general tracer',async()=>{
  await preloadRustRayTracingWasm();
  const q=cooke(), {opticalSystemRows:rows,objectRows:fields}=q;
  const fixed={position:'Angle',xHeightAngle:0,yHeightAngle:-4};
  const angle=centeredTransverseFields(rows,[fixed,...fields],q.wavelength);
  assert.equal(angle[0],fixed);
  const other=await runNativeTransverseAberration({...q,objectRows:angle.slice(1),wavelength:.4861327},true);
  assert.equal(other.meridionalData[0].fieldSetting.fieldAngle,angle[1].yFieldAngle);
  const tilted=[{...fields[0],xHeightAngle:1}];
  assert.equal(centeredTransverseFields(rows,tilted,q.wavelength),undefined);
  assert.equal(centeredTransverseFields(rows,[...fields,...tilted],q.wavelength),undefined);
  assert.equal(centeredTransverseFields(rows,[{...fields[0],yHeightAngle:1e9}],q.wavelength),undefined);
  assert.equal(centeredTransverseRms([{...q,objectRows:tilted}])[0],undefined);
  assert.equal(centeredTransverseRms([{...q,surfaceIndex:1}])[0],undefined);
});
