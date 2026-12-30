export const WIN_ANALYSIS_GROUPS = [
  {
    id: 'image-quality', label: 'Image Quality', items: [
      { value: 'spot-diagram', label: 'Spot Diagram' },
      { value: 'psf', label: 'PSF' },
      { value: 'multi-field-psf', label: 'Multi-Field PSF' },
      { value: 'mtf', label: 'MTF' },
      { value: 'field-mtf', label: 'Field MTF' },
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
      { value: 'opd-fan', label: 'OPD Fan' },
      { value: 'opd', label: 'OPD' },
      { value: 'zernike', label: 'Zernike fitting' },
    ],
  },
  {
    id: 'field-focus', label: 'Field & Focus', items: [
      { value: 'distortion', label: 'Distortion' },
      { value: 'distortion-grid', label: 'Grid Distortion' },
      { value: 'through-focus-spot', label: 'Through-Focus Spot' },
      { value: 'through-focus-mtf', label: 'Through-Focus MTF' },
    ],
  },
  {
    id: 'simulation', label: 'Simulation', items: [
      { value: 'image-simulation', label: 'Image Simulation' },
      { value: 'ghost', label: 'Ghost Analysis' },
      { value: 'coherent-interferometer', label: 'Interferogram', beta: true },
    ],
  },
  {
    id: 'engineering', label: 'Engineering', items: [
      { value: 'sensitivity-analysis', label: 'Sensitivity Analysis' },
      { value: 'tolerance-analysis', label: 'Tolerance Analysis' },
    ],
  },
];
export const WIN_ANALYSIS_ITEMS = WIN_ANALYSIS_GROUPS.flatMap((group) => group.items);

// Put the long aberration list beside the other families. New groups stay
// reachable without having to update numeric positions in the menu.
const rightColumn = new Set(['aberrations','simulation']);
export const ANALYSIS_MENU_COLUMNS = [false,true].map(right=>
  WIN_ANALYSIS_GROUPS.filter(group=>rightColumn.has(group.id)===right)
).filter(column=>column.length);
