import { primaryTraceRows } from '../../data/optical-subsystems';
import { derivePupilAndFocalLengthMmFromParaxial } from '../../evaluation/spot-diagram.ts';
import { calculateImageSpaceDiffractionParams, findStopSurfaceIndex } from '../../raytracing/core/ray-paraxial.ts';
import { calculatePsfImagePixelSizeUm } from './psf-scale-model';

export type SelectOption = { value: string; label: string };
export type WavelengthEntry = { wavelength: number; weight: number };
export type CancelToken = {
  readonly aborted: boolean;
  readonly reason: unknown;
  abort: (reason?: unknown) => void;
  onAbort: (listener: (reason?: unknown) => void) => void;
};

function safeCall<T>(fn: () => T, fallback: T): T {
  try { return fn(); } catch (_) { return fallback; }
}

function getWindowCandidates(): any[] {
  const out: any[] = [];
  try {
    const explicitHost = (window as any).__analysisHostWindow;
    if (explicitHost && !explicitHost.closed) out.push(explicitHost);
  } catch (_) {}
  try {
    const parent = (window as any).parent;
    if (parent && parent !== window) out.push(parent);
  } catch (_) {}
  try {
    const opener = (window as any).opener;
    if (opener && !opener.closed) out.push(opener);
  } catch (_) {}
  out.push(window as any);
  return out.filter((value, index, all) => value && all.indexOf(value) === index);
}

function findFunction(name: string): { host: any; fn: (...args: any[]) => any } | null {
  for (const host of getWindowCandidates()) {
    try {
      if (typeof host?.[name] === 'function') return { host, fn: host[name].bind(host) };
    } catch (_) {}
  }
  return null;
}

export async function waitForFunction(name: string, timeoutMs = 12000): Promise<{ host: any; fn: (...args: any[]) => any }> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const match = findFunction(name);
    if (match) return match;
    await new Promise<void>((resolve) => window.setTimeout(resolve, 40));
  }
  throw new Error(`${name} is not available`);
}

export function getRows(host: any, kind: 'optical' | 'object' | 'source'): any[] {
  if (!host) return [];
  const functionName = kind === 'optical' ? 'getOpticalSystemRows' : kind === 'object' ? 'getObjectRows' : 'getSourceRows';
  const tableName = kind === 'optical' ? 'tableOpticalSystem' : kind === 'object' ? 'tableObject' : 'tableSource';
  let rows: any[] = [];
  if (typeof host[functionName] === 'function') {
    rows = safeCall(() => host[functionName](host[tableName]), [] as any[]);
    if (!Array.isArray(rows) || rows.length === 0) rows = safeCall(() => host[functionName](), [] as any[]);
  }
  if ((!Array.isArray(rows) || rows.length === 0) && host?.[tableName] && typeof host[tableName].getData === 'function') {
    rows = safeCall(() => host[tableName].getData(), [] as any[]);
  }

  try {
    let activeConfig: any = null;
    if (typeof host.getActiveConfiguration === 'function') activeConfig = safeCall(() => host.getActiveConfiguration(), null);
    if (!activeConfig && typeof host.loadSystemConfigurations === 'function') {
      const systemConfig = safeCall(() => host.loadSystemConfigurations(), null as any);
      const configs = Array.isArray(systemConfig?.configurations) ? systemConfig.configurations : [];
      activeConfig = configs.find((config: any) => String(config?.id) === String(systemConfig?.activeConfigId)) || configs[0] || null;
    }
    if (activeConfig) {
      let snapshot = kind === 'optical'
        ? (Array.isArray(activeConfig.opticalSystem) ? activeConfig.opticalSystem : [])
        : kind === 'object'
          ? (Array.isArray(activeConfig.object) ? activeConfig.object : [])
          : (Array.isArray(activeConfig.source) ? activeConfig.source : []);
      if (kind === 'optical') snapshot = primaryTraceRows(activeConfig) ?? snapshot;
      if (snapshot.length > 0) rows = snapshot;
    }
  } catch (_) {}

  return Array.isArray(rows)
    ? rows.map((row) => row && typeof row === 'object' ? { ...row } : row)
    : [];
}

export function getBestHost(): any {
  let best = window as any;
  let bestScore = -1;
  for (const host of getWindowCandidates()) {
    const score = getRows(host, 'optical').length * 10000 + getRows(host, 'object').length * 100 + getRows(host, 'source').length;
    if (score > bestScore) {
      best = host;
      bestScore = score;
    }
  }
  return best;
}

export function createCancelToken(): CancelToken {
  let aborted = false;
  let reason: unknown = null;
  const listeners: Array<(reason?: unknown) => void> = [];
  return {
    get aborted() { return aborted; },
    get reason() { return reason; },
    abort(nextReason: unknown = 'User requested stop') {
      if (aborted) return;
      aborted = true;
      reason = nextReason;
      listeners.forEach((listener) => safeCall(() => listener(nextReason), undefined));
    },
    onAbort(listener) {
      if (typeof listener !== 'function') return;
      if (aborted) safeCall(() => listener(reason), undefined);
      else listeners.push(listener);
    },
  };
}

