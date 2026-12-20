import test from 'node:test';
import assert from 'node:assert/strict';
import { discreteDomain, hasAllowedLensValues } from '../optimization/discrete-values.ts';
import { withinLensLimits, parseAllowedValues, lensLimitsError, intersectLensLimits, setLensLimits } from '../data/lens-constraints.ts';

test('allow decimal, sign and exponent, preserve exact values, reject missing and invalid entries',()=>{
  assert.deepEqual(parseAllowedValues(' 1.01 -3.1, 1.01、 -5e-4，.9 '),[-3.1,-0.0005,0.9,1.01]);
  assert.equal(parseAllowedValues('   '),undefined);
  for (const s of ['2,,3','7,','.','2, .5 mm','0x20','INF','NaN','1e400','1e-999'])
    assert.throws(()=>parseAllowedValues(s));
  for (const allowedValues of [[],null,[2,'3'],[NaN],[true],[Infinity]])
    assert.ok(lensLimitsError('radius',{allowedValues}));
  assert.ok(lensLimitsError('semiX',{allowedValues:[0,1]}));
  assert.ok(lensLimitsError('radius',{allowedValues:[2,4],min:2.1,max:3.9}));
  assert.ok(!withinLensLimits(0.1+0.2,{allowedValues:[0.3]}));
  assert.ok(withinLensLimits(0.3,{allowedValues:[0.3]}));
});

test('lists live in requirements, follow V and can be cleared independently',()=>{
  const row={lensCellControls:{tiltX:{mode:'V'}}}, list=[1,-1,1];
  const config={opticalSubsystems:[{source:'rows',rows:[row]}]};
  setLensLimits(row,'tiltX',{min:-4,allowedValues:list});
  list.push(3);
  assert.deepEqual(row.lensConstraints.tiltX,{min:-4,allowedValues:[-1,1]});
  assert.deepEqual(row.lensCellControls.tiltX,{mode:'V'});
  assert.ok(hasAllowedLensValues(config));
  delete row.lensCellControls.tiltX;
  assert.ok(!hasAllowedLensValues(config));
  setLensLimits(row,'tiltX',{min:-4});
  assert.deepEqual(row.lensConstraints,{tiltX:{min:-4}});
});

test('toric conversion keeps both radius lists and prevents a lossy merge', async()=>{
  const {setNativeType,curvatureVariables}=await import('../src/analysis/surface-presets.mjs');
  const row={surfType:'Spherical',radius:20,lensCellControls:{radius:{mode:'V'}}};
  setLensLimits(row,'radius',{allowedValues:[20,21]});
  assert.deepEqual(curvatureVariables(row,1,'XY'),[]);
  setNativeType(row,'Toric');
  row.lensConstraints.radiusX.allowedValues.push(22);
  assert.deepEqual(row.lensConstraints.radiusY.allowedValues,[20,21]);
  assert.throws(()=>setNativeType(row,'Spherical'),/Match/);
  row.lensConstraints.radiusX.allowedValues.pop();
  setNativeType(row,'Spherical');
  assert.deepEqual(row.lensConstraints.radius.allowedValues,[20,21]);
});

test('a common variable uses the exact intersection of lists and boxes',()=>{
  const first={allowedValues:[1,2,3,4],min:1.5};
  assert.deepEqual(intersectLensLimits(first,{max:3,allowedValues:[0,1,2,4]}),
    {min:1.5,max:3,allowedValues:[2]});
  assert.deepEqual(intersectLensLimits({max:3},first),{min:1.5,max:3,allowedValues:[2,3]});
  assert.equal(intersectLensLimits(first,{allowedValues:[2.0000000000001]}),undefined);
  assert.equal(intersectLensLimits(first,{max:1.9}),undefined);
});

test('shortlist complete vectors, pin discrete entries for feasibility repair and preserve continuous coordinates',()=>{
  assert.equal(discreteDomain([undefined,{}]),null);
  const domain=discreteDomain([{allowedValues:[4,5,6,7],max:6.5},undefined,{allowedValues:[1,-1]}]);
  const x=[5.7,2.34567,0.33];
  assert.deepEqual(domain.project(x),[6,2.34567,1]);
  const choices=domain.candidates(x);
  assert.equal(choices.length,6);
  assert.equal(new Set(choices.map(v=>v.join())).size,6);
  assert.deepEqual(choices[0],domain.project(x));
  assert.ok(choices.every(p=>domain.contains(p)&&p[1]===x[1]));
  assert.ok(!domain.contains([5.99999999999,x[1],1]));
  const bounds=[{min:4,max:6.5},{min:0,max:5},{min:null,max:null}];
  assert.deepEqual(domain.pin(bounds,choices[0]),[{min:6,max:6},bounds[1],{min:1,max:1}]);
  assert.equal(bounds[0].min,4);
});

test('a large product stays bounded and retains the incumbent for a continuous step',()=>{
  const limits=Array.from({length:20},()=>({allowedValues:Array.from({length:500},(_,i)=>i)}));
  const domain=discreteDomain([...limits,undefined]);
  const x=[...limits.map(()=>270.125),1.5], before=[...limits.map(()=>2),0];
  const shortlist=domain.candidates(x,before);
  assert.equal(shortlist.length,12);
  assert.ok(shortlist.every(point=>domain.contains(point)&&point[20]===1.5));
  assert.deepEqual(shortlist.at(-1),[...limits.map(()=>2),1.5]);
  assert.deepEqual(shortlist,domain.candidates(x,before));
});
