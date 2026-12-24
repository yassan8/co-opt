// Protocol v1. Append only. Positions are the entire IPC payload for a run.
// Never send a view URL, form field, path, error, diagnostic, result or model.
export const features = [
  'spot-diagram', 'psf', 'multi-field-psf', 'mtf', 'field-mtf', 'relative-illumination',
  'spherical-aberration', 'astigmatism', 'magnification-chromatic-aberration',
  'chromatic-focus', 'transverse-aberration', 'integrated-aberration', 'opd-fan',
  'opd', 'zernike', 'distortion', 'distortion-grid', 'through-focus-spot',
  'through-focus-mtf', 'image-simulation', 'ghost', 'coherent-interferometer',
  'sensitivity-analysis', 'tolerance-analysis', 'system-data', 'glass-map',
  'camera-scan', 'sag', 'lens-drawing', 'optimize', 'render',
] as const;
const methods = ['none', 'kkt-sqp', 'slsqp', 'kkt', 'lm', 'cd', 'global-search', 'global-sqp', 'global-al', 'global-lm', 'unknown'] as const;
const engines = ['unknown', 'native', 'rayon', 'cuda-oxide', 'cubecl-cuda', 'cuda-cufft', 'rust-wasm', 'javascript', 'mixed-gpu'] as const;
const outcomes = ['completed', 'partial', 'cancelled', 'failed', 'opened'] as const;
const durations = ['under_1s', '1_to_5s', '5_to_30s', '30_to_120s', 'over_120s'] as const;
const fields = [features, methods, engines, outcomes, durations] as const;
export type UsagePacket = [number,number,number,number,number];
export type Identity = { clientId:string; os:'windows'|'macos'; version:string };

export function validIdentity(data: unknown): data is Identity {
  const d = data as Identity;
  return !!d && (d.os === 'windows' || d.os === 'macos') &&
    typeof d.clientId === 'string' && /^[0-9a-f]{12}4[0-9a-f]{3}[89ab][0-9a-f]{15}$/.test(d.clientId) &&
    typeof d.version === 'string' && /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(d.version);
}

export function validPacket(value: unknown): value is UsagePacket {
  return Array.isArray(value) && value.length === fields.length && fields.every((list,i)=>
    Number.isInteger(value[i]) && value[i] >= 0 && value[i] < list.length);
}

// Extract only categories. Unknown operations (including automatic layout
// redraws), pending calculations and unrecognised data are never forwarded.
export function usagePacket(operation:string, method:string|undefined, status:string, elapsed:number,
  steps:ReadonlyArray<{engine:string; accelerator?:string; rayonWorkersObserved?:number}>): UsagePacket | null {
  const index = (a:readonly string[],v:unknown) => typeof v === 'string' ? a.indexOf(v) : -1;
  const action = index(features, operation);
  const result = index(outcomes, status);
  if (action < 0 || result < 0 || !Number.isFinite(elapsed) || elapsed < 0) return null;
  if (status==='opened') return [action,0,0,result,0];
  if (operation==='render') return null;
  const gpu = new Set(steps.filter(s=>s.engine==='native-rust' &&
    ['cuda-oxide','cubecl-cuda','cuda-cufft'].includes(s.accelerator!)).map(s=>s.accelerator));
  const engine = gpu.size > 1 ? 'mixed-gpu' : gpu.size ? [...gpu][0] :
    steps.some(s=>s.engine==='native-rust' && s.rayonWorkersObserved! > 0) ? 'rayon' :
    steps.some(s=>s.engine==='native-rust') ? 'native' :
    steps.some(s=>s.engine==='rust-wasm') ? 'rust-wasm' :
    steps.some(s=>s.engine==='javascript') ? 'javascript' : 'unknown';
  const m = index(methods,method);
  return [action,operation==='optimize' ? m > 0 ? m : methods.length-1 : 0,
    index(engines,engine),result,elapsed < 1000 ? 0 : elapsed < 5000 ? 1 : elapsed < 30000 ? 2 : elapsed < 120000 ? 3 : 4];
}

export function usageLabels(packet:UsagePacket) {
  const [f,m,e,o,d]=packet;
  return {coopt_feature:features[f],coopt_method:methods[m],coopt_engine:engines[e],
    coopt_outcome:outcomes[o],coopt_duration:durations[d]};
}
