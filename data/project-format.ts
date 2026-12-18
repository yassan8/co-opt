import { migrateLensLimits } from './lens-constraints';
import { openSurfaceProject, checkSurfaces } from '../src/analysis/surface-contract.mjs';

/** Shape written by Save, Save As, and the share exporter. */
export function isCurrentProject(value: any): boolean {
  try { value = openSurfaceProject(value); checkSurfaces(value); } catch { return false; }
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
  // Omit derived runtime fields only. Keep authored numeric prescriptions and
  // independent custom coefficients. Work on copies, not the editor's rows.
  function exportRows(rows: any) {
    if (!Array.isArray(rows)) return rows;
    return rows.map(row => {
      if (!row || typeof row !== 'object') return row;
      const clean = { ...row };
      migrateLensLimits(clean);
      delete clean.__cooptResolvedRindex;
      for (const field of ['sellmeier','schott']) {
        const cache = '__coopt'+field[0].toUpperCase()+field.slice(1);
        if (row.material && row[cache] && JSON.stringify(row[cache]) === JSON.stringify(row[field])) delete clean[field];
        delete clean[cache];
      }
      return clean;
    });
  }
  if (Array.isArray(project.opticalSystem)) project.opticalSystem = exportRows(project.opticalSystem);
  const system = project.configurations;
  for (const config of system?.configurations ?? []) {
    for (const key of ['opticalSystem','opticalSystemRows','opticalSurfaces']) {
      if (Array.isArray(config[key])) config[key] = exportRows(config[key]);
    }
    if (Array.isArray(config.opticalSubsystems)) config.opticalSubsystems = config.opticalSubsystems.map((s:any)=>
      Array.isArray(s?.rows) ? {...s,rows:exportRows(s.rows)} : s);
    if (!config.opticalSubsystems?.some((g: any) => g.id === 'sequential' && g.source === 'rows')) continue;
    delete config.opticalSystem;
    if (String(config.id) === String(system.activeConfigId)) delete project.opticalSystem;
  }
  return project;
}
