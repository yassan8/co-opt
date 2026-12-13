import { findCatalogGlass } from './glass';
export function catalogIssues(project: any, defaults: any[] = []) {
  const issues = new Set<string>();
  const configs = project?.configurations?.configurations ?? project?.configurations ?? [project];
  for (const cfg of Array.isArray(configs) ? configs : []) {
    const lines = cfg?.source?.length ? cfg.source : project?.source?.length ? project.source : defaults;
    const waves = Array.isArray(lines) ? lines.map((x) => Number(x?.wavelength)).filter((w) => w > 0) : [];
    function check(rows: any, where = '') {
      if (!Array.isArray(rows)) return;
      rows.forEach((row, i) => {
        const m = String(row?.__cooptGapMaterial ?? row?.__cooptActualMaterial ?? row?.material ?? '').trim();
        if (
          !m ||
          Number.isFinite(Number(m)) ||
          /^(air|empty|mirror|vacuum|null|stop|sto|aperturestop|-)$/i.test(m)
        )
          return;
        const label = [cfg.name || cfg.id, where, 'S' + (row.id ?? i), m].filter(Boolean).join(' · ');
        const g = findCatalogGlass(m);
        if (!g) issues.add(label + ' · 未登録 / missing');
        else
          for (const w of waves)
            if (w < g.min || w > g.max) issues.add(label + ' · ' + w + ' µm ∉ [' + g.min + ', ' + g.max + ']');
      });
    }
    check(cfg?.opticalSystem);
    check(cfg?.opticalSystemRows);
    check(cfg?.opticalSurfaces);
    for (const s of Array.isArray(cfg?.opticalSubsystems) ? cfg.opticalSubsystems : []) {
      if (s) check(s.rows ?? s.surfaces, s.id === 'sequential' ? '' : s.name);
    }
  }
  return [...issues];
}

export function reportGlassIssues(project: any, rejected = false) {
  const issues = catalogIssues(project);
  if (typeof window !== 'undefined')
    window.dispatchEvent(new CustomEvent('coopt:glass-import-check', { detail: { issues, rejected } }));
  return issues.length ? ' ' + issues.slice(0, 6).join(' / ') : '';
}
