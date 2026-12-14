export const WIN_ANALYSIS_GROUPS = [
  {
    id: 'image-quality', label: 'Image Quality', items: [
      { value: 'spot-diagram', label: 'Spot Diagram' },
      { value: 'psf', label: 'PSF', beta: true },
      { value: 'multi-field-psf', label: 'Multi-Field PSF' },
      { value: 'mtf', label: 'MTF', beta: true },
      { value: 'field-mtf', label: 'Field MTF', beta: true },
      { value: 'relative-illumination', label: 'Relative Illumination' },
    ],
  },
  {
    id: 'aberrations', label: 'Aberrations', items: [
      { value: 'spherical-aberration', label: 'Spherical Aberration' },
      { value: 'astigmatism', label: 'Astigmatism' },
      { value: 'magnification-chromatic-aberration', label: 'Lateral Chromatic Aberration' },
      { value: 'chromatic-focus', label: 'Chromatic Aberration Map' },
      { value: 'transverse-aberration', label: 'Transverse Aberration' },
      { value: 'integrated-aberration', label: 'Integrated Aberration' },
      { value: 'opd-fan', label: 'OPD Fan', beta: true },
      { value: 'opd', label: 'OPD', beta: true },
    ],
  },
  {
    id: 'field-focus', label: 'Field & Focus', items: [
      { value: 'distortion', label: 'Distortion' },
      { value: 'distortion-grid', label: 'Grid Distortion' },
      { value: 'through-focus-spot', label: 'Through-Focus Spot' },
      { value: 'through-focus-mtf', label: 'Through-Focus MTF', beta: true },
    ],
  },
  {
    id: 'simulation', label: 'Simulation', items: [
      { value: 'image-simulation', label: 'Image Simulation', beta: true },
      { value: 'ghost', label: 'Ghost Analysis' },
      { value: 'coherent-interferometer', label: 'Coherent Signal', beta: true },
    ],
  },
  {
    id: 'engineering', label: 'Engineering', items: [
      { value: 'sensitivity-analysis', label: 'Sensitivity Analysis', beta: true },
      { value: 'tolerance-analysis', label: 'Tolerance Analysis', beta: true },
    ],
  },
];
export const WIN_ANALYSIS_ITEMS = WIN_ANALYSIS_GROUPS.flatMap((group) => group.items);
