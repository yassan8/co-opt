import { focalOpdReference } from './zernike-request.ts';

function usesConfiguredSphere(system,mode,display) {
  return mode==='real-exit-pupil' ||
    (mode==='exit-pupil' && (!!system?.opdReferenceMode || display==='pistonTiltRemoved'));
}

// Keep the returned conditions within the public schema so they can be
// replayed unchanged. The internal sphere options belong to the kernel.
export function imageSpaceRequest(system,name,input) {
  const parameters=imageSpaceInput(system,name,input);
  const {referenceMode,opdDisplayMode,wavelengthUm,pupilRadiusMm}=parameters;
  if ((name==='opd-map'||name==='opd-rms') && usesConfiguredSphere(system,referenceMode,opdDisplayMode)) {
    return {parameters,request:{...focalOpdReference(referenceMode,wavelengthUm,pupilRadiusMm),...parameters}};
  }
  return {parameters,request:parameters};
}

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
  const savedMode = data?.opdReferenceMode;
  const mode = parameters.referenceMode ?? (saved.imageSpace === 'afocal' ? 'afocal-image-space'
    : savedMode ?? 'exit-pupil');
  if (!angular && mode !== 'afocal-image-space') {
    if (parameters.afocalReferencePlane != null || parameters.exitPupilPositionFromLastSurfaceMm != null) throw Error('afocalReferencePlane requires afocal-image-space.');
    const configuredSphere = usesConfiguredSphere(data,mode,parameters.opdDisplayMode);
    if (mode==='real-exit-pupil' && saved.imageSpace==='afocal') throw Error('A real exit-pupil sphere requires a focal image space.');
    const radius = Number(data?.entrancePupilDiameterMm)/2;
    return {...(configuredSphere ? {pupilSamplingMode:'entrance', ...(radius>0?{pupilRadiusMm:radius}:{})} : {}),
      ...parameters, referenceMode:mode, opdDisplayMode:parameters.opdDisplayMode ?? (configuredSphere ? 'pistonTiltRemoved' : 'raw')};
  }
  const plane=parameters.afocalReferencePlane ?? saved.afocalReferencePlane;
  if (parameters.exitPupilPositionFromLastSurfaceMm != null && plane!=='exit-pupil')
    throw Error('Explicit exit pupil position requires the exit-pupil plane.');
  const pupil = Number(data?.entrancePupilDiameterMm) / 2;
  return { ...(angular ? {} : {referenceMode:mode,opdDisplayMode:'raw'}), afocalReferencePlane:saved.afocalReferencePlane,
    ...(pupil > 0 ? {pupilRadiusMm:pupil} : {}), ...parameters };
}
