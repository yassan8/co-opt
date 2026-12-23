import { calculateParaxialData } from '../raytracing/core/ray-paraxial.ts';
import { newShape } from '../src/analysis/surface-contract.mjs';
import { generateRayStartPointsForObject } from '../optical/ray-renderer.ts';
import { calculateSurfaceOrigins } from '../raytracing/core/ray-tracing.ts';
import { detectConjugateType } from '../utils/conjugate-detection.ts';
import { aimInfiniteAngle, isSpotAngle } from './spot-aim.ts';
import type { NativeSpotInputSeries, NativeSpotRaytraceRequest } from '../src/shared/contracts/optics.ts';

const normalizeSpotWavelengthUm = (raw: any): number | null => {
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return null;
    return n > 10 ? (n / 1000) : n;
};
const isPrimarySourceRow = (raw: any): boolean => {
    if (raw === true || raw === 1) return true;
    const s = String(raw ?? '').trim().toLowerCase();
    return s === '1' || s === 'true' || s === 'yes' || s.includes('primary');
};
export const toSpotObjectLabel = (obj: any, index: number): string => {
    const id = String(obj?.id ?? '').trim();
    if (id) return id;
    const name = String(obj?.name ?? '').trim();
    if (name) return name;
    const pos = String(obj?.position ?? obj?.object ?? '').trim();
    return pos ? (`Object ${index + 1} (${pos})`) : (`Object ${index + 1}`);
};
export const collectSpotWavelengths = (rows: any[], modeRaw: string | undefined, explicitWavelengthUm?: number): Array<{ wavelengthUm: number; label: string; color: string; isPrimary: boolean }> => {
    const mode = String(modeRaw || 'all').trim().toLowerCase() === 'primary' ? 'primary' : 'all';
    const palette = ['#2563eb', '#dc2626', '#16a34a', '#7c3aed', '#ea580c', '#0891b2', '#4f46e5', '#0f766e'];
    if (Number.isFinite(Number(explicitWavelengthUm)) && Number(explicitWavelengthUm) > 0) {
        const wavelengthUm = Number(explicitWavelengthUm);
        return [{
            wavelengthUm,
            label: `${(wavelengthUm * 1000).toFixed(1)}nm`,
            color: palette[0],
            isPrimary: true,
        }];
    }
    const picked = (Array.isArray(rows) ? rows : [])
        .map((row, idx) => {
            const wl = normalizeSpotWavelengthUm(row?.wavelength ?? row?.Wavelength);
            if (wl === null || !Number.isFinite(wl) || wl <= 0) return null;
            return {
                wavelengthUm: wl,
                isPrimary: isPrimarySourceRow(row?.primary ?? row?.Primary),
                name: String(row?.name ?? '').trim(),
                idx,
            };
        })
        .filter((v): v is { wavelengthUm: number; isPrimary: boolean; name: string; idx: number } => !!v);

    if (picked.length === 0) {
        return [{
            wavelengthUm: 0.5876,
            label: 'Primary 587.6nm',
            color: palette[0],
            isPrimary: true,
        }];
    }

    const dedup: Array<{ wavelengthUm: number; label: string; color: string; isPrimary: boolean }> = [];
    for (let i = 0; i < picked.length; i++) {
        const p = picked[i];
        if (dedup.some((d) => Math.abs(d.wavelengthUm - p.wavelengthUm) < 1e-12)) continue;
        const nm = p.wavelengthUm * 1000;
        const nmText = Number.isFinite(nm) ? nm.toFixed(1) : '587.6';
        dedup.push({
            wavelengthUm: p.wavelengthUm,
            label: p.isPrimary ? (`Primary ${nmText}nm`) : (p.name || `${nmText}nm`),
            color: palette[dedup.length % palette.length],
            isPrimary: p.isPrimary,
        });
    }

    if (mode === 'primary') {
        const primary = dedup.find((d) => d.isPrimary) || dedup[0];
        return primary ? [primary] : [];
    }
    return dedup;
};

