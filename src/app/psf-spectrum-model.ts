import { currentExecution } from '../shared/execution';
import { PSFPlotter } from '../../evaluation/psf/psf-plot.ts';
import { calculateMultiFieldPsfOpdRmsUm } from './multi-field-psf-model';
import {
  applyImagePlaneDefocus, derivePsfScale, raceWithCancel, throwIfCancelled,
  waitForFunction, type CancelToken, type WavelengthEntry,
} from './psf-input';

interface FieldInput {
  opticalRows: any[];
  fieldObjectRow: any;
  wavelengthEntries: WavelengthEntry[];
  selectedSamplingSize: number;
  fftSize: number;
  opdMode: string;
  token: CancelToken;
  onProgress: (percent:number, message:string)=>void;
  includeComplexField?: boolean;
  defocusMm?: number;
}

export async function computePsfSpectrum(input: FieldInput) {
  const { opticalRows, fieldObjectRow, wavelengthEntries, selectedSamplingSize, fftSize, opdMode,
    token, onProgress, includeComplexField = false, defocusMm = 0 } = input;
  const owner = currentExecution();
  throwIfCancelled(token);
  const scaleRows = applyImagePlaneDefocus(opticalRows, defocusMm);
  const scales = wavelengthEntries.map(({wavelength})=>derivePsfScale(
    scaleRows, wavelength, selectedSamplingSize, fftSize));
  const lines = wavelengthEntries.map(({wavelength},i)=>({
    wavelength, pixelSizeUm:scales[i].pixelSizeUm,
    diffractionFwhmUm:1.028*wavelength*scales[i].fNumberWorking,
  }));
  if (!includeComplexField && lines.every(l=>l.diffractionFwhmUm>0 && l.pixelSizeUm>0)) {
    const batch = await waitForFunction('runDesktopNativePsfBatchForPopup');
    onProgress(6,'Computing spectral PSFs...');
    const frames:any = await raceWithCancel(Promise.resolve(batch.fn({
      field:fieldObjectRow, size:selectedSamplingSize, fftSize, opdMode, defocusMm, lines,
      cancelled:()=>token.aborted, executionOwner:owner,
    })), token);
    throwIfCancelled(token);
    if (frames) {
      if (frames.length!==lines.length || frames.some((f:any)=>!f.psfData?.length)) {
        throw new Error('Incomplete spectral PSF batch');
      }
      const seen = new Set<number>();
      for (const {execution} of frames) {
        if (!execution) continue;
        if (execution.webWorker) seen.add(execution.webWorker);
        const observed = {rayonWorkersObserved: execution.rayonWorkersObserved, webWorkersObserved: seen.size};
        for (const [key, stage] of [['opd', 'Wavefront (OPD)'], ['detector', 'Detector'], ['psf', 'PSF']]) {
          owner?.response(stage, {backend: execution[key], ...observed, accelerator: key === 'psf' ? execution.accelerator : undefined});
        }
      }
      onProgress(92,'Combining wavelengths...');
      return frames.map((frame:any,i:number)=>({
        ...frame, ...wavelengthEntries[i],
        scale:{...scales[i],pixelSizeUm:frame.pixelSizeUm??scales[i].pixelSizeUm},
      }));
    }
  }

  // General surfaces, non-infinite conjugates, large grids and complex fields.
  const opdRunner = await waitForFunction('runDesktopNativeOpdMapForPopup');
  const psfRunner = await waitForFunction('runDesktopNativePsfMapForPopup');
  const spotRunner = await waitForFunction('runDesktopNativeSpotRaytraceForPopup');

  const computeOne = async (entry: WavelengthEntry, index: number) => {
    throwIfCancelled(token);
    const base = (index / wavelengthEntries.length) * 92;
    const span = 92 / wavelengthEntries.length;
    onProgress(base + span * 0.1, `OPD ${(entry.wavelength * 1000).toFixed(1)} nm`);
    const opd = await raceWithCancel(Promise.resolve(opdRunner.fn({
      objectIndex: 0,
      objectRowsOverride: [fieldObjectRow],
      gridSize: selectedSamplingSize,
      wavelengthUm: entry.wavelength,
      opdDisplayMode: opdMode,
      suppressProgressHud: true,
      defocusMm,
    })), token);
    onProgress(base + span * 0.48, `Detector rays ${(entry.wavelength * 1000).toFixed(1)} nm`);
    const spot = await raceWithCancel(Promise.resolve(spotRunner.fn({
      objectRows: [fieldObjectRow],
      rayCount: Math.max(257, selectedSamplingSize * selectedSamplingSize),
      ringCount: Math.max(8, Math.round(Math.sqrt(selectedSamplingSize))),
      pattern: 'grid',
      wavelengthMode: 'primary',
      wavelengthUm: entry.wavelength,
      defocusMm,
    })), token);
    const rayHitsUm = (Array.isArray((spot as any)?.series) ? (spot as any).series : [])
      .flatMap((series: any) => Array.isArray(series?.points) ? series.points : [])
      .map((point: any) => ({ xUm: Number(point?.xUm), yUm: Number(point?.yUm), weight: 1 }))
      .filter((point: any) => Number.isFinite(point.xUm) && Number.isFinite(point.yUm));

    const gridOpd = Array.from({ length: selectedSamplingSize }, () => new Array(selectedSamplingSize).fill(0));
    const gridAmplitude = Array.from({ length: selectedSamplingSize }, () => new Array(selectedSamplingSize).fill(0));
    const pupilMask = Array.from({ length: selectedSamplingSize }, () => new Array(selectedSamplingSize).fill(false));
    const displayGrid = Array.isArray((opd as any)?.displayOpdGrid) ? (opd as any).displayOpdGrid : [];
    const rawGrid = Array.isArray((opd as any)?.rawOpdGrid) ? (opd as any).rawOpdGrid : [];
    for (let y = 0; y < selectedSamplingSize; y += 1) {
      const displayRow = displayGrid[y] || [];
      const rawRow = rawGrid[y] || [];
      for (let x = 0; x < selectedSamplingSize; x += 1) {
        const rawCell = rawRow[x];
        if (rawCell === null || rawCell === undefined || rawCell === '') continue;
        const rawWaves = Number(rawCell);
        if (!Number.isFinite(rawWaves)) continue;
        const displayCell = displayRow[x];
        const displayWaves = displayCell === null || displayCell === undefined || displayCell === '' ? NaN : Number(displayCell);
        gridOpd[y][x] = (Number.isFinite(displayWaves) ? displayWaves : rawWaves) * entry.wavelength;
        gridAmplitude[y][x] = 1;
        pupilMask[y][x] = true;
      }
    }
    const validCount = pupilMask.reduce((sum, row) => sum + row.filter(Boolean).length, 0);
    if (validCount <= 0) throw new Error(`No valid pupil samples at ${(entry.wavelength * 1000).toFixed(1)} nm.`);
    const scale = scales[index];
    onProgress(base + span * 0.7, `PSF ${(entry.wavelength * 1000).toFixed(1)} nm`);
    const psf = await raceWithCancel(Promise.resolve(psfRunner.fn({
      gridOpd,
      gridAmplitude,
      pupilMask,
      wavelengthUm: entry.wavelength,
      pixelSizeUm: scale.pixelSizeUm,
      removeTilt: false,
      zeroPadTo: fftSize,
      recenterIfWrapped: false,
      propagationMode: 'auto',
      targetHitXGridMm: (opd as any)?.targetHitXGridMm,
      targetHitYGridMm: (opd as any)?.targetHitYGridMm,
      rayHitsUm,
      hybridOutputSize: 512,
      diffractionFwhmXUm: 1.028 * entry.wavelength * scale.fNumberWorking,
      diffractionFwhmYUm: 1.028 * entry.wavelength * scale.fNumberWorking,
      suppressProgressHud: true,
      referenceModeHint: (opd as any)?.referenceMode,
      chiefReferenceModeHint: (opd as any)?.chiefReferenceMode,
      referenceSphereCenterHint: (opd as any)?.referenceSphereCenter,
      referenceSphereRadiusMmHint: (opd as any)?.referenceSphereRadiusMm,
      objectIndexHint: 0,
      includeComplexField,
    })), token);
    owner?.response('Wavefront (OPD)', opd);
    owner?.response('Detector', spot);
    owner?.response('PSF', psf);
    return {
      wavelength: entry.wavelength,
      weight: entry.weight,
      psfData: Array.isArray((psf as any)?.psfData) ? (psf as any).psfData : [],
      metrics: (psf as any)?.metrics || null,
      backend: String((psf as any)?.backend || 'unknown'),
      execution: {opd:opd?.backend, detector:spot?.backend, psf:psf?.backend,
        rayonWorkersObserved:Math.max(opd?.rayonWorkersObserved??0,spot?.rayonWorkersObserved??0),batchSize:1},
      detectorHits: rayHitsUm.length, fftSize:psf?.fftSize,
      conditions:{wavelengthUm:entry.wavelength, referenceMode:opd?.referenceMode,
        referenceSphereRadiusMm:opd?.referenceSphereRadiusMm, pupilSamplingMode:opd?.pupilSamplingMode,
        gridSize:selectedSamplingSize, hitCount:validCount}, phaseSampling:psf?.phaseSampling,
      fieldOfViewUm:psf?.fieldOfViewUm,
      scale: {
        ...scale,
        pixelSizeUm: Number.isFinite(Number((psf as any)?.pixelSizeUm))
          ? Number((psf as any).pixelSizeUm)
          : scale.pixelSizeUm,
      },
      method: (psf as any)?.method === 'hybrid-geometric' ? 'hybrid-geometric' : 'coherent-fft',
      geometricSpanUm: (psf as any)?.geometricSpanUm,
      diagnostic: (psf as any)?.diagnostic,
      geometricSampling: (psf as any)?.geometricSampling,
      opdRmsUm: calculateMultiFieldPsfOpdRmsUm(gridOpd, pupilMask),
      fieldReal: Array.isArray((psf as any)?.fieldReal) ? (psf as any).fieldReal : undefined,
      fieldImag: Array.isArray((psf as any)?.fieldImag) ? (psf as any).fieldImag : undefined,
    };
  };

  const results: any[] = [];
  for (let index = 0; index < wavelengthEntries.length; index += 1) {
    results.push(await computeOne(wavelengthEntries[index], index));
  }
  throwIfCancelled(token);
  if (!results.length || !Array.isArray(results[0]?.psfData) || !results[0].psfData.length) {
    throw new Error('PSF returned no image data.');
  }
  return results;
}

