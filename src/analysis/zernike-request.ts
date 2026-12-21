import type { Configuration } from '../../data/table-configuration';
export function primaryOnlySourceRows(sourceRows: any[], wavelengthUm: number): any[] {
    const rows = Array.isArray(sourceRows)
        ? sourceRows.map((r: any) => (r && typeof r === 'object' ? { ...r } : r))
        : [];
    if (rows.length === 0) return rows;

    let bestIdx = -1;
    let bestDiff = Infinity;
    const targetWl = Number(wavelengthUm);
    for (let i = 0; i < rows.length; i++) {
        const wl = Number(rows[i]?.wavelength);
        if (!Number.isFinite(wl)) continue;
        const diff = Number.isFinite(targetWl) ? Math.abs(wl - targetWl) : i;
        if (diff < bestDiff) {
            bestDiff = diff;
            bestIdx = i;
        }
    }
    if (bestIdx < 0) return rows;

    for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        if (!row || typeof row !== 'object') continue;
        row.primary = (i === bestIdx) ? 'Primary Wavelength' : '';
    }
    return rows;
}

export type FocalReference = NonNullable<Configuration['systemData']['opdReferenceMode']>;

// An OPD map, its fitted coefficients and a trial operand must all trace
// the selected wavelength, including the chief used for the reference.
export function focalOpdReference(referenceMode: FocalReference, wavelengthUm: number, pupilRadiusMm?: number) {
  return {referenceMode, pupilRadiusMm,
    opdReferenceWavelengthUm:wavelengthUm, opdWaveNormalization:'trace' as const,
    pupilNormalizationMode:'fixed-entrance-pupil' as const,
    referenceSphereOptions:{referenceSphereWavelengthMode:'per-wavelength' as const}};
}

// Keep analysis and optimization on exactly the same rays, unit and OPD reference.
export function zernikeRequest(opticalSystemRows:any[],sourceRows:any[],objectRows:any[],
    objectIndex:number,wavelengthUm:number,gridSize:number,system?:Configuration['systemData']) {
  let surfaceIndex=opticalSystemRows.length-1;
  for(let i=surfaceIndex;i>=0;--i) {
    const row=opticalSystemRows[i];
    if(String(row?.['object type']||row?.objectType||row?.object||'').trim().toLowerCase()==='image'){
      surfaceIndex=i; break;
    }
  }
  const afocal=system?.imageSpace==='afocal';
  const pupil=Number(system?.entrancePupilDiameterMm)/2;
  return {opticalSystemRows,sourceRows:afocal?sourceRows:primaryOnlySourceRows(sourceRows,wavelengthUm),objectRows,objectIndex,
    ...(afocal?{referenceMode:'afocal-image-space' as const,afocalReferencePlane:system.afocalReferencePlane??'exit-pupil',
      pupilRadiusMm:pupil>0?pupil:undefined}
      :system?.opdReferenceMode?focalOpdReference(system.opdReferenceMode,wavelengthUm,pupil>0?pupil:undefined):{}),
    surfaceIndex,gridSize,wavelengthUm,pupilSamplingMode:'entrance' as const,opdDisplayMode:'pistonTiltRemoved' as const};
}
