import { z } from 'zod';
import { surfaceOperations } from './surface-contract.mjs';
import { calculatorInput, configurationId as id } from './calculator-schema.mjs';

const positive = z.number().positive();
const grid = z.int().min(17).max(2049);
export const waveCondition = z.strictObject({
  configurationId: id.optional(),
  field: z.int().min(1).describe('1-based saved field number'),
  wavelengthNm: positive,
  gridSize: grid.optional(),
  pupilRadiusMm: positive.optional(),
  referenceMode: z.enum(['exit-pupil', 'real-exit-pupil', 'image-sphere', 'optalix-direct', 'afocal-image-space']).optional(),
  opdDisplayMode:z.enum(['raw','pistonTiltRemoved']).optional(),
  afocalReferencePlane:z.enum(['exit-pupil','image-plane']).optional(),
  exitPupilPositionFromLastSurfaceMm:z.number().optional(),
  referenceSphereRadiusMm: positive.optional(),
});
export const waveConditions = z.array(waveCondition).min(1).max(64);
export const spotConditions = z.array(z.strictObject({
  configurationId:id.optional(), field:z.int().min(1), wavelengthNm:positive,
  pattern:z.enum(['annular','grid']).default('annular'),
  rayCount:z.int().min(1).max(524288).default(1024), ringCount:z.int().min(1).max(64).optional(),
}).refine(c=>c.pattern!=='grid' || c.ringCount===undefined,'ringCount applies only to annular spots')).min(1).max(64);
export const mtfConditions = z.strictObject({
  configurations: z.array(z.strictObject({ id, focalLengthMm: positive })).min(1),
  frequenciesLpMm: z.array(z.number().nonnegative()).min(1),
  methods: z.array(z.enum(['geometric', 'diffraction'])).min(1),
  spectra: z.array(z.union([z.literal('source'), positive])).min(1),
  sampling: z.array(z.strictObject({
    grid, imageHeightsMm: z.array(z.number()).min(1),
  })).min(1),
});

