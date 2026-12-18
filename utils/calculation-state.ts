// Stored designs and imported files may contain values evaluated with an older
// prescription or a different engine. Never use them as inputs to a new run.
export function stripDerivedRequirementFieldsForLoad(rows: any): any {
  if (!Array.isArray(rows)) return rows;
  return rows.map(row => {
    if (!row || typeof row !== 'object' || row.rowType === 'memo') return row;
    const next = { ...row };
    for (const key of ['current', 'status', '_violation', '_contribution', 'score', '_lensEvaluationRevision']) {
      delete next[key];
    }
    return next;
  });
}

export function withoutCalculationResults(key: string, json: string): string {
  if (key !== 'systemConfigurations' && key !== 'systemRequirementsData') return json;
  try {
    const data = JSON.parse(json);
    if (key === 'systemRequirementsData' && Array.isArray(data)) {
      return JSON.stringify(stripDerivedRequirementFieldsForLoad(data));
    }
    if (key === 'systemConfigurations' && Array.isArray(data?.systemRequirements)) {
      data.systemRequirements = stripDerivedRequirementFieldsForLoad(data.systemRequirements);
      return JSON.stringify(data);
    }
  } catch { /* Leave the original available for recovery. */ }
  return json;
}
