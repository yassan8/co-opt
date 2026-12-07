/** A face's semi-aperture limits transmitted rays. Its flat annulus extends to the mechanical rim. */
type Face = Record<string, any>;

export function supportsEdgeFlat(face: Face) {
  const shape = String(face._apertureShape ?? face.apertureShape ?? 'Circular').toLowerCase();
  const type = String(face.surfType ?? 'Spherical').toLowerCase();
  return !face['object type'] && !face._idealThinLens && face.opticalRole !== 'slit'
    && ['circular', 'circle'].includes(shape) && !(Number(face.semiX) > 0 || Number(face.semiY) > 0)
    && ['spherical', 'aspheric even', 'aspheric odd', 'qcon'].includes(type)
    && Number.isFinite(Number(face.semidia)) && Number(face.semidia) > 0;
}

export function edgeFlatWidth(face?: Face) {
  const width = Number(face?.edgeFlatWidthMm);
  return Number.isFinite(width) && width > 0 && face && supportsEdgeFlat(face) ? width : 0;
}

export function setEdgeFlatWidth(face: Face, width: number) {
  const outer = Number(face.semidia) + edgeFlatWidth(face);
  if (!supportsEdgeFlat(face) || !Number.isFinite(width) || width < 0 || width >= outer) return false;
  if (width === edgeFlatWidth(face)) return true;
  if (String(face.surfType).toLowerCase() === 'qcon') {
    // Q-con uses the clear radius as its implicit polynomial normalization.
    // Preserve the original sag when removing material outside the new aperture.
    const normalization = Number(face.qconNrad ?? face.qconNRadius ?? face.nrad ?? face.NRAD);
    if (!(Number.isFinite(normalization) && normalization > 0)) face.qconNrad = Number(face.semidia);
  }
  face.semidia = outer - width;
  if (width === 0) delete face.edgeFlatWidthMm;
  else face.edgeFlatWidthMm = width;
  return true;
}
