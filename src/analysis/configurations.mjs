import { openSurfaceProject } from './surface-contract.mjs';
export function defaultAnalysisRows(sets, id) {
  if (!Array.isArray(sets)) return undefined;
  return sets.find(set => set?.id === id)?.rows ?? sets[0]?.rows;
}

// Project both saved co-opt documents and in-memory exports to the same shape.
// Saved analysis uses default sets. Session-local editor selections are never consulted.
export function designConfigurations(document) {
  document=openSurfaceProject(document);
  if (!document || typeof document !== 'object' || Array.isArray(document)) {
    throw new Error('Expected a saved co-opt design object.');
  }
  const envelope = document.configurations;
  let configs = Array.isArray(envelope) ? envelope : envelope?.configurations;
  if (!configs?.length && Array.isArray(document.opticalSystem)) {
    configs = [{ ...document, id: document.id ?? 1, name: document.name ?? 'Config 1' }];
  }
  if (!Array.isArray(configs) || !configs.length) throw new Error('Missing saved configurations.');
  const ids = new Set();
  return configs.map(config => {
    const key = String(config?.id ?? '');
    if (!key.trim() || ids.has(key)) throw new Error('Missing or duplicate configuration ID: ' + key);
    if (![config.opticalSystem, config.opticalSubsystems, config.opticalSurfaces].some(Array.isArray)) {
      throw new Error('Expected optical data in configuration ' + key);
    }
    ids.add(key);
    const source = defaultAnalysisRows(config.sourceSets, 'source-default') ?? config.source ?? document.source ?? [];
    const object = defaultAnalysisRows(config.fieldSets, 'field-default') ?? config.object ?? document.object ?? [];
    if (!Array.isArray(source) || !Array.isArray(object)) throw new Error('Invalid source or field table.');
    return { ...config, source, object, systemData: { ...document.systemData, ...config.systemData } };
  });
}

export function selectDesignConfiguration(document, configurationId) {
  document=openSurfaceProject(document);
  const configs = designConfigurations(document);
  const id = configurationId ?? document.configurations?.activeConfigId ?? document.activeConfigId ?? configs[0].id;
  const config = configs.find(item => String(item.id) === String(id));
  if (!config) throw new Error('Unknown configuration: ' + id);
  return config;
}
