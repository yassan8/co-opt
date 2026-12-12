export function cloneOptimizeConfigWithLiveObjectRows(
  systemConfig: any, liveObjectRows: any[],
  inputs: { sourceRows?: any[]; fieldSetId?: string; sourceSetId?: string } = {},
): any {
  if (!systemConfig || typeof systemConfig !== 'object') return null;
  let cloned: any;
  try {
    cloned = JSON.parse(JSON.stringify(systemConfig));
  } catch {
    return null;
  }
  if (!Array.isArray(cloned.configurations)) return cloned;
  const active = cloned.configurations.find((c: any) => String(c?.id) === String(cloned.activeConfigId))
    ?? cloned.configurations[0];
  if (!active) return cloned;

  // Reloading projects the selected named sets back to the tables.
  function sync(key: 'source' | 'object', sets: any[], id: string | undefined, rows?: any[]) {
    if (!Array.isArray(rows) || !rows.length) return;
    active[key] = JSON.parse(JSON.stringify(rows));
    const selected = sets?.find(set => set.id === id) ?? sets?.[0];
    if (selected) selected.rows = JSON.parse(JSON.stringify(rows));
  }
  sync('object', active.fieldSets, inputs.fieldSetId, liveObjectRows);
  sync('source', active.sourceSets, inputs.sourceSetId, inputs.sourceRows);
  return cloned;
}

export function missingSpotInput(requirements: any[], config: any) {
  for (const row of requirements) {
    if (!row || row.enabled === false || Number(row.weight ?? 1) <= 0 ||
        !['SPOT_SIZE_ANNULAR', 'SPOT_SIZE_RECT', 'SPOT_SIZE_CURRENT'].includes(row.operand)) continue;
    const id = String(row.configId ?? '').trim() || String(config.activeConfigId);
    const target = config.configurations.find((c: any) => String(c.id) === id);
    if (!target) continue;
    // An empty ALL scope cannot produce even the first observation.
    const field = row.fieldScope === 'ALL' ? 1 : Number(row.fieldScope || row.param2);
    const wave = row.wavelengthScope === 'ALL' || row.wavelengthScope === 'EACH'
      ? 1 : Number(row.wavelengthScope || row.param1);
    const fields = target.object ?? target.fieldSets?.[0]?.rows;
    const source = target.source ?? target.sourceSets?.[0]?.rows ?? config.source;
    if (Array.isArray(fields) && field > fields.filter(r => r && r.enabled !== false).length) {
      return { kind: 'field', index: field, id: row.id };
    }
    if (Array.isArray(source) && wave > source.length) return { kind: 'wave', index: wave, id: row.id };
  }
  return null;
}