export function describePsfSpectrum(results:any[]) {
  return results.map(({wavelength,weight,method,backend,metrics,scale,phaseSampling,
    conditions,execution,timingMs,detectorHits})=>({
    wavelengthUm:wavelength, weight, method, backend, metrics, pixelSizeUm:scale.pixelSizeUm,
    phaseSampling, conditions, execution, timingMs, detectorHits,
  }));
}

// Resample to the reference pitch before overlaying wavelengths. Keep the
// transmitted energy from every component, including unequal spectral weights.
export function mixPsfSpectrum(results:any[], colorMode:string) {
  const first = results[0];
  const trueColor = colorMode !== 'pseudo';
  const falseColor = colorMode === 'false';
  const targetPitch = Number(first.scale?.pixelSizeUm);
  const accumulator = first.psfData.map((row: any[]) => new Array(row.length).fill(0));
  const trueColorAccumulator = trueColor ? {
    red: accumulator.map((row: any[]) => new Float32Array(row.length)),
    green: accumulator.map((row: any[]) => new Float32Array(row.length)),
    blue: accumulator.map((row: any[]) => new Float32Array(row.length)),
  } : null;
  let sumWeights = 0;
  let weightedStrehl = 0;
  let strehlWeight = 0;
  let weightedFwhmX = 0;
  let weightedFwhmY = 0;
  let fwhmWeightX = 0;
  let fwhmWeightY = 0;
  let weightedOpdRmsUm = 0;
  let opdRmsWeight = 0;

  results.forEach((result) => {
    const grid = result.psfData;
    const weight = Number(result.weight);
    if (!Array.isArray(grid) || !grid.length || !(weight > 0)) return;
    const sourcePitch = Number(result.scale?.pixelSizeUm);
    const pitchRatio = Number.isFinite(sourcePitch) && sourcePitch > 0 && Number.isFinite(targetPitch) && targetPitch > 0
      ? targetPitch / sourcePitch
      : 1;
    const width = grid[0].length;
    const height = grid.length;
    const targetWidth = accumulator[0].length;
    const targetHeight = accumulator.length;
    const sameGrid = pitchRatio === 1 && width === targetWidth && height === targetHeight;
    const sourceCenterY = (height - 1) / 2;
    const targetCenterY = (targetHeight - 1) / 2;
    // Precompute columns once per line. The reference line is already on
    // the target grid. Other lines use bilinear sampling, zero beyond it.
    const xs = new Int32Array(targetWidth);
    const tx = new Float64Array(targetWidth);
    if (!sameGrid) {
      for (let x = 0; x < targetWidth; x++) {
        const sx = (width - 1) / 2 + (x - (targetWidth - 1) / 2) * pitchRatio;
        xs[x] = sx < 0 || sx > width - 1 ? -1 : Math.floor(sx);
        tx[x] = sx - xs[x];
      }
    }
    const rgb = trueColor
      ? (falseColor ? PSFPlotter.wavelengthToFalseColorLinearRGB(result.wavelength) : PSFPlotter.wavelengthToLinearRGB(result.wavelength))
      : [0, 0, 0];
    const [r,g,b] = rgb.map((v:number) => Number(v) || 0);
    for (let y = 0; y < targetHeight; y++) {
      const sy = sameGrid ? y : sourceCenterY + (y - targetCenterY) * pitchRatio;
      if (sy < 0 || sy > height - 1) continue;
      const y0 = Math.floor(sy);
      const ty = sy - y0;
      const row0 = grid[y0], row1 = grid[Math.min(y0 + 1, height - 1)];
      const out = accumulator[y];
      const red = trueColorAccumulator?.red[y];
      const green = trueColorAccumulator?.green[y];
      const blue = trueColorAccumulator?.blue[y];
      for (let x = 0; x < targetWidth; x++) {
        let value = row0[x];
        if (!sameGrid) {
          const x0 = xs[x];
          if (x0 < 0) continue;
          const x1 = Math.min(x0 + 1, width - 1);
          const t = tx[x];
          value = (row0[x0] * (1 - t) + row0[x1] * t) * (1 - ty)
            + (row1[x0] * (1 - t) + row1[x1] * t) * ty;
        }
        const weighted = (value || 0) * weight;
        out[x] += weighted;
        if (red && green && blue) {
          red[x] += weighted * r;
          green[x] += weighted * g;
          blue[x] += weighted * b;
        }
      }
    }
    sumWeights += weight;
    const strehl = Number(result.metrics?.strehlRatio);
    const fwhmX = Number(result.metrics?.fwhm?.x);
    const fwhmY = Number(result.metrics?.fwhm?.y);
    const opdRmsUm = Number(result.opdRmsUm);
    if (Number.isFinite(strehl)) { weightedStrehl += strehl * weight; strehlWeight += weight; }
    if (Number.isFinite(fwhmX)) { weightedFwhmX += fwhmX * weight; fwhmWeightX += weight; }
    if (Number.isFinite(fwhmY)) { weightedFwhmY += fwhmY * weight; fwhmWeightY += weight; }
    if (Number.isFinite(opdRmsUm)) { weightedOpdRmsUm += opdRmsUm * weight; opdRmsWeight += weight; }
  });
  if (sumWeights > 0 && Math.abs(sumWeights - 1) > 1e-12) {
    accumulator.forEach((row: number[]) => row.forEach((_, index) => { row[index] /= sumWeights; }));
    if (trueColorAccumulator) {
      [trueColorAccumulator.red, trueColorAccumulator.green, trueColorAccumulator.blue].forEach((plane) => {
        plane.forEach((row) => row.forEach((_, index) => { row[index] /= sumWeights; }));
      });
    }
  }

  const metrics = {
    ...(first.metrics || {}),
    strehlRatio: strehlWeight > 0 ? weightedStrehl / strehlWeight : first.metrics?.strehlRatio,
    opdRmsUm: opdRmsWeight > 0 ? weightedOpdRmsUm / opdRmsWeight : Number.NaN,
    fwhm: {
      ...(first.metrics?.fwhm || {}),
      x: fwhmWeightX > 0 ? weightedFwhmX / fwhmWeightX : first.metrics?.fwhm?.x,
      y: fwhmWeightY > 0 ? weightedFwhmY / fwhmWeightY : first.metrics?.fwhm?.y,
    },
  };
  // These are weighted component widths. The first spectral line's average
  // cannot stand in for the average of the two displayed axes.
  if (Number.isFinite(metrics.fwhm.x) && Number.isFinite(metrics.fwhm.y)) {
    metrics.fwhm.average = (metrics.fwhm.x + metrics.fwhm.y) / 2;
  }
  if (results.filter(line => line.weight > 0).length > 1) {
    currentExecution()?.add({stage:'Spectral combination', engine:'javascript'});
  }
  return {first,trueColor,targetPitch,accumulator,trueColorAccumulator,metrics};
}
