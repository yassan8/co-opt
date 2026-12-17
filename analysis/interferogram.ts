/** Interference of two mutually coherent scalar waves at the same observation point.
 * Grid row zero is -Y. Null is an unilluminated, vignetted or ambiguous sample.
 * The phase bias / carrier are applied after the optical phase difference A - B. */
export interface FringeControls {
  wavelengthNm: number;
  phaseDeg: number;
  fringesX: number;
  fringesY: number;
  intensityRatio: number;
  multiplier: number;
}

export type PhaseGrid = (number | null)[][];
export interface ObservationGrid {
  waves: PhaseGrid;
  halfX: number;
  halfY: number;
  unit: 'mm' | 'pupil';
}
export const coordinate = (i: number, count: number, half: number) => half * (2 * i / (count - 1) - 1);

export function interferogram(grid: ObservationGrid, controls: FringeControls) {
  const {waves, halfX, halfY} = grid;
  const {wavelengthNm, phaseDeg, fringesX, fringesY, intensityRatio: ratio, multiplier} = controls;
  const n = waves.length;
  if (n < 2 || waves.some(row => row.length !== n) || !(halfX > 0 && halfY > 0) ||
      !(wavelengthNm > 0 && ratio >= 0 && multiplier > 0) ||
      ![halfX, halfY, wavelengthNm, ratio, multiplier, phaseDeg, fringesX, fringesY].every(Number.isFinite)) {
    throw Error('Check the sampling, wavelength, intensity ratio and fringe settings.');
  }
  // Peak of the two incident beams is (1+sqrt(r))^2. Preserve phase-dependent DC.
  const visibility = 2 * Math.sqrt(ratio) / (1 + ratio);
  let valid = 0, minimum = Infinity, maximum = -Infinity, minWaves = Infinity, maxWaves = -Infinity;
  let stepWaves = 0;
  const intensity = waves.map((row, j) => row.map((opd, i) => {
    if (opd == null || !Number.isFinite(opd)) return null;
    const phase = opd * multiplier + phaseDeg / 360 + fringesX * coordinate(i, n, .5) + fringesY * coordinate(j, n, .5);
    if (!Number.isFinite(phase)) throw Error('The phase is outside the supported range.');
    const value = (1 + visibility * Math.cos(2 * Math.PI * (phase % 1))) / (1 + visibility);
    valid++;
    minimum = Math.min(minimum, value);
    maximum = Math.max(maximum, value);
    minWaves = Math.min(minWaves, opd);
    maxWaves = Math.max(maxWaves, opd);
    if (i && row[i-1] != null) stepWaves = Math.max(stepWaves, Math.abs((opd - row[i-1]!) * multiplier + fringesX / (n-1)));
    if (j && waves[j-1][i] != null) stepWaves = Math.max(stepWaves, Math.abs((opd - waves[j-1][i]!) * multiplier + fringesY / (n-1)));
    return value;
  }));
  if (!valid) throw Error('No common illuminated samples. Check apertures, observation plane and sampling.');
  return {...grid, controls, intensity, valid, minimum, maximum, minWaves, maxWaves, stepWaves, visibility};
}
export type Interferogram = ReturnType<typeof interferogram>;

export function fringeCsv(data: Interferogram) {
  const {unit, waves, intensity, controls, halfX, halfY} = data;
  const rows = ['x_' + unit + ',y_' + unit + ',wavelength_nm,opd_waves,opd_um,intensity,valid,phase_deg,fringes_x,fringes_y,intensity_ratio,multiplier'];
  const n = waves.length;
  waves.forEach((row,j) => row.forEach((value,i) => {
    rows.push([coordinate(i,n,halfX), coordinate(j,n,halfY), controls.wavelengthNm,
      value, value == null ? null : value * controls.wavelengthNm / 1000, intensity[j][i], intensity[j][i] == null ? 0 : 1,
      controls.phaseDeg, controls.fringesX, controls.fringesY, controls.intensityRatio, controls.multiplier].join(','));
  }));
  return rows.join('\r\n');
}