// Build a separate wavelength-aware bundle for every field. Keep field IDs
// independent of spectral order. Both the editor and saved designs use this path.
export async function prepareSpotSeries(payload: NativeSpotRaytraceRequest & {
    wavelengthUm?: number;
    onProgress?: (evt: { percent?:number; message?:string }) => void;
}): Promise<NativeSpotInputSeries[]> {
    const { opticalSystemRows:effectiveOpticalRows, objectRows:effectiveObjectRows=[], sourceRows=[] }=payload;
    const targetSurfaceIndex=payload.surfaceIndex ?? effectiveOpticalRows.length-1;
    const yieldToUi=async () => { if (payload.onProgress) await new Promise(resolve=>setTimeout(resolve,0)); };
    const requestedPattern=payload.pattern;
    const safePattern = (requestedPattern === 'grid' || requestedPattern === 'annular')
        ? requestedPattern
        : 'annular';
    const rayCount = Number.isInteger(payload?.rayCount) ? Math.max(1, Number(payload?.rayCount)) : 501;
    const ringCount = Number.isInteger(payload?.ringCount) ? Math.max(1, Number(payload?.ringCount)) : 10;
    const wavelengths = collectSpotWavelengths(
        sourceRows,
        payload?.wavelengthMode ? String(payload.wavelengthMode) : undefined,
        payload?.wavelengthUm,
    );
    const precomputedSurfaceOrigins = calculateSurfaceOrigins(effectiveOpticalRows);
    const versioned = effectiveOpticalRows.some(newShape);
    const raySeries: NativeSpotInputSeries[] = [];
    const conjugateType = detectConjugateType(effectiveOpticalRows);
    const heightFields = Array.isArray(effectiveObjectRows) && effectiveObjectRows.some(row =>
        row && typeof row === 'object' && 'position' in row && /image[ _-]*height/i.test(String(row.position))
    );
    const rustAiming = wavelengths.map(wl => {
        if (versioned) return true;
        if (!heightFields || conjugateType !== 'infinite') return false;
        const efl = Number(calculateParaxialData(effectiveOpticalRows, wl.wavelengthUm)?.focalLength);
        return Number.isFinite(efl) && Math.abs(efl) >= 1e-12;
    });
    const totalSeriesWork = Math.max(1, (Array.isArray(effectiveObjectRows) ? effectiveObjectRows.length : 0) * Math.max(1, wavelengths.length));
    let completedSeriesWork = 0;
    try {
        payload?.onProgress?.({ percent: 8, message: 'Generating ray starts...' });
    } catch (_) {}
    await yieldToUi();

    if (Array.isArray(effectiveObjectRows) && effectiveObjectRows.length > 0 && wavelengths.length > 0) {
        for (let objIndex = 0; objIndex < effectiveObjectRows.length; objIndex++) {
            const obj = effectiveObjectRows[objIndex];
            const aim = aimInfiniteAngle(obj,conjugateType);
            for (let wlIndex = 0; wlIndex < wavelengths.length; wlIndex++) {
                const wl = wavelengths[wlIndex];
                const starts = generateRayStartPointsForObject(
                    obj,
                    effectiveOpticalRows,
                    rayCount,
                    null,
                    {
                        conjugateType,
                        ...(aim ? { aimThroughStop:true, useChiefRayAnalysis:true, allowStopBasedOriginSolve:true, chiefRaySolveMode:'fast' } : {}),
                        annularRingCount: ringCount,
                        wavelengthUm: wl.wavelengthUm,
                        pattern: safePattern,
                        targetSurfaceIndex: targetSurfaceIndex,
                        precomputedSurfaceOrigins,
                        // Validate the coupled X/Y solution with the same full
                        // Rust trace used by the field and wavefront routines.
                        imageHeightValidationTraceBackend: rustAiming[wlIndex] ? 'rust' : 'ts',
                        disableCrossExtent: true,
                    } as any,
                );
                const rays = (Array.isArray(starts) ? starts : [])
                    .map((s: any) => ({
                        startP: {
                            x: Number(s?.startP?.x) || 0,
                            y: Number(s?.startP?.y) || 0,
                            z: Number(s?.startP?.z) || 0,
                        },
                        dir: {
                            x: Number(s?.dir?.x) || 0,
                            y: Number(s?.dir?.y) || 0,
                            z: Number(s?.dir?.z) || 1,
                        },
                        wavelengthUm: wl.wavelengthUm,
                        pupilU: Number.isFinite(Number(s?.planeCoords?.u)) ? Number(s.planeCoords.u) : undefined,
                        pupilV: Number.isFinite(Number(s?.planeCoords?.v)) ? Number(s.planeCoords.v) : undefined,
                        isChief: s?.isChief === true || (s?.isChief == null && (s?.rayIndex === 0 || s?.index === 0)),
                    }))
                    .filter((r: any) => Number.isFinite(r.startP.x) && Number.isFinite(r.startP.y) && Number.isFinite(r.startP.z));

                if (rays.length === 0) throw new Error('No ray starts for field ' + (objIndex+1));
                raySeries.push({
                    objectIndex: objIndex,
                    label: `${toSpotObjectLabel(obj, objIndex)} ${wl.label}`,
                    color: wl.color,
                    hasFieldAngle: isSpotAngle(obj),
                    rays,
                });

                completedSeriesWork += 1;
                try {
                    const pct = 8 + Math.round((completedSeriesWork / totalSeriesWork) * 52);
                    payload?.onProgress?.({
                        percent: Math.max(8, Math.min(60, pct)),
                        message: `Generating ray starts (${completedSeriesWork}/${totalSeriesWork})...`,
                    });
                } catch (_) {}
                if ((completedSeriesWork % 2) === 0) {
                    await yieldToUi();
                }
            }
        }
    }
    return raySeries;
}
