import {physicalOperations} from '../../src/analysis/surface-contract.mjs';
import { csvCell as cell, surfaceCsv } from '../../src/analysis/surface-csv.mjs';

function table(op, data) {
  let rows;
  if (op === 'inspect') rows = data.configurations.map(row => ({
    ...row, documentSha256: data.documentSha256,
  }));
  if (op === 'mtf') rows = data.records.map(row => ({
    ...row,
    focalLengthMm: data.conditions.configurations.find(c => c.id === row.configurationId).focalLengthMm,
    spectrumUnit: row.spectrum === 'source' ? 'source' : 'nm',
    documentSha256: data.model.documentSha256,
  }));
  if (op === 'spot-rms') rows = data.results.map(({conditions:c,rms,samples,model,batch})=>({
    configurationId:c.configurationId,field:c.field,wavelengthNm:c.wavelengthNm,rmsUm:rms.value,
    validSamples:samples.valid,totalSamples:samples.total,pattern:c.pattern,rayCount:c.rayCount,ringCount:c.ringCount,
    stopSurfaceId:c.stopSurfaceId,pupilRadiusMm:c.pupilRadiusMm,imageSurface:c.imageSurface,
    backend:c.backend,batch,batchAccelerator:data.batches?.[batch]?.accelerator,documentSha256:model.documentSha256,
  }));
  if (op === 'wavefront-rms') rows = data.results.map(({ model, conditions: c, rms, samples, diagnostics }) => ({
    configurationId: model.configurationId, field: c.field, wavelengthNm: c.wavelengthNm,
    rmsWaves: rms.value, rmsUm: rms.opticalPathRmsUm, gridSize: c.gridSize, validSamples: samples.valid,
    pupilRadiusMm: c.pupilRadiusMm, pupilSampling: c.pupilSampling, imageSurface: c.imageSurface,
    referenceMode: c.referenceMode ?? c.referenceSphere?.mode, referenceSphereRadiusMm: c.referenceSphere?.radiusMm,
    radiusSource: c.referenceSphere?.radiusSource, removedTerms: c.removedTerms,
    ...(data.results.some(item=>item.conditions.exitPupil)?{
      exitPupilPositionFromLastSurfaceMm:c.exitPupil?.positionFromLastSurfaceMm, lastSurface:c.exitPupil?.lastSurface,
      exitPupilSource:c.exitPupil?.source, stopCenterMissMm:c.exitPupil?.stopCenterMissMm,
      exitPupilAxisMissMm:c.exitPupil?.axisMissMm, opdDisplayMode:c.opdDisplayMode,
    }:{}),
    ...(data.results.some(item=>item.conditions.afocalPlane)?{
      afocalReferencePlane:c.afocalPlane?.location, primaryWavelengthUm:c.afocalPlane?.wavelengthUm,
      pointMm:c.afocalPlane?.pointMm, normal:c.afocalPlane?.normal,
    }:{}),
    backend: c.backend, documentSha256: model.documentSha256,
    ...(data.execution ? {
      requestedEngine:data.execution.requested, threadLimit:data.execution.threads,
      rayonWorkersObserved:diagnostics?.rayonWorkersObserved ?? 0, accelerator:diagnostics?.accelerator,
      cudaRays:diagnostics?.cudaRays ?? 0, cpuRetriedRays:diagnostics?.cpuRetriedRays ?? 0,
      fallback:diagnostics?.fallback ?? (data.execution.fallbacks['native-engine-unavailable'] ? 'native-engine-unavailable'
        : data.execution.threads && !c.backend.startsWith('native-rust') ? 'wasm-opd-unsupported' : ''),
    } : {}),
  }));
  if (!rows?.length) throw new Error('No rows available for CSV.');
  const keys = Object.keys(rows[0]);
  return [keys.join(','), ...rows.map(row => keys.map(k => cell(row[k])).join(','))].join('\r\n') + '\r\n';
}

// Long-form rows preserve the JSON Pointer to each scalar. Decode the lossless
// numeric blocks produced by workflow-capture, including 2-D PSFs and RGBA images.
const types = { Float64Array,Float32Array,Uint8Array,Uint8ClampedArray,Uint16Array,Uint32Array,Int8Array,Int16Array,Int32Array };
function* entries(item,pointer='') {
  if (item && typeof item === 'object') {
    if (item.__cooptBinary === 1 && typeof item.base64 === 'string') {
      const { shape,dtype } = item;
      if (!Object.hasOwn(types,dtype) || !Array.isArray(shape) || !shape.length || shape.length > 3 ||
          !shape.every(n=>Number.isSafeInteger(n) && n>=0)) throw new Error('Invalid binary array.');
      const Type = types[dtype];
      const bytes = Buffer.from(item.base64,'base64');
      const count = shape.reduce((a,b)=>a*b,1);
      if (bytes.length !== count * Type.BYTES_PER_ELEMENT) throw new Error('Array length does not match shape.');
      const samples = new Type(bytes.buffer,bytes.byteOffset,count);
      for (let i=0;i<count;i++) {
        let suffix='',index=i;
        for (let j=shape.length-1;j>=0;j--) {
          suffix='/' + index%shape[j] + suffix;
          index=Math.floor(index/shape[j]);
        }
        yield [pointer+suffix,samples[i]];
      }
      return;
    }
    for (const key of Object.keys(item)) {
      yield* entries(item[key],pointer + '/' + key.replaceAll('~','~0').replaceAll('/','~1'));
    }
  } else yield [pointer,item];
}

export function* csvChunks(op,data) {
  if (['inspect','mtf','wavefront-rms','spot-rms'].includes(op)) {
    yield table(op,data);
    return;
  }
  if ((op==='surface' || (['analyze','optimize'].includes(op)&&data.conditions?.requestSha256)) &&
      (physicalOperations.includes(data.conditions?.op) || (data.result?.result??data.result)?.rows?.length || data.result?.sagMm?.length ||
       (data.result?.powerMode && data.result?.points?.length))) {
    yield* surfaceCsv(data);
    return;
  }
  let buffer='pointer,value\r\n';
  for (const [key,value] of entries(data)) {
    buffer+=cell(key)+','+cell(value)+'\r\n';
    if (buffer.length>65536) { yield buffer; buffer=''; }
  }
  if (buffer) yield buffer;
}

export function asCsv(op,data) {
  return [...csvChunks(op,data)].join('');
}
