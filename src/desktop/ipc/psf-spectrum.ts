import { withExecution, type Execution } from '../../shared/execution';
import { invoke } from '@tauri-apps/api/core';
import { receivePsfPacket } from './psf-packet';
import { isTauriRuntime } from '../runtime';
import type { NativeOpdMapRequest } from '../../shared/contracts/optics';
import { prepareOpdInput } from './client';
import { webLine } from './wasm-psf';
import { psfWorkerLimit, runPsfWorker } from './psf-pool';
import { detectConjugateType } from '../../../utils/conjugate-detection.ts';
import { prepareOptimizerSpotSurfaces } from '../../../raytracing/core/ray-tracing.ts';
import { generateRayStartPointsForObject } from '../../../optical/ray-renderer.ts';
import { preloadRustRayTracingWasm } from '../../../rust-wasm/ts/raytracing/rust-raytracing-wasm.ts';

export type SpectrumLine = { wavelength:number; pixelSizeUm:number; diffractionFwhmUm:number };
export type SpectrumRequest = {
  field: Record<string, unknown>;
  size: number;
  fftSize: number;
  opdMode: string;
  defocusMm: number;
  lines: SpectrumLine[];
  cancelled?: () => boolean;
  /** Passed only to host-side setup. Never sent over IPC or to a worker. */
  executionOwner?: Execution;
};

// Decode the metadata separately from the FP64 buffer. Keep views in this
// realm until mixing. Never serialize a 512×512 image as decimal JSON in IPC.
export function decodePsfSpectrum(bytes: ArrayBuffer, expected: number) {
  const malformed = () => new Error('Invalid spectral PSF response from Desktop');
  if (!(bytes instanceof ArrayBuffer) || bytes.byteLength < 8) throw malformed();
  const length = new DataView(bytes).getUint32(0,true);
  if (length > bytes.byteLength - 4) throw malformed();
  const meta = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes,4,length)));
  const workers = meta?.rayonWorkersObserved;
  if (meta?.version !== 1 || meta?.backend !== 'native-rust-psf-spectrum' ||
      !Array.isArray(meta.frames) || meta.frames.length !== expected ||
      !Number.isInteger(workers) || workers<0 || workers>expected) throw malformed();
  let offset = Math.ceil((4+length)/8)*8;
  const frames = meta.frames.map((frame:any) => {
    const n = frame?.width;
    const result = frame?.result;
    if (!Number.isInteger(n) || n < 1 || n > 2048 || offset + n*n*8 > bytes.byteLength ||
        !result?.backend?.startsWith('native-rust-') || !frame.conditions?.hitCount) throw malformed();
    const data = new Float64Array(bytes,offset,n*n);
    offset += data.byteLength;
    const psfData = Array.from({length:n}, (_,i) => data.subarray(i*n,(i+1)*n));
    return {
      ...result, psfData, opdRmsUm:frame.opdRmsUm, conditions:frame.conditions,
      detectorHits:frame.detectorHits, timingMs:frame.timingMs,
      execution:{
        opd:'native-rust-opd-grid', detector:'native-rust-detector', psf:result.backend,
        rayonWorkersObserved:workers, batchSize:expected, accelerator:result.accelerator,
      },
    };
  });
  if (offset !== bytes.byteLength) throw malformed();
  return frames;
}

