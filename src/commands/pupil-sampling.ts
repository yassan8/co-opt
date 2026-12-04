export const ANALYSIS_PUPIL_SAMPLING_OPTIONS = [32, 64, 128, 256, 512, 1024, 2048, 4096] as const;
export const PUPIL_SAMPLING_KEY = 'coopt.analysis.pupilSampling';

export function parsePupilSampling(input: string): number | null {
  if (input.toUpperCase() === 'AUTO') return null;
  const size = ANALYSIS_PUPIL_SAMPLING_OPTIONS.find(value => String(value) === input);
  if (size === undefined) throw new Error('PUPIL は AUTO または 32, 64, 128, 256, 512, 1024, 2048, 4096 から選んでください。');
  return size;
}

export function readPupilSampling(): number | null {
  try { return parsePupilSampling(localStorage.getItem(PUPIL_SAMPLING_KEY) ?? 'AUTO'); }
  catch { return null; }
}

export function writePupilSampling(value: string): void {
  const size = parsePupilSampling(value);
  if (size === null) localStorage.removeItem(PUPIL_SAMPLING_KEY);
  else localStorage.setItem(PUPIL_SAMPLING_KEY, String(size));
  window.dispatchEvent(new Event(PUPIL_SAMPLING_KEY));
}
