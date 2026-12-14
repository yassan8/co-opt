import type { NativePsfMapRequest, NativePsfMapResponse } from '../../shared/contracts/optics';
import type { RustRayTracingWasm } from '../../../rust-wasm/ts/raytracing/rust-raytracing-wasm.ts';
import type { PreparedPsfLine } from './psf-spectrum';

export async function runWasmPsfMap(
  payload: NativePsfMapRequest,
): Promise<NativePsfMapResponse> {
  const size = Array.isArray(payload?.gridOpd) ? payload.gridOpd.length : 0;
  if (size <= 0) throw new Error("runNativePsfMap(web): gridOpd is empty");
  const wavelengthUm = Number(payload?.wavelengthUm) || 0.5876;
  const { preloadRustRayTracingWasm, getRustRayTracingWasmInitError } = await import("../../../rust-wasm/ts/raytracing/rust-raytracing-wasm.ts");
  const rust = await preloadRustRayTracingWasm();
  const runNativePsfWasm = (rust as any)?.run_native_psf_from_opd_wasm_json;
  if (typeof runNativePsfWasm !== "function") {
    const initError = String(getRustRayTracingWasmInitError?.() || "").trim();
    throw new Error(
      "runNativePsfMap(web): Rust-WASM PSF API is unavailable. "
      + `Reason=${initError || "missing export run_native_psf_from_opd_wasm_json"}`,
    );
  }

  const rawOpdGrid = Array.from({ length: size }, (_, y) =>
    Array.from({ length: size }, (_, x) => {
      if (!payload?.pupilMask?.[y]?.[x]) return null;
      const opdUm = Number(payload?.gridOpd?.[y]?.[x]);
      if (!Number.isFinite(opdUm)) return null;
      return opdUm / Math.max(1e-12, wavelengthUm);
    }),
  );
  const displayOpdGrid = rawOpdGrid;
  const psfRaw = runNativePsfWasm(JSON.stringify({
    rawOpdGrid,
    displayOpdGrid,
    wavelengthUm,
    pixelSizeUm: Number.isFinite(Number(payload?.pixelSizeUm)) ? Number(payload?.pixelSizeUm) : 1,
    removeTilt: payload?.removeTilt === true,
    zeroPadTo: Number.isFinite(Number(payload?.zeroPadTo)) ? Number(payload.zeroPadTo) : 0,
    propagationMode: payload?.propagationMode,
    targetHitXGridMm: payload?.targetHitXGridMm,
    targetHitYGridMm: payload?.targetHitYGridMm,
    rayHitsUm: payload?.rayHitsUm,
    hybridOutputSize: payload?.hybridOutputSize,
    diffractionFwhmXUm: payload?.diffractionFwhmXUm,
    diffractionFwhmYUm: payload?.diffractionFwhmYUm,
    gridAmplitude: payload?.gridAmplitude,
    includeComplexField: payload?.includeComplexField === true,
  }));
  const res: any = (typeof psfRaw === "string") ? JSON.parse(psfRaw) : psfRaw;

  return {
    backend: String((res as any)?.backend || "web-rust-wasm-psf"),
    gridSize: size,
    fftSize: Array.isArray((res as any)?.psfData) ? (res as any).psfData.length : size,
    psfData: Array.isArray((res as any)?.psfData) ? (res as any).psfData : [],
    fieldReal: Array.isArray((res as any)?.fieldReal) ? (res as any).fieldReal : undefined,
    fieldImag: Array.isArray((res as any)?.fieldImag) ? (res as any).fieldImag : undefined,
    metrics: ((res as any)?.metrics || {}) as any,
    pixelSizeUm: Number.isFinite(Number((res as any)?.pixelSizeUm))
      ? Number((res as any).pixelSizeUm)
      : (Number.isFinite(Number(payload?.pixelSizeUm)) ? Number(payload?.pixelSizeUm) : undefined),
    method: (res as any)?.method === "hybrid-geometric" ? "hybrid-geometric" : "coherent-fft",
    fieldOfViewUm: Number.isFinite(Number((res as any)?.fieldOfViewUm))
      ? Number((res as any).fieldOfViewUm)
      : undefined,
    geometricSpanUm: (res as any)?.geometricSpanUm,
    geometricSampling: (res as any)?.geometricSampling,
    phaseSampling: (res as any)?.phaseSampling,
    diagnostic: typeof (res as any)?.diagnostic === "string" ? (res as any).diagnostic : undefined,
    message: String((res as any)?.message || "Computed via Web Rust/WASM PSF API"),
  };
}

