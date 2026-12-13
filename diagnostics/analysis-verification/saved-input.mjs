import { primaryTraceRows } from '../../data/optical-subsystems.ts';

// Historical diagnostics consume the active sequential configuration as flat rows.
// Project the same scenario and aperture data that the application traces.
export function parseSavedInput(text) {
  const doc = JSON.parse(text.replace(/^\uFEFF/, ''));
  const bundle = doc.configurations;
  const configs = bundle?.configurations;
  if (!Array.isArray(configs) || configs.length === 0) return doc;
  const projected = configs.map(config => {
    const scenario = config.scenarios?.find(item => String(item.id) === String(config.activeScenarioId));
    const sourceId = scenario?.sourceSetId ?? 'source-default';
    const fieldId = scenario?.fieldSetId ?? 'field-default';
    return {
      ...config,
      opticalSystem: primaryTraceRows(config) ?? config.opticalSystem,
      source: config.sourceSets?.find(set => set.id === sourceId)?.rows ?? config.source ?? doc.source,
      object: config.fieldSets?.find(set => set.id === fieldId)?.rows ?? config.object ?? doc.object,
    };
  });
  const active = bundle.activeConfigId == null ? projected[0]
    : projected.find(config => String(config.id) === String(bundle.activeConfigId));
  if (!active?.opticalSystem?.length) throw new Error('Active sequential prescription is missing');
  return { ...doc, ...active, configurations: { ...bundle, configurations: projected } };
}
