import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodePsfSpectrum } from '../src/desktop/ipc/psf-spectrum.ts';
import { receivePsfPacket } from '../src/desktop/ipc/psf-packet.ts';
import { mixPsfSpectrum } from '../src/app/psf-spectrum-model.ts';
import { PSFPlotter } from '../evaluation/psf/psf-plot.ts';
import { commonPsfSpanUm, fieldPsfBounds, circularImageRadiusMm, buildMultiFieldPsfGrid, rotateMultiFieldPsfGridCartesian } from '../src/app/multi-field-psf-model.ts';
import { resamplePsfToImageKernel } from '../src/app/image-simulation-model.ts';

function packet({ workers=2, width=2, backend='native-rust-psf-map' }={}) {
  const frames = [1,2].map(id=>({width,result:{backend,id},conditions:{hitCount:7}}));
  const json = new TextEncoder().encode(JSON.stringify({
    version:1,backend:'native-rust-psf-spectrum',rayonWorkersObserved:workers,frames,
  }));
  const start = Math.ceil((json.length+4)/8)*8;
  const out = new ArrayBuffer(start + 64);
  new DataView(out).setUint32(0,json.length,true);
  new Uint8Array(out,4,json.length).set(json);
  new Float64Array(out,start).set([1,0,0,0,0,0,0.5,1]);
  return out;
}

test('shared PSFs are matched by request, owned by JS and released in either delivery order',async()=>{
  const listeners = new Set(), dropped = [];
  const host = {
    addEventListener:(_,fn)=>listeners.add(fn),
    removeEventListener:(_,fn)=>listeners.delete(fn),
    releaseBuffer:bytes=>{dropped.push(bytes);structuredClone(bytes,{transfer:[bytes]});},
  };
  const sendBuffer=(cooptPsf,bytes)=>listeners.forEach(fn=>fn({additionalData:{cooptPsf},getBuffer:()=>bytes}));
  const ack=new TextEncoder().encode('PSF1').buffer;
  const a=packet(), b=packet({workers:1});
  let first;
  const early=receivePsfPacket(async id=>{first=id;return ack;},host);
  const late=receivePsfPacket(async id=>{
    assert.notEqual(first,id);
    sendBuffer('other',packet());
    sendBuffer(id,b);
    return ack;
  },host);
  assert.equal((await late).transfer,'webview2');
  sendBuffer(first,a);
  const result=await early;
  assert.equal(decodePsfSpectrum(result.bytes,2)[1].psfData[1][0],0.5);
  assert.deepEqual(dropped,[b,a]);
  assert.equal(a.byteLength+b.byteLength,0);
  assert.equal(listeners.size,0);

  const fallback=packet();
  assert.equal((await receivePsfPacket(async()=>fallback,host)).bytes,fallback);
  assert.equal((await receivePsfPacket(async id=>{assert.equal(id,null);return fallback;})).transfer,'ipc');
  await assert.rejects(receivePsfPacket(async id=>{sendBuffer(id,new ArrayBuffer(3));return ack;},host),/length/);
  await assert.rejects(receivePsfPacket(async()=>ack,host,10),/Missing PSF/);
  await assert.rejects(receivePsfPacket(async()=>{throw Error('cancelled')},host),/cancelled/);
  assert.equal(listeners.size,0);
  assert.equal(dropped.length,3);
});

test('aligned FP64 spectral frames preserve order, row views and observed Rayon workers',()=>{
  const wire=packet();
  const [a,b]=decodePsfSpectrum(wire,2);
  assert.equal(a.psfData[0].buffer,wire);
  assert.deepEqual([a.id,b.id],[1,2]);
  assert.deepEqual(b.psfData.map(row=>[...row]),[[0,0],[0.5,1]]);
  assert.equal(a.execution.rayonWorkersObserved,2);
  assert.equal(decodePsfSpectrum(packet({workers:0}),2)[1].execution.rayonWorkersObserved,0);
  for(const bad of [wire.slice(0,-1),wire.slice(0,2),packet({width:4096}),
      packet({workers:3}),packet({backend:'web-rust-wasm-psf'})]) {
    assert.throws(()=>decodePsfSpectrum(bad,2),/Invalid spectral/);
  }
  assert.throws(()=>decodePsfSpectrum(wire,1),/Invalid spectral/);
});

