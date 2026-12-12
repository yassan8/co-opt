/** Wavelength in micrometres. Shared across aberration and spot views. */
export function wavelengthColor(um: number): string {
  if (um < 0.45) return '#9557eb';
  if (um < 0.501) return '#2680ec';
  if (um < 0.57) return '#129966';
  if (um < 0.596) return '#cd9607';
  if (um < 0.625) return '#e77121';
  return '#dc414c';
}
