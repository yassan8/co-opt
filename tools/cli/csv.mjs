function cell(value) {
  if (value == null) return '';
  if (typeof value === 'number') return String(value);
  let s = typeof value === 'object' ? JSON.stringify(value) : String(value);
  // Identifiers and names in a design are untrusted text when opened in a spreadsheet.
  if (/^[\s]*[=+@-]|^[\r\t\n]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
}

export function asCsv(op, data) {
  let rows;
  if (op === 'inspect') rows = data.configurations.map(row => ({
    ...row, documentSha256: data.documentSha256,
  }));
  if (op === 'mtf') rows = data.records.map(row => ({
    ...row,
    focalLengthMm: data.conditions.configurations.find(c => c.id === row.configurationId).focalLengthMm,
    spectrumUnit: row.spectrum === 'source' ? 'source' : 'nm',
    documentSha256: data.model.documentSha256,
  }));
  if (op === 'wavefront-rms') rows = data.results.map(({ model, conditions: c, rms, samples }) => ({
    configurationId: model.configurationId, field: c.field, wavelengthNm: c.wavelengthNm,
    rmsWaves: rms.value, rmsUm: rms.opticalPathRmsUm, gridSize: c.gridSize, validSamples: samples.valid,
    pupilRadiusMm: c.pupilRadiusMm, pupilSampling: c.pupilSampling, imageSurface: c.imageSurface,
    referenceMode: c.referenceSphere.mode, referenceSphereRadiusMm: c.referenceSphere.radiusMm,
    radiusSource: c.referenceSphere.radiusSource, removedTerms: c.removedTerms,
    backend: c.backend, documentSha256: model.documentSha256,
  }));
  if (!rows?.length) throw new Error('No rows available for CSV.');
  const keys = Object.keys(rows[0]);
  return [keys.join(','), ...rows.map(row => keys.map(k => cell(row[k])).join(','))].join('\r\n') + '\r\n';
}
