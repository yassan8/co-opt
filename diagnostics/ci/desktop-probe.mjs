import { invoke } from '@tauri-apps/api/core';
import { emit } from '@tauri-apps/api/event';

export async function verify({ model, conditions, waves }) {
  try {
    if (!window.Tabulator || !window.LZString) throw new Error('Offline vendor scripts missing');
    if (typeof window.coopt?.run !== 'function') throw new Error('Desktop did not start');
    // Two adjacent point sources, horizontal separation 10 micrometres.
    const psfData = Array.from({ length: 16 }, () => Array(16).fill(0));
    psfData[8][7] = psfData[8][8] = 0.5;
    const native = await invoke('run_native_mtf_map', { req: {
      psfData, pixelSizeUm: 10, sampleFrequenciesLpmm: [0, 25, 50], directEvalOnly: true, method: 'fft',
    } });
    const result = await window.coopt.run({ steps: [
      { op: 'wavefront-rms', model, conditions: waves },
      { op: 'mtf', model, conditions },
    ] });
    if (!result.ok) throw new Error(result.error || 'Desktop analysis failed');
    await emit('coopt-verified', {
      native, waves: result.results[0].data.results, mtf: result.results[1].data,
    });
  } catch (error) {
    await emit('coopt-verified', { error: String(error) });
  }
}