const dict = z.record(z.string(),z.unknown());
const vec2=z.tuple([z.number(),z.number()]);
const pair=z.array(z.number()).max(4096);
const reflectance=z.number().min(0).max(1);
const housing=z.strictObject({
  version:z.literal(1),
  barrel:z.strictObject({startMm:z.number().nonnegative(),endMm:positive,entranceRadiusMm:positive,
    exitRadiusMm:positive,reflectance,diffuseFraction:reflectance.optional()}),
  baffles:z.array(z.strictObject({zMm:positive,radiusMm:z.number().nonnegative(),reflectance:reflectance.optional(),
    diffuseFraction:reflectance.optional()})).max(16).optional(),
  maxInteractions:z.int().min(1).max(64).optional(),minRelativePower:z.number().min(0).lt(1).optional(),
  seed:z.int().min(0).max(4294967295).optional(),
});
const surfaceRequest=z.strictObject({
  op:z.enum(surfaceOperations),configurationId:id.optional(),version:z.literal(1).optional(),
  surfaceId:z.string().optional(),surfaceIndex:z.int().positive().optional(),
  // Physical trace uses the same model and media resolution as surface v1.
  // UI controls, CLI JSON and MCP share these overrides and the Rust validators.
  emitter:dict.describe('Pupil, illumination or projection. samples per point, powerMw, stokes [I,Q,U,V]. For angular=tabulated use intensityTable [[angleDeg, relativeIntensity], ...] from 0.').optional(),
  baffleScan:z.strictObject({positionsMm:z.array(positive).min(1).max(32),
    radiiMm:z.array(z.number().nonnegative()).min(1).max(64),maxDirectLossPp:z.number().min(0).max(100)})
    .describe('lightTrace: compare a single black baffle in the empty barrel, increasing z and clear radii, allowed direct loss in percentage points.').optional(),
  coLight:housing.describe('lightTrace: coaxial barrel and internal annular baffles, mm from last vertex. Power reflectance and diffuse share from 0 to 1.').optional(),
  sensor:dict.describe('Active area, tilt, binned ROI, quantum efficiency and electronic response.').optional(),
  probe:vec2.optional(),summaryOnly:z.boolean().optional(),
  validateOnly:z.boolean().describe('physicalTrace: check settings without tracing a full bundle.').optional(),
  waveMap:dict.nullable().describe('Diffraction image of a pupil, a selected projection point (pointNumber from 1), or a collimated beam. Set engine cpu, auto or gpu. Null disables.').optional(),
  angleMap:z.strictObject({anglesDeg:z.array(z.number().min(0).lt(90)).min(1).max(1025),
    engine:z.enum(['cpu','auto','gpu']).optional()}).describe('filmSpectrum: increasing angles crossed with increasing sample wavelengths, up to 65536 cells.').optional(),
  spectralMode:z.enum(['primary','source','single']).optional(),
  film:dict.describe('Coherent layers in incident order with thicknessNm, n, k and optional dispersion.').optional(),
  diffraction:dict.describe('Kinoform or linear grating and selected order.').optional(),
  axisDeg:z.number().optional(),fromMm:z.number().optional(),toMm:z.number().optional(),
  intervals:z.int().min(16).max(8192).optional(),
  angleDeg:z.number().optional(),nIn:positive.optional(),nOut:positive.optional(),
  interaction:z.enum(['reflect','refract','pass']).optional(),maxOrder:z.int().min(0).max(128).optional(),
  normal:z.tuple([z.number(),z.number(),z.number()]).optional(),direction:z.tuple([z.number(),z.number(),z.number()]).optional(),
  iterations:z.int().min(1).max(150).optional(),
  x:z.number().optional(),y:z.number().optional(),xyMm:z.union([vec2,z.array(vec2).max(4096)]).optional(),uv:vec2.optional(),
  sectionYMm:z.array(z.number()).min(1).max(8193).describe('For sagMap, request only z(0, y) at these ordinates in mm. All positions must be valid.').optional(),
  gridSize:z.int().min(9).max(257).describe('Odd number of points per axis for sagMap, default 65.').optional(),
  powerMode:z.enum(['surface','lens','system','equivalent','image','defocus']).describe('Zone power on one interface, one lens or the system, or scalar lens, image or defocus power in D.').optional(),
  zoneId:z.string().min(1).describe('Follow a named zone as its boundaries move. Omit explicit innerMm and outerMm.').optional(),
  powerReference:z.enum(['absolute','paraxial']).optional(),
  innerMm:z.number().nonnegative().optional(),outerMm:positive.optional(),
  rings:z.int().min(1).max(64).optional(),profileSamples:z.int().min(3).max(2049).optional(),
  pointTarget:z.strictObject({targetDptr:z.number(),relation:z.enum(['=','<=','>=']),includeSamples:z.boolean().optional()})
    .describe('Check each ray height in the selected zone. The current value is the power at the worst height.').optional(),
  launchZMm:z.number().optional(),fit:z.strictObject({targetDptr:z.number()}).optional(),
  order:z.int().min(0).max(2).optional(),ray:dict.optional(),range:vec2.optional(),
  frontId:z.string().optional(),backId:z.string().optional(),axisPose:dict.optional(),
  domain:dict.optional(),reference:dict.optional(),limits:z.array(dict).optional(),integration:dict.optional(),
  removePiston:z.boolean().optional(),extrema:z.boolean().optional(),
  pupilRule:z.strictObject({version:z.literal(1),kind:z.literal('gaussDisk'),
    rings:z.int().min(1).max(64),spokes:z.int().min(1).max(4096),domain:z.enum(['entrance','stop']),
    innerRatio:z.number().min(0).lt(1),phaseRad:z.number(),normalization:z.literal('mean'),
    illumination:z.literal('uniform'),
    boundary:z.enum(['fixed','transmitted']).describe('Use the full disk mask or integrate transmitted intervals between real aperture edges.'),
    radialScan:z.int().min(4).max(256).describe('Initial subdivisions per azimuth in transmitted mode. Default 16.'),
    radialVariable:z.enum(['squaredRadius','radius']).describe('Integration coordinate in transmitted mode. Both use physical area weights.')}).partial().optional(),
  pupilRadiusMm:positive.optional(),radiusMm:positive.optional(),centerMm:vec2.optional(),
  originZMm:z.number().optional(),detectorZMm:z.number().optional(),
  pupilPose:dict.optional(),detectorPose:dict.optional(),stopSurfaceId:z.string().optional(),stopCenterMm:vec2.optional(),stopXY:vec2.optional(),
  samplingTarget:z.string().max(64).optional(),pupilSamplingMode:z.enum(['entrance','stop']).optional(),
  derivatives:z.boolean().optional(),includeReference:z.boolean().optional(),geometricChief:z.boolean().optional(),
  spotReference:z.enum(['chief','centroid']).optional(),returnRays:z.boolean().optional(),
  rayDetail:z.enum(['events','intercepts']).optional(),
  intensity:z.array(z.number().nonnegative()).max(65536).optional(),
  firstOrder:z.strictObject({azimuthRad:z.number()}).optional(),
  traceRayIds:z.array(z.int().nonnegative()).max(128).optional(),
  samples:z.array(dict).max(65536).optional(),chiefMm:vec2.optional(),dChiefMm:vec2.optional(),
  fieldNumber:z.int().positive().optional(),field:dict.optional(),fields:z.array(dict).min(1).max(64).optional(),
  wavelengthNm:positive.optional(),spectrum:z.array(dict).min(1).max(64).optional(),wavefront:dict.nullable().optional(),
  gradient:z.strictObject({mode:z.enum(['auto','valueOnly','adRequired','finiteDifferenceCheck']),
    variables:z.array(z.string()).max(4096).optional(),scales:pair.optional(),direction:pair.optional(),step:positive.optional()}).optional(),
  checks:z.array(dict).optional(),optimization:dict.optional(),updates:dict.optional(),
});

