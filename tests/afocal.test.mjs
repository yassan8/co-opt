import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runLocal } from '../tools/local/model.mjs';
import { asCsv } from '../tools/cli/csv.mjs';
import { imageSpaceInput } from '../src/analysis/image-space.mjs';
const file='Examples/Afocal Telescope.json';
const info=await runLocal('inspect',file);
const prescription=info.configurations[0];
assert.equal(prescription.imageSpace,'afocal');
assert.equal(prescription.afocalReferencePlane,'exit-pupil');
assert.equal(prescription.entrancePupilDiameterMm,8);
assert.deepEqual(prescription.wavelengthsNm,[450,550,650]);
assert.equal(prescription.fieldCount,2);
const calc=async(name,parameters)=>{
  const response=await runLocal('calculate',file,{name,parameters});
  assert.equal(response.model.documentSha256,info.documentSha256);
  return response.result;
};
const near=(a,b,tol=1e-9)=>assert.ok(Math.abs(a-b)<=tol, a+' vs '+b);
const waves={wavelengthUm:.55,gridSize:33,opdDisplayMode:'pistonTiltRemoved'};
const spectra={wavelengths:[.45,.55,.65],weights:[1,2,1],gridSize:64};
const freq={frequenciesCyclesPerMrad:[0,1,2,4,6,10]};

test('2x Keplerian telescope · primary chief plane per field, no reference sphere',async()=>{
  const raw=await runLocal('wavefront-rms',file,[1,2].map(field=>({field,wavelengthNm:550,gridSize:33})));
  const csv=asCsv('wavefront-rms',raw);
  assert.match(csv,/afocal-image-space/);
  assert.match(csv,/exit-pupil/);
  for(const objectIndex of [0,1]){
    const pupil=await calc('opd-rms',{...waves,objectIndex});
    const image=await calc('opd-rms',{...waves,objectIndex,afocalReferencePlane:'image-plane'});
    const a=pupil.afocalPlane,b=image.afocalPlane;
    assert.equal(a.objectIndex,objectIndex);
    assert.equal(a.location,'exit-pupil');
    assert.equal(b.location,'image-plane');
    near(a.exitPupilPositionFromLastSurfaceMm,74.5);
    assert.deepEqual(a.normal,b.normal);
    near(Math.hypot(...a.normal),1);
    if(objectIndex)assert.ok(a.normal[1]<-.07);else near(a.normal[1],0);
    // Independent reconstruction using two intercept planes 20 mm apart.
    near(image.rmsWaves,[0.06003151553352,1.06581692243554][objectIndex],1e-8);
    near(pupil.rmsWaves,[0.05934977785172,0.97375156232980][objectIndex],1e-8);
    const row=raw.results[objectIndex];
    assert.equal(row.conditions.referenceSphere,null);
    assert.deepEqual(row.conditions.afocalPlane,a);
    const map=await calc('opd-map',{...waves,objectIndex,opdDisplayMode:'raw'});
    assert.equal(map.rawOpdGrid[0][0],null);
    const data=map.rawOpdGrid.flat().filter(Number.isFinite);
    assert.equal(row.samples.valid,data.length);
    near(row.rms.value,Math.sqrt(data.reduce((sum,v)=>sum+v*v,0)/data.length));
    near(row.rms.opticalPathRmsUm,row.rms.value*.55);
  }
});

test('Angular PSF and MTF use the projected exit pupil, energy and common spectral origin',async()=>{
  for(const objectIndex of [0,1]){
    const psf=await calc('angular-psf',{...spectra,objectIndex});
    const mtf=await calc('angular-mtf',{...freq,...spectra,objectIndex});
    const reverse=await calc('angular-mtf',{...freq,...spectra,wavelengths:[.65,.55,.45],objectIndex});
    assert.deepEqual(psf.afocalPlane,mtf.afocalPlane);
    assert.deepEqual(reverse.afocalPlane,mtf.afocalPlane);
    assert.equal(mtf.afocalPlane.wavelengthUm,.55);
    assert.equal(psf.afocalPlane.objectIndex,objectIndex);
    assert.equal(psf.centerIndex,128);
    assert.deepEqual(psf.psf.shape,[256,256]);
    assert.equal(psf.psf.dtype,'Float64Array');
    const bytes=Buffer.from(psf.psf.base64,'base64');
    const pixels=new Float64Array(bytes.buffer,bytes.byteOffset,bytes.byteLength/8);
    near(pixels.reduce((s,f)=>s+f,0),1,1e-10);
    assert.ok(psf.pixelSizeMrad>.038 && psf.pixelSizeMrad<.045);
    near(psf.pixelSizeMrad,Math.max(...psf.lines.map(l=>l.pixelSizeMrad)));
    for(const axis of ['tangential','sagittal']){
      near(mtf[axis][0],1);
      near(mtf[axis].at(-1),0);
      mtf[axis].forEach((v,i)=>{near(v,reverse[axis][i]); assert.ok(v>=0&&v<=1+1e-10);});
    }
    if(!objectIndex){
      near(mtf.lines[1].projectedWidthsMm[0],4,.15);
      near(mtf.lines[1].cutoffsCyclesPerMrad[0],4/.55,.3);
    }
  }
  const geo=await calc('angular-mtf',{...freq,...spectra,method:'geometric',defocusDiopters:0.25});
  assert.equal(geo.fftSize,null);
  assert.equal(geo.defocusDiopters,0.25);
  near(geo.tangential[0],1);
  const mono=await calc('angular-mtf',{...freq,...spectra,weights:[0,1,0]});
  assert.equal(mono.lines.length,1);
  assert.equal(mono.lines[0].wavelengthUm,.55);
});
test('Reject mixed spatial/angular units, bad sampling and spectra',async()=>{
  const data={imageSpace:'afocal'};
  assert.throws(()=>imageSpaceInput(data,'field-mtf',{}),/angular-mtf/);
  assert.throws(()=>imageSpaceInput(data,'opd-map',{afocalReferencePlane:'image-plane',exitPupilPositionFromLastSurfaceMm:0}),/exit-pupil/);
  await assert.rejects(calc('angular-mtf',{...freq,...spectra,weights:[0,0,0]}),/weight/i);
  await assert.rejects(calc('angular-psf',{...spectra,fftSize:64}),/FFT size/);
  await assert.rejects(calc('angular-mtf',{...freq,...spectra,objectIndex:2}),/field|objectIndex/i);
  await assert.rejects(runLocal('wavefront-rms',file,[{field:1,wavelengthNm:550,referenceSphereRadiusMm:10}]),/optalix-direct/);
});
