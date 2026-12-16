import { storageGetItem } from '../../utils/local-storage-gateway.ts';
import { primaryTraceRows } from '../../data/optical-subsystems';

export function safeCall<T>(fn: () => T, fallback: T): T {
  try { return fn(); } catch (_) { return fallback; }
}

export function getWindowCandidates(): any[] {
  const candidates: any[] = [];
  for (const host of [(window as any).__analysisHostWindow, window.parent, window.opener]) {
    try {
      if (host && host !== window && !host.closed && host.location.origin===location.origin &&
          typeof host.getActiveConfiguration === 'function' && !candidates.includes(host)) candidates.push(host);
    } catch (_) { /* Cross-origin pages cannot supply a lens. */ }
  }
  return [...candidates,window];
}

export function getRowsFromWindow(w: any): { opticalSystemRows: any[]; sourceRows: any[]; objectRows: any[] } {
  if (!w) return { opticalSystemRows: [], sourceRows: [], objectRows: [] };
  let opticalSystemRows = typeof w.getOpticalSystemRows === 'function'
    ? safeCall(() => w.getOpticalSystemRows(w.tableOpticalSystem), [])
    : [];
  let sourceRows = typeof w.getSourceRows === 'function'
    ? safeCall(() => w.getSourceRows(w.tableSource), [])
    : [];
  let objectRows = typeof w.getObjectRows === 'function'
    ? safeCall(() => w.getObjectRows(w.tableObject), [])
    : [];

  try {
    let activeConfig: any = null;
    if (typeof w.getActiveConfiguration === 'function') {
      activeConfig = safeCall(() => w.getActiveConfiguration(), null);
    }
    if (!activeConfig && typeof w.loadSystemConfigurations === 'function') {
      const all = safeCall(() => w.loadSystemConfigurations(), null as any);
      const activeId = Number(all?.activeConfigId);
      const list = Array.isArray(all?.configurations) ? all.configurations : [];
      if (Number.isFinite(activeId)) {
        activeConfig = list.find((cfg: any) => Number(cfg?.id) === activeId) || null;
      }
      if (!activeConfig && list.length > 0) {
        activeConfig = list[0];
      }
    }

    if (activeConfig) {
      if ((!Array.isArray(sourceRows) || !sourceRows.length) && Array.isArray(activeConfig.source)) {
        sourceRows = activeConfig.source;
      }
      let snapshotOpticalRows = Array.isArray(activeConfig?.opticalSystem)
        ? activeConfig.opticalSystem.map((row: any) => (row && typeof row === 'object') ? { ...row } : row)
        : [];
      snapshotOpticalRows = primaryTraceRows(activeConfig) ?? snapshotOpticalRows;
      const snapshotObjectRows = Array.isArray(activeConfig?.object)
        ? activeConfig.object.map((row: any) => (row && typeof row === 'object') ? { ...row } : row)
        : [];
      if (snapshotOpticalRows.length > 0) opticalSystemRows = snapshotOpticalRows;
      if (snapshotObjectRows.length > 0 && (!Array.isArray(objectRows) || objectRows.length === 0)) {
        objectRows = snapshotObjectRows;
      }
    }
  } catch (_) {}

  if ((!Array.isArray(objectRows) || objectRows.length === 0) && w?.tableObject && Array.isArray(w.tableObject.data) && w.tableObject.data.length > 0) {
    objectRows = w.tableObject.data;
  }

  if (!Array.isArray(objectRows) || objectRows.length === 0) {
    try {
      const raw = storageGetItem('objectTableData');
      const parsed = raw ? JSON.parse(raw) : null;
      if (Array.isArray(parsed) && parsed.length > 0) objectRows = parsed;
    } catch (_) {}
  }

  return {
    opticalSystemRows: Array.isArray(opticalSystemRows) ? opticalSystemRows : [],
    sourceRows: Array.isArray(sourceRows) ? sourceRows : [],
    objectRows: Array.isArray(objectRows) ? objectRows : [],
  };
}

export function getBestAnalysisWindow(): any {
  let bestWindow: any = window as any;
  let bestScore = -1;
  for (const candidate of getWindowCandidates()) {
    const rows = getRowsFromWindow(candidate);
    // A live parent owns unsaved edits. A newly mounted frame may still have
    // a longer prescription cached from a previous design.
    if (candidate!==window && rows.opticalSystemRows.length>=2) return candidate;
    const score = rows.opticalSystemRows.length * 1000 + rows.objectRows.length * 100 + rows.sourceRows.length;
    if (score > bestScore) {
      bestWindow = candidate;
      bestScore = score;
    }
  }
  return bestWindow;
}