async function prepareLine(base: NativeOpdMapRequest, input: SpectrumRequest, line: SpectrumLine) {
  const {request:opd,selectedObject,isAngle,referenceWavelength} = await prepareOpdInput({
    ...base, wavelengthUm:line.wavelength, opdWaveNormalization:'trace',
  }, true, input.executionOwner);
  if (!isAngle || opd.surfaceIndex !== opd.opticalSystemRows.length-1) return null;
  const p = prepareOptimizerSpotSurfaces(opd.opticalSystemRows, line.wavelength);
  if (!p) return null;
  const height = String(input.field.position ?? '').trim().toLowerCase()==='imageheight';
  if (height) {
    const field = selectedObject as {
      __cooptImageHeightTarget?: {x:number;y:number};
      __cooptImageHeightSolve?: {hit?:{x:number;y:number}};
    };
    const goal = field.__cooptImageHeightTarget;
    const hit = field.__cooptImageHeightSolve?.hit;
    if (!hit || !goal || !(Math.hypot(hit.x-goal.x, hit.y-goal.y) <= 1e-3)) {
      throw new Error('Chief ray missed the specified image height by more than 1 µm.');
    }
  }
  const count = input.size*input.size;
  let fields:number[] = [];
  let stop = -1;
  withExecution(input.executionOwner, () => generateRayStartPointsForObject(selectedObject,opd.opticalSystemRows,count,null,{
    pattern:'grid', conjugateType:'infinite', targetSurfaceIndex:opd.surfaceIndex,
    aimThroughStop:true, useChiefRayAnalysis:true, allowStopBasedOriginSolve:true,
    originSolveTraceBackend:'rust', disableCrossExtent:true, wavelengthUm:line.wavelength,
    ...(height ? {strictChiefDirectionSolve:true} : {chiefRaySolveMode:'fast' as const}),
    onOptimizerLaunch:(basis,index)=>{fields=basis;stop=index;},
  }));
  if (fields.length!==25 || stop!==p.stop || !fields.every(Number.isFinite)) return null;
  return {
    opd, fftSize:input.fftSize, pixelSizeUm:line.pixelSizeUm, diffractionFwhmUm:line.diffractionFwhmUm,
    detector:{
      grid:true, count, rings:1, stop, stopOnly:p.stopOnly, wavelength:line.wavelength, keys:[], fields,
      meta:Array.from(p.rowMeta), params:Array.from(p.rowParams), positions:Array.from(p.rowOrigins),
      inv:Array.from(p.rowInvRots), rotations:Array.from(p.rowRots),
    },
    fieldWavelengthUm:referenceWavelength, packed:p,
  };
}

export type PreparedPsfLine = NonNullable<Awaited<ReturnType<typeof prepareLine>>>;

/** Return null only for unsupported layouts, to use the general pupil path.
 * A numerical failure is reported to the caller and never retried on a
 * different pupil. Work is bounded to a field so cancellation remains live. */
export async function runPsfSpectrum(base: NativeOpdMapRequest, input: SpectrumRequest) {
  const { size, fftSize, lines } = input;
  if (!lines.length || !Number.isInteger(size) || size<32 || size>1024 ||
    !Number.isInteger(fftSize) || fftSize<size || fftSize>2048 ||
    detectConjugateType(base.opticalSystemRows)!=='infinite' ||
    !prepareOptimizerSpotSurfaces(base.opticalSystemRows,lines[0].wavelength)) return null;
  const native = isTauriRuntime();
  const webWorkers = native || isTauriRuntime() ? 0 : psfWorkerLimit();
  const rust = await preloadRustRayTracingWasm();
  if (!rust || (!native && !rust.psf_detector_hits)) return null;
  const parallelism = native ? 4 : Math.max(1,webWorkers);
  // WASM serialization has a higher peak memory cost than Rust's row buffers.
  const batchSize = Math.min(parallelism, Math.floor((native ? 1048576 : 262144)/(size*size)) || 1,
    Math.floor((native ? 4194304 : 1048576)/Math.max(512,fftSize)**2) || 1);
  const frames:any[]=[];
  for (let i=0;i<lines.length;i+=batchSize) {
    const batch=[];
    for (const line of lines.slice(i,i+batchSize)) {
      if (input.cancelled?.()) throw new Error('Cancelled');
      const job=await prepareLine(base,input,line);
      if (!job) return null;
      batch.push(job);
    }
    if (input.cancelled?.()) throw new Error('Cancelled');
    if (native) {
      const jobs=batch.map(({packed:_,fieldWavelengthUm:__,...request})=>request);
      const host = typeof window !== 'undefined' && window === window.top ? (window as any).chrome?.webview : undefined;
      const {bytes, transfer} = await receivePsfPacket(
        transfer => invoke<ArrayBuffer>('run_psf_spectrum',{jobs,transfer}), host);
      const decoded = decodePsfSpectrum(bytes,jobs.length);
      for (const frame of decoded) frame.execution.transfer = transfer;
      frames.push(...decoded);
    } else {
      const replies = await Promise.all(batch.map(async (line,j)=>{
        const frame = webWorkers ? await runPsfWorker(line,j) : null;
        if (input.cancelled?.()) throw new Error('Cancelled');
        return frame ?? await webLine(line,rust);
      }));
      frames.push(...replies);
      if (!webWorkers && i+batchSize<lines.length) await new Promise<void>(resolve=>setTimeout(resolve,0));
    }
    for (const [j,job] of batch.entries()) {
      frames[i+j].conditions.fieldWavelengthUm = job.fieldWavelengthUm;
    }
  }
  return frames;
}