export function throwIfCancelled(token: CancelToken) {
  if (!token.aborted) return;
  const error: any = new Error(String(token.reason || 'Cancelled'));
  error.code = 'CANCELLED';
  throw error;
}

export async function raceWithCancel<T>(promise: Promise<T>, token: CancelToken): Promise<T> {
  throwIfCancelled(token);
  const cancelled = new Promise<T>((_, reject) => token.onAbort((reason) => {
    const error: any = new Error(String(reason || 'Cancelled'));
    error.code = 'CANCELLED';
    reject(error);
  }));
  return Promise.race([promise, cancelled]);
}

function isPrimaryRow(value: unknown): boolean {
  if (value === true || value === 1) return true;
  const normalized = String(value ?? '').trim().toLowerCase();
  return normalized.includes('primary') || ['true', 'yes', '1'].includes(normalized);
}

export function getPrimaryWavelength(host: any, sourceRows: any[]): number {
  const direct = Number(safeCall(() => host?.getPrimaryWavelength?.(), NaN));
  if (Number.isFinite(direct) && direct > 0) return direct;
  const primary = sourceRows.find((row) => isPrimaryRow(row?.primary));
  const value = Number(primary?.wavelength ?? sourceRows[0]?.wavelength);
  return Number.isFinite(value) && value > 0 ? value : NaN;
}

export function buildObjectOptions(rows: any[]): SelectOption[] {
  if (!rows.length) return [{ value: '0', label: '1' }];
  return rows.map((object, index) => {
    const type = String(object?.position ?? object?.object ?? object?.Object ?? object?.objectType ?? 'Point');
    const x = object?.x ?? object?.xHeightAngle ?? 0;
    const y = object?.y ?? object?.yHeightAngle ?? 0;
    return { value: String(index), label: `${index + 1}: ${type} (${x}, ${y})` };
  });
}

export function buildWavelengthOptions(host: any, sourceRows: any[]): SelectOption[] {
  const primary = getPrimaryWavelength(host, sourceRows);
  const out: SelectOption[] = [{ value: 'all', label: 'All' }];
  const seen = new Set<string>();
  sourceRows.forEach((row) => {
    const wavelength = Number(row?.wavelength);
    if (!Number.isFinite(wavelength) || wavelength <= 0) return;
    const key = wavelength.toFixed(9);
    if (seen.has(key)) return;
    seen.add(key);
    const nm = wavelength * 1000;
    out.push({
      value: String(wavelength),
      label: Number.isFinite(primary) && Math.abs(wavelength - primary) < 1e-9
        ? `${nm.toFixed(1)} nm (primary)`
        : `${nm.toFixed(1)} nm`,
    });
  });
  if (out.length === 1 && Number.isFinite(primary) && primary > 0) {
    out.push({ value: String(primary), label: `${(primary * 1000).toFixed(1)} nm (primary)` });
  }
  return out;
}

export function buildWavelengthEntries(value: string, sourceRows: any[], primary: number): WavelengthEntry[] {
  const raw: WavelengthEntry[] = [];
  if (value !== 'all') {
    const selected = Number(value);
    const wavelength = Number.isFinite(selected) && selected > 0 ? selected : primary;
    if (Number.isFinite(wavelength) && wavelength > 0) raw.push({ wavelength, weight: 1 });
  } else {
    sourceRows.forEach((row) => {
      const wavelength = Number(row?.wavelength);
      if (!Number.isFinite(wavelength) || wavelength <= 0) return;
      const weightRaw = Number(row?.weight);
      raw.push({ wavelength, weight: Number.isFinite(weightRaw) && weightRaw > 0 ? weightRaw : 1 });
    });
  }
  if (!raw.length && Number.isFinite(primary) && primary > 0) raw.push({ wavelength: primary, weight: 1 });
  if (!raw.length) throw new Error('Primary wavelength is unavailable. Please set Source Primary Wavelength.');

  const merged: WavelengthEntry[] = [];
  raw.forEach((entry) => {
    const existing = merged.find((candidate) => Math.abs(candidate.wavelength - entry.wavelength) < 1e-9);
    if (existing) existing.weight += entry.weight;
    else merged.push({ ...entry });
  });
  const total = merged.reduce((sum, entry) => sum + (Number(entry.weight) || 0), 0);
  merged.forEach((entry) => { entry.weight = total > 0 ? entry.weight / total : 1 / merged.length; });
  if (Number.isFinite(primary) && primary > 0) {
    merged.sort((left, right) => {
      const leftPrimary = Math.abs(left.wavelength - primary) < 1e-9 ? 0 : 1;
      const rightPrimary = Math.abs(right.wavelength - primary) < 1e-9 ? 0 : 1;
      return leftPrimary !== rightPrimary ? leftPrimary - rightPrimary : left.wavelength - right.wavelength;
    });
  }
  return merged;
}

