import { z } from 'zod';

// The saved-design adapter and interactive compute operation share this exact
// allowlist. Never dispatch an arbitrary IPC method from a workflow or MCP.
export const calculators = Object.freeze({
  'spot':'runNativeSpotRaytrace', 'spherical-aberration':'runNativeSphericalAberration',
  'chief-ray-angle':'runNativeChiefRayAngle', 'paraxial':'runNativeParaxialMetrics', 'seidel':'runNativeSeidel',
  'astigmatism':'runNativeAstigmatism', 'transverse':'runNativeTransverseAberration',
  'angular-psf':'runAngularPsf', 'angular-mtf':'runAngularMtf',
  'opd-map':'runNativeOpdMap', 'opd-rms':'runNativeOpdRmsWaves', 'psf':'runNativePsfMap',
  'mtf':'runNativeMtfMap', 'field-mtf':'runNativeFieldMtfMap','through-focus-mtf':'runNativeThroughFocusMtfMap',
  'distortion':'runNativeDistortion', 'grid-distortion':'runNativeGridDistortion',
  'lateral-color':'runNativeMagnificationChromaticAberration',
  'transverse-rms':'runNativeTransverseRmsUm',
});

const optional = shape=>Object.fromEntries(Object.entries(shape).map(([k,v])=>[k,v.optional()]));
const num = z.number(), positive=num.positive();
const length = z.int().min(1).max(4096);
const rayCount = z.int().min(1).max(1048576);
const um = positive.describe('Wavelength in micrometres');
const mode = z.enum(['primary','all']);
const index = z.int().min(0).describe('Zero-based row in the selected configuration');
const arr = scalar=>z.array(scalar).min(1).max(4096);
const surface = {surfaceIndex:index};
const light = {wavelengthMode:mode};
const rays = {rayCount,ringCount:z.int().min(1).max(10)};
const field = {objectIndex:index};
const chief = z.enum(['stop-center','entrance-pupil-center','transmitted-pupil-center']);
const display = z.enum(['raw','pistonRemoved','pistonTiltRemoved','pistonDefocusRemoved','pistonTiltDefocusRemoved']);
const sampling = z.enum(['entrance','stop']);
const planes = {afocalReferencePlane:z.enum(['exit-pupil','image-plane']), exitPupilPositionFromLastSurfaceMm:num};
const angular = {
  ...optional({...planes, ...surface,...field, defocusDiopters:num, pupilRadiusMm:positive, chiefRayMode:chief,
    pupilSamplingMode:sampling, gridSize:z.int().min(17).max(512), fftSize:z.int().min(64).max(1024),
    weights:arr(num.nonnegative()).max(64)}),
  wavelengths:arr(um).max(64),
};
const wave = z.strictObject({
  ...optional(planes),
  ...optional({...surface,...field,pupilRadiusMm:positive,chiefRayMode:chief,pupilSamplingMode:sampling,
    pupilNormalizationMode:z.enum(['fixed-entrance-pupil','effective-transmitted-pupil']),
    aimPupilSamplesToStop:z.boolean()}),
  referenceMode:z.enum(['exit-pupil','real-exit-pupil','image-sphere','image-plane','absolute','absolute2','afocal-image-space']).optional(),
  opdDisplayMode:display.optional(), gridSize:z.int().min(17).max(2049).default(33), wavelengthUm:um,
});
const method=z.enum(['legacy-otf-axis','hopkins-tcc','malacara-wasm-required']);
const scan={...field,steps:z.int().min(2).max(2049),samplingSize:z.int().min(8).max(2049),
  wavelengths:arr(um),pixelSizeUm:positive,zeroPadTo:length,pupilSamplingMode:sampling,opdDisplayMode:display,method};
