import { primaryTraceRows } from '../data/optical-subsystems.ts';
import { evaluateTransferWithTracer, mtfSpectrum } from './pupil-transfer.ts';

function list(values, name, valid, key = value => value) {
  if (!Array.isArray(values) || !values.length || !values.every(valid) ||
      new Set(values.map(key)).size !== values.length) {
    throw new Error('Expected nonempty, valid, unique entries in ' + name);
  }
  return values;
}

function prepare(project, conditions) {
  const configs = project?.configurations?.configurations;
  if (!Array.isArray(configs)) throw new Error('Expected configurations in saved co-opt project');
  const positive = n => Number.isFinite(n) && n > 0;
  list(conditions.frequenciesLpMm, 'frequenciesLpMm', n => Number.isFinite(n) && n >= 0);
  list(conditions.methods, 'methods', v => v === 'geometric' || v === 'diffraction');
  list(conditions.spectra, 'spectra (source or wavelength in nm)', v => v === 'source' || positive(v));
  list(conditions.sampling, 'sampling', s => Number.isSafeInteger(s?.grid) && s.grid >= 17, s => s.grid);
  for (const sample of conditions.sampling) {
    list(sample.imageHeightsMm, 'imageHeightsMm', Number.isFinite);
  }
  list(conditions.configurations, 'configurations', c =>
    (Number.isSafeInteger(c?.id) || (typeof c?.id === 'string' && c.id.length > 0)) &&
    positive(c.focalLengthMm), c => String(c.id));
  return conditions.configurations.map(({id, focalLengthMm}) => {
    const matches = configs.filter(c => String(c.id) === String(id));
    if (matches.length !== 1) throw new Error('Expected one configuration for ID ' + id);
    const config = matches[0];
    const rows = primaryTraceRows(config) ?? config.opticalSystem;
    if (!Array.isArray(rows) || rows.length < 2) throw new Error('No sequential prescription for ID ' + id);
    const source = config.source ?? project.source ?? [];
    const spectra = conditions.spectra.map(choice => ({
      choice, lines: mtfSpectrum(source, choice === 'source' ? 'all' : choice / 1000),
    }));
    return { id, focalLengthMm, rows, source, spectra };
  });
}

function calculate(configs, conditions, trace) {
  const records = [];
  for (const config of configs) {
    for (const { grid, imageHeightsMm } of conditions.sampling) {
      for (const h of imageHeightsMm) {
        const angle = Math.atan(h / config.focalLengthMm) * 180 / Math.PI;
        const field = { position: 'Angle', angle, xHeightAngle: 0, yHeightAngle: angle };
        for (const method of conditions.methods) {
          for (const { choice, lines } of config.spectra) {
            try {
              const result = evaluateTransferWithTracer({
                rows: config.rows, source: config.source, field, spectrum: lines, model: method,
                sampling: grid, frequencies: conditions.frequenciesLpMm,
              }, trace);
              conditions.frequenciesLpMm.forEach((frequencyLpMm, index) => {
                const sagittal = result.sagittal.mtf[index], tangential = result.tangential.mtf[index];
                if (!Number.isFinite(sagittal) || !Number.isFinite(tangential)) throw new Error('Non-finite MTF');
                records.push({ configurationId: config.id, imageHeightMm: h, fieldAngleDeg: angle, method,
                  spectrum: choice, pupilGrid: grid, frequencyLpMm, sagittal, tangential });
              });
            } catch (error) {
              throw new Error(['Configuration ' + config.id, h + ' mm', method, choice, 'grid ' + grid].join(', ') +
                ': ' + (error?.message ?? error));
            }
          }
        }
      }
    }
  }
  return records;
}

export function fieldMtfBatch(project, conditions, trace) {
  const configs = prepare(project, conditions);
  const records = calculate(configs, conditions, trace);
  return {
    schemaVersion: 1, fieldConvention: 'rectilinear image height, y field, atan(h/f)',
    wavelengthUnit: 'um (spectral lines), nm (choice)', conditions,
    resolvedSpectra: configs.map(c => ({configurationId: c.id, spectra: c.spectra})), records,
  };
}
