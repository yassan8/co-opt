// Stored on each design configuration. No lens inherits another project's mode.
export function imageSpaceOf(data) {
  const imageSpace = data?.imageSpace === 'afocal' ? 'afocal' : 'focal';
  const afocalReferencePlane = data?.afocalReferencePlane === 'image-plane' ? 'image-plane' : 'exit-pupil';
  return { imageSpace, afocalReferencePlane };
}

export function imageSpaceInput(data, name, parameters = {}) {
  const angular = name === 'angular-psf' || name === 'angular-mtf';
  if (data?.imageSpace==='afocal' && ['through-focus-mtf','field-mtf'].includes(name)) {
    throw Error('Use angular-mtf with objectIndex or defocusDiopters for afocal image space.');
  }
  if (!angular && name !== 'opd-map' && name !== 'opd-rms') return parameters;
  const saved = imageSpaceOf(data);
  const mode = parameters.referenceMode ?? (saved.imageSpace === 'afocal' ? 'afocal-image-space' : 'exit-pupil');
  if (!angular && mode !== 'afocal-image-space') {
    if (parameters.afocalReferencePlane != null || parameters.exitPupilPositionFromLastSurfaceMm != null) throw Error('afocalReferencePlane requires afocal-image-space.');
    return {...parameters, referenceMode:mode};
  }
  const plane=parameters.afocalReferencePlane ?? saved.afocalReferencePlane;
  if (parameters.exitPupilPositionFromLastSurfaceMm != null && plane!=='exit-pupil')
    throw Error('Explicit exit pupil position requires the exit-pupil plane.');
  const pupil = Number(data?.entrancePupilDiameterMm) / 2;
  return { ...(angular ? {} : {referenceMode:mode}), afocalReferencePlane:saved.afocalReferencePlane,
    ...(pupil > 0 ? {pupilRadiusMm:pupil} : {}), ...parameters };
}