const aberrations={...surface,...rays,...light,pattern:z.enum(['annular','grid','cross'])};
const trans={...aberrations,wavelength:um};
const values=arr(arr(num));
const opt=shape=>z.strictObject(optional(shape)).default({});
const parameters={
  'spot':opt({...surface,...rays,...light,pattern:z.enum(['annular','grid']),strictChiefOnly:z.boolean(),independentObjectOrigins:z.boolean()}),
  'spherical-aberration':opt({...surface,...light,rayCount,referenceFocusMode:z.enum(['primary-paraxial','current-paraxial','chief-ray'])}),
  'chief-ray-angle':opt({}), paraxial:opt({}), seidel:opt({afocal:z.boolean(),referenceWavelengthUm:um}),
  astigmatism:opt({...aberrations,pointCount:length,chiefRayMode:chief}),
  transverse:opt(trans),'transverse-rms':opt({...trans,component:z.enum(['total','meridional','sagittal'])}),
  'angular-psf':z.strictObject(angular),
  'angular-mtf':z.strictObject({...angular, frequenciesCyclesPerMrad:arr(num.nonnegative()).max(2049),
    method:z.enum(['diffraction','geometric']).optional()}),
  'opd-map':wave,'opd-rms':wave,
  'psf':z.strictObject({gridOpd:values.describe('Square OPD array in micrometres'),pupilMask:arr(arr(z.boolean())),wavelengthUm:um,
    ...optional({pixelSizeUm:positive,zeroPadTo:length,removeTilt:z.boolean(),gridAmplitude:values,recenterIfWrapped:z.boolean(),
      includeComplexField:z.boolean(),propagationMode:z.enum(['coherent-fft','auto'])})}),
  'mtf':z.strictObject({psfData:values,pixelSizeUm:positive,...optional({points:length,maxFrequencyLpmm:positive,
    sampleFrequenciesLpmm:arr(num.nonnegative()),directEvalOnly:z.boolean(),method:z.literal('legacy-otf-axis')})}),
  'field-mtf':opt({...scan,weights:arr(num.nonnegative()),sampleFromObjectRows:z.boolean(),
    firstFrequencyLpmm:positive,secondFrequencyLpmm:positive,thirdFrequencyLpmm:positive,
    fieldMin:num,fieldMax:num,fieldAxisMode:z.enum(['angle','height']),adaptiveSampling:z.boolean(),
    adaptiveThreshold:positive,adaptiveInitialSteps:length}),
  'through-focus-mtf':opt({...scan,targetFrequencyLpmm:positive,defocusMinMm:num,defocusMaxMm:num}),
  distortion:z.strictObject({fieldSamples:arr(num),...optional({...surface,heightMode:z.boolean(),wavelength:um,
    distortionMetric:z.enum(['chief-ray','spot-gravity'])})}),
  'grid-distortion':opt({...surface,gridSize:z.int().min(2).max(1025),wavelength:um,sensorWidthMm:positive,sensorHeightMm:positive}),
  'lateral-color':z.strictObject({fieldSamples:arr(num),...optional({...surface,wavelengths:arr(um),
    referenceWavelength:um,heightMode:z.boolean(),imageHeightMode:z.boolean(),...rays})}),
};

export const configurationId=z.union([z.string().trim().min(1), z.int()]);
export const calculatorInput=z.discriminatedUnion('name',Object.keys(calculators).map(name=>z.strictObject({
  name:z.literal(name),configurationId:configurationId.optional(),parameters:parameters[name],
})));

export function validateCalculator(input, rows, objects) {
  const {gridOpd,pupilMask,gridAmplitude,psfData,zeroPadTo,objectIndex,surfaceIndex,...p}=input.parameters;
  if (surfaceIndex !== undefined && surfaceIndex>=rows.length) throw new Error('Unknown surfaceIndex');
  if (objectIndex !== undefined && objectIndex>=objects.length) throw new Error('Unknown objectIndex');
  if (p.weights && (!p.wavelengths || p.weights.length!==p.wavelengths.length || !p.weights.some(x=>x>0))) {
    throw new Error('Provide one weight per wavelength, including a positive weight.');
  }
  if (p.defocusMinMm>=p.defocusMaxMm || p.fieldMin>p.fieldMax) throw new Error('Invalid scan range.');
  const n=(gridOpd??psfData)?.length;
  for (const a of [gridOpd,pupilMask,gridAmplitude,psfData]) {
    if (a && (a.length!==n || a.some(row=>row.length!==n))) throw new Error('Expected matching square arrays.');
  }
  if (pupilMask && !pupilMask.some(row=>row.some(Boolean))) throw new Error('Empty pupil mask.');
  if (psfData && (!psfData.some(row=>row.some(v=>v>0)) || psfData.some(row=>row.some(v=>v<0)))) {
    throw new Error('Expected non-negative PSF data with positive energy.');
  }
  if (zeroPadTo < (n??p.samplingSize)) throw new Error('zeroPadTo must not crop the pupil.');
}