export const surfaceMemberConditions=surfaceRequest.omit({
  op:true,configurationId:true,version:true,gradient:true,optimization:true,updates:true,
});
export const surfaceConditions=surfaceRequest.extend({
  configurationSet:z.array(z.strictObject({
    id:z.string().min(1).max(128),configurationId:id,conditions:dict.optional(),
  })).min(2).max(64).optional(),
  sharedParameters:z.array(z.string().min(1)).max(4096).optional(),
});

// Explicit opt-in on existing analysis and optimization operations. Keep
// legacy controls and grid options out of a versioned calculation request.
export const surfaceActions={
  analyze:z.strictObject({name:z.enum(['spot-diagram','opd']),configurationId:id.optional(),surfaceV1:dict}),
  optimize:z.strictObject({method:z.literal('kkt-sqp').optional(),configurationId:id.optional(),surfaceV1:dict}),
};
export function surfaceAction(op,input) {
  if (op==='analyze' && !['spot-diagram','opd'].includes(input.name))
    throw new Error('UNSUPPORTED_SAMPLING / '+input.name+' does not use the Gaussian pupil');
  const {name,configurationId,surfaceV1:s}=surfaceActions[op].parse(input);
  const operation=op==='optimize'?'optimize':'traceWithJacobian';
  if (s.op!=null && s.op!==operation) throw new Error('Conflicting surface operation');
  if (configurationId!=null && s.configurationId!=null && String(configurationId)!==String(s.configurationId))
    throw new Error('Conflicting configuration IDs');
  const q={...s,op:operation};
  if (configurationId!=null) q.configurationId=configurationId;
  if (name==='opd'){
    if (q.samplingTarget && q.samplingTarget!=='opd-rms') throw new Error('UNSUPPORTED_SAMPLING / OPD');
    q.samplingTarget='opd-rms';
  }
  return q;
}

// One registration supplies Web examples, CLI usage, MCP tools and exported JSON Schemas.
export const savedOperations = Object.freeze({
  inspect: {
    label: '設計情報', tool: 'coopt_inspect_design', example: {},
    description: 'Read saved configuration IDs, wavelengths, field counts, hashes, entrance pupil and reference sphere.',
  },
  surface: {
    label:'面形状と瞳の評価',tool:'coopt_surface',conditions:surfaceConditions,
    example:{conditions:{op:'inspectSystem'}},
    description:'Evaluate a saved surface v1 design or explicitly project sequential rows. Inspect first. mm, nm. Use lightTrace for direct/stray irradiance and barrel/baffle comparisons, physicalTrace for polarized detector power and waveMap, filmSpectrum or filmDesign for coating layers, diffractionOrders for a grating and physicalProfile for the relief. Use inspectSystem for variable IDs, traceWithJacobian for weighted spot/OPD, optimize for a candidate copy.',
  },
  calculate: {
    label: '保存設計の計算', tool: 'coopt_calculate', conditions: calculatorInput,
    example: { conditions: { name: 'paraxial', configurationId: 1 } },
    description: 'Run a named optical calculator. Inspect first. Object and surface indices are zero based, wavelengths in micrometres. angular-psf and angular-mtf use saved rays, mrad and cycles/mrad. psf and mtf require input arrays. Use analyze for a complete analysis from a saved lens.',
  },
  'spot-rms': {
    label:'スポットRMS', tool:'coopt_spot_rms', conditions:spotConditions,
    example:{conditions:[{configurationId:1,field:1,wavelengthNm:587.5618,pattern:'annular',rayCount:1024,ringCount:10}]},
    description:'RMS spot radius in µm on the saved image plane using the physical stop. Inspect first. Field is 1-based. Choose annular or grid.',
  },
  'wavefront-rms': {
    label: '波面RMS', tool: 'coopt_wavefront_rms', conditions: waveConditions,
    example: { conditions: [{ configurationId: 1, field: 1, wavelengthNm: 550, gridSize: 33, referenceMode: 'exit-pupil' }] },
    description: 'Calculate wavefront RMS in waves and micrometres. real-exit-pupil uses the stop-centered chief at each field and wavelength on a fixed image with piston and tilt removed by default. exit-pupil keeps the paraxial option. Use afocal-image-space for a reference plane.',
  },
  mtf: {
    label: '変調伝達関数', tool: 'coopt_mtf', conditions: mtfConditions,
    example: { conditions: {
      configurations: [{ id: 1, focalLengthMm: 50 }], frequenciesLpMm: [10, 30],
      methods: ['diffraction'], spectra: [550], sampling: [{ grid: 33, imageHeightsMm: [0] }],
    } },
    description: 'Calculate sagittal and tangential MTF for specified image heights. Focal length is in mm and frequency is in lp/mm.',
  },
});
