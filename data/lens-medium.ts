// A numeric medium is the material field plus its optional Abbe number.
// Keep the effective pair on the row so the existing tracing and file formats can read it.
type MediumRow = Record<string, any>;

export function numericIndex(material: unknown): number | undefined {
  const nd = Number(material);
  return Number.isFinite(nd) && nd > 1 && nd < 4 ? nd : undefined;
}

export function numericAbbe(row: MediumRow, material: unknown = row.material): number | undefined {
  if (numericIndex(material) === undefined) return;
  const vd = Number(row.abbe || row.Abbe || row.vd || row.Vd);
  return Number.isFinite(vd) && vd > 0 ? vd : undefined;
}

export function setLensMedium(row: MediumRow, material: string, abbe?: number) {
  const nd = numericIndex(material);
  // A catalog entry owns its dispersion. Never let an old manual value override it.
  for (const key of ['rindex','refIndex','ref index','Ref Index','abbe','Abbe','vd','Vd']) delete row[key];
  row.material = material;
  if (nd !== undefined) {
    row.rindex = nd;
    if (abbe !== undefined) row.abbe = abbe;
  } else {
    delete row.optimizeRI;
    delete row.optimizeAbbe;
  }
  if (nd !== undefined || /^(?:air|vacuum|mirror|null)$/i.test(material)) {
    delete row.optimizeMaterial;
    if (row.lensCellControls?.material) {
      delete row.lensCellControls.material;
      if (!Object.keys(row.lensCellControls).length) delete row.lensCellControls;
    }
  }
}
