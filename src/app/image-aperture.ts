import { lensApertureShape, outsideCircularAperture } from '../../data/lens-aperture';
import { uiText } from '../shared/ui-language';

export type RenderImageSemidiaWarning = {
  imageSurfaceIndex: number;
  semidia: number;
  maxTargetHeight: number;
  shortfall: number;
  message: string;
};

export function normalizeRenderObjectPositionTag(value: any): string {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '');
}

export function isRenderImageHeightObjectRow(row: any): boolean {
  const currentPosNorm = normalizeRenderObjectPositionTag(row?.position);
  const originalPosNorm = normalizeRenderObjectPositionTag(row?.__cooptOriginalPosition);
  const storedTarget = row?.__cooptImageHeightTarget;
  const hasStoredImageHeightTarget = storedTarget
    && Number.isFinite(Number(storedTarget.x))
    && Number.isFinite(Number(storedTarget.y));
  if (currentPosNorm === 'imageheight') return true;
  if (currentPosNorm && currentPosNorm !== 'imageheight') return false;
  return originalPosNorm === 'imageheight' || !!hasStoredImageHeightTarget;
}

export function getRenderImageHeightTarget(row: any): { x: number; y: number } | null {
  const positionNorm = normalizeRenderObjectPositionTag(row?.position);
  const effectivePositionNorm = normalizeRenderObjectPositionTag(row?.__cooptEffectivePosition);
  const isRawImageHeightRow = positionNorm === 'imageheight' && !effectivePositionNorm;
  const tableX = Number(row?.xHeightAngle ?? 0);
  const tableY = Number(row?.yHeightAngle ?? 0);
  if (isRawImageHeightRow && (row?.xHeightAngle != null || row?.yHeightAngle != null) && Number.isFinite(tableX) && Number.isFinite(tableY)) {
    return { x: tableX, y: tableY };
  }

  if (positionNorm && positionNorm !== 'imageheight') return null;

  const storedTarget = row?.__cooptImageHeightTarget;
  if (storedTarget && Number.isFinite(Number(storedTarget.x)) && Number.isFinite(Number(storedTarget.y))) {
    return { x: Number(storedTarget.x), y: Number(storedTarget.y) };
  }

  const heightX = Number(row?.xHeight ?? row?.heightX ?? row?.['object x']);
  const heightY = Number(row?.yHeight ?? row?.heightY ?? row?.['object y']);
  if (Number.isFinite(heightX) && Number.isFinite(heightY)) {
    return { x: heightX, y: heightY };
  }

  if (Number.isFinite(tableX) && Number.isFinite(tableY)) {
    return { x: tableX, y: tableY };
  }
  return null;
}

export function readRenderSurfaceSemidiaMm(surface: any): number | null {
  const candidates: Array<{ value: any; isDiameter: boolean }> = [
    { value: surface?.__cooptActualSemidia, isDiameter: false },
    { value: surface?.semidia, isDiameter: false },
    { value: surface?.semiDiameter, isDiameter: false },
    { value: surface?.['Semi Diameter'], isDiameter: false },
    { value: surface?.['semi diameter'], isDiameter: false },
    { value: surface?.diameter, isDiameter: true },
  ];
  for (const candidate of candidates) {
    const parsed = Number(candidate.value);
    if (!Number.isFinite(parsed) || parsed <= 0) continue;
    return candidate.isDiameter ? parsed * 0.5 : parsed;
  }
  return null;
}

export function getMaxRenderImageHeightTargetMm(objectRows: any[]): number | null {
  if (!Array.isArray(objectRows) || objectRows.length === 0) return null;
  let maxTarget = 0;
  for (const row of objectRows) {
    if (!isRenderImageHeightObjectRow(row) || row?.enabled === false || row?.enabled === 0 ||
        String(row?.enabled).toLowerCase() === 'false') continue;
    const target = getRenderImageHeightTarget(row);
    if (!target) continue;
    const candidate = Math.hypot(target.x, target.y);
    if (Number.isFinite(candidate)) maxTarget = Math.max(maxTarget, candidate);
  }
  return maxTarget > 0 ? maxTarget : null;
}

export function getRenderImageSemidiaWarning(opticalSystemRows: any[], objectRows: any[]): RenderImageSemidiaWarning | null {
  if (!Array.isArray(opticalSystemRows) || opticalSystemRows.length === 0) return null;
  const maxTargetHeight = getMaxRenderImageHeightTargetMm(objectRows);
  if (maxTargetHeight == null) return null;
  const imageSurfaceIndex = opticalSystemRows.findIndex((row: any) => {
    const raw = row?.['object type'] ?? row?.object ?? row?.Object ?? row?.type ?? '';
    const normalized = String(raw ?? '').trim().toLowerCase().replace(/[\s_-]+/g, '');
    return normalized === 'image' || normalized.startsWith('image');
  });
  if (imageSurfaceIndex < 0 || lensApertureShape(opticalSystemRows[imageSurfaceIndex]) !== 'circular') return null;
  const semidia = readRenderSurfaceSemidiaMm(opticalSystemRows[imageSurfaceIndex]);
  if (semidia == null || !outsideCircularAperture(maxTargetHeight, semidia)) return null;
  const shortfall = maxTargetHeight - semidia;
  const mm = (v: number) => Number(v.toPrecision(12)) + ' mm';
  return {
    imageSurfaceIndex,
    semidia,
    maxTargetHeight,
    shortfall,
    message: `${uiText("Image aperture radius")} ${mm(semidia)} < ${uiText("Maximum image height")} ${mm(maxTargetHeight)}`,
  };
}
