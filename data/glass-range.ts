/** Catalog nd (dimensionless) and Abbe number Vd. Both bounds are inclusive. */
export type GlassRange = { ndMin:number; ndMax:number; vdMin:number; vdMax:number };
export function validGlassRange(range:GlassRange):boolean {
  return !!range && [range.ndMin,range.ndMax,range.vdMin,range.vdMax].every(Number.isFinite) &&
    range.ndMin>=1 && range.ndMax>range.ndMin && range.vdMin>=0 && range.vdMax>range.vdMin;
}
export function insideGlassRange(range:GlassRange, glass:{nd:number;vd:number}):boolean {
  return validGlassRange(range) && glass.nd>=range.ndMin && glass.nd<=range.ndMax &&
    glass.vd>=range.vdMin && glass.vd<=range.vdMax;
}
