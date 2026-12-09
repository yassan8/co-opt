export const designRequirementsExample = {
  surface:1, coefficients:['A3','A5'], wavelengthNm:550, field:1,
  objective:'minimizeWavefrontRms', constraint:'effectiveFocalLengthChange', toleranceMm:0.1,
};

export function validateDesignStep(step) {
  for (const key of Object.keys(step)) {
    if (!['op','requirements','output','pick'].includes(key)) throw Error('design-intent: unsupported field '+key+'. Supply design conditions in requirements.');
  }
  const req = step.requirements;
  if (!req || typeof req !== 'object' || Array.isArray(req)) throw Error('design-intent: requirements must be a JSON object.');
  for (const key of Object.keys(req)) {
    if (!Object.hasOwn(designRequirementsExample,key)) throw Error('Unsupported design requirement: '+key);
  }
  if (!Number.isSafeInteger(req.surface) || req.surface < 1) throw Error('surface must be a positive integer.');
  if (!Number.isSafeInteger(req.field) || req.field < 1) throw Error('field must be a positive integer (Field 1 = 1).');
  if (!Number.isFinite(req.wavelengthNm) || req.wavelengthNm <= 0) throw Error('wavelengthNm must be a positive number in nm.');
  if (!Number.isFinite(req.toleranceMm) || req.toleranceMm < 0) throw Error('toleranceMm must be a nonnegative number in mm.');
  if (!Array.isArray(req.coefficients) || req.coefficients.length !== 2 || !req.coefficients.includes('A3') || !req.coefficients.includes('A5')) {
    throw Error('coefficients must identify exactly A3 and A5.');
  }
  if (req.objective !== 'minimizeWavefrontRms') throw Error('Supported objective: minimizeWavefrontRms.');
  if (req.constraint !== 'effectiveFocalLengthChange') throw Error('Supported constraint: effectiveFocalLengthChange.');
}