// For the Web transport keep the resolved field, launch basis and grid
// identical to the desktop job. Only the actual binding changes here.
export async function webLine(job: PreparedPsfLine, rust: RustRayTracingWasm) {
  const p = job.packed;
  const { fields, count, stop, stopOnly, wavelength } = job.detector;
  if (!rust.psf_detector_hits || !rust.run_native_opd_map_wasm_json) throw new Error('PSF kernels unavailable');
  const start = performance.now();
  const output = rust.run_native_opd_map_wasm_json(JSON.stringify(job.opd));
  const opd = typeof output==='string' ? JSON.parse(output) : output;
  if (!opd?.hitCount || !Array.isArray(opd.rawOpdGrid)) throw new Error('No valid pupil samples');
  const gridOpd:number[][] = [];
  const pupilMask:boolean[][] = [];
  let n=0, mean=0, ss=0;
  for (let y=0; y<opd.rawOpdGrid.length; y++) {
    const row:number[]=[], mask:boolean[]=[];
    for (let x=0; x<opd.rawOpdGrid[y].length; x++) {
      const raw=opd.rawOpdGrid[y][x], display=opd.displayOpdGrid?.[y]?.[x];
      mask.push(Number.isFinite(raw));
      if (!Number.isFinite(raw)) { row.push(0); continue; }
      const um = (Number.isFinite(display) ? display : raw)*wavelength;
      row.push(um);
      const d=um-mean;
      mean+=d/(++n);
      ss+=d*(um-mean);
    }
    gridOpd.push(row);
    pupilMask.push(mask);
  }
  if (!n) throw new Error('No valid OPD samples');
  const phase = performance.now();
  const hits = rust.psf_detector_hits(Float64Array.from(fields), count, stop, stopOnly,
    wavelength, p.rowMeta, p.rowParams, p.rowOrigins, p.rowInvRots, p.rowRots);
  const rayHitsUm = Array.from({length:hits.length/2},(_,i)=>({xUm:hits[2*i], yUm:hits[2*i+1], weight:1}));
  const detector = performance.now();
  const psf = await runWasmPsfMap({
    gridOpd, pupilMask, wavelengthUm:wavelength, pixelSizeUm:job.pixelSizeUm,
    removeTilt:false, zeroPadTo:job.fftSize, recenterIfWrapped:false, propagationMode:'auto',
    targetHitXGridMm:opd.targetHitXGridMm, targetHitYGridMm:opd.targetHitYGridMm,
    rayHitsUm, hybridOutputSize:512, diffractionFwhmXUm:job.diffractionFwhmUm, diffractionFwhmYUm:job.diffractionFwhmUm,
  });
  const {wavelengthUm,opdReferenceWavelengthUm,referenceMode,chiefReferenceMode,
    referenceSphereRadiusMm,referenceSphereCenter,pupilSamplingMode,gridSize,hitCount,sampleCount,chiefImageLocalPoint} = opd;
  return {
    ...psf, opdRmsUm:Math.sqrt(Math.max(0,ss/n)), detectorHits:rayHitsUm.length,
    timingMs:{opd:phase-start,detector:detector-phase,psf:performance.now()-detector},
    conditions:{wavelengthUm,opdReferenceWavelengthUm,referenceMode,chiefReferenceMode,
      referenceSphereRadiusMm,referenceSphereCenter,pupilSamplingMode,gridSize,hitCount,sampleCount,chiefImageLocalPoint},
    execution:{opd:opd.backend,detector:'web-rust-wasm-detector',psf:psf.backend,rayonWorkersObserved:0,batchSize:1},
  };
}