test('bilinear resampling and unequal weights preserve physical pitch and both component widths',()=>{
  const make=(grid,pitch,weight,x,y)=>({
    psfData:grid.map(row=>Float64Array.from(row)),scale:{pixelSizeUm:pitch},weight,
    wavelength:0.55, metrics:{fwhm:{x,y,average:(x+y)/2},strehlRatio:x/10},opdRmsUm:x/20,
  });
  const a=make([[0,0,0],[0,1,0],[0,0,0]],1,1,4,8);
  const b=make([[1,0,0],[0,0,0],[0,0,0]],2,3,8,10);
  const result=mixPsfSpectrum([a,b],'true');
  assert.deepEqual(result.accumulator,[[3/16,0,0],[0,1/4,0],[0,0,0]]);
  assert.deepEqual(result.metrics.fwhm,{x:7,y:9.5,average:8.25});
  assert.ok(Math.abs(result.metrics.strehlRatio-0.7)<1e-14);
  assert.ok(Math.abs(result.metrics.opdRmsUm-0.35)<1e-14);
  assert.equal(result.targetPitch,1);
  assert.ok(result.trueColorAccumulator.green[0][0]>0);
  const narrow=mixPsfSpectrum([a,{...b,scale:{pixelSizeUm:0.5}}],'pseudo');
  assert.equal(narrow.trueColorAccumulator,null);
  assert.deepEqual(narrow.accumulator,[[0,0,0],[0,1/4,0],[0,0,0]]);
});

test('cartesian FP64 inputs to image simulation retain non-trivial spread and orientation',()=>{
  const grid=[[0,1,0],[0,4,2],[0,0,0]];
  const typed=grid.map(row=>Float64Array.from(row));
  for (const angle of [0,90,127]) {
    const plain=resamplePsfToImageKernel(grid,1,1,1,5,angle);
    const native=resamplePsfToImageKernel(typed,1,1,1,5,angle);
    assert.ok(native.data.filter(v=>v>0).length>=3);
    assert.deepEqual(native.data,plain.data);
    assert.deepEqual(rotateMultiFieldPsfGridCartesian(typed,angle).map(row=>Array.from(row)),
      rotateMultiFieldPsfGridCartesian(grid,angle));
  }
});

test('direct RGBA display preserves every channel with only a Cartesian Y flip',()=>{
  const color={red:[[0,0.1],[0,0.6]],green:[[1,0],[0,0.7]],blue:[[0,0.2],[0,0]]};
  for (const log of [true,false]) {
    const plain=PSFPlotter.prepareTrueColorImageData(color,log);
    const out=new Uint8ClampedArray(16);
    assert.equal(PSFPlotter.prepareTrueColorImageData(color,log,out),out);
    assert.deepEqual([...out],plain.reverse().flatMap(row=>row.flatMap(rgb=>[...rgb,255])));
  }
});

test('multi-field PSF uses a single physical scale across different detector pitches and FFT sizes',()=>{
  const make = (width,height,pixelSizeUm) => ({
    image: {width,height,pixelSizeUm,rgba:new Uint8ClampedArray(width*height*4)},
  });
  const center=make(64,64,0.25);
  const corner=make(32,32,1);
  const side=make(24,12,1);
  const pending={};
  assert.equal(commonPsfSpanUm([pending]),0);
  assert.equal(commonPsfSpanUm([center,pending]),16);
  const span=commonPsfSpanUm([corner,center,pending,side]);
  assert.equal(span,32);
  assert.equal(commonPsfSpanUm([side,center,corner]),span);
  assert.deepEqual(fieldPsfBounds(center.image,span,128),{x:32,y:32,width:64,height:64});
  assert.deepEqual(fieldPsfBounds(corner.image,span,128),{x:0,y:0,width:128,height:128});
  assert.deepEqual(fieldPsfBounds(side.image,span,128),{x:16,y:40,width:96,height:48});
  for (const size of [74.5,128,768]) {
    for (const {image} of [center,corner,side]) {
      const b=fieldPsfBounds(image,span,size);
      assert.equal(b.width / (image.width * image.pixelSizeUm),size / span);
      assert.equal(b.height / (image.height * image.pixelSizeUm),size / span);
    }
  }
});

test('rectangular diagnostic grid keeps Cooke field points beyond the circular image aperture',()=>{
  const image={'object type':'Image',semidia:24,apertureShape:'Circular'};
  const points=buildMultiFieldPsfGrid({rows:5,columns:5,maxX:21.633,maxY:21.633,shape:'rectangle'});
  const radius=circularImageRadiusMm([{},image]);
  assert.equal(radius,24);
  assert.equal(points.filter(p=>p.inside).length,25);
  assert.equal(points.filter(p=>p.inside&&Math.hypot(p.x,p.y)>radius).length,12);
  assert.equal(circularImageRadiusMm([{...image,apertureShape:'Rectangle'}]),null);
});
