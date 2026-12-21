// Independent optical oracle. The pinned Optiland file contains measurements,
// not co-opt regression anchors. Use the same check on the two live engines.
import { readFileSync } from 'node:fs';

const pinned = JSON.parse(readFileSync(new URL('merit-0.6.3.json', import.meta.url), 'utf8'));

// Absolute in operand units. The aperture solver keeps a small margin at
// the rim. TA and coma interpolate a 51-ray fan rather than tracing at p
// directly. These budgets apply to this fixture only, not arbitrary lenses.
const tolerance = {
  OPD_RMS_WAVES: 1e-5, ZERN_COEFF: 1e-5, MTFT: 5e-6, MTFS: 5e-6, MTFA: 5e-6,
  FIELD_M_AT: 1e-4, FIELD_S_AT: 1e-4, AST_AT: 1e-4, TA_RMS_UM: 1e-5,
  SA: .002, SA_AT: .002, LA_RMS_UM: .002,
  SPOT_SIZE_RECT: .002, SPOT_SIZE_ANNULAR: .002,
  TA_M_AT: .05, COMA_AT: .05, LCA_RMS_UM: .001,
  DIST: 1e-7, DIST_AT: 1e-7, CRA_DEG: 1e-8,
};

export function compareMerit(measured, reference = pinned) {
  if (reference.optiland !== '0.6.3' || reference.stopMm !== 4.15 ||
      JSON.stringify(reference.wavelengthsUm) !== '[0.4861327,0.5875618,0.6562725]' ||
      JSON.stringify(reference.fieldDeg) !== '[0,6,12]' ||
      Object.keys(reference.out || {}).length !== 58 ||
      reference.wavefront?.frequencyLpMm!==10 || reference.wavefront.opdGrid!==17 ||
      reference.wavefront.mtfGrid!==32 || reference.wavefront.wavelengthUm!==0.5875618 ||
      reference.wavefront.fieldDeg!==6 ||
      Object.keys(reference.finiteObject || {}).sort().join(',') !== 'FNO_OBJ,NA_OBJ,OBJD' ||
      reference.finiteObject.OBJD !== 250 ||
      Object.keys(pinned.out).some(key => !Object.hasOwn(reference.out, key))) {
    throw Error('Unexpected Optiland conditions or operand set');
  }
  if (measured.wavefront?.length!==3 || measured.wavefront.some(p=>
      !Number.isFinite(p.radius) || !Number.isFinite(p.reference) ||
      !Number.isFinite(reference.wavefront.pupilRadiusMm) || !Number.isFinite(reference.wavefront.sphereRadiusMm) ||
      Math.abs(p.radius-reference.wavefront.pupilRadiusMm)>1e-10 ||
      Math.abs(p.reference-reference.wavefront.sphereRadiusMm)>1e-7)) {
    throw Error('Optiland merit comparison: inconsistent pupil or sphere');
  }
  const failures = [];
  let comparisons = 0;
  let largestFraction = 0;
  let limitingCase;
  function compare(key, actual, expected, absolute = 1e-9) {
    ++comparisons;
    const delta = Math.abs(actual-expected);
    if (!Number.isFinite(actual) || !Number.isFinite(expected) || delta > absolute) {
      failures.push({key, actual, expected, delta, absolute});
    }
    if (delta/absolute > largestFraction) {
      largestFraction = delta/absolute;
      limitingCase = key;
    }
  }
  for (const [key, value] of Object.entries(reference.out)) {
    compare(key, measured.out[key], value, tolerance[key]);
  }
  // Optiland reports RMS in waves. Compare the same measurement in µm without changing the oracle.
  compare('OPD_RMS_UM', measured.out.OPD_RMS_UM, reference.out.OPD_RMS_WAVES * reference.wavefront.wavelengthUm,
    tolerance.OPD_RMS_WAVES * reference.wavefront.wavelengthUm);
  for (const [key,value] of Object.entries(reference.finiteObject)) {
    compare('finite '+key,measured.finiteObject?.[key],value);
  }
  for (let i=0; i<3; i++) {
    compare('CRA_DEG '+(i+1), measured.angles?.[i], reference.angles?.[i], tolerance.CRA_DEG);
    for (const [j, key] of ['SA','LA_RMS_UM'].entries()) {
      compare(key+' '+(i+1), measured.spherical?.[i+1]?.[j], reference.spherical?.[i]?.[j], tolerance[key]);
    }
  }
  for (let i=0; i<5; i++) {
    compare('weighted error '+i, measured.penalties?.[i]?.[0], reference.penalties?.[i]?.[0], 1e-10);
    compare('SQP residual '+i, measured.penalties?.[i]?.[1], reference.penalties?.[i]?.[1], 1e-10);
  }
  if (failures.length) throw Error('Optiland merit comparison: '+JSON.stringify(failures));
  return {version:reference.optiland, operands:Object.keys(reference.out).length+Object.keys(reference.finiteObject).length, comparisons,
    limitingCase, largestFraction};
}
