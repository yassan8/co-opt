/** Shape written by Save, Save As, and the share exporter. */
export function isCurrentProject(value: any): boolean {
  const system = value?.configurations;
  if (!Array.isArray(system?.configurations) || !system.configurations.length) return false;
  if (system.activeConfigId == null) return false;
  const ids = new Set<string>();
  for (const config of system.configurations) {
    if (!config || typeof config !== 'object' || config.id == null || !String(config.id).trim() || 'coherentDesign' in config) return false;
    const id = String(config.id);
    if (ids.has(id)) return false;
    ids.add(id);
    if (config.blocks?.length || config.sequentialGroups?.length) return false;
    if (!Array.isArray(config.opticalSubsystems) && !Array.isArray(config.opticalSurfaces) && !config.interferometerPrescription) return false;
  }
  return ids.has(String(system.activeConfigId));
}

/** Drop generated trace tables from a newly assembled export. */
export function serializePrescriptionProject<T extends { configurations: any; opticalSystem?: unknown }>(project: T): T {
  const system = project.configurations;
  for (const config of system?.configurations ?? []) {
    if (!config.opticalSubsystems?.some((g: any) => g.id === 'sequential' && g.source === 'rows')) continue;
    delete config.opticalSystem;
    if (String(config.id) === String(system.activeConfigId)) delete project.opticalSystem;
  }
  return project;
}
