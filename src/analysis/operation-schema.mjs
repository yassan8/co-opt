import { z } from 'zod';
import { calculatorInput, configurationId as id } from './calculator-schema.mjs';

const positive = z.number().positive();
const grid = z.int().min(17).max(2049);
export const waveCondition = z.strictObject({
  configurationId: id.optional(),
  field: z.int().min(1).describe('1-based saved field number'),
  wavelengthNm: positive,
  gridSize: grid.optional(),
  pupilRadiusMm: positive.optional(),
  referenceMode: z.enum(['exit-pupil', 'image-sphere', 'optalix-direct']).optional(),
  referenceSphereRadiusMm: positive.optional(),
});
export const waveConditions = z.array(waveCondition).min(1).max(24);
export const mtfConditions = z.strictObject({
  configurations: z.array(z.strictObject({ id, focalLengthMm: positive })).min(1),
  frequenciesLpMm: z.array(z.number().nonnegative()).min(1),
  methods: z.array(z.enum(['geometric', 'diffraction'])).min(1),
  spectra: z.array(z.union([z.literal('source'), positive])).min(1),
  sampling: z.array(z.strictObject({
    grid, imageHeightsMm: z.array(z.number()).min(1),
  })).min(1),
});

// One registration supplies Web examples, CLI usage, MCP tools and exported JSON Schemas.
export const savedOperations = Object.freeze({
  inspect: {
    label: '設計情報', tool: 'coopt_inspect_design', example: {},
    description: 'Read saved configuration IDs, wavelengths, field counts, hashes, entrance pupil and reference sphere.',
  },
  calculate: {
    label: '保存設計の計算', tool: 'coopt_calculate', conditions: calculatorInput,
    example: { conditions: { name: 'paraxial', configurationId: 1 } },
    description: 'Run a named optical calculator. Inspect first. Object and surface indices are zero based, wavelengths in micrometres. PSF and MTF kernels require input arrays. Use analyze for a complete analysis from a saved lens.',
  },
  'wavefront-rms': {
    label: '波面RMS', tool: 'coopt_wavefront_rms', conditions: waveConditions,
    example: { conditions: [{ configurationId: 1, field: 1, wavelengthNm: 550, gridSize: 33, referenceMode: 'exit-pupil' }] },
    description: 'Calculate wavefront RMS in waves and micrometres using the saved image plane. Supply wavelength-specific radii explicitly if required.',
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
