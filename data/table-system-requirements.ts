import { storageGetItem, storageSetItem } from '../utils/local-storage-gateway.ts';
// System Requirements table persistence gateway
// - Canonical state lives in systemConfig.systemRequirements (data/table-configuration.ts)
// - This module manages the legacy/global table cache key: systemRequirementsData

type AnyRow = Record<string, any>;

const STORAGE_KEY = 'systemRequirementsData';

export function loadTableData(): AnyRow[] {
  try {
    if (typeof localStorage === 'undefined' || !localStorage) return [];
    const json = storageGetItem(STORAGE_KEY);
    if (!json) return [];
    const parsed = JSON.parse(json);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveTableData(data: AnyRow[]): void {
  try {
    if (typeof localStorage === 'undefined' || !localStorage) return;
    if (!Array.isArray(data)) return;
    storageSetItem(STORAGE_KEY, JSON.stringify(data));
  } catch {
    // ignore
  }
}

// localStorage に実データがある場合のみ読み込む（無い場合は null）
// Migration/初期化判定に使う。デフォルト値 ([]) を返さない点が重要。
export function tryLoadPersistedTableData(): AnyRow[] | null {
  try {
    if (typeof localStorage === 'undefined' || !localStorage) return null;
    const json = storageGetItem(STORAGE_KEY);
    if (!json) return null;
    const parsed = JSON.parse(json);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function sanitizeRequirementCurrent(rawCurrent: any): { current: any; ok: boolean } {
  if (rawCurrent == null || (typeof rawCurrent === 'string' && !rawCurrent.trim())) return { current: 'FAIL', ok: false };
  // Preserve non-empty string diagnostics (e.g. explicit failure labels)
  // rather than collapsing them to an empty cell.
  if (typeof rawCurrent === 'string' && rawCurrent.trim() !== '') {
    const asNum = Number(rawCurrent);
    if (!Number.isFinite(asNum)) return { current: rawCurrent.trim(), ok: false };
  }

  const v = Number(rawCurrent);
  if (!Number.isFinite(v)) return { current: 'FAIL', ok: false };

  // Many operands historically returned ~1e9 on ray-trace failure.
  // Hiding it entirely is confusing in System Requirements, so show a marker.
  if (Math.abs(v) >= 1e8) return { current: 'FAIL', ok: false };

  return { current: v, ok: true };
}
