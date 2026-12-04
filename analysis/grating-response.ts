/** Reflective thin-phase-screen approximation; NOT a vector/RCWA solver.
 * z is a positive recess into the substrate, u is the dispersion coordinate
 * measured in periods. The coefficient is integral exp(i 4π n z cosα/λ)
 * exp(-i 2π m u) du. Power is R |c_m|² (paraxial screen convention).
 * No facet shadowing, evanescent coupling, polarization or coating phase.
 */
export interface ReflectiveGratingProfile {
  kind: 'rectangular' | 'blazed';
  dutyCycle: number;
  depthUm: number;
  blazeAngleDeg: number;
  reflectivity: number;
}

export function validateGratingProfile(profile: ReflectiveGratingProfile): void {
  if (!['rectangular', 'blazed'].includes(profile.kind)) throw new Error('Unsupported reflective groove profile.');
  if (!(Number.isFinite(profile.reflectivity) && profile.reflectivity >= 0 && profile.reflectivity <= 1)) throw new Error('Grating substrate reflectivity must be 0–1.');
  if (profile.kind === 'rectangular' && !(Number.isFinite(profile.dutyCycle) && profile.dutyCycle > 0 && profile.dutyCycle < 1 && Number.isFinite(profile.depthUm) && profile.depthUm >= 0)) throw new Error('Rectangular grooves require 0 < duty cycle < 1 and nonnegative depth.');
  if (profile.kind === 'blazed' && !(Number.isFinite(profile.blazeAngleDeg) && Math.abs(profile.blazeAngleDeg) < 89)) throw new Error('Blaze angle must be between −89° and +89°. Its sign selects the favoured order.');
}

export function gratingProfileFromParameters(p: Record<string, any>): ReflectiveGratingProfile | undefined {
  if (p.gratingResponseModel !== 'scalar-profile') return undefined;
  const profile: ReflectiveGratingProfile = {
    kind: p.grooveProfile ?? 'rectangular', dutyCycle: Number(p.grooveDutyCycle ?? 0.5),
    depthUm: Number(p.grooveDepthUm ?? 0.1625), blazeAngleDeg: Number(p.blazeAngleDeg ?? 0),
    reflectivity: Number(p.substrateReflectivity ?? 1),
  };
  return profile;
}

function sinc(x: number): number { return Math.abs(x) < 1e-9 ? 1 - x * x / 6 : Math.sin(x) / x; }

export function reflectiveGratingResponse(profile: ReflectiveGratingProfile, wavelengthNm: number, order: number, densityLinesPerMm: number, incidenceCosine: number, incidentIndex = 1) {
  validateGratingProfile(profile);
  if (!(wavelengthNm > 0 && densityLinesPerMm > 0 && incidentIndex > 0 && Number.isFinite(wavelengthNm + densityLinesPerMm + incidentIndex) && Number.isInteger(order) && Number.isFinite(incidenceCosine) && Math.abs(incidenceCosine) <= 1 + 1e-12)) throw new Error('Invalid wavelength, order, density or incidence for grating response.');
  const cosine = Math.min(1, Math.abs(incidenceCosine));
  const depthUm = profile.kind === 'rectangular' ? profile.depthUm : 1000 / densityLinesPerMm * Math.tan(profile.blazeAngleDeg * Math.PI / 180);
  const phaseDepth = 4 * Math.PI * incidentIndex * depthUm * cosine / (wavelengthNm * 1e-3);
  let re: number, im: number;
  if (profile.kind === 'blazed') {
    const x = phaseDepth / 2 - Math.PI * order;
    re = sinc(x) * Math.cos(x); im = sinc(x) * Math.sin(x);
  } else if (order === 0) {
    re = 1 - profile.dutyCycle + profile.dutyCycle * Math.cos(phaseDepth);
    im = profile.dutyCycle * Math.sin(phaseDepth);
  } else {
    const x = Math.PI * order * profile.dutyCycle;
    const f = profile.dutyCycle * sinc(x);
    re = f * ((Math.cos(phaseDepth) - 1) * Math.cos(x) + Math.sin(phaseDepth) * Math.sin(x));
    im = f * (Math.sin(phaseDepth) * Math.cos(x) - (Math.cos(phaseDepth) - 1) * Math.sin(x));
  }
  const amplitude = Math.sqrt(profile.reflectivity);
  return { amplitudeRe: amplitude * re, amplitudeIm: amplitude * im, power: profile.reflectivity * (re * re + im * im), phaseRad: Math.atan2(im, re), depthUm };
}

export type ReflectionGratingLayout = 'littrow' | 'littman';
/** Fixed design-wavelength alignment in air, signed mλ/d = sinα + sinβ. */
export function reflectionGratingAngles(layout: ReflectionGratingLayout, densityLinesPerMm: number, wavelengthNm: number, order: number, incidenceAngleDeg = 30) {
  if (!(densityLinesPerMm > 0 && wavelengthNm > 0 && Number.isFinite(densityLinesPerMm + wavelengthNm) && Number.isInteger(order) && Math.abs(order) <= 1 && order !== 0)) throw new Error('Setup templates support physical ±1 ports; enter a positive density and wavelength.');
  const q = order * wavelengthNm * 1e-6 * densityLinesPerMm;
  const alpha = layout === 'littrow' ? Math.asin(q / 2) : incidenceAngleDeg * Math.PI / 180;
  const beta = Math.asin(q - Math.sin(alpha));
  if (![alpha, beta].every(Number.isFinite) || Math.abs(alpha) >= Math.PI / 2 || Math.abs(beta) >= Math.PI / 2) throw new Error('The selected order does not propagate at this design wavelength / angle.');
  return { incidenceAngleDeg: alpha * 180 / Math.PI, diffractionAngleDeg: beta * 180 / Math.PI };
}