export function derivePsfScale(opticalRows: any[], wavelength: number, samplingSize: number, fftSize: number) {
  let pupilDiameterMm = Number.NaN;
  let focalLengthMm = Number.NaN;
  let fNumberWorking = Number.NaN;
  let conjugateType: 'finite' | 'infinite' | 'unknown' = 'unknown';
  try {
    const diffraction = calculateImageSpaceDiffractionParams(opticalRows, wavelength) as any;
    const fNumber = Number(diffraction?.fNumberWorking);
    const focalLength = Number(diffraction?.focalLengthMm);
    if (Number.isFinite(fNumber) && fNumber > 0) fNumberWorking = fNumber;
    if (diffraction?.conjugateType === 'finite' || diffraction?.conjugateType === 'infinite') {
      conjugateType = diffraction.conjugateType;
    }
    if (Number.isFinite(fNumber) && fNumber > 0 && Number.isFinite(focalLength) && focalLength > 0) {
      focalLengthMm = Math.abs(focalLength);
      pupilDiameterMm = focalLengthMm / fNumber;
    }
  } catch (_) {}
  if (!(Number.isFinite(pupilDiameterMm) && pupilDiameterMm > 0)) {
    try {
      const stopIndex = Number(findStopSurfaceIndex(opticalRows));
      const stop = Number.isFinite(stopIndex) && stopIndex >= 0 ? opticalRows[stopIndex] : null;
      const raw = stop?.semidia ?? stop?.Semidia ?? stop?.['Semi Diameter'] ?? stop?.aperture ?? stop?.Aperture;
      const value = Math.abs(Number(raw));
      if (Number.isFinite(value) && value > 0) {
        const apertureIsDiameter = stop && (stop.aperture !== undefined || stop.Aperture !== undefined);
        pupilDiameterMm = apertureIsDiameter ? value : value * 2;
      }
    } catch (_) {}
  }
  if (!(Number.isFinite(pupilDiameterMm) && pupilDiameterMm > 0) || !(Number.isFinite(focalLengthMm) && focalLengthMm > 0)) {
    try {
      const paraxial = derivePupilAndFocalLengthMmFromParaxial(opticalRows, wavelength, true) as any;
      if (!(Number.isFinite(pupilDiameterMm) && pupilDiameterMm > 0)) pupilDiameterMm = Number(paraxial?.pupilDiameterMm);
      if (!(Number.isFinite(focalLengthMm) && focalLengthMm > 0)) focalLengthMm = Number(paraxial?.focalLengthMm);
    } catch (_) {}
  }
  if (!(Number.isFinite(pupilDiameterMm) && pupilDiameterMm > 0)) pupilDiameterMm = 10;
  if (!(Number.isFinite(focalLengthMm) && focalLengthMm > 0)) focalLengthMm = 100;
  if (!(Number.isFinite(fNumberWorking) && fNumberWorking > 0)) {
    fNumberWorking = Math.abs(focalLengthMm) / Math.max(1e-12, Math.abs(pupilDiameterMm));
  }
  const pixelSizeUm = calculatePsfImagePixelSizeUm(wavelength, fNumberWorking, samplingSize, fftSize);
  return { pupilDiameterMm, focalLengthMm, fNumberWorking, conjugateType, pixelSizeUm };
}

export function applyImagePlaneDefocus(opticalRows: any[], defocusMm: number): any[] {
  const cloned = (Array.isArray(opticalRows) ? opticalRows : [])
    .map((row) => row && typeof row === 'object' ? { ...row } : row);
  const shift = Number(defocusMm);
  if (!Number.isFinite(shift) || Math.abs(shift) < 1e-15) return cloned;
  let imageIndex = -1;
  for (let index = cloned.length - 1; index >= 0; index -= 1) {
    const row = cloned[index] || {};
    const objectType = String(row?.['object type'] ?? row?.object ?? row?.Object ?? '').trim().toLowerCase();
    if (objectType === 'image') {
      imageIndex = index;
      break;
    }
  }
  const precedingIndex = imageIndex > 0 ? imageIndex - 1 : Math.max(0, cloned.length - 2);
  if (precedingIndex < 0 || precedingIndex >= cloned.length) return cloned;
  const preceding = cloned[precedingIndex] && typeof cloned[precedingIndex] === 'object'
    ? { ...cloned[precedingIndex] }
    : {};
  const thickness = Number(preceding.thickness);
  preceding.thickness = (Number.isFinite(thickness) ? thickness : 0) + shift;
  cloned[precedingIndex] = preceding;
  return cloned;
}
