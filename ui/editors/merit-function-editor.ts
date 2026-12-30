import {isZoneMetric,zoneMetrics} from '../../data/zone-operands';
import {isPhysicalMetric} from '../../data/physical-operands';
import {physicalMerit} from '../../src/analysis/physical-merit';
import {resolveRealRay,resolveSequentialRequest as resolveZone} from '../../src/analysis/surface-model.mjs';
import {invokeSurfaceSync} from '../../src/analysis/surface-kernel.mjs';
import { evaluateSurfaceSpot, surfaceSpotRequest, usesSurfaceSpot } from '../../src/analysis/surface-spot.mjs';
import { opticalWorkersEnabled } from '../../src/shared/optical-worker-mode';
import { hasOpticalHost } from '../../src/desktop/ipc/optical-invoke';
import { usesSurfaceTrace } from '../../src/analysis/surface-contract.mjs';
import { isDiagramMetric,diagrams } from '../../data/curve-operand-definitions';
import { diagramResult,packCurve } from '../../rust-wasm/ts/requirement-curve';
import { withExecution, type Execution } from '../../src/shared/execution';
import { primaryTraceRows, surfaceIdentity } from '../../data/optical-subsystems';
import { getRefractiveIndex, requirementBasis, requirementCardinal, requirementParaxialMetrics, requirementTrialMedia } from '../../raytracing/core/ray-paraxial.ts';
import {
    dimensionOperations, requirementWasm, usedRequirementKernel, rustStatistics, transverseStatistics,
    rustChiefAngle, rustMtf, rustSeidelSum, rustSpherical, rustSpotMetric, rustZernike,
} from '../../rust-wasm/ts/requirement-kernels.ts';
import { getRustRayTracingWasmSync, preloadRustRayTracingWasm } from '../../rust-wasm/ts/raytracing/rust-raytracing-wasm.ts';
import { webSpotRayCount } from '../../src/shared/spot-sampling.ts';
// Typed window reference to avoid TypeScript 'as any' syntax in compiled output
declare global {
  interface Window {
    [key: string]: any;
  }
}
const w: Record<string, any> = window;

// merit-function-editor.ts
import { OPERAND_DEFINITIONS, InspectorManager } from './merit-function-inspector.ts';
import { isConnectedOperand } from '../../data/connected-operand-definitions';
import {
    calculateFullSystemParaxialTrace,
    calculateFocalLength,
    calculatePrincipalPointPositions,
    calculateParaxialData,
    findStopSurfaceIndex
} from '../../raytracing/core/ray-paraxial.ts';
import {
    traceRay,
    traceRayHitPoint,
    calculateSurfaceOrigins,
    transformPointToLocal
} from '../../raytracing/core/ray-tracing.ts';
import {
    getOpticalSystemRows,
    getObjectRows,
    getSourceRows
} from '../../utils/data-utils.ts';
import { calculateSeidelCoefficients } from '../../evaluation/aberrations/seidel-coefficients.ts';
import { calculateAfocalSeidelCoefficientsIntegrated } from '../../evaluation/aberrations/seidel-coefficients-afocal.ts';
import { generateSpotDiagram, generateSpotDiagramAsync, generateSurfaceOptions } from '../../evaluation/spot-diagram.ts';
import { createOPDCalculator, WavefrontAberrationAnalyzer } from '../../evaluation/wavefront/wavefront.ts';
import { generateRayStartPointsForObject, setRayEmissionPattern, getRayEmissionPattern, convertImageHeightToEffectiveObject } from '../../optical/ray-renderer.ts';
import { detectConjugateType } from '../../utils/conjugate-detection.ts';
import { isTauriRuntime } from '../../src/desktop/runtime.ts';
import { asphericSurfaceZ, toricSurfaceZ } from '../../optical/surface-math.ts';
import { calculateLongitudinalAberration } from '../../evaluation/aberrations/longitudinal-aberration.ts';
import { calculateTransverseAberration } from '../../evaluation/aberrations/transverse-aberration.ts';
import { centeredTransverseRms } from '../../evaluation/aberrations/transverse-rms.ts';
import { calculateChiefRayNewton } from '../../evaluation/aberrations/transverse-aberration.ts';
import { distortionAtMaxField } from '../../evaluation/aberrations/distortion-display.ts';
import { generateCrossBeam } from '../../raytracing/generation/gen-ray-cross-finite.ts';
import { generateInfiniteSystemCrossBeam } from '../../raytracing/generation/gen-ray-cross-infinite.ts';
import { getTableOpticalSystem, getTableObject, getTableSource } from '../../core/app-config.ts';
import { loadSystemConfigurations } from '../../data/table-configuration.ts';
import type { Configuration } from '../../data/table-configuration.ts';
import { runPortRouteMerit, type RouteMtfQuery, type PortRouteMetrics } from '../../analysis/port-routed-trace.ts';
import { tryLoadPersistedTableData as tryLoadPersistedOpticalSystemTableData } from '../../data/table-optical-system.ts';
import { loadTableData as loadMeritFunctionTableData, saveTableData as saveMeritFunctionTableData } from '../../data/table-merit-function.ts';
import { loadLastSpotSettings } from '../spot-diagram-settings-storage.ts';
import { getLastWavefrontMap } from '../../evaluation/wavefront/last-wavefront-runtime.ts';
import { showMTFDiagram } from '../../evaluation/mtf-plot.ts';

function tryLoadSystemConfigurations(): any {
    try {
        if (typeof localStorage === 'undefined') return null;
        return loadSystemConfigurations();
    } catch {
        return null;
    }
}

function wavefrontSystemData(id:unknown): Configuration['systemData'] | undefined {
    const state=tryLoadSystemConfigurations();
    const target=id==null||id===''?state?.activeConfigId:id;
    return state?.configurations?.find((cfg:Configuration)=>String(cfg.id)===String(target))?.systemData;
}

// These references cannot be evaluated by the old synchronous paraxial calculator.
function needsWavefrontKernel(id:unknown): boolean {
    const system=wavefrontSystemData(id);
    return system?.imageSpace==='afocal' || system?.opdReferenceMode != null;
}

function isPlainObject(value: any): boolean {
    return (
        typeof value === 'object' &&
        value !== null &&
        !Array.isArray(value) &&
        Object.prototype.toString.call(value) === '[object Object]'
    );
}

function shouldEmitOptimizationWarning(key: string, intervalMs = 1500): boolean {
    try {
        if (!(w && w.__cooptOptimizerIsRunning === true)) {
            return true;
        }
        if (!w.__cooptOptimizationWarningThrottle || typeof w.__cooptOptimizationWarningThrottle !== 'object') {
            w.__cooptOptimizationWarningThrottle = {};
        }
        const throttle = w.__cooptOptimizationWarningThrottle as Record<string, number>;
        const now = Date.now();
        const prev = Number(throttle[key] || 0);
        if (Number.isFinite(prev) && now - prev < intervalMs) {
            return false;
        }
        throttle[key] = now;
        return true;
    } catch {
        return true;
    }
}

function cloneJson(v: any): any {
    try {
        return JSON.parse(JSON.stringify(v));
    } catch {
        return v;
    }
}

const __meritWarnOnceKeys = new Set<string>();

function meritWarnOnce(key: string, message: string): void {
    if (!key) return;
    if (__meritWarnOnceKeys.has(key)) return;
    __meritWarnOnceKeys.add(key);
    console.warn(message);
}

function normalizeParaxialAxisSelection(value: any): '' | 'X' | 'Y' {
    const s = String(value ?? '').trim().toUpperCase();
    if (s === 'X') return 'X';
    if (s === 'Y') return 'Y';
    return '';
}

function getParaxialMeridianFromAxis(axis: '' | 'X' | 'Y'): 'average' | 'sagittal' | 'tangential' {
    if (axis === 'X') return 'sagittal';
    if (axis === 'Y') return 'tangential';
    return 'average';
}

function readParaxialMeridianScalar(value: any, axis: '' | 'X' | 'Y'): number {
    if (axis === 'X') {
        const sagittal = Number(value?.sagittal);
        if (Number.isFinite(sagittal)) return sagittal;
    }
    if (axis === 'Y') {
        const tangential = Number(value?.tangential);
        if (Number.isFinite(tangential)) return tangential;
    }
    if (value && typeof value === 'object') {
        const average = Number(value?.average);
        if (Number.isFinite(average)) return average;
        const tangential = Number(value?.tangential);
        if (Number.isFinite(tangential)) return tangential;
        const sagittal = Number(value?.sagittal);
        if (Number.isFinite(sagittal)) return sagittal;
    }
    const direct = Number(value);
    return Number.isFinite(direct) ? direct : NaN;
}

function longitudinalRms(data: any[]) {
    const stats = rustStatistics('LA_RMS_UM', 'longitudinal', data.length * 2, values => {
        data.forEach((d, i) => {
            values[2*i] = toFiniteNumber(d?.pupilCoordinate, 0);
            values[2*i+1] = toFiniteNumber(d?.longitudinalAberration, 0);
        });
    });
    return stats ? stats.deviation * 1000 : null;
}

function parseZernikeUnit(raw: any): string {
    const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    if (s === 'um' || s === 'µm' || s === 'μm' || s === 'micron' || s === 'microns') {
        return 'um';
    }
    return 'waves';
}

function isGapOpticalRow(row: any): boolean {
    if (!row || typeof row !== 'object') return false;

    const blockType = String(row.elementKind ?? '').trim().toLowerCase();
    if (blockType === 'gap' || blockType === 'airgap') return true;

    const objectType = String(row['object type'] ?? row.object ?? row.objectType ?? row.type ?? '').trim().toLowerCase();
    if (objectType === 'gap' || objectType === 'airgap' || objectType === 'air gap') return true;

    const surfaceRole = String(row.surfaceRole ?? '').trim().toLowerCase();
    return surfaceRole === 'gap' || surfaceRole === 'airgap';
}

function isCoordTransOpticalRow(row: any): boolean {
    if (!row || typeof row !== 'object') return false;

    const values = [
        row.surfType, row.type, row.surfaceType, row.surface_type,
        row['object type'], row.object, row.Object,
        row.comment, row.Comment,
        row.elementKind,
    ];

    return values.some((value) => {
        const normalized = String(value ?? '').trim().toLowerCase();
        if (!normalized) return false;
        return normalized === 'ct'
            || normalized === 'coordtrans'
            || normalized === 'coordinatebreak'
            || normalized === 'coord trans'
            || normalized === 'coordinate break'
            || normalized.includes('coord trans')
            || normalized.includes('coordinate break');
    });
}

function isRequirementGapLikeRow(row: any): boolean {
    if (!row || typeof row !== 'object') return false;

    const objType = String(row['object type'] ?? row.object ?? row.surfType ?? row.objectType ?? row.type ?? '').trim().toLowerCase();
    const material = String(row.material ?? '').trim().toLowerCase();
    const thickness = Number(row.thickness);

    const isObject = objType === 'object';
    const isImage = objType === 'image';
    const isCT = objType === 'ct' || objType.includes('coordinate') || objType.includes('coordtrans');
    const isStop = objType === 'stop' || objType === 'sto' || objType === 'aperturestop';
    const isGlass = !!material && material !== 'air';
    const isGapType = objType === 'gap' || objType.includes('gap') || isGapOpticalRow(row);
    const hasFiniteThickness = Number.isFinite(thickness);
    const gapThicknessRaw = row.__cooptGapThickness;
    const hasAttachedGapThickness = gapThicknessRaw !== undefined
        && gapThicknessRaw !== null
        && String(gapThicknessRaw).trim() !== '';

    if (isObject || isImage || isCT) return false;
    return isGapType || isStop || hasAttachedGapThickness || (!isGlass && hasFiniteThickness && Math.abs(thickness) > 1e-12);
}

function readRequirementGapThickness(row: any, rows: any[]): number {
    if (!row || typeof row !== 'object') return NaN;

    const gapThicknessRaw = row.__cooptGapThickness;
    if (gapThicknessRaw !== undefined && gapThicknessRaw !== null && String(gapThicknessRaw).trim() !== '') {
        const gapThickness = Number(gapThicknessRaw);
        if (Number.isFinite(gapThickness)) return gapThickness;
    }

    const directThickness = Number(row.thickness);
    if (Number.isFinite(directThickness) && Math.abs(directThickness) > 1e-12) {
        return directThickness;
    }

    const blockId = String(row.elementId ?? '').trim();
    if (blockId && Array.isArray(rows)) {
        const relatedGapRow = rows.find((candidate: any) => {
            if (!candidate || typeof candidate !== 'object') return false;
            if (String(candidate.elementId ?? '').trim() !== blockId) return false;
            const candidateGapRaw = candidate.__cooptGapThickness;
            return candidateGapRaw !== undefined && candidateGapRaw !== null && String(candidateGapRaw).trim() !== '';
        });
        if (relatedGapRow) {
            const relatedGap = Number(relatedGapRow.__cooptGapThickness);
            if (Number.isFinite(relatedGap)) return relatedGap;
        }
    }

    return Number.isFinite(directThickness) ? directThickness : NaN;
}

function collectRequirementGapThicknesses(rows: any[]): number[] {
    if (!Array.isArray(rows) || rows.length === 0) return [];
    const values: number[] = [];
    for (const row of rows) {
        if (!isRequirementGapLikeRow(row)) continue;
        const thickness = readRequirementGapThickness(row, rows);
        if (Number.isFinite(thickness)) {
            values.push(thickness);
        }
    }
    return values;
}

function computeRequirementSurfaceSagAtHeight(surfaceRow: any, height: number, directionRaw: string): number {
    if (!surfaceRow || typeof surfaceRow !== 'object') return 0;

    const surfType = String(surfaceRow.surfType || surfaceRow.type || '').trim().toLowerCase();
    const isToric = surfType === 'toric';

    if (isToric) {
        const radiusXRaw = surfaceRow.radiusX;
        const radiusYRaw = surfaceRow.radiusY || surfaceRow.radius;
        const radiusXInf = String(radiusXRaw ?? '').trim().toUpperCase() === 'INF' || radiusXRaw === Infinity;
        const radiusYInf = String(radiusYRaw ?? '').trim().toUpperCase() === 'INF' || radiusYRaw === Infinity;
        const radiusX = radiusXInf ? Infinity : Number(radiusXRaw);
        const radiusY = radiusYInf ? Infinity : Number(radiusYRaw);

        if ((Number.isFinite(radiusX) || radiusX === Infinity) && (Number.isFinite(radiusY) || radiusY === Infinity)) {
            const toricParams = {
                radiusX,
                radiusY,
                conic: Number(surfaceRow.conic) || 0,
                axis: Number(surfaceRow.axis) || 0
            };

            if (directionRaw === 'X') return toricSurfaceZ(height, 0, toricParams);
            if (directionRaw === 'Y') return toricSurfaceZ(0, height, toricParams);
            const sagX = toricSurfaceZ(height, 0, toricParams);
            const sagY = toricSurfaceZ(0, height, toricParams);
            return Number.isFinite(sagX) && Number.isFinite(sagY) ? (sagX + sagY) / 2 : 0;
        }
        return 0;
    }

    const radiusRaw = surfaceRow.radius;
    const radiusInf = String(radiusRaw ?? '').trim().toUpperCase() === 'INF' || radiusRaw === Infinity || radiusRaw === 0;
    const radius = radiusInf ? Infinity : Number(radiusRaw);
    if (!(Number.isFinite(radius) || radius === Infinity)) return Number.NaN;
    // The JS sag helper reports NaN for an ordinary plane as well as for
    // a non-real cap. Only the plane has a known zero sag.
    if (radius === Infinity || radius === 0) return 0;

    const asphericParams = {
        radius,
        conic: Number(surfaceRow.conic) || 0,
        coef1: Number(surfaceRow.coef1) || 0,
        coef2: Number(surfaceRow.coef2) || 0,
        coef3: Number(surfaceRow.coef3) || 0,
        coef4: Number(surfaceRow.coef4) || 0,
        coef5: Number(surfaceRow.coef5) || 0,
        coef6: Number(surfaceRow.coef6) || 0,
        coef7: Number(surfaceRow.coef7) || 0,
        coef8: Number(surfaceRow.coef8) || 0,
        coef9: Number(surfaceRow.coef9) || 0,
        coef10: Number(surfaceRow.coef10) || 0
    };
    const mode = surfType.includes('odd') ? 'odd' : 'even';
    return asphericSurfaceZ(height, asphericParams, mode);
}

function calculateRequirementEdgeAirGapAtRow(rows: any[], gapRowIndex: number, heightRaw: number, directionRaw: string): number {
    if (!Array.isArray(rows) || rows.length === 0) return Number.NaN;
    if (!Number.isFinite(gapRowIndex) || gapRowIndex < 0 || gapRowIndex >= rows.length) return Number.NaN;

    const gapRow = rows[gapRowIndex];
    if (!isRequirementGapLikeRow(gapRow)) return Number.NaN;

    const gapThickness = readRequirementGapThickness(gapRow, rows);
    if (!Number.isFinite(gapThickness)) return Number.NaN;

    const isRealSurfaceGapHost = isRequirementRealSurfaceRow(gapRow);

    let prevSurfaceIdx = -1;
    if (isRealSurfaceGapHost) {
        // Gap is attached to this surface row: use this row as the entrance-side surface.
        prevSurfaceIdx = gapRowIndex;
    } else {
        for (let i = gapRowIndex - 1; i >= 0; i--) {
            if (isRequirementRealSurfaceRow(rows[i])) {
                prevSurfaceIdx = i;
                break;
            }
        }
    }

    let nextSurfaceIdx = -1;
    for (let i = gapRowIndex + 1; i < rows.length; i++) {
        if (isRequirementRealSurfaceRow(rows[i])) {
            nextSurfaceIdx = i;
            break;
        }
    }

    if (prevSurfaceIdx < 0 || nextSurfaceIdx < 0) return Number.NaN;

    const prevSurface = rows[prevSurfaceIdx];
    const nextSurface = rows[nextSurfaceIdx];

    let effectiveHeight = heightRaw;
    if (!Number.isFinite(effectiveHeight) || effectiveHeight <= 0) {
        // Height-min method for sag comparison across both adjacent surfaces.
        const prevSemidia = Number(prevSurface?.semidia);
        const nextSemidia = Number(nextSurface?.semidia);
        const candidates = [prevSemidia, nextSemidia].filter((v) => Number.isFinite(v) && v > 0);
        effectiveHeight = candidates.length > 0 ? Math.min(...(candidates as number[])) : 10;
    }
    if (!Number.isFinite(effectiveHeight) || effectiveHeight <= 0) return Number.NaN;

    const normalizedDirection = String(directionRaw ?? '').trim().toUpperCase();
    let sagPrev = computeRequirementSurfaceSagAtHeight(prevSurface, effectiveHeight, normalizedDirection);
    if (!Number.isFinite(sagPrev)) sagPrev = 0;
    let sagNext = computeRequirementSurfaceSagAtHeight(nextSurface, effectiveHeight, normalizedDirection);
    if (!Number.isFinite(sagNext)) sagNext = 0;

    return gapThickness - sagPrev + sagNext;
}

function collectRequirementEdgeAirGapValues(rows: any[], heightRaw: number, directionRaw: string): number[] {
    if (!Array.isArray(rows) || rows.length === 0) return [];
    const values: number[] = [];
    const seenGapKeys = new Set<string>();
    for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        if (!isRequirementGapLikeRow(row)) continue;

        // Prefer stable row-id based selection to avoid index drift issues.
        const idKeyRaw = String(row?.id ?? '').trim();
        const gapKey = idKeyRaw ? `id:${idKeyRaw}` : `idx:${i}`;
        if (seenGapKeys.has(gapKey)) continue;
        seenGapKeys.add(gapKey);

        let gapRowIndex = i;
        if (idKeyRaw) {
            const byIdIndex = rows.findIndex((candidate: any) =>
                candidate && String(candidate?.id ?? '').trim() === idKeyRaw
            );
            if (byIdIndex >= 0) gapRowIndex = byIdIndex;
        }

        const value = calculateRequirementEdgeAirGapAtRow(rows, gapRowIndex, heightRaw, directionRaw);
        if (Number.isFinite(value)) values.push(value);
    }
    return values;
}

function calculateRequirementElementEdgeThicknessAtRow(rows: any[], surfaceIndex0: number, heightRaw: number, directionRaw: string): number {
    if (!Array.isArray(rows) || rows.length === 0) return Number.NaN;
    if (!Number.isFinite(surfaceIndex0) || surfaceIndex0 < 0 || surfaceIndex0 >= rows.length) return Number.NaN;

    const surface = rows[surfaceIndex0];
    if (!surface || typeof surface !== 'object') return Number.NaN;

    const thickness = Number(surface.thickness);
    if (!Number.isFinite(thickness)) return Number.NaN;

    let height = Number(heightRaw);
    if (!Number.isFinite(height) || height <= 0) {
        const semidiaVal = Number(surface?.semidia);
        height = (Number.isFinite(semidiaVal) && semidiaVal > 0) ? semidiaVal : 10;
    }
    if (!Number.isFinite(height) || height <= 0) return Number.NaN;

    const normalizedDirection = String(directionRaw ?? '').trim().toUpperCase();
    const sag = computeRequirementSurfaceSagAtHeight(surface, height, normalizedDirection);
    if (!Number.isFinite(sag)) return Number.NaN;

    let sag2 = 0;
    const nextSurfaceIdx = surfaceIndex0 + 1;
    if (nextSurfaceIdx < rows.length) {
        const nextSurface = rows[nextSurfaceIdx];
        if (isRequirementRealSurfaceRow(nextSurface)) {
            sag2 = computeRequirementSurfaceSagAtHeight(nextSurface, height, normalizedDirection);
            if (!Number.isFinite(sag2)) return Number.NaN;
        }
    }

    return thickness - sag + sag2;
}

function collectRequirementElementEdgeThicknessValues(rows: any[], heightRaw: number, directionRaw: string): number[] {
    if (!Array.isArray(rows) || rows.length === 0) return [];
    const values: number[] = [];
    for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        if (!isRequirementRealSurfaceRow(row)) continue;

        const objType = String(row['object type'] ?? row.object ?? row.objectType ?? row.type ?? '').trim().toLowerCase();
        const material = String(row.material ?? '').trim().toLowerCase();
        const isStop = objType === 'stop' || objType === 'sto' || objType === 'aperturestop';
        const isGlass = !!material && material !== 'air';
        if (isStop || !isGlass) continue;

        const value = calculateRequirementElementEdgeThicknessAtRow(rows, i, heightRaw, directionRaw);
        if (!Number.isFinite(value)) return [];
        values.push(value);
    }
    return values;
}

function collectFiniteThicknessValues(rows: any[]): number[] {
    if (!Array.isArray(rows) || rows.length === 0) return [];
    const values: number[] = [];
    for (const row of rows) {
        if (!isRequirementRealSurfaceRow(row) || isRequirementGapLikeRow(row)) continue;
        const tRaw = row ? row.thickness : undefined;
        if (tRaw === undefined || tRaw === null) continue;
        const s = String(tRaw).trim().toUpperCase();
        if (s === 'INF' || s === 'INFINITY') continue;
        const t = Number(tRaw);
        if (Number.isFinite(t)) values.push(t);
    }
    return values;
}

function isRequirementRealSurfaceRow(row: any): boolean {
    if (!row || typeof row !== 'object') return false;

    const objectType = String(row['object type'] ?? row.object ?? row.objectType ?? row.type ?? '').trim().toLowerCase();
    if (objectType === 'object' || objectType === 'image') return false;
    if (isCoordTransOpticalRow(row)) return false;
    if (isGapOpticalRow(row)) return false;
    return true;
}

function readRequirementRadiusState(row: any): { kind: 'finite'; value: number } | { kind: 'infinite' } | { kind: 'invalid' } {
    if (!row || typeof row !== 'object') return { kind: 'invalid' };

    const radiusRaw = row.radius;
    const radiusText = String(radiusRaw ?? '').trim().toUpperCase();
    if (!radiusText) return { kind: 'invalid' };
    if (radiusText === 'INF' || radiusText === 'INFINITY' || radiusRaw === Infinity) {
        return { kind: 'infinite' };
    }

    const radius = Number(radiusRaw);
    if (!Number.isFinite(radius) || Math.abs(radius) <= 1e-12) {
        return { kind: 'invalid' };
    }

    return { kind: 'finite', value: Math.abs(radius) };
}

function collectRequirementSurfaceRadiusStates(rows: any[]): { finiteValues: number[]; hasInfinite: boolean; hasInvalid: boolean } {
    const finiteValues: number[] = [];
    let hasInfinite = false;
    let hasInvalid = false;

    if (!Array.isArray(rows) || rows.length === 0) {
        return { finiteValues, hasInfinite, hasInvalid: true };
    }

    for (const row of rows) {
        if (!isRequirementRealSurfaceRow(row)) continue;
        const state = readRequirementRadiusState(row);
        if (state.kind === 'finite') {
            finiteValues.push(state.value);
        } else if (state.kind === 'infinite') {
            hasInfinite = true;
        } else {
            hasInvalid = true;
        }
    }

    if (finiteValues.length === 0 && !hasInfinite) {
        hasInvalid = true;
    }

    return { finiteValues, hasInfinite, hasInvalid };
}

function resolveRequirementRowIndexByIdOrIndex(rows: any[], selectionRaw: any): number {
    if (!Array.isArray(rows) || rows.length === 0) return -1;

    const raw = String(selectionRaw ?? '').trim();
    if (!raw) return -1;

    const byIdIndex = rows.findIndex((row: any) => row && String(row?.id ?? '').trim() === raw);
    if (byIdIndex >= 0) return byIdIndex;

    const labeledSurface = /^(?:surf(?:ace)?\s*)?(\d+)(?:\s*:.*)?$/i.exec(raw);
    const normalizedSelection = labeledSurface?.[1] ?? raw;
    const byNormalizedIdIndex = rows.findIndex((row: any) => row && String(row?.id ?? '').trim() === normalizedSelection);
    if (byNormalizedIdIndex >= 0) return byNormalizedIdIndex;

    const index1 = Math.floor(Number(normalizedSelection));
    if (!Number.isFinite(index1) || index1 < 1) return -1;
    const index0 = index1 - 1;
    return (index0 >= 0 && index0 < rows.length) ? index0 : -1;
}

function resolveRequirementSurfaceBySelection(rows: any[], selectionRaw: any): { row: any; index: number } | null {
    const index = resolveRequirementRowIndexByIdOrIndex(rows, selectionRaw);
    if (index < 0 || index >= rows.length) return null;
    return { row: rows[index], index };
}

// Normalize prescription conventions only once per evaluation. The flags and
// columns are the input schema of requirement_geometry in requirements.rs.
const dimensionStride = 16;
const elementFlag = 1 << 2;
function packRequirementDimensions(rows: any[]) {
    const data = new Float64Array(dimensionStride * rows.length);
    const ids = new Set<string>();
    let supportsEdges = true;
    let detailedSag = false;
    rows.forEach((row, i) => {
        const type = String(row['object type'] ?? row.object ?? row.objectType ?? row.type ?? '').trim().toLowerCase();
        const real = isRequirementRealSurfaceRow(row);
        const gap = isRequirementGapLikeRow(row);
        const glass = !!String(row.material ?? '').trim() && String(row.material).trim().toLowerCase() !== 'air';

        const element = real && glass && !['stop','sto','aperturestop'].includes(type);
        const distance = !['object','image','ct'].includes(type) && !/coordinate|coordtrans/.test(type);
        const shape = String(row.surfType || row.type || '').toLowerCase();
        const id = String(row.id ?? '').trim();
        if (id && ids.has(id)) supportsEdges = false;
        if (shape === 'toric' || shape.includes('qcon') || row.higherEven || row.higherOdd || Number(row.coef0)) detailedSag = true;
        if (id) ids.add(id);
        const flags = Number(real) | (Number(gap) << 1) | (element ? elementFlag : 0) | (Number(distance) << 3)
            | (Number(real && !gap) << 4) | (Number(shape.includes('odd')) << 6);
        const radius = readRequirementRadiusState(row);
        const offset = i * dimensionStride;
        data.set([flags, radius.kind === 'infinite' ? Infinity : radius.kind === 'invalid' ? NaN : Number(row.radius),
            Number(row.thickness ?? NaN), readRequirementGapThickness(row, rows), Number(row.semidia), Number(row.conic) || 0], offset);
        for (let j=1; j<=10; ++j) data[offset + j + 5] = Number(row['coef' + j]) || 0;
    });
    // Send shape metadata only for prescriptions that need it. Ordinary
    // spherical and polynomial surfaces stay on the fixed-width binary path.
    const shapes = detailedSag ? JSON.stringify(rows, (_, v) => v === Infinity ? 'INF' : v) : null;
    return { data, supportsEdges, shapes };
}

function geometrySelection(operand: any, rows: any[]) {
    const key = String(operand.operand);
    if (!Object.prototype.hasOwnProperty.call(dimensionOperations,key) || !rows?.length) return null;
    const p1 = String(operand.param1 ?? '').trim();
    const p2 = String(operand.param2 ?? '').trim();
    const op = dimensionOperations[key as keyof typeof dimensionOperations];
    const maximum = key === 'GMAX' || (key !== 'GMIN' && p1.toUpperCase() === 'MAX');
    let start = 0;
    let end = 0;
    if (op <= 4 && !p1) return null;
    if (key === 'CTCT') {
        const surface = Math.floor(Number(p1));
        start = rows.findIndex(row => Number(row.id) === surface);
        if (start < 0) start = surface - 1;
    } else if (key === 'RADI') {
        const surface = Math.floor(Number(p1));
        if (!(surface >= 1)) return null;
        start = resolveRequirementRowIndexByIdOrIndex(rows, surface);
    } else if (key === 'EDGE') {
        start = Math.floor(Number(p1)) - 1;
    } else if (key === 'SDIST' || key === 'EDGE_AIR') {
        start = resolveRequirementRowIndexByIdOrIndex(rows, p1);
        if (key === 'SDIST') end = resolveRequirementRowIndexByIdOrIndex(rows, p2);
        else if (start >= 0 && !isRequirementGapLikeRow(rows[start])) start++;
    }
    if (![start,end].every(i => Number.isInteger(i) && i >= 0 && i < rows.length)) return null;
    return {op,start,end,maximum,height:[3,4,8,9].includes(op) ? Number(p2) : 0};
}

function geometryRequirement(operand: any, rows: any[], cache: Map<string, any> | null): number | null {
    const key=String(operand.operand);
    const selected=geometrySelection(operand,rows);
    const run=selected && requirementWasm()?.requirement_geometry;
    if(!selected || !run) return null;
    const {op,start,end,maximum,height}=selected;
    const cacheKey = 'dimension-rows:' + String(operand.configId || 'active');
    let packed = cache?.get(cacheKey);
    if (!packed) {
        packed = packRequirementDimensions(rows);
        cache?.set(cacheKey, packed);
    }
    const edges = [3,4,8,9].includes(op);
    if (!packed.supportsEdges && edges) return null;
    const extra = edges && packed.shapes ? requirementWasm()?.requirement_edge_shapes : null;
    if (edges && packed.shapes && !extra) return null;
    const axis = String(operand.param3 ?? '').trim().toUpperCase();
    const value = extra
        ? extra(packed.data,op,start,Number(maximum),height,axis === 'X' ? 1 : axis === 'Y' ? 2 : 0,packed.shapes)
        : run(packed.data, op, start, end, maximum, height);
    // null requests the alternate implementation. A missing physical
    // edge is instead the result of measuring this particular trial.
    if ((op === 3 || op === 8) && !Number.isFinite(value)) return Number.NaN;
    if (!Number.isFinite(value) || (op === 0 && Math.abs(value) <= 1e-12)
        || (op === 7 && value >= 1e8)) return null;
    usedRequirementKernel(key);
    return value;
}

function calculateRequirementSurfaceDistance(rows: any[], startSelectionRaw: any, endSelectionRaw: any): number {
    if (!Array.isArray(rows) || rows.length === 0) return NaN;

    const startHit = resolveRequirementSurfaceBySelection(rows, startSelectionRaw);
    const endHit = resolveRequirementSurfaceBySelection(rows, endSelectionRaw);
    if (!startHit || !endHit) return NaN;
    if (startHit.index === endHit.index) return 0;

    const startIndex = Math.min(startHit.index, endHit.index);
    const endIndex = Math.max(startHit.index, endHit.index);

    let total = 0;
    let sawFinite = false;
    for (let index = startIndex; index < endIndex; index++) {
        const row = rows[index];
        if (!row || typeof row !== 'object') continue;

        const objectType = String(row?.['object type'] ?? row?.object ?? row?.objectType ?? row?.type ?? '').trim().toLowerCase();
        if (objectType === 'object' || objectType === 'image' || objectType === 'ct' || objectType.includes('coordinate') || objectType.includes('coordtrans')) {
            continue;
        }

        const thickness = readRequirementGapThickness(row, rows);
        if (!Number.isFinite(thickness)) continue;

        total += thickness;
        sawFinite = true;
    }

    return sawFinite ? total : NaN;
}

function resolveRequirementArithmeticRefCurrent(operand: any, refRaw: any): number | null {
    const refId = String(refRaw ?? '').trim();
    if (!refId) return null;

    const selfId = String(operand?.__reqRowId ?? '').trim();
    if (selfId && refId === selfId) return null;

    const state = operand?.__reqEvaluationState;
    const byId = state?.currentById;
    if (!byId || typeof byId.get !== 'function') return null;

    const value = byId.get(refId);
    if (value == null || (typeof value === 'string' && value.trim() === '')) return null;
    const numeric = Number(value);
    return Number.isFinite(numeric) ? numeric : null;
}

function resolvePhysicalSurfaceIdRangeFromOrdinals(opticalSystemData: any[], startOrdinal: number, endOrdinal: number): { startSurf: number; endSurf: number } | null {
    if (!Array.isArray(opticalSystemData) || opticalSystemData.length === 0) return null;

    const normalizedStart = Math.max(0, Math.floor(Number(startOrdinal) || 0));
    const normalizedEnd = Math.max(normalizedStart, Math.floor(Number(endOrdinal) || normalizedStart));

    let physicalOrdinal = 0;
    let startSurf: number | null = null;
    let endSurf: number | null = null;

    for (const row of opticalSystemData) {
        if (!row || isGapOpticalRow(row) || isCoordTransOpticalRow(row)) continue;

        const objectType = String(row['object type'] ?? row.object ?? '').trim().toLowerCase();
        if (objectType === 'object' || objectType === 'image') continue;

        const surfaceId = Number(row.id);
        if (!Number.isFinite(surfaceId)) {
            continue;
        }

        if (physicalOrdinal === normalizedStart) {
            startSurf = surfaceId;
        }
        if (physicalOrdinal === normalizedEnd) {
            endSurf = surfaceId;
            break;
        }

        physicalOrdinal += 1;
    }

    if (!Number.isFinite(startSurf) || !Number.isFinite(endSurf)) return null;
    return { startSurf: Number(startSurf), endSurf: Number(endSurf) };
}

function readCoeff(container: any, noll: any): number {
    const n = Number(noll);
    if (!Number.isFinite(n) || !container || typeof container !== 'object') return 0;
    const key = String(Math.floor(n));
    const v = container[key];
    const num = Number(v);
    return Number.isFinite(num) ? num : 0;
}

function toFiniteNumber(v: any, fallback: number = 0): number {
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
}

function isInfiniteSystemFromRows(opticalSystemRows: any[]): boolean {
    if (!Array.isArray(opticalSystemRows) || opticalSystemRows.length === 0) return false;
    const t = opticalSystemRows[0]?.thickness;
    if (t === Infinity) return true;
    const s = (t === undefined || t === null) ? '' : String(t).trim().toUpperCase();
    return (s === 'INF' || s === 'INFINITY');
}

function normalizeDiagramObject(row:any,opticalSystemData:any[],wavelength:number){
    const objectThickness = Number(opticalSystemData?.[0]?.thickness);
    const conjugateType = Number.isFinite(objectThickness) && objectThickness < 1e9 ? 'finite' : 'infinite';
    if (!row || typeof row !== 'object') return row;
    const normalized = { ...row };
    if (normalized.xHeightAngle == null && normalized.x != null) normalized.xHeightAngle = normalized.x;
    if (normalized.yHeightAngle == null && normalized.y != null) normalized.yHeightAngle = normalized.y;
    if (normalized.position == null && normalized.objectType != null) normalized.position = normalized.objectType;
    const position = String(normalized.position ?? '').trim().toLowerCase();
    if (position !== 'imageheight') return normalized;
    try {
        const effective = convertImageHeightToEffectiveObject(
            normalized,
            opticalSystemData,
            wavelength,
            conjugateType
        );
        return effective && typeof effective === 'object'
            ? { ...normalized, ...effective, position: normalized.position, __cooptOriginalPosition: normalized.position }
            : normalized;
    } catch {
        return normalized;
    }
}

function toFieldSettingFromObjectRow(objRow: any, index0: number, opticalSystemRows: any[] | null, wavelength = 0.5876): any {
    const isInfiniteSystem = isInfiniteSystemFromRows(Array.isArray(opticalSystemRows) ? opticalSystemRows : []);
    if (!objRow || typeof objRow !== 'object') {
        return isInfiniteSystem
            ? {
                type: 'Angle',
                position: 'Angle',
                objectIndex: index0 + 1,
                displayName: `Object ${index0 + 1}`,
                x: 0,
                y: 0,
                fieldAngle: { x: 0, y: 0 },
                xFieldAngle: 0,
                yFieldAngle: 0,
                xHeightAngle: 0,
                yHeightAngle: 0,
                angleX: 0,
                angleY: 0,
                xHeight: 0,
                yHeight: 0
            }
            : {
                type: 'Rectangle',
                position: 'Rectangle',
                objectIndex: index0 + 1,
                displayName: `Object ${index0 + 1}`,
                x: 0,
                y: 0,
                xHeight: 0,
                yHeight: 0,
                fieldAngle: { x: 0, y: 0 },
                fieldX: 0,
                fieldY: 0
            };
    }
    let normalizedRow = objRow;
    const positionRaw = String(objRow.position ?? objRow.fieldType ?? objRow.type ?? '').trim().toLowerCase();
    if (positionRaw.includes('imageheight') && Array.isArray(opticalSystemRows) && opticalSystemRows.length > 0) {
        try {
            const conjugateType = detectConjugateType(opticalSystemRows) === 'finite' ? 'finite' : 'infinite';
            const effectiveRow = convertImageHeightToEffectiveObject(
                objRow,
                opticalSystemRows,
                wavelength,
                conjugateType,
                {
                    skipTsValidation: true,
                    validationTraceBackend: 'rust',
                }
            );
            if (effectiveRow && typeof effectiveRow === 'object') {
                normalizedRow = {
                    ...objRow,
                    ...effectiveRow,
                    position: objRow.position,
                    __cooptOriginalPosition: objRow.position,
                };
            }
        } catch (_) {
            normalizedRow = objRow;
        }
    }

    const pickFirstFinite = (values: any[], fallback = 0): number => {
        for (const value of values) {
            const n = toFiniteNumber(value, NaN);
            if (Number.isFinite(n)) return n;
        }
        return fallback;
    };

    const fieldX = pickFirstFinite([
        normalizedRow.xHeightAngle,
        normalizedRow.xFieldAngle,
        normalizedRow.xHeight,
        normalizedRow.x,
        normalizedRow.angleX,
        normalizedRow.Hx
    ], 0);

    const fieldY = pickFirstFinite([
        normalizedRow.yHeightAngle,
        normalizedRow.yFieldAngle,
        normalizedRow.fieldAngle,
        normalizedRow.yHeight,
        normalizedRow.y,
        normalizedRow.angleY,
        normalizedRow.Hy
    ], 0);

    const objectIndex1 = index0 + 1;
    const displayName = String(normalizedRow.comment || normalizedRow.name || `Object ${objectIndex1}`);

    if (isInfiniteSystem) {
        return {
            type: 'Angle',
            position: 'Angle',
            objectIndex: objectIndex1,
            displayName,
            x: fieldX,
            y: fieldY,
            fieldAngle: { x: fieldX, y: fieldY },
            xFieldAngle: fieldX,
            yFieldAngle: fieldY,
            xHeightAngle: fieldX,
            yHeightAngle: fieldY,
            angleX: fieldX,
            angleY: fieldY,
            xHeight: 0,
            yHeight: 0
        };
    }

    return {
        type: 'Rectangle',
        position: 'Rectangle',
        objectIndex: objectIndex1,
        displayName,
        x: fieldX,
        y: fieldY,
        xHeight: fieldX,
        yHeight: fieldY,
        fieldAngle: { x: 0, y: 0 },
        fieldX: fieldX,
        fieldY: fieldY
    };
}

function sampleUnitDiskPoints({ rings = 4, spokes = 12 }: { rings?: number; spokes?: number } = {}): any[] {
    const pts: any[] = [];
    for (let iRing = 1; iRing <= rings; iRing++) {
        const r = iRing / rings;
        for (let iSpoke = 0; iSpoke < spokes; iSpoke++) {
            const theta = (2 * Math.PI * iSpoke) / spokes;
            const x = r * Math.cos(theta);
            const y = r * Math.sin(theta);
            pts.push({ x, y });
        }
    }
    return pts;
}

function withRequirementRustRayTracing<T>(callback: () => T, traceOverride?: Record<string, any>): T;
function withRequirementRustRayTracing<T>(callback: () => Promise<T>, traceOverride?: Record<string, any>): Promise<T>;
function withRequirementRustRayTracing<T>(callback: () => T | Promise<T>, traceOverride?: Record<string, any>): T | Promise<T> {
    const g: any = (typeof globalThis !== 'undefined') ? globalThis : null;
    if (!g) return callback();

    const key = '__cooptTraceOptionsOverride';
    const prev = g[key];
    const prevObj = (prev && typeof prev === 'object' && !Array.isArray(prev)) ? prev : null;

    const defaultOverride = {
        useRustWasm: true,
        requireRustWasm: true,
        requireForwardHit: true
    };
    g[key] = {
        ...(prevObj || {}),
        ...(defaultOverride || {}),
        ...((traceOverride && typeof traceOverride === 'object') ? traceOverride : {})
    };

    const restore = () => {
        if (prev === undefined) {
            delete g[key];
        } else {
            g[key] = prev;
        }
    };

    try {
        const result = callback();
        if (result && typeof (result as any).then === 'function') {
            return (result as Promise<T>).finally(() => {
                try { restore(); } catch (_) {}
            });
        }
        restore();
        return result as T;
    } catch (error) {
        restore();
        throw error;
    }
}

const REQUIREMENT_SPOT_TRACE_OVERRIDE = {
    useRustWasm: true,
    requireRustWasm: false,
    allowNonStrict: true,
    requireForwardHit: false
};

function computeZernikeFitLive({
    opticalSystemData,
    wavelengthUm,
    fieldSetting,
    zernikeMaxNoll = 15,
    samplingSize = 32
}: {
    opticalSystemData: any[];
    wavelengthUm: number;
    fieldSetting: any;
    zernikeMaxNoll?: number;
    samplingSize?: number;
}): any {
    try {
        if (!Array.isArray(opticalSystemData) || opticalSystemData.length === 0) {
            console.warn('⚠️ computeZernikeFitLive: no optical system data');
            return null;
        }

        const imageSurfaceIndex = (() => {
            for (let i = opticalSystemData.length - 1; i >= 0; i--) {
                const row = opticalSystemData[i];
                if (row && typeof row === 'object') {
                    const ot = String(row['object type'] || row.objectType || row.object || '').trim().toLowerCase();
                    if (ot === 'image') return i;
                }
            }
            return opticalSystemData.length - 1;
        })();

        if (imageSurfaceIndex < 0 || imageSurfaceIndex >= opticalSystemData.length) {
            console.warn('⚠️ computeZernikeFitLive: image surface not found');
            return null;
        }

        const opdCalc = createOPDCalculator(opticalSystemData, wavelengthUm);

        if (!opdCalc) {
            console.warn('⚠️ computeZernikeFitLive: OPD calculator creation failed');
            return null;
        }

        const gridSize = Math.max(8, Math.floor(samplingSize));
        const gridPoints: any[] = [];
        for (let iy = 0; iy < gridSize; iy++) {
            const py = iy / (gridSize - 1);
            for (let ix = 0; ix < gridSize; ix++) {
                const px = ix / (gridSize - 1);
                const nx = 2 * px - 1;
                const ny = 2 * py - 1;
                const r = Math.hypot(nx, ny);
                if (r > 1) continue;
                gridPoints.push({ nx, ny });
            }
        }

        const { validPoints, opdValues } = (() => {
            const vp: any[] = [];
            const opdVals: number[] = [];
            for (const pt of gridPoints) {
                const opd = opdCalc.calculateOPD(pt.nx, pt.ny, fieldSetting);
                if (opd !== null && Number.isFinite(opd)) {
                    vp.push(pt);
                    opdVals.push(opd);
                }
            }
            return { validPoints: vp, opdValues: opdVals };
        })();

        if (validPoints.length === 0) {
            console.warn('⚠️ computeZernikeFitLive: no valid OPD points');
            return null;
        }

        const analyzer = new WavefrontAberrationAnalyzer(opdCalc);
        const fit = analyzer.fitZernikePolynomials({
            pupilCoordinates: validPoints.map((p) => ({ x: p.nx, y: p.ny })),
            opds: opdValues
        }, zernikeMaxNoll) as any;

        if (!fit || ((!fit.coefficientsMicrons || typeof fit.coefficientsMicrons !== 'object')
            && (!fit.coefficientsWaves || typeof fit.coefficientsWaves !== 'object'))) {
            console.warn('⚠️ computeZernikeFitLive: Zernike fit failed');
            return null;
        }

        return fit;
    } catch (error) {
        console.error('⚠️ computeZernikeFitLive error:', error);
        return null;
    }
}

// The field table stores the two meridional angles separately. In an
// infinite conjugate, solve an image-height row at the primary wavelength
// before reducing the field. Never treat a height in mm as an angle.
function maximumHalfField(object: any[], rows: any[], wavelength: number, configId: unknown): number {
    const run = requirementWasm()?.requirement_hfov;
    if (!run || !Array.isArray(object)) return NaN;
    const angles: number[] = [];
    for (const entry of object) {
        if (!entry || entry.enabled === false || /^(?:false|0|off)$/i.test(String(entry.enabled).trim())) continue;
        const mode = String(entry.position ?? entry.objectType ?? entry.fieldType ?? '').toLowerCase().replace(/[\s_-]/g, '');
        const x = entry.xHeightAngle ?? entry.xFieldAngle ?? entry.xAngle ?? entry.x ?? entry.fieldAngle?.x;
        const y = entry.yHeightAngle ?? entry.yFieldAngle ?? entry.yAngle ?? entry.y ?? entry.fieldAngle?.y ?? entry.angle;
        if ((x == null && y == null) || ![x ?? 0,y ?? 0].every(v => String(v).trim() && Number.isFinite(Number(v)))) return NaN;
        if (mode === 'angle' || mode === 'fieldangle') {
            angles.push(Number(x ?? 0), Number(y ?? 0));
            continue;
        }
        if (mode !== 'imageheight' || !isInfiniteSystemFromRows(rows)) return NaN;
        try {
            const field = convertImageHeightToEffectiveObject(optimizerSpotField(entry, configId),
                rows, wavelength, 'infinite', { validationTraceBackend: 'rust' });
            const solve = field?.__cooptImageHeightSolve;
            const target = field?.__cooptImageHeightTarget;
            if (!solve?.hit || !target || ![solve.hit.x, solve.hit.y, target.x, target.y].every(Number.isFinite)
                || Math.hypot(solve.hit.x - target.x, solve.hit.y - target.y) > 1e-4) return NaN;
            angles.push(solve.solved.x, solve.solved.y);
        } catch {
            return NaN;
        }
    }
    const value = run(Float64Array.from(angles));
    usedRequirementKernel('HFOV');
    return value;
}

function optimizerSpotField(row: any, configId: unknown) {
    if (!row || !(globalThis as any).__cooptMeritFastMode?.imageHeightAngleSeeds) return row;
    const config = String(configId ?? '');
    const scenario = (globalThis as any).__cooptScenarioOverride?.[config] ?? null;
    return { ...row, __cooptAngleSeedScope: JSON.stringify([config, scenario]) };
}

import { primaryOnlySourceRows as __cooptBuildPrimaryOnlySourceRows, zernikeRequest } from '../../src/analysis/zernike-request';
import type { OpdCondition } from './requirement-scope';
import type { NativeOpdMapResponse } from '../../src/shared/contracts/optics';

type ReportOpd = (reference: OpdCondition) => void;
function reportReference(report: ReportOpd | undefined,
    {exitPupil, referenceSphereRadiusMm, referenceMode}: Pick<NativeOpdMapResponse, 'exitPupil' | 'referenceSphereRadiusMm' | 'referenceMode'>) {
    if (report && exitPupil && referenceSphereRadiusMm != null && Number.isFinite(referenceSphereRadiusMm)) {
        report({exitPupil, radiusMm:referenceSphereRadiusMm, referenceMode});
    }
}

function fieldSettingCacheKey(fieldSetting: any): string {
    try {
        if (!fieldSetting || typeof fieldSetting !== 'object') return 'default';
        const keys = Object.keys(fieldSetting).sort();
        const parts = keys.map(k => `${k}=${fieldSetting[k]}`);
        return parts.join(',');
    } catch {
        return 'default';
    }
}

const __taFastCrossEvalCacheMax = 512;


class MeritFunctionEditor {
    availableOperands(): string[] { return InspectorManager.getAvailableOperands(); }
    operands: any[] = [];
    table: any | null = null;
    totalMeritValue: HTMLElement | null = null;
    inspector: InspectorManager | null = null;
    _runtimeCache: Map<string, any> | null = null;
    private executionOwner?: Execution;
    private tableContainer: HTMLElement | null = null;

    constructor() {
        this.loadFromStorage();
        this.initializeTable();
        this.initializeEventListeners();
    }

    private normalizeMeritOperands(data: any[]): { operands: any[]; droppedInvalidEffl: any[] } {
        const droppedInvalidEffl: any[] = [];

        let activeConfigId = "";
        try {
            const systemConfig = tryLoadSystemConfigurations();
            if (systemConfig && systemConfig.activeConfigId !== undefined && systemConfig.activeConfigId !== null) {
                activeConfigId = String(systemConfig.activeConfigId);
            }
        } catch (e) {
            console.warn('Active config ID取得エラー:', e);
        }

        const dropDeprecated = (op: any) => {
            const name = String(op?.operand ?? '').trim();
            return name === 'ZERN_WL_UM' || name === 'ZERN_FIT_TERMS';
        };

        const normalized = Array.isArray(data)
            ? data
                .filter((op: any) => !dropDeprecated(op))
                .map((operand: any) => {
                    if (operand.configId === undefined || operand.configId === null) {
                        return { ...operand, configId: activeConfigId };
                    }
                    return { ...operand, configId: String(operand.configId) };
                })
            : [];

        const validByConfigId = new Map<string, Set<number>>();
        const getValidSurfaceIds = (configId: any): Set<number> | null => {
            const key = (configId === undefined || configId === null) ? '' : String(configId).trim();
            if (validByConfigId.has(key)) return validByConfigId.get(key) ?? null;
            try {
                const opticalRows = this.getOpticalSystemDataByConfigId(key);
                const validIds = new Set<number>();
                if (Array.isArray(opticalRows)) {
                    for (const row of opticalRows) {
                        const objectType = String(row?.['object type'] ?? '').trim().toLowerCase();
                        if (objectType === 'object' || objectType === 'image') continue;
                        const surfaceId = Number(row?.id);
                        if (Number.isFinite(surfaceId)) validIds.add(surfaceId);
                    }
                }
                validByConfigId.set(key, validIds);
                return validIds;
            } catch (_) {
                validByConfigId.set(key, new Set<number>());
                return null;
            }
        };

        const operands = normalized.filter((operand: any) => {
            if (String(operand?.operand ?? '').trim().toUpperCase() !== 'EFFL') {
                return true;
            }

            const startSurf = Number.parseInt(String(operand?.param2 ?? '').trim(), 10);
            const endSurf = Number.parseInt(String(operand?.param3 ?? '').trim(), 10);
            if (!Number.isFinite(startSurf) || !Number.isFinite(endSurf)) {
                return true;
            }

            const validSurfaceIds = getValidSurfaceIds(operand?.configId);
            if (!validSurfaceIds || validSurfaceIds.size === 0) {
                return true;
            }

            if (!validSurfaceIds.has(startSurf) || !validSurfaceIds.has(endSurf)) {
                droppedInvalidEffl.push(operand);
                return false;
            }

            return true;
        });

        return { operands, droppedInvalidEffl };
    }

    initializeTable(): void {
        const container = document.getElementById('table-merit-function');
        // Optimization may initialize the editor many times on the same page.
        // A replaced host must unregister its old Tabulator, including its handlers.
        if (this.table && this.tableContainer === container) return;
        this.table?.destroy?.();
        this.tableContainer = null;
        this.table = null;
        this.inspector = null;
        this.totalMeritValue = null;
        if (!container) {
            const isAnalysisPopup = (() => {
                try {
                    const url = new URL(window.location.href);
                    return url.searchParams.get('coopt_analysis_window') === '1';
                } catch (_) {
                    return false;
                }
            })();
            if (!isAnalysisPopup) {
                console.warn('ℹ️ Merit Function テーブルコンテナ未マウント: noop tableで継続します');
            }
            this.table = this.createNoopTable();
            return;
        }

        try {
            this.table = new w.Tabulator(container, {
                data: this.operands,
                layout: "fitColumns",
                height: "100%",
                editTriggerEvent: "click",
                placeholder: "オペランドがありません。「Add Operand」ボタンでオペランドを追加してください。",
                rowHeight: 35,
                columns: [
                    {
                        title: "Num",
                        field: "id",
                        width: 60,
                        headerSort: false,
                        formatter: (cell: any) => {
                            const value = cell.getValue();
                            return value !== undefined ? value : '';
                        }
                    },
                    {
                        title: "Evaluation Function",
                        field: "operand",
                        width: 180,
                        editor: "list",
                        editorParams: {
                            values: (() => {
                                const operandKeys = InspectorManager.getAvailableOperands();
                                const valuesList: any = { "": "" };
                                operandKeys.forEach((key: string) => {
                                    valuesList[key] = key;
                                });
                                return valuesList;
                            })()
                        },
                        cellEdited: (cell: any) => {
                            this.saveToStorage();
                            const row = cell.getRow();
                            const rowData = row.getData();
                            this.updateParameterHeaders(rowData);
                        }
                    },
                    {
                        title: "Config",
                        field: "configId",
                        width: 120,
                        editor: "list",
                        editorParams: {
                            values: () => {
                                return this.getConfigurationList();
                            }
                        },
                        formatter: (cell: any) => {
                            const configId = cell.getValue();
                            return this.getConfigName(configId);
                        },
                        cellEdited: (cell: any) => {
                            this.saveToStorage();
                        }
                    },
                    {
                        title: "-",
                        field: "param1",
                        width: 80,
                        editor: "input",
                        cellEdited: (cell: any) => {
                            this.saveToStorage();
                        }
                    },
                    {
                        title: "-",
                        field: "param2",
                        width: 100,
                        editor: "list",
                        editorParams: {
                            values: {
                                '0': '0 (Imaging)',
                                '1': '1 (Afocal)'
                            }
                        },
                        formatter: (cell: any) => {
                            const value = String(cell.getValue() || '0');
                            if (value === '1') return '1 (Afocal)';
                            return '0 (Imaging)';
                        },
                        cellClick: (e: any, cell: any) => {
                            e?.stopPropagation?.();
                            try {
                                cell.edit(true);
                            } catch (_) {}
                        },
                        cellEdited: (cell: any) => {
                            this.saveToStorage();
                        }
                    },
                    {
                        title: "-",
                        field: "param3",
                        width: 140,
                        editor: (cell: any, onRendered: any, success: any, cancel: any) => {
                            const rowData = cell.getRow().getData();
                            const options = this.getMeritScopeOptions(rowData);
                            const input = document.createElement('input');
                            input.type = 'text';
                            input.style.width = '100%';
                            input.style.height = '100%';
                            input.style.border = 'none';
                            input.style.padding = '4px';
                            input.style.boxSizing = 'border-box';
                            input.value = String(cell.getValue() ?? '');

                            const dropdown = document.createElement('div');
                            dropdown.style.position = 'fixed';
                            dropdown.style.zIndex = '10000';
                            dropdown.style.background = 'var(--ui-panel, #fff)';
                            dropdown.style.border = '1px solid #ccc';
                            dropdown.style.boxShadow = '0 4px 12px rgba(0, 0, 0, 0.15)';
                            dropdown.style.maxHeight = '240px';
                            dropdown.style.overflowY = 'auto';
                            dropdown.style.minWidth = `${Math.max(cell.getElement().getBoundingClientRect().width, 180)}px`;

                            const renderOptions = () => {
                                const term = input.value.trim().toLowerCase();
                                dropdown.innerHTML = '';

                                const entries = Object.entries(options).filter(([value, label]) => {
                                    if (!term) return true;
                                    return String(value).toLowerCase().includes(term) || String(label).toLowerCase().includes(term);
                                });

                                if (entries.length === 0) {
                                    const empty = document.createElement('div');
                                    empty.textContent = 'No Scope Options';
                                    empty.style.padding = '8px 10px';
                                    empty.style.color = 'var(--ui-dim, #666)';
                                    dropdown.appendChild(empty);
                                    return;
                                }

                                entries.forEach(([value, label]) => {
                                    const item = document.createElement('div');
                                    item.textContent = String(label);
                                    item.style.padding = '8px 10px';
                                    item.style.cursor = 'pointer';
                                    item.addEventListener('mouseenter', () => {
                                        item.style.background = 'var(--ui-hover, #f2f4f7)';
                                    });
                                    item.addEventListener('mouseleave', () => {
                                        item.style.background = 'transparent';
                                    });
                                    item.addEventListener('mousedown', (event: MouseEvent) => {
                                        event.preventDefault();
                                        cleanup();
                                        success(value);
                                    });
                                    dropdown.appendChild(item);
                                });
                            };

                            const positionDropdown = () => {
                                const rect = cell.getElement().getBoundingClientRect();
                                dropdown.style.left = `${rect.left}px`;
                                dropdown.style.top = `${rect.bottom}px`;
                            };

                            const cleanup = () => {
                                dropdown.remove();
                                window.removeEventListener('scroll', positionDropdown, true);
                                window.removeEventListener('resize', positionDropdown);
                            };

                            input.addEventListener('input', () => {
                                positionDropdown();
                                renderOptions();
                            });

                            input.addEventListener('keydown', (event: KeyboardEvent) => {
                                if (event.key === 'Enter') {
                                    cleanup();
                                    success(input.value.trim());
                                } else if (event.key === 'Escape') {
                                    cleanup();
                                    cancel();
                                }
                            });

                            input.addEventListener('blur', () => {
                                window.setTimeout(() => {
                                    cleanup();
                                    success(input.value.trim());
                                }, 120);
                            });

                            onRendered(() => {
                                document.body.appendChild(dropdown);
                                positionDropdown();
                                renderOptions();
                                window.addEventListener('scroll', positionDropdown, true);
                                window.addEventListener('resize', positionDropdown);
                                input.focus();
                                input.select();
                            });

                            return input;
                        },
                        formatter: (cell: any) => {
                            const rowData = cell.getRow().getData();
                            return this.formatMeritScopeValue(rowData, cell.getValue());
                        },
                        cellClick: (e: any, cell: any) => {
                            e?.stopPropagation?.();
                            try {
                                cell.edit(true);
                            } catch (_) {}
                        },
                        cellEdited: (cell: any) => {
                            this.saveToStorage();
                        }
                    },
                    {
                        title: "-",
                        field: "param4",
                        width: 80,
                        editor: "input",
                        cellEdited: (cell: any) => {
                            this.saveToStorage();
                        }
                    },
                    {
                        title: "-",
                        field: "param5",
                        width: 100,
                        editor: (cell: any, onRendered: any, success: any, cancel: any) => {
                            const rowData = cell.getRow().getData();
                            const operandType = rowData?.operand || '';
                            const isSpotSizeOperand = operandType.startsWith('SPOT_SIZE');
                            
                            if (isSpotSizeOperand) {
                                // Create dropdown for SPOT_SIZE operands
                                const select = document.createElement('select');
                                select.style.width = '100%';
                                select.style.height = '100%';
                                select.style.border = 'none';
                                select.style.padding = '4px';
                                
                                const surfaceList = this.getSurfaceList(rowData);
                                Object.entries(surfaceList).forEach(([value, label]) => {
                                    const option = document.createElement('option');
                                    option.value = value;
                                    option.textContent = String(label);
                                    select.appendChild(option);
                                });
                                
                                const currentValue = String(cell.getValue() || '');
                                select.value = currentValue;
                                
                                select.addEventListener('change', () => {
                                    success(select.value);
                                });
                                
                                select.addEventListener('blur', () => {
                                    success(select.value);
                                });
                                
                                return select;
                            } else {
                                // Create text input for other operands
                                const input = document.createElement('input');
                                input.type = 'text';
                                input.style.width = '100%';
                                input.style.height = '100%';
                                input.style.border = 'none';
                                input.style.padding = '4px';
                                input.value = cell.getValue() || '';
                                
                                input.addEventListener('blur', () => {
                                    success(input.value);
                                });
                                
                                input.addEventListener('keydown', (e: any) => {
                                    if (e.key === 'Enter') {
                                        success(input.value);
                                    } else if (e.key === 'Escape') {
                                        cancel();
                                    }
                                });
                                
                                setTimeout(() => input.focus(), 10);
                                return input;
                            }
                        },
                        formatter: (cell: any) => {
                            const rowData = cell.getRow().getData();
                            const operandType = rowData?.operand || '';
                            const isSpotSizeOperand = operandType.startsWith('SPOT_SIZE');
                            const value = cell.getValue();
                            
                            if (isSpotSizeOperand) {
                                if (!value || value === '') {
                                    return '(Image)';
                                }
                                const surfaceList = this.getSurfaceList(rowData);
                                return surfaceList[String(value)] || value;
                            }
                            
                            return value || '';
                        },
                        cellEdited: (cell: any) => {
                            this.saveToStorage();
                        }
                    },
                    {
                        title: "Target",
                        field: "target",
                        width: 80,
                        editor: "input",
                        cellEdited: (cell: any) => {
                            this.saveToStorage();
                        }
                    },
                    {
                        title: "Weight",
                        field: "weight",
                        width: 80,
                        editor: "input",
                        cellEdited: (cell: any) => {
                            this.saveToStorage();
                        }
                    },
                    {
                        title: "Result",
                        field: "result",
                        width: 100,
                        formatter: (cell: any) => {
                            const value = cell.getValue();
                            if (value === undefined || value === null || value === '') return '';
                            const num = Number(value);
                            return Number.isFinite(num) ? num.toFixed(6) : String(value);
                        }
                    },
                    {
                        title: "Impact (%)",
                        field: "impact",
                        width: 100,
                        formatter: (cell: any) => {
                            const value = cell.getValue();
                            if (value === undefined || value === null || value === '') return '';
                            const num = Number(value);
                            return Number.isFinite(num) ? num.toFixed(2) : String(value);
                        }
                    }
                ]
            });

            this.tableContainer = container;
            this.table.on("rowClick", (e: any, row: any) => {
                const selectedRows = this.table.getSelectedRows();
                selectedRows.forEach((r: any) => r.deselect());
                row.toggleSelect();

                const rowData = row.getData();
                if (this.inspector) {
                    this.inspector.update(rowData);
                    this.updateParameterHeaders(rowData);
                }
            });

        } catch (error) {
            console.error('❌ Merit Function Tabulator初期化エラー:', error);
            this.table = this.createNoopTable();
        }

        this.totalMeritValue = document.getElementById('total-merit-value');

        try {
            const inspectorContainer = document.getElementById('merit-function-inspector');
            if (inspectorContainer) {
                this.inspector = new InspectorManager('merit-function-inspector');
            }
        } catch (error) {
            console.error('❌ Inspector初期化エラー:', error);
        }
    }

    createNoopTable(): any {
        return {
            setData: (data: any) => { console.log('Noop table setData:', data); },
            getData: () => [],
            addRow: () => {},
            deleteRow: () => {},
            getSelectedRows: () => [],
            redraw: () => {},
            getColumn: () => null
        };
    }

    initializeEventListeners(): void {
        const addBtn = document.getElementById('add-operand-btn');
        if (addBtn) {
            const newAddBtn = addBtn.cloneNode(true) as HTMLElement;
            addBtn.parentNode?.replaceChild(newAddBtn, addBtn);
            newAddBtn.addEventListener('click', () => {
                this.addOperand();
            });
        }

        const deleteBtn = document.getElementById('delete-operand-btn');
        if (deleteBtn) {
            const newDelBtn = deleteBtn.cloneNode(true) as HTMLElement;
            deleteBtn.parentNode?.replaceChild(newDelBtn, deleteBtn);
            newDelBtn.addEventListener('click', () => {
                this.deleteOperand();
            });
        }

        const calculateBtn = document.getElementById('calculate-merit-btn');
        if (calculateBtn) {
            const newCalcBtn = calculateBtn.cloneNode(true) as HTMLElement;
            calculateBtn.parentNode?.replaceChild(newCalcBtn, calculateBtn);
            newCalcBtn.addEventListener('click', () => {
                void this.calculateMerit();
            });
        }
    }

    addOperand(operandType: string | null = null, params: any = {}): void {
        if (!this.table) return;

        const newOperand: any = {
            id: Date.now(),
            operand: operandType || null,
            configId: (() => {
                try {
                    const systemConfig = tryLoadSystemConfigurations();
                    const activeConfigId = systemConfig?.activeConfigId;
                    return (activeConfigId !== undefined && activeConfigId !== null) ? String(activeConfigId) : "";
                } catch {
                    return "";
                }
            })(),
            param1: params.param1 !== undefined ? params.param1 : null,
            param2: params.param2 !== undefined ? params.param2 : null,
            param3: params.param3 !== undefined ? params.param3 : null,
            param4: params.param4 !== undefined ? params.param4 : null,
            param5: params.param5 !== undefined ? params.param5 : null,
            target: params.target !== undefined ? params.target : 0,
            weight: params.weight !== undefined ? params.weight : 1,
            result: null,
            impact: null
        };

        const selectedRows = this.table.getSelectedRows();
        if (selectedRows && selectedRows.length > 0) {
            const selectedRow = selectedRows[0];
            const selectedRowData = selectedRow.getData();
            const index = this.operands.findIndex((op: any) => op.id === selectedRowData.id);
            if (index >= 0) {
                this.operands.splice(index + 1, 0, newOperand);
            } else {
                this.operands.push(newOperand);
            }
        } else {
            this.operands.push(newOperand);
        }

        this.updateRowNumbers();
        this.table.setData(this.operands);
        this.saveToStorage();
        console.log('✅ オペランドを追加しました:', newOperand);
    }

    deleteOperand(): void {
        if (!this.table) return;

        const selectedRows = this.table.getSelectedRows();
        if (!selectedRows || selectedRows.length === 0) {
            alert('削除する行を選択してください');
            return;
        }

        const selectedIds = selectedRows.map((row: any) => row.getData().id);
        this.operands = this.operands.filter((op: any) => !selectedIds.includes(op.id));

        this.updateRowNumbers();
        this.table.setData(this.operands);
        this.saveToStorage();
        console.log('✅ オペランドを削除しました:', selectedIds);
    }

    updateRowNumbers(): void {
        this.operands.forEach((op: any, index: number) => {
            op.id = index + 1;
        });
    }

    async calculateMerit(): Promise<void> {
        if (!this.table) return;

        this._runtimeCache = new Map();

        let totalMerit = 0;
        const terms: any[] = [];

        try {
            for (const operand of this.operands) {
                const calculatedValue = await this.calculateOperandValueAsync(operand);
                const target = Number(operand.target) || 0;
                const weight = Number(operand.weight) || 0;

                const error = calculatedValue - target;
                const weightedError = error * error * weight;

                operand.result = calculatedValue;
                totalMerit += weightedError;

                terms.push({
                    id: operand.id,
                    value: calculatedValue,
                    target,
                    weight,
                    error,
                    term: weightedError
                });
            }

            for (let i = 0; i < terms.length; i++) {
                const contribution = totalMerit > 0 ? (terms[i].term / totalMerit) * 100 : 0;
                this.operands[i].impact = contribution;
            }

            this.table.setData(this.operands);

            if (this.totalMeritValue) {
                this.totalMeritValue.textContent = totalMerit.toFixed(6);
            }

            console.log('✅ Merit Function 計算完了:', {
                totalMerit: totalMerit.toFixed(6),
                terms: terms.length
            });
        } finally {
            this._runtimeCache = null;
        }

        requestAnimationFrame(() => {
            if (this.table && this.table.element) {
                const focused = document.activeElement;
                if (focused && this.table.element.contains(focused)) {
                    (focused as HTMLElement).focus();
                }
            }
        });
    }

    calculateMeritValueOnly(): number {
        this._runtimeCache = new Map();

        let totalMerit = 0;

        for (const operand of this.operands) {
            const calculatedValue = this.calculateOperandValue(operand);
            const target = Number(operand.target) || 0;
            const weight = Number(operand.weight) || 0;
            const error = calculatedValue - target;
            const weightedError = error * error * weight;
            totalMerit += weightedError;
        }

        this._runtimeCache = null;

        return totalMerit;
    }

    calculateMeritBreakdownOnly(): { total: number; terms: any[] } {
        this._runtimeCache = new Map();

        let totalMerit = 0;
        const terms: any[] = [];

        for (const operand of this.operands) {
            const calculatedValue = this.calculateOperandValue(operand);
            const target = Number(operand.target) || 0;
            const weight = Number(operand.weight) || 0;

            const error = calculatedValue - target;
            const weightedError = error * error * weight;

            totalMerit += weightedError;

            terms.push({
                id: operand.id,
                operand: operand.operand,
                configId: operand.configId,
                value: calculatedValue,
                target,
                weight,
                error,
                term: weightedError,
                impactPct: 0,
                weightedResidual: Math.sqrt(weight) * error,
                sqrtWeight: Math.sqrt(weight)
            });
        }

        for (const term of terms) {
            term.impactPct = totalMerit > 0 ? (term.term / totalMerit) * 100 : 0;
        }

        this._runtimeCache = null;

        return { total: totalMerit, terms };
    }

    realRayMetric(operand:any, rows:any[]):number {
        const {source,object}=this.getConfigTablesByConfigId(operand.configId,{preferConfigTables:true});
        const diameter=operand.operand==='ENPD_REAL';
        const selected=String((diameter?operand.param1:operand.param5)??'').trim();
        const wave=diameter && selected==='0'?'':selected;
        const line=source?.[Number(wave)-1];
        if (wave && (!Number.isInteger(Number(wave))||!line||line.enabled===false))
            throw Error(operand.operand+' requires an enabled source row');
        const ray=diameter?{op:'entrancePupilDiameter'}:{
            surfaceIndex:Number(operand.param1),
            stopXY:[Number(operand.param2??0),Number(operand.param3??0)],
            fieldNumber:Number(String(operand.param4??'').trim()||1),
        };
        const request=resolveRealRay({config:{source,object},rows},{
            ...ray,wavelengthNm:wave?Number(line.wavelength)*1000:undefined,
        },getRefractiveIndex);
        const {result,backend}=invokeSurfaceSync(request,requirementWasm());
        const value=result.rows.find((r:any)=>r.id===(diameter?'diameterMm':'yMm'))?.value;
        if (!Number.isFinite(value)) throw Error('Missing real-ray measurement');
        usedRequirementKernel(operand.operand);
        this.executionOwner?.response?.('Real ray',{backend});
        return value;
    }

    // The value and the SQP Jacobian use the same prescription, catalog
    // wavelength, physical aperture, and choice of moving or fixed radii.
    powerOperand(operand:any, opticalSystemData:any[], names:string[] = []) {
        const operandType=String(operand.operand).trim().toUpperCase();
        if (!isZoneMetric(operandType)) throw Error('Expected a power operand');
        const {source}=this.getConfigTablesByConfigId(operand.configId,{preferConfigTables:true});
        const metric=zoneMetrics[operandType];
        const wavelength=this.getSystemWavelengthFromOperandOrPrimary(operand,source);
        const interval=String(operand.param4??'').trim();
        const selection='mode' in metric
          ? {powerMode:metric.mode,...(metric.mode==='equivalent'?{surfaceIndex:Number(operand.param3)}:{})}
          : {powerMode:String(operand.param2??''),surfaceIndex:Number(operand.param3),powerReference:metric.reference,
             ...(interval.startsWith('zone:')?{zoneId:interval.slice(5)}:{innerMm:Number(interval||0),
               ...(String(operand.param5??'').trim()?{outerMm:Number(operand.param5)}:{})})};
        const imageSpace=['IMAGE_DPTR','DEFOCUS_DPTR'].includes(operandType)
            ? wavefrontSystemData(operand.configId)?.imageSpace : undefined;
        const request=resolveZone({config:{source,systemData:{imageSpace}},rows:opticalSystemData},{
            op:'zonePower',version:1,wavelengthNm:wavelength*1000,...selection,
            ...(operandType==='ZONE_POWER'?{pointTarget:{
                targetDptr:Number(operand.__reqTarget??operand.target??0),
                relation:operand.__reqOp??operand.op??'=',includeSamples:names.length>0,
            }}:{}),
        },getRefractiveIndex);
        // Other elements have zero partials for an isolated lens. The
        // incident index belongs to a fixed catalog glass for this trial.
        const isolated=selection.powerMode==='lens'||selection.powerMode==='equivalent';
        const i=Number(operand.param3)-1;
        const pair=isolated?request.surfaces.slice(i,i+2):[];
        const variables=isolated?names.filter(key=>pair.some(face=>key.startsWith(face.surfaceId+'.'))):names;
        if(variables.length)request.gradient={mode:'adRequired',variables};
        const {result,backend}=invokeSurfaceSync(request,requirementWasm());
        const row=result.rows.find((r:any)=>r.id===metric.measure);
        if(!Number.isFinite(row?.value)) throw Error('Invalid zone power');
        const cols=names.map(key=>variables.indexOf(key));
        const unpack=(data:any)=>{
            const gradient=cols.map(col=>col<0?0:data.derivatives?.[col]);
            if(!Number.isFinite(data.value)||!gradient.every(Number.isFinite)) throw Error('Invalid power or derivative');
            return {value:Number(data.value),gradient};
        };
        const points=operandType==='ZONE_POWER' && names.length
            ? result.rows.slice(1).map(unpack) : undefined;
        if(points && (!points.length || points.length!==result.samples)) throw Error('Incomplete zone profile');
        usedRequirementKernel(operandType);
        this.executionOwner?.response?.('Zone power',{backend});
        return {...unpack(row),points};
    }

    calculateOperandValue(operand: any): number {
        if (!operand || !operand.operand) return 0;
        if (isConnectedOperand(operand.operand) || isDiagramMetric(operand.operand)) return NaN; // These analyses use the async Requirements evaluator.

        const opticalSystemData = this.getOpticalSystemDataByConfigId(operand.configId);
        const operandType = String(operand.operand).trim().toUpperCase();
        if (operandType === 'HFOV') {
            const {object, source} = this.getConfigTablesByConfigId(operand.configId, {preferConfigTables:true});
            return maximumHalfField(object, opticalSystemData, this.getPrimaryWavelengthFromSourceRows(source), operand.configId);
        }
        if (['ZERN_COEFF','OPD_RMS_WAVES','OPD_RMS_UM'].includes(operandType)
            && needsWavefrontKernel(operand.configId)) return NaN;
        if (isPhysicalMetric(operandType)) {
            const system = w.__cooptSystemConfig ?? tryLoadSystemConfigurations();
            const id = String(operand.configId ?? '').trim() || String(system?.activeConfigId ?? '');
            const config = system?.configurations?.find((c:any)=>String(c.id)===id || c.name===id);
            if (!config) throw Error('Select a configuration / 構成を確認してください');
            const {source,object}=this.getConfigTablesByConfigId(config.id,{preferConfigTables:true});
            const {value,...step}=physicalMerit(this,operandType,operand,
                {config:{...config,source,object},rows:opticalSystemData},getRefractiveIndex,requirementWasm());
            usedRequirementKernel(operandType);
            this.executionOwner?.response?.('Physical optics',step);
            return value;
        }
        if (isZoneMetric(operandType)) return this.powerOperand(operand,opticalSystemData).value;
        const usesWeightedAllWavelengths = [
            'FL', 'EFL', 'EFFL', 'PP1', 'PP2', 'BFL',
            'IMD', 'BEXP', 'EXPD', 'EXPP', 'ENPD', 'ENPP', 'ENPM',
            'PMAG', 'FNO_OBJ', 'FNO_IMG', 'FNO_WRK', 'NA_OBJ', 'NA_IMG',
        ].includes(operandType)
            && String(operand.param1 ?? '').trim().toUpperCase() === 'ALL_WEIGHTED';
        if (usesWeightedAllWavelengths) {
            const { source: sourceRows } = this.getConfigTablesByConfigId(operand.configId);
            const samples: number[] = [];
            for (let index = 0; index < sourceRows.length; index++) {
                const wavelength = Number(sourceRows[index]?.wavelength ?? sourceRows[index]?.Wavelength);
                const weight = Number(sourceRows[index]?.weight ?? sourceRows[index]?.Weight);
                if (!(Number.isFinite(wavelength) && wavelength > 0 && Number.isFinite(weight) && weight > 0)) continue;
                const value = Number(this.calculateOperandValue({ ...operand, param1: String(index + 1) }));
                if (!Number.isFinite(value)) continue;
                samples.push(value, weight);
            }
            const evaluate = requirementWasm()?.requirement_weighted_mean;
            if (evaluate) {
                const mean = evaluate(Float64Array.from(samples));
                usedRequirementKernel('weighted');
                return Number.isFinite(mean) ? mean : 1e9;
            }
            let total = 0, weight = 0;
            for (let i = 0; i < samples.length; i += 2) {
                total += samples[i] * samples[i+1];
                weight += samples[i+1];
            }
            return weight > 0 ? total / weight : 1e9;
        }

        const dimension = geometryRequirement(operand, opticalSystemData, this._runtimeCache);
        if (dimension !== null) return dimension;

        const isOperandActiveConfig = (() => {
            try {
                const systemConfig = tryLoadSystemConfigurations();
                const activeConfigId = (systemConfig?.activeConfigId !== undefined && systemConfig?.activeConfigId !== null)
                    ? String(systemConfig.activeConfigId)
                    : '';
                const operandConfigId = (operand.configId !== undefined && operand.configId !== null)
                    ? String(operand.configId)
                    : '';
                return activeConfigId && operandConfigId && activeConfigId === operandConfigId;
            } catch {
                return false;
            }
        })();

        const isCurrentOperand = !operand.configId || String(operand.configId).trim() === '';

        const meritFast = (typeof globalThis !== 'undefined' && w.__cooptMeritFastMode) || null;

        switch (operand.operand) {
            case 'FL':
            case 'BFL':
            case 'IMD':
            case 'OBJD':
            case 'TSL':
            case 'BEXP':
            case 'EXPD':
            case 'EXPP':
            case 'ENPD':
            case 'ENPP':
            case 'ENPM':
            case 'PMAG':
            case 'FNO_OBJ':
            case 'FNO_IMG':
            case 'FNO_WRK':
            case 'NA_OBJ':
            case 'NA_IMG':
                return this.calculatePrimarySystemMetric(operand, opticalSystemData, operand.operand);
            
            case 'EFL':
                return this.calculatePrimarySystemMetric(operand, opticalSystemData, 'EFL');
            case 'PP1':
            case 'PP2':
                return this.calculatePrincipalPointMetric(operand, opticalSystemData, operand.operand);
            case 'EFFL':
                return this.calculateEFFL(operand, opticalSystemData);

            case 'TOT3_SPH':
                return this.calculateSeidelTotal(operand, opticalSystemData, 'I');
            case 'TOT3_COMA':
                return this.calculateSeidelTotal(operand, opticalSystemData, 'II');
            case 'TOT3_ASTI':
                return this.calculateSeidelTotal(operand, opticalSystemData, 'III');
            case 'TOT3_FCUR':
                return this.calculateSeidelTotal(operand, opticalSystemData, 'IV');
            case 'TOT3_DIST':
                return this.calculateSeidelTotal(operand, opticalSystemData, 'V');
            case 'TOT3_PETZ':
                return this.calculateSeidelTotal(operand, opticalSystemData, 'P');
            case 'TOT_LCA':
                return this.calculateSeidelTotal(operand, opticalSystemData, 'LCA');
            case 'TOT_TCA':
                return this.calculateSeidelTotal(operand, opticalSystemData, 'TCA');

            case 'REAY':
            case 'ENPD_REAL':
                return this.realRayMetric(operand,opticalSystemData);
            case 'RSCE':
            case 'TRAC':
                return 0;

            case 'DIST':
                // Requires the asynchronous distortion map. A missing result is not a perfect lens.
                return 1e9;

            case 'CLRH':
                return this.calculateClearanceVsSemidia(operand, opticalSystemData);

            case 'SPOT_SIZE_ANNULAR':
                return withRequirementRustRayTracing(() => this.calculateSpotSizeUm(operand, opticalSystemData, { pattern: 'annular', useUiDefaults: false }));
            case 'SPOT_SIZE_RECT':
                return withRequirementRustRayTracing(() => this.calculateSpotSizeUm(operand, opticalSystemData, { pattern: 'grid', useUiDefaults: false }));
            case 'SPOT_SIZE_CURRENT':
                return withRequirementRustRayTracing(() => this.calculateSpotSizeUm(operand, opticalSystemData, { pattern: 'annular', useUiDefaults: false }));

            case 'LA_RMS_UM':
                return this.calculateLongitudinalAberrationRmsUm(operand, opticalSystemData);

            case 'LCA_RMS_UM':
                return this.calculateLateralChromaticAberrationRmsUm(operand, opticalSystemData);

            case 'SA':
                return this.calculateSphericalAberrationUm(operand, opticalSystemData);

            case 'CRA_DEG':
                return withRequirementRustRayTracing(() => this.calculateChiefRayAngleDeg(operand, opticalSystemData));

            case 'TA_RMS_UM':
                return withRequirementRustRayTracing(() => this.calculateTransverseAberrationRmsUm(operand, opticalSystemData));

            case 'OPD_RMS_WAVES':
            case 'OPD_RMS_UM': {
                const rms = withRequirementRustRayTracing(() => this.calculateOpdRmsWaves(operand, opticalSystemData));
                if (operandType === 'OPD_RMS_WAVES') return rms;
                const {source} = this.getConfigTablesByConfigId(operand.configId);
                const wavelength = String(operand.param1 ?? '').trim() === '' ? this.getPrimaryWavelengthFromSourceRows(source)
                    : this.getSystemWavelengthFromOperandOrPrimary(operand, source);
                return rms * wavelength;
            }

            case 'CTCT': {
                // Center Thickness: Evaluate thickness of specified surface
                const param1Raw = (operand.param1 !== undefined && operand.param1 !== null) ? String(operand.param1).trim() : '';
                if (!param1Raw) {
                    return 1e9;
                }

                if (!Array.isArray(opticalSystemData) || opticalSystemData.length === 0) {
                    return 1e9;
                }

                const surfaceNum = Math.floor(Number(param1Raw));
                const resolveSurfaceBySelection = (rows: any[]): any => {
                    if (!Array.isArray(rows) || rows.length === 0 || !Number.isFinite(surfaceNum)) return null;

                    const byId = rows.find((row: any) => Number(row?.id) === surfaceNum) || null;
                    if (byId) return byId;

                    if (surfaceNum >= 1) {
                        const surfaceIndex0 = surfaceNum - 1;
                        if (surfaceIndex0 >= 0 && surfaceIndex0 < rows.length) {
                            return rows[surfaceIndex0];
                        }
                    }

                    return null;
                };

                let surface = resolveSurfaceBySelection(opticalSystemData);
                if (!surface) {
                    return 1e9;
                }

                let thickness = readRequirementGapThickness(surface, opticalSystemData);

                if ((!Number.isFinite(thickness) || Math.abs(thickness) <= 1e-12) && (isCurrentOperand || isOperandActiveConfig)) {
                    let prevPreferTable: any;
                    try {
                        if (typeof globalThis !== 'undefined') {
                            prevPreferTable = (globalThis as any).__cooptPreferTableOpticalSystemRows;
                            (globalThis as any).__cooptPreferTableOpticalSystemRows = true;
                        }
                        const liveRows = getOpticalSystemRows(null);
                        const liveSurface = resolveSurfaceBySelection(liveRows);
                        const liveThickness = readRequirementGapThickness(liveSurface, liveRows);
                        if (Number.isFinite(liveThickness)) {
                            thickness = liveThickness;
                        }
                    } catch (_) {
                    } finally {
                        try {
                            if (typeof globalThis !== 'undefined') {
                                if (prevPreferTable === undefined) {
                                    delete (globalThis as any).__cooptPreferTableOpticalSystemRows;
                                } else {
                                    (globalThis as any).__cooptPreferTableOpticalSystemRows = prevPreferTable;
                                }
                            }
                        } catch (_) {}
                    }
                }

                if (!Number.isFinite(thickness)) {
                    return 1e9;
                }

                return thickness;
            }

            case 'GAP':
            case 'GMIN':
            case 'GMAX': {
                const modeRaw = String(operand?.param1 ?? '').trim().toUpperCase();
                const useMinimum = operand.operand === 'GMIN' || (operand.operand === 'GAP' && modeRaw !== 'MAX');
                let gapThicknesses = collectRequirementGapThicknesses(opticalSystemData);

                if ((gapThicknesses.length === 0 || gapThicknesses.every((value) => !Number.isFinite(value))) && (isCurrentOperand || isOperandActiveConfig)) {
                    let prevPreferTable: any;
                    try {
                        if (typeof globalThis !== 'undefined') {
                            prevPreferTable = (globalThis as any).__cooptPreferTableOpticalSystemRows;
                            (globalThis as any).__cooptPreferTableOpticalSystemRows = true;
                        }
                        const liveRows = getOpticalSystemRows(null);
                        gapThicknesses = collectRequirementGapThicknesses(liveRows);
                    } catch (_) {
                    } finally {
                        try {
                            if (typeof globalThis !== 'undefined') {
                                if (prevPreferTable === undefined) {
                                    delete (globalThis as any).__cooptPreferTableOpticalSystemRows;
                                } else {
                                    (globalThis as any).__cooptPreferTableOpticalSystemRows = prevPreferTable;
                                }
                            }
                        } catch (_) {}
                    }
                }

                if (!Array.isArray(gapThicknesses) || gapThicknesses.length === 0) {
                    return 1e9;
                }

                const finiteValues = gapThicknesses.filter((value) => Number.isFinite(value));
                if (finiteValues.length === 0) return 1e9;
                return useMinimum ? Math.min(...finiteValues) : Math.max(...finiteValues);
            }

            case 'THIC': {
                const modeRaw = String(operand?.param1 ?? '').trim().toUpperCase();
                const useMinimum = modeRaw !== 'MAX';
                let thicknessValues = collectFiniteThicknessValues(opticalSystemData);

                if ((thicknessValues.length === 0 || thicknessValues.every((value) => !Number.isFinite(value))) && (isCurrentOperand || isOperandActiveConfig)) {
                    let prevPreferTable: any;
                    try {
                        if (typeof globalThis !== 'undefined') {
                            prevPreferTable = (globalThis as any).__cooptPreferTableOpticalSystemRows;
                            (globalThis as any).__cooptPreferTableOpticalSystemRows = true;
                        }
                        const liveRows = getOpticalSystemRows(null);
                        thicknessValues = collectFiniteThicknessValues(liveRows);
                    } catch (_) {
                    } finally {
                        try {
                            if (typeof globalThis !== 'undefined') {
                                if (prevPreferTable === undefined) {
                                    delete (globalThis as any).__cooptPreferTableOpticalSystemRows;
                                } else {
                                    (globalThis as any).__cooptPreferTableOpticalSystemRows = prevPreferTable;
                                }
                            }
                        } catch (_) {}
                    }
                }

                if (!Array.isArray(thicknessValues) || thicknessValues.length === 0) {
                    return 1e9;
                }

                const finiteValues = thicknessValues.filter((value) => Number.isFinite(value));
                if (finiteValues.length === 0) return 1e9;
                return useMinimum ? Math.min(...finiteValues) : Math.max(...finiteValues);
            }

            case 'REQMATH': {
                const left = resolveRequirementArithmeticRefCurrent(operand, operand?.param1);
                const right = resolveRequirementArithmeticRefCurrent(operand, operand?.param3);
                const operator = String(operand?.param2 ?? '').trim();

                if (!Number.isFinite(left) || !Number.isFinite(right)) {
                    return 1e9;
                }

                const evaluate = requirementWasm()?.requirement_arithmetic;
                if (evaluate) {
                    const op = ['+','-','*','/'].indexOf(operator);
                    if (op < 0) return 1e9;
                    const value = evaluate(op, Number(left), Number(right));
                    usedRequirementKernel('REQMATH');
                    return Number.isFinite(value) ? value : 1e9;
                }
                switch (operator) {
                    case '+':
                        return left + right;
                    case '-':
                        return left - right;
                    case '*':
                        return left * right;
                    case '/':
                        if (Math.abs(right) <= 1e-12) return 1e9;
                        return left / right;
                    default:
                        return 1e9;
                }
            }

            case 'SDIST': {
                const startRaw = (operand.param1 !== undefined && operand.param1 !== null) ? String(operand.param1).trim() : '';
                const endRaw = (operand.param2 !== undefined && operand.param2 !== null) ? String(operand.param2).trim() : '';
                if (!startRaw || !endRaw || !Array.isArray(opticalSystemData) || opticalSystemData.length === 0) {
                    return 1e9;
                }

                let distance = calculateRequirementSurfaceDistance(opticalSystemData, startRaw, endRaw);

                if (!Number.isFinite(distance) && (isCurrentOperand || isOperandActiveConfig)) {
                    let prevPreferTable: any;
                    try {
                        if (typeof globalThis !== 'undefined') {
                            prevPreferTable = (globalThis as any).__cooptPreferTableOpticalSystemRows;
                            (globalThis as any).__cooptPreferTableOpticalSystemRows = true;
                        }
                        const liveRows = getOpticalSystemRows(null);
                        distance = calculateRequirementSurfaceDistance(liveRows, startRaw, endRaw);
                    } catch (_) {
                    } finally {
                        try {
                            if (typeof globalThis !== 'undefined') {
                                if (prevPreferTable === undefined) {
                                    delete (globalThis as any).__cooptPreferTableOpticalSystemRows;
                                } else {
                                    (globalThis as any).__cooptPreferTableOpticalSystemRows = prevPreferTable;
                                }
                            }
                        } catch (_) {}
                    }
                }

                return Number.isFinite(distance) ? distance : 1e9;
            }

            case 'RADI': {
                const param1Raw = (operand.param1 !== undefined && operand.param1 !== null) ? String(operand.param1).trim() : '';
                if (!param1Raw || !Array.isArray(opticalSystemData) || opticalSystemData.length === 0) {
                    return 1e9;
                }

                const surfaceNum = Math.floor(Number(param1Raw));
                if (!Number.isFinite(surfaceNum) || surfaceNum < 1) {
                    return 1e9;
                }

                let surface = resolveRequirementSurfaceBySelection(opticalSystemData, surfaceNum)?.row || null;
                let radiusState = readRequirementRadiusState(surface);
                let radius = radiusState.kind === 'finite' ? radiusState.value : NaN;

                if ((!Number.isFinite(radius) || radius <= 1e-12) && (isCurrentOperand || isOperandActiveConfig)) {
                    let prevPreferTable: any;
                    try {
                        if (typeof globalThis !== 'undefined') {
                            prevPreferTable = (globalThis as any).__cooptPreferTableOpticalSystemRows;
                            (globalThis as any).__cooptPreferTableOpticalSystemRows = true;
                        }
                        const liveRows = getOpticalSystemRows(null);
                        surface = resolveRequirementSurfaceBySelection(liveRows, surfaceNum)?.row || null;
                        radiusState = readRequirementRadiusState(surface);
                        if (radiusState.kind === 'finite') {
                            radius = radiusState.value;
                        }
                    } catch (_) {
                    } finally {
                        try {
                            if (typeof globalThis !== 'undefined') {
                                if (prevPreferTable === undefined) {
                                    delete (globalThis as any).__cooptPreferTableOpticalSystemRows;
                                } else {
                                    (globalThis as any).__cooptPreferTableOpticalSystemRows = prevPreferTable;
                                }
                            }
                        } catch (_) {}
                    }
                }

                return Number.isFinite(radius) ? radius : 1e9;
            }

            case 'RADI_ALL': {
                const mode = String(operand.param1 ?? '').trim().toUpperCase() === 'MAX' ? 'MAX' : 'MIN';
                if (!Array.isArray(opticalSystemData) || opticalSystemData.length === 0) {
                    return 1e9;
                }

                const evaluateRows = (rows: any[]): number => {
                    const summary = collectRequirementSurfaceRadiusStates(rows);
                    if (summary.hasInvalid) return 1e9;
                    if (mode === 'MAX') {
                        if (summary.hasInfinite || summary.finiteValues.length === 0) return 1e9;
                        return Math.max(...summary.finiteValues);
                    }
                    if (summary.finiteValues.length === 0) return 1e9;
                    return Math.min(...summary.finiteValues);
                };

                let radius = evaluateRows(opticalSystemData);
                if ((!Number.isFinite(radius) || radius >= 1e8) && (isCurrentOperand || isOperandActiveConfig)) {
                    let prevPreferTable: any;
                    try {
                        if (typeof globalThis !== 'undefined') {
                            prevPreferTable = (globalThis as any).__cooptPreferTableOpticalSystemRows;
                            (globalThis as any).__cooptPreferTableOpticalSystemRows = true;
                        }
                        radius = evaluateRows(getOpticalSystemRows(null));
                    } catch (_) {
                    } finally {
                        try {
                            if (typeof globalThis !== 'undefined') {
                                if (prevPreferTable === undefined) {
                                    delete (globalThis as any).__cooptPreferTableOpticalSystemRows;
                                } else {
                                    (globalThis as any).__cooptPreferTableOpticalSystemRows = prevPreferTable;
                                }
                            }
                        } catch (_) {}
                    }
                }

                return Number.isFinite(radius) ? radius : 1e9;
            }

            case 'EDGE': {
                // Edge Thickness: thickness - sag(front) + sag(back) at specified height
                const param1Raw = (operand.param1 !== undefined && operand.param1 !== null) ? String(operand.param1).trim() : '';
                const param2Raw = (operand.param2 !== undefined && operand.param2 !== null) ? String(operand.param2).trim() : '';
                const param3Raw = (operand.param3 !== undefined && operand.param3 !== null) ? String(operand.param3).trim().toUpperCase() : '';
                
                if (!param1Raw) {
                    return 1e9;
                }
                
                const surfaceIndex1 = Math.floor(Number(param1Raw));
                let height = Number(param2Raw);
                
                // If height is not provided, assume full diameter (100%)
                if (!Number.isFinite(height) || height <= 0) {
                    // Try to get semidia from the surface as default
                    if (!Array.isArray(opticalSystemData)) {
                        return 1e9;
                    }
                    
                    const surfaceIndex0Temp = surfaceIndex1 - 1;
                    if (surfaceIndex0Temp < opticalSystemData.length) {
                        const surfTemp = opticalSystemData[surfaceIndex0Temp];
                        if (surfTemp) {
                            const semidiaVal = Number(surfTemp.semidia);
                            if (Number.isFinite(semidiaVal) && semidiaVal > 0) {
                                height = semidiaVal;
                            } else {
                                height = 10; // hardcoded fallback
                            }
                        }
                    }
                }
                
                if (!Number.isFinite(surfaceIndex1) || surfaceIndex1 < 1) {
                    return 1e9;
                }
                if (!Number.isFinite(height) || height <= 0) {
                    return 1e9;
                }
                
                if (!Array.isArray(opticalSystemData)) {
                    return 1e9;
                }
                
                const surfaceIndex0 = surfaceIndex1 - 1;
                if (surfaceIndex0 >= opticalSystemData.length) {
                    return 1e9;
                }
                
                
                // A failed trial must not be replaced with the previous table value.
                const edgeThickness = calculateRequirementElementEdgeThicknessAtRow(
                    opticalSystemData, surfaceIndex0, height, param3Raw);
                return Number.isFinite(edgeThickness) ? edgeThickness : 1e9;
            }

            case 'ALL_EDGE_ELEMENT': {
                const modeRaw = String(operand?.param1 ?? '').trim().toUpperCase();
                const useMinimum = modeRaw !== 'MAX';
                const param2Raw = (operand.param2 !== undefined && operand.param2 !== null) ? String(operand.param2).trim() : '';
                const param3Raw = (operand.param3 !== undefined && operand.param3 !== null) ? String(operand.param3).trim().toUpperCase() : '';
                const height = Number(param2Raw);

                const edgeValues = collectRequirementElementEdgeThicknessValues(opticalSystemData, height, param3Raw);
                if (edgeValues.length === 0) return 1e9;
                return useMinimum ? Math.min(...edgeValues) : Math.max(...edgeValues);
            }

            case 'EDGE_AIR': {
                // Edge Air Gap: gapThickness - sag(prev surface) + sag(next surface) at specified height
                const param1Raw = (operand.param1 !== undefined && operand.param1 !== null) ? String(operand.param1).trim() : '';
                const param2Raw = (operand.param2 !== undefined && operand.param2 !== null) ? String(operand.param2).trim() : '';
                const param3Raw = (operand.param3 !== undefined && operand.param3 !== null) ? String(operand.param3).trim().toUpperCase() : '';

                if (!param1Raw) {
                    return 1e9;
                }
                let height = Number(param2Raw);
                if (!Array.isArray(opticalSystemData)) {
                    return 1e9;
                }

                const computeEdgeAirGapForRows = (rows: any[]): number => {
                    if (!Array.isArray(rows) || rows.length === 0) return Number.NaN;

                    const selectedIndex0 = resolveRequirementRowIndexByIdOrIndex(rows, param1Raw);
                    if (selectedIndex0 < 0 || selectedIndex0 >= rows.length) return Number.NaN;

                    const selectedRow = rows[selectedIndex0];
                    if (!selectedRow || typeof selectedRow !== 'object') return Number.NaN;

                    let gapRowIndex = -1;
                    if (isRequirementGapLikeRow(selectedRow)) {
                        gapRowIndex = selectedIndex0;
                    } else {
                        const nextRow = rows[selectedIndex0 + 1];
                        if (nextRow && isRequirementGapLikeRow(nextRow)) {
                            gapRowIndex = selectedIndex0 + 1;
                        }
                    }
                    if (gapRowIndex < 0 || gapRowIndex >= rows.length) return Number.NaN;
                    return calculateRequirementEdgeAirGapAtRow(rows, gapRowIndex, height, param3Raw);
                };

                let edgeAirGap = computeEdgeAirGapForRows(opticalSystemData);
                if ((!Number.isFinite(edgeAirGap) || Math.abs(edgeAirGap) >= 1e8) && (isCurrentOperand || isOperandActiveConfig)) {
                    let prevPreferTable: any;
                    try {
                        if (typeof globalThis !== 'undefined') {
                            prevPreferTable = (globalThis as any).__cooptPreferTableOpticalSystemRows;
                            (globalThis as any).__cooptPreferTableOpticalSystemRows = true;
                        }
                        const liveRows = getOpticalSystemRows(null);
                        const liveEdgeAirGap = computeEdgeAirGapForRows(liveRows);
                        if (Number.isFinite(liveEdgeAirGap)) {
                            edgeAirGap = liveEdgeAirGap;
                        }
                    } catch (_) {
                    } finally {
                        try {
                            if (typeof globalThis !== 'undefined') {
                                if (prevPreferTable === undefined) {
                                    delete (globalThis as any).__cooptPreferTableOpticalSystemRows;
                                } else {
                                    (globalThis as any).__cooptPreferTableOpticalSystemRows = prevPreferTable;
                                }
                            }
                        } catch (_) {}
                    }
                }

                return Number.isFinite(edgeAirGap) ? edgeAirGap : 1e9;
            }

            case 'ALL_EDGE_AIR': {
                const modeRaw = String(operand?.param1 ?? '').trim().toUpperCase();
                const useMinimum = modeRaw !== 'MAX';
                const param2Raw = (operand.param2 !== undefined && operand.param2 !== null) ? String(operand.param2).trim() : '';
                const param3Raw = (operand.param3 !== undefined && operand.param3 !== null) ? String(operand.param3).trim().toUpperCase() : '';
                const height = Number(param2Raw);

                let edgeAirValues = collectRequirementEdgeAirGapValues(opticalSystemData, height, param3Raw);

                if ((edgeAirValues.length === 0 || edgeAirValues.every((value) => !Number.isFinite(value))) && (isCurrentOperand || isOperandActiveConfig)) {
                    let prevPreferTable: any;
                    try {
                        if (typeof globalThis !== 'undefined') {
                            prevPreferTable = (globalThis as any).__cooptPreferTableOpticalSystemRows;
                            (globalThis as any).__cooptPreferTableOpticalSystemRows = true;
                        }
                        const liveRows = getOpticalSystemRows(null);
                        edgeAirValues = collectRequirementEdgeAirGapValues(liveRows, height, param3Raw);
                    } catch (_) {
                    } finally {
                        try {
                            if (typeof globalThis !== 'undefined') {
                                if (prevPreferTable === undefined) {
                                    delete (globalThis as any).__cooptPreferTableOpticalSystemRows;
                                } else {
                                    (globalThis as any).__cooptPreferTableOpticalSystemRows = prevPreferTable;
                                }
                            }
                        } catch (_) {}
                    }
                }

                if (!Array.isArray(edgeAirValues) || edgeAirValues.length === 0) {
                    return 1e9;
                }

                const finiteValues = edgeAirValues.filter((value) => Number.isFinite(value));
                if (finiteValues.length === 0) return 1e9;
                return useMinimum ? Math.min(...finiteValues) : Math.max(...finiteValues);
            }

            case 'ZERN_COEFF': {
                const { source: sourceRows, object: objectRows } = this.getConfigTablesByConfigId(operand.configId);
                const param1Raw = (operand.param1 !== undefined && operand.param1 !== null) ? String(operand.param1).trim() : '';
                const wavelength = (param1Raw === '')
                    ? this.getPrimaryWavelengthFromSourceRows(sourceRows)
                    : this.getSystemWavelengthFromOperandOrPrimary(operand, sourceRows);

                const param2Raw = (operand.param2 !== undefined && operand.param2 !== null) ? String(operand.param2).trim() : '';
                const objectIndex1 = (param2Raw === '') ? 1 : Math.max(1, Math.floor(Number(param2Raw)));
                const requestedObjectIndex0 = objectIndex1 - 1;
                const resolvedObjectIndex0 = Array.isArray(objectRows) && objectRows.length > 0
                    ? Math.min(Math.max(requestedObjectIndex0, 0), objectRows.length - 1)
                    : requestedObjectIndex0;
                const objectIndex0 = resolvedObjectIndex0;
                const objRow = Array.isArray(objectRows) ? objectRows[resolvedObjectIndex0] : null;

                const unit = parseZernikeUnit(operand.param3);

                const param4Raw = (operand.param4 !== undefined && operand.param4 !== null) ? String(operand.param4).trim() : '';
                const sampling = (param4Raw === '') ? 32 : Math.max(8, Math.floor(Number(param4Raw)));

                const param5Raw = (operand.param5 !== undefined && operand.param5 !== null) ? String(operand.param5).trim() : '';
                const nollIndex = (param5Raw === '') ? 0 : Math.floor(Number(param5Raw));

                if (!objRow || typeof objRow !== 'object') {
                    meritWarnOnce(
                        `zern-coeff-missing-object:${operand.configId ?? 'active'}:${requestedObjectIndex0}`,
                        '⚠️ ZERN_COEFF: object row not found, using on-axis fallback field'
                    );
                } else if (resolvedObjectIndex0 !== requestedObjectIndex0) {
                    meritWarnOnce(
                        `zern-coeff-clamped-object:${operand.configId ?? 'active'}:${requestedObjectIndex0}->${resolvedObjectIndex0}`,
                        `⚠️ ZERN_COEFF: object ${objectIndex1} not found, using object ${resolvedObjectIndex0 + 1}`
                    );
                }

                const fieldSetting = toFieldSettingFromObjectRow(objRow, objectIndex0, opticalSystemData, wavelength);

                const existingZernike = (() => {
                    try {
                        if (typeof window === 'undefined') return null;
                        const wfMap = getLastWavefrontMap(window);
                        if (!wfMap || typeof wfMap !== 'object') return null;
                        if (!wfMap.zernike || typeof wfMap.zernike !== 'object') return null;
                        const z = wfMap.zernike;

                        const wfWl = toFiniteNumber(wfMap.wavelengthUm, 0);
                        const wfObjIdx = Number.isFinite(wfMap.objectIndex) ? wfMap.objectIndex : -1;
                        const wfFieldKey = fieldSettingCacheKey(wfMap.fieldSetting);
                        const opFieldKey = fieldSettingCacheKey(fieldSetting);

                        const wlMatch = Math.abs(wfWl - wavelength) < 1e-9;
                        const objMatch = wfObjIdx === objectIndex0;
                        const fieldMatch = wfFieldKey === opFieldKey;

                        if (wlMatch && objMatch && fieldMatch) {
                            return z;
                        }
                        return null;
                    } catch {
                        return null;
                    }
                })();

                const fit = existingZernike || (() => {
                    const cfgKey = operand.configId ? String(operand.configId) : 'active';
                    const cacheKey = `zernike:${cfgKey}:wl=${wavelength}:obj=${objectIndex0}:samp=${sampling}`;

                    const cached = this._runtimeCache ? this._runtimeCache.get(cacheKey) : null;
                    if (cached) return cached;

                    const f = computeZernikeFitLive({
                        opticalSystemData,
                        wavelengthUm: wavelength,
                        fieldSetting,
                        zernikeMaxNoll: 37,
                        samplingSize: sampling
                    });

                    if (this._runtimeCache && f) this._runtimeCache.set(cacheKey, f);
                    return f;
                })();

                if (!fit || !fit.coefficientsWaves) {
                    console.warn('⚠️ ZERN_COEFF: Zernike fit failed');
                    return 1e9;
                }

                const nollToNM_deprecated = (noll: number): { n: number; m: number } => {
                    let n = 0;
                    let m = 0;
                    let j = 1;
                    for (n = 0; n <= 100; n++) {
                        const mList: number[] = [];
                        for (let mAbs = 0; mAbs <= n; mAbs++) {
                            if ((n - mAbs) % 2 === 0) {
                                if (mAbs > 0) {
                                    mList.push(-mAbs);
                                    mList.push(mAbs);
                                } else {
                                    mList.push(0);
                                }
                            }
                        }
                        for (const mVal of mList) {
                            if (j === noll) return { n, m: mVal };
                            j++;
                        }
                    }
                    return { n: 0, m: 0 };
                };

                if (nollIndex === 0) {
                    let sumSq = 0;
                    const coeffs = (unit === 'um') ? fit.coefficientsMicrons : fit.coefficientsWaves;
                    for (let n = 0; n <= 100; n++) {
                        for (let mAbs = 0; mAbs <= n; mAbs++) {
                            if ((n - mAbs) % 2 !== 0) continue;
                            const mVals = (mAbs === 0) ? [0] : [-mAbs, mAbs];
                            for (const m of mVals) {
                                const osaIndex = (n * (n + 2) + m) / 2;
                                if (osaIndex < 4) continue;
                                const c = readCoeff(coeffs, osaIndex);
                                sumSq += c * c;
                            }
                        }
                    }
                    return Math.sqrt(sumSq);
                }

                const { n, m } = nollToNM_deprecated(nollIndex);
                const osaIndex = (n * (n + 2) + m) / 2;

                const coeffs = (unit === 'um') ? fit.coefficientsMicrons : fit.coefficientsWaves;
                const value = readCoeff(coeffs, osaIndex);
                return value;
            }

            default:
                console.warn('⚠️ 未対応のオペランド:', operand.operand);
                return 0;
        }
    }

    /** Curves for the requirement picker and solver use exactly the same samples.
     *  _runtimeCache belongs to a single evaluation, never a saved project. */
    async requirementDiagram(operand:any, rows?:any[]) {
        const key=operand.operand;
        if(!isDiagramMetric(key)) throw Error('Unknown diagram metric.');
        const definition=diagrams[key];
        const configId=operand.configId;
        const optical=rows ?? this.getOpticalSystemDataByConfigId(configId);
        const {source,object}=this.getConfigTablesByConfigId(configId,{preferConfigTables:true});
        const wavelength=this.getSystemWavelengthFromOperandOrPrimary(operand,source);
        const index=Number(operand.param2||'1')-1;
        const coordinate=Number(String(operand.param3??'').trim()||'1');
        if(!optical?.length || !Number.isFinite(wavelength) || !(wavelength>0) ||
            !(coordinate>=(key==='TA_M_AT'?-1:0) && coordinate<=1)) throw Error('Invalid ray diagram conditions.');
        if(definition.driver==='fan' && (!Number.isInteger(index)||!object[index])) throw Error('Invalid ray fan field.');
        const cacheKey=['req-curve',definition.mode===4?'distortion':definition.driver,configId,wavelength,
            definition.driver==='fan'?index:''].join(':');
        const trace=async()=>{
            const ipc=await import('../../src/desktop/ipc/client.ts');
            const surfaceIndex=optical.length-1;
            if(definition.mode===4){
                const samples:{x:number;y:number}[]=[];
                await this.calculateDistortionAtMaxFieldAsync(operand,optical,samples);
                if(samples[0]?.x>0) samples.unshift({x:0,y:0});
                return packCurve(samples,'x','y');
            }
            if(definition.driver==='pupil'){
                const points = await this.sphericalRequirementSamples(configId, optical, wavelength);
                return packCurve(points,'pupilCoordinate','longitudinalAberration');
            }
            if(definition.driver==='field'){
                const primary=this.getPrimaryWavelengthFromSourceRows(source);
                const response=await ipc.runNativeAstigmatism({opticalSystemRows:optical,
                    sourceRows:source.filter(r=>[primary,wavelength].includes(Number(r?.wavelength))),
                    objectRows:object,surfaceIndex,pointCount:21,rayCount:51,ringCount:10,
                    pattern:'annular',chiefRayMode:'stopCenter',wavelengthMode:'all'});
                this.executionOwner?.response('Astigmatism',response);
                return packCurve(response.data.filter(r=>Math.abs(r.wavelength-wavelength)<1e-8),
                  'fieldAngle','meridionalDeviation','sagittalDeviation');
            }
            const setting=toFieldSettingFromObjectRow(object[index],index,optical,wavelength);
            const fan=withRequirementRustRayTracing(()=>calculateTransverseAberration(
                optical,surfaceIndex,[setting],wavelength,51,{lightweight:true}));
            return packCurve(fan?.meridionalData?.[0]?.points??[],'pupilCoordinate','transverseAberration');
        };
        const cached=this._runtimeCache?.get(cacheKey);
        const samples:Promise<Float64Array>=cached??trace();
        if(!cached)this._runtimeCache?.set(cacheKey,samples);
        return diagramResult({key,samples:await samples,wavelength,coordinate});
    }

    async calculateOperandValueAsync(operand: any, report?: ReportOpd, signal?: AbortSignal): Promise<number> {
        signal?.throwIfAborted();
        if (!requirementWasm() && !(globalThis as any).__cooptDisableRequirementRustFirst) {
            await preloadRustRayTracingWasm();
        }
        if(isDiagramMetric(operand?.operand))return (await this.requirementDiagram(operand)).value;
        if (!operand || !operand.operand) return 0;
        if (isConnectedOperand(operand.operand)) {
            const system = loadSystemConfigurations();
            const config = system.configurations.find(c=>String(c.id)===String(operand.configId || system.activeConfigId));
            if(!config) throw Error('評価・制約の構成を確認してください。');
            const { connectedEvaluation, connectedInputSignature } = await import('../../analysis/connected-requirements');
            const { scanInWorker } = await import('../../src/app/connected-scan-evaluator');
            const key = 'connected:' + connectedInputSignature(config);
            let evaluate = this._runtimeCache?.get(key);
            if(!evaluate) {
                evaluate = connectedEvaluation(config,scanInWorker());
                this._runtimeCache?.set(key,evaluate);
            }
            return evaluate(operand);
        }

        const syncOperand = () => withExecution(this.executionOwner, () => this.calculateOperandValue(operand));
        if (isPhysicalMetric(operand.operand)) return syncOperand();
        const opticalSystemData = this.getOpticalSystemDataByConfigId(operand.configId);
        const disableRequirementRustFirst = (() => {
            try {
                return typeof window !== 'undefined' && (window as any).__cooptDisableRequirementRustFirst === true;
            } catch {
                return false;
            }
        })();
        const runSpotWithFallback = async (pattern: 'annular' | 'grid'): Promise<number> => {
            if (disableRequirementRustFirst) {
                const syncVal = withRequirementRustRayTracing(
                    () => this.calculateSpotSizeUm(operand, opticalSystemData, { pattern, useUiDefaults: false }),
                    REQUIREMENT_SPOT_TRACE_OVERRIDE
                );
                const syncNum = Number(syncVal);
                return Number.isFinite(syncNum) ? syncNum : 1e9;
            }
            const asyncVal = await withRequirementRustRayTracing(
                () => this.calculateSpotSizeUmAsync(operand, opticalSystemData, { pattern, useUiDefaults: false }),
                REQUIREMENT_SPOT_TRACE_OVERRIDE
            );
            const asyncNum = Number(asyncVal);
            if (Number.isFinite(asyncNum) && Math.abs(asyncNum) < 1e8) {
                return asyncNum;
            }
            const syncVal = withRequirementRustRayTracing(
                () => this.calculateSpotSizeUm(operand, opticalSystemData, { pattern, useUiDefaults: false }),
                REQUIREMENT_SPOT_TRACE_OVERRIDE
            );
            const syncNum = Number(syncVal);
            return Number.isFinite(syncNum) ? syncNum : 1e9;
        };
        switch (operand.operand) {
            case 'ROUTE_OPL':
            case 'ROUTE_OPD':
            case 'ROUTE_CX':
            case 'ROUTE_CY':
            case 'ROUTE_POWER':
            case 'ROUTE_SPOT':
            case 'ROUTE_PSF_RMS':
            case 'ROUTE_WFE':
            case 'ROUTE_STREHL':
            case 'ROUTE_MTF':
            case 'ROUTE_VIS':
                return this.calculatePortRouteOperandAsync(operand);
            case 'TOT3_SPH':
            case 'TOT3_COMA':
            case 'TOT3_ASTI':
            case 'TOT3_FCUR':
            case 'TOT3_DIST':
            case 'TOT3_PETZ':
            case 'TOT_LCA':
            case 'TOT_TCA': {
                if (disableRequirementRustFirst) return syncOperand();
                const nativeVal = await this.calculateSeidelTotalViaNativeAsync(operand, opticalSystemData, operand.operand);
                if (Number.isFinite(nativeVal as any)) {
                    return Number(nativeVal);
                }
                return syncOperand();
            }
            case 'FL':
            case 'EFL':
            case 'BFL':
            case 'IMD':
            case 'BEXP':
            case 'EXPD':
            case 'EXPP':
            case 'ENPD':
            case 'ENPP':
            case 'ENPM':
            case 'PMAG':
            case 'FNO_OBJ':
            case 'FNO_IMG':
            case 'FNO_WRK':
            case 'NA_OBJ':
            case 'NA_IMG':
                return syncOperand();
            case 'MTF':
            case 'MTFT':
            case 'MTFS':
            case 'MTFA':
                return this.calculateMtfRequirementAsync(operand, opticalSystemData);
            case 'OBJD':
            case 'TSL': {
                if (disableRequirementRustFirst) return syncOperand();
                const nativeVal = await this.calculatePrimarySystemMetricViaNativeAsync(operand, opticalSystemData, operand.operand);
                if (Number.isFinite(nativeVal as any)) {
                    return Number(nativeVal);
                }
                return syncOperand();
            }
            case 'SPOT_SIZE_ANNULAR':
                return runSpotWithFallback('annular');
            case 'SPOT_SIZE_RECT':
                return runSpotWithFallback('grid');
            case 'SPOT_SIZE_CURRENT':
                return runSpotWithFallback('annular');
            case 'ZERN_COEFF': {
                if (disableRequirementRustFirst && !needsWavefrontKernel(operand.configId)) return syncOperand();
                const nativeVal = await this.calculateZernikeCoeffViaNativeAsync(operand, opticalSystemData, report);
                if (Number.isFinite(nativeVal as any)) {
                    return Number(nativeVal);
                }
                return syncOperand();
            }
            case 'TA_RMS_UM': {
                if (disableRequirementRustFirst) return syncOperand();
                const nativeVal = await this.calculateTransverseAberrationRmsUmViaNativeAsync(operand, opticalSystemData);
                if (Number.isFinite(nativeVal as any)) {
                    return Number(nativeVal);
                }
                return syncOperand();
            }
            case 'LA_RMS_UM': {
                if (disableRequirementRustFirst) return syncOperand();
                const nativeVal = await this.calculateLongitudinalAberrationRmsUmViaNativeAsync(operand, opticalSystemData);
                if (Number.isFinite(nativeVal as any)) {
                    return Number(nativeVal);
                }
                return syncOperand();
            }
            case 'LCA_RMS_UM': {
                // A failed trace must not look like a perfectly corrected design.
                const value = await this.calculateLateralChromaticAberrationRmsUmViaNativeAsync(operand, opticalSystemData);
                return value ?? NaN;
            }
            case 'DIST':
                return this.calculateDistortionAtMaxFieldAsync(operand, opticalSystemData);
            case 'CRA_DEG': {
                // The render window follows its own primary wavelength. Trace
                // the requested field and source even when no window is open.
                if (!disableRequirementRustFirst) {
                    const angle = await this.calculateChiefRayAngleDegViaNativeAsync(operand, opticalSystemData);
                    if (Number.isFinite(angle)) return Number(angle);
                }
                return withRequirementRustRayTracing(() => this.calculateChiefRayAngleDeg(operand, opticalSystemData));
            }
            case 'OPD_RMS_WAVES':
            case 'OPD_RMS_UM': {
                const strict = needsWavefrontKernel(operand.configId);
                if (disableRequirementRustFirst && !strict) return syncOperand();
                const nativeVal = await this.calculateOpdRmsWavesViaNativeAsync(operand, opticalSystemData, report, signal);
                if (nativeVal != null && Number.isFinite(nativeVal)) return nativeVal;
                if (strict) throw Error('OPD_INVALID / Check the field, wavelength and image plane.');
                return syncOperand();
            }
            case 'SA': {
                if (disableRequirementRustFirst) return syncOperand();
                const nativeVal = await this.calculateSphericalAberrationUmViaNativeAsync(operand, opticalSystemData);
                if (Number.isFinite(nativeVal as any)) {
                    return Number(nativeVal);
                }
                return syncOperand();
            }
            default:
                return syncOperand();
        }
    }

    /**
     * Evaluates one candidate's Requirement operands with the coarsest native /
     * WASM calls available. This keeps the requested sampling unchanged; it
     * only combines route traces, multi-field spot traces and independent
     * worker-backed operands so tolerance studies do not pay one IPC boundary
     * per scoped Requirement.
     */
    async calculateOperandValuesBatchAsync(operands: any[], owner?: Execution): Promise<number[]> {
        // A tolerance view can call an editor in its parent window. Keep
        // the cache it shares for this candidate, but never install an
        // async observer on the singleton editor.
        const evaluator: this = owner ? Object.create(this, {executionOwner: {value: owner}}) : this;
        const rows = Array.isArray(operands) ? operands : [];
        if (rows.length === 0) return [];
        const values = new Array<number>(rows.length).fill(Number.NaN);
        const handled = new Set<number>();
        const groupBy = (entries: Array<{ operand: any; index: number }>, keyOf: (operand: any) => string) => {
            const groups = new Map<string, Array<{ operand: any; index: number }>>();
            for (const entry of entries) {
                const key = keyOf(entry.operand);
                const group = groups.get(key) ?? [];
                group.push(entry);
                groups.set(key, group);
            }
            return groups;
        };
        const indexed = rows.map((operand, index) => ({ operand, index }));
        const routeTypes = new Set([
            'ROUTE_OPL', 'ROUTE_OPD', 'ROUTE_CX', 'ROUTE_CY', 'ROUTE_POWER',
            'ROUTE_SPOT', 'ROUTE_PSF_RMS', 'ROUTE_WFE', 'ROUTE_STREHL', 'ROUTE_MTF', 'ROUTE_VIS',
        ]);
        const routeEntries = indexed.filter(({ operand }) => routeTypes.has(String(operand?.operand ?? '').trim().toUpperCase()));
        for (const group of groupBy(routeEntries, (operand) => String(operand?.configId ?? '')).values()) {
            const batch = await evaluator.calculatePortRouteOperandsBatchAsync(group.map((entry) => entry.operand));
            group.forEach((entry, localIndex) => {
                const value = Number(batch[localIndex]);
                values[entry.index] = Number.isFinite(value) ? value : 1e9;
                handled.add(entry.index);
            });
        }

        const spotTypes = new Set(['SPOT_SIZE_ANNULAR', 'SPOT_SIZE_RECT', 'SPOT_SIZE_CURRENT']);
        const spotEntries = indexed.filter(({ operand, index }) => !handled.has(index)
            && spotTypes.has(String(operand?.operand ?? '').trim().toUpperCase()));
        const spotKey = (operand: any) => [
            String(operand?.configId ?? ''),
            String(operand?.operand ?? '').trim().toUpperCase() === 'SPOT_SIZE_RECT' ? 'grid' : 'annular',
            String(operand?.param1 ?? ''),
            String(operand?.param4 ?? ''),
            String(operand?.param5 ?? ''),
        ].join('|');
        for (const group of groupBy(spotEntries, spotKey).values()) {
            const batch = await evaluator.calculateSpotSizeBatchViaNativeAsync(group.map((entry) => entry.operand));
            for (let localIndex = 0; localIndex < group.length; localIndex += 1) {
                const entry = group[localIndex];
                const value = Number(batch[localIndex]);
                values[entry.index] = Number.isFinite(value)
                    ? value
                    : await evaluator.calculateOperandValueAsync(entry.operand);
                handled.add(entry.index);
            }
        }

        const remaining = indexed.filter(({ index }) => !handled.has(index));
        // Four concurrent calls fit the existing Web Worker pool without the
        // large transient allocations caused by launching every MTF/OPD job at
        // once. Desktop IPC also benefits from overlapping request setup.
        const workerCount = Math.max(1, Math.min(4, remaining.length));
        let cursor = 0;
        await Promise.all(Array.from({ length: workerCount }, async () => {
            while (cursor < remaining.length) {
                const entry = remaining[cursor++];
                const value = Number(await evaluator.calculateOperandValueAsync(entry.operand));
                values[entry.index] = Number.isFinite(value) ? value : 1e9;
            }
        }));
        return values;
    }

    getPortRouteConfiguration(configId: any): Configuration | null {
        const system = tryLoadSystemConfigurations();
        const configurations = Array.isArray(system?.configurations) ? system.configurations : [];
        const hint = String(configId ?? system?.activeConfigId ?? '').trim();
        const source = configurations.find((entry: any) => String(entry?.id) === hint)
            ?? configurations.find((entry: any) => String(entry?.name ?? '').trim() === hint)
            ?? configurations.find((entry: any) => String(entry?.id) === String(system?.activeConfigId ?? ''))
            ?? configurations[0];
        if (!source) return null;
        const config = cloneJson(source) as Configuration;
        const key = String(config.id);
        const blocksOverride = (typeof window !== 'undefined' ? (window as any).__cooptPrescriptionOverride : null)?.[key];
        if (Array.isArray(blocksOverride)) config.opticalSubsystems = cloneJson(blocksOverride);
        const assemblyOverride = (typeof window !== 'undefined' ? (window as any).__cooptAssemblyOverride : null)?.[key];
        if (assemblyOverride && typeof assemblyOverride === 'object') {
            config.designConnections = cloneJson(assemblyOverride.designConnections ?? config.designConnections ?? []);
            config.opticalSurfaces = cloneJson(assemblyOverride.opticalSurfaces ?? config.opticalSurfaces ?? []);
            config.portRoutes = cloneJson(assemblyOverride.portRoutes ?? config.portRoutes ?? []);
            config.routeSets = cloneJson(assemblyOverride.routeSets ?? config.routeSets ?? []);
        }
        return config;
    }

    portRouteMetricValue(operand: any, metrics: PortRouteMetrics[], config: Configuration, query?:number): number {
        const type = String(operand?.operand ?? '').trim().toUpperCase();
        const selectedId = String(operand?.param1 ?? '').trim();
        if (type === 'ROUTE_OPD' || type === 'ROUTE_VIS') {
            const routeSet = (config.routeSets ?? []).find((entry) => String(entry.id) === selectedId);
            if (!routeSet) return 1e9;
            const measurement = metrics.find((entry) => entry.routeId === routeSet.measurementRouteId);
            const reference = metrics.find((entry) => entry.routeId === routeSet.referenceRouteId);
            if (!measurement?.valid || !reference?.valid || measurement.detectorId !== reference.detectorId) return 1e9;
            const pair = requirementWasm()?.requirement_route_pair;
            if (pair) {
                const values = pair(measurement.oplMm, reference.oplMm, measurement.receivedPowerW, reference.receivedPowerW);
                const selected = values[type === 'ROUTE_OPD' ? 0 : 1];
                if (!Number.isFinite(selected)) return 1e9;
                usedRequirementKernel(type);
                return selected;
            }
            if (type === 'ROUTE_OPD') return measurement.oplMm - reference.oplMm;
            const sum = measurement.receivedPowerW + reference.receivedPowerW;
            return sum > 0 ? 2 * Math.sqrt(measurement.receivedPowerW * reference.receivedPowerW) / sum : 1e9;
        }
        const metric = metrics.find((entry) => entry.routeId === selectedId);
        if (!metric?.valid) return 1e9;
        if (type === 'ROUTE_OPL') return metric.oplMm;
        if (type === 'ROUTE_CX') return metric.centroidXmm;
        if (type === 'ROUTE_CY') return metric.centroidYmm;
        if (type === 'ROUTE_POWER') return metric.receivedPowerW;
        if (type === 'ROUTE_SPOT') return metric.spotRmsMm;
        if (type === 'ROUTE_PSF_RMS') return metric.spotRmsUm ?? metric.spotRmsMm * 1000;
        if (type === 'ROUTE_WFE') return metric.wavefrontRmsUm;
        if (type === 'ROUTE_STREHL') return metric.strehl;
        if (type === 'ROUTE_MTF') return query==null?metric.mtf:metric.mtfSeries?.[query]??1e9;
        return 1e9;
    }

    async calculatePortRouteOperandsBatchAsync(operands: any[]): Promise<number[]> {
        const rows = Array.isArray(operands) ? operands : [];
        const values = rows.map(() => 1e9);
        const configs = new Map<string,Configuration|null>();
        // Keep launch geometry and source selection separate. Frequency and
        // orientation act on the detector hits and do not require a new trace.
        type Entry = { operand: any; index: number; query?: number };
        const groups = new Map<string,{
            config:Configuration; spatialSamples:number; spectralSamples:number;
            fieldIndex:number; spectralLineIndex?:number; routeIds:Set<string>;
            queries:Map<string,RouteMtfQuery[]>; entries:Entry[];
        }>();
        rows.forEach((operand,index)=>{
            const id = String(operand?.configId??'').trim();
            if (!configs.has(id)) configs.set(id,this.getPortRouteConfiguration(operand?.configId));
            const config = configs.get(id);
            if (!config) return;
            const spatialSamples = Math.max(1, Math.min(1024, Math.round(Number(operand?.param4) || 25)));
            const spectralSamples = Math.max(1, Math.min(129, Math.round(Number(operand?.param5) || 1)));
            const fieldIndex = Math.max(0, Math.round(Number(operand?.routeFieldIndex) || 0));
            const spectralLineIndex = String(operand?.routeSpectrumIndex ?? '').trim() === ''
                ? undefined : Math.max(0, Math.round(Number(operand?.routeSpectrumIndex) || 0));
            const key = JSON.stringify([id,spatialSamples,spectralSamples,fieldIndex,spectralLineIndex]);
            let group = groups.get(key);
            if (!group) {
                group = {config,spatialSamples,spectralSamples,fieldIndex,spectralLineIndex,
                    routeIds:new Set(),queries:new Map(),entries:[]};
                groups.set(key,group);
            }
            const entry:Entry = {operand,index};
            const type = String(operand?.operand ?? '').trim().toUpperCase();
            const selected = String(operand?.param1 ?? '').trim();
            if (type==='ROUTE_OPD'||type==='ROUTE_VIS') {
                const set = (config.routeSets??[]).find(r=>String(r.id)===selected);
                if (set?.measurementRouteId) group.routeIds.add(String(set.measurementRouteId));
                if (set?.referenceRouteId) group.routeIds.add(String(set.referenceRouteId));
            } else if (selected) {
                if (type==='ROUTE_MTF') {
                    const frequency = Math.max(0,Number(operand.param2)||0);
                    if (!Number.isFinite(frequency)) return;
                    const axis = String(operand.param3??'A').trim().toUpperCase();
                    const orientation = axis.startsWith('T')?'tangential':axis.startsWith('S')?'sagittal':'average';
                    const queries = group.queries.get(selected)??[];
                    const k = queries.findIndex(q=>q.frequency===frequency && q.orientation===orientation);
                    entry.query = k>=0?k:queries.push({frequency,orientation})-1;
                    group.queries.set(selected,queries);
                }
                group.routeIds.add(selected);
            }
            group.entries.push(entry);
        });
        for (const group of groups.values()) {
            if (!group.routeIds.size) continue;
            const {config,spatialSamples,spectralSamples,spectralLineIndex}=group;
            const objectRows = Array.isArray(config.object)?config.object:[];
            const field = objectRows[Math.min(objectRows.length-1,group.fieldIndex)];
            try {
                const metrics = await runPortRouteMerit(config,{
                    routeIds:Array.from(group.routeIds),spatialSamples,spectralSamples,spectralLineIndex,
                    fieldObjectRow:field?cloneJson(field):undefined,
                },group.queries);
                for (const entry of group.entries) {
                    values[entry.index]=this.portRouteMetricValue(entry.operand,metrics,config,entry.query);
                }
            } catch (error) {
                if (shouldEmitOptimizationWarning('port-route-operand')) console.warn('[Route Operand] Trace failed:', error);
            }
        }
        return values;
    }
    async calculatePortRouteOperandAsync(operand: any): Promise<number> {
        const [value] = await this.calculatePortRouteOperandsBatchAsync([operand]);
        return Number.isFinite(value) ? value : 1e9;
    }

    async calculateDistortionAtMaxFieldAsync(operand: any, opticalSystemData: any[],
        diagram?:Array<{x:number;y:number}>, {candidate=false,projectionOnly=false} = {}): Promise<number> {
        try {
            if (!Array.isArray(opticalSystemData) || opticalSystemData.length === 0) return 1e9;

            const { source: sourceRows, object: objectRows } = this.getConfigTablesByConfigId(operand?.configId, {
                preferConfigTables: true
            });
            if (!Array.isArray(objectRows) || objectRows.length === 0) return 1e9;

            const wavelength = this.getSystemWavelengthFromOperandOrPrimary(operand, sourceRows);
            // For a table of specified image heights the distortion kernel takes
            // the heights themselves and traces its own 21 chief rays. Solving
            // the inverse field at every UI row first discards all those angles.
            const rawHeights = objectRows.every((row:any) =>
                String(row?.position ?? '').trim().toLowerCase() === 'imageheight'
                && !row.__cooptOriginalPosition && !row.__cooptImageHeightTarget
                && row.yHeightAngle != null && Number.isFinite(Number(row.yHeightAngle)));
            const normalizedObjectRows = rawHeights ? objectRows
                : objectRows.map((row:any)=>normalizeDiagramObject(row,opticalSystemData,wavelength));
            const tags = normalizedObjectRows
                .map((row: any) => String(row?.__cooptOriginalPosition ?? row?.position ?? row?.fieldType ?? row?.type ?? '').trim().toLowerCase())
                .filter(Boolean);
            const heightMode = tags.some((tag: string) => tag.includes('rect') || tag.includes('height'))
                && !tags.some((tag: string) => tag.includes('angle'));
            const fieldValues = normalizedObjectRows
                .map((row: any) => {
                    if (heightMode) {
                        const position = String(row?.__cooptOriginalPosition ?? row?.position ?? '').trim().toLowerCase();
                        if (position.includes('imageheight')) {
                            const imageHeightTarget = Number(row?.__cooptImageHeightTarget?.y);
                            if (Number.isFinite(imageHeightTarget)) return Math.abs(imageHeightTarget);
                            const specifiedImageHeight = Number(row?.yHeightAngle ?? row?.y);
                            if (Number.isFinite(specifiedImageHeight)) return Math.abs(specifiedImageHeight);
                        }
                        const value = Number(row?.yHeight ?? row?.y ?? row?.height ?? row?.y_height);
                        return Number.isFinite(value) ? Math.abs(value) : Number.NaN;
                    }
                    const angleCandidates = [
                        row?.xFieldAngle,
                        row?.xAngle,
                        row?.xHeightAngle,
                        row?.x,
                        row?.yFieldAngle,
                        row?.yAngle,
                        row?.yHeightAngle,
                        row?.fieldAngle,
                        row?.y
                    ]
                        .map((value: any) => Number(value))
                        .filter((value: number) => Number.isFinite(value))
                        .map((value: number) => Math.abs(value));
                    return angleCandidates.length > 0 ? Math.max(...angleCandidates) : Number.NaN;
                })
                .filter((value: number) => Number.isFinite(value));
            if (fieldValues.length === 0) return 1e9;

            const maxField = Math.max(...fieldValues);
            if (!Number.isFinite(maxField)) return 1e9;
            if (maxField <= 1e-12) return 0;

            const fieldSamples: number[] = [];
            if (heightMode) {
                const sampleCount = 21;
                for (let index = 0; index < sampleCount; index++) {
                    fieldSamples.push(Number((maxField * index / (sampleCount - 1)).toFixed(6)));
                }
            } else {
                const step = maxField <= 5
                    ? 0.5
                    : (maxField <= 15 ? 1 : (maxField <= 40 ? 2 : Math.ceil(maxField / 25)));
                const minField = maxField * 0.001;
                for (let field = minField; field <= maxField + 1e-9; field += step) {
                    fieldSamples.push(Number(field.toFixed(6)));
                }
                if (Math.abs((fieldSamples[fieldSamples.length - 1] ?? 0) - maxField) > 1e-9) {
                    fieldSamples.push(maxField);
                }
            }

            const cfgKey = operand?.configId ? String(operand.configId) : 'active';
            const cacheKey = `distortion-max:${cfgKey}:wl=${wavelength}:field=${maxField}:height=${heightMode}`;
            // Difference probes supply their own projected prescription. They
            // must neither read nor update the active prescription's cache.
            const cache = candidate ? null : this._runtimeCache;
            const cached = cache?.get(cacheKey);
            if (!diagram && Number.isFinite(cached)) return Number(cached);

            const ipcMod = await import('../../src/desktop/ipc/client.ts');
            if (!ipcMod || typeof ipcMod.runNativeDistortion !== 'function') return 1e9;
            const response = await ipcMod.runNativeDistortion({
                opticalSystemRows: opticalSystemData,
                sourceRows,
                objectRows: normalizedObjectRows,
                fieldSamples,
                heightMode,
                distortionMetric: 'chief-ray',
                wavelength
            }, {projectionOnly, includeDistortionEndpoint: !diagram && !!requirementWasm()?.requirement_endpoints});
            if (projectionOnly && Number(response.meta?.finitePairCount) < Number(response.meta?.minimumFinitePairs)) {
                return Number.NaN;
            }
            if (!candidate) this.executionOwner?.response('Distortion', response);
            const {maxResolvedField, distortionPercent} = distortionAtMaxField(response, fieldSamples, diagram);
            // DIST is specified at the outer field. A value from an inner
            // field must not make a vignetted candidate satisfy the limit.
            if (!Number.isFinite(distortionPercent) || !Number.isFinite(maxResolvedField) ||
                Math.abs(maxResolvedField-fieldSamples[fieldSamples.length-1]) > 1e-6) {
                return projectionOnly ? Number.NaN : 1e9;
            }

            if (!candidate) this.stampRequirementBackend('distortion', {
                backend: String(response?.backend || response?.meta?.backend || 'unknown'),
                route: 'ipc-wrapper',
                operand: 'DIST',
                configId: operand?.configId ?? '',
                wavelength,
                maxField,
                maxResolvedField,
                heightMode,
                distortionPercent
            });
            cache?.set(cacheKey, distortionPercent);
            return distortionPercent;
        } catch {
            return 1e9;
        }
    }

    async calculateZernikeCoeffViaNativeAsync(operand: any, opticalSystemData: any[], report?: ReportOpd): Promise<number | null> {
        try {
            const ipcMod = await import('../../src/desktop/ipc/client.ts');
            if (!ipcMod || typeof ipcMod.runNativeOpdMap !== 'function') {
                return null;
            }

            const { source: sourceRows, object: objectRows } = this.getConfigTablesByConfigId(operand.configId, {
                preferConfigTables: true
            });
            if (!Array.isArray(opticalSystemData) || opticalSystemData.length === 0) return null;
            if (!Array.isArray(objectRows) || objectRows.length === 0) return null;

            const param1Raw = (operand.param1 !== undefined && operand.param1 !== null) ? String(operand.param1).trim() : '';
            const wavelengthUm = (param1Raw === '')
                ? this.getPrimaryWavelengthFromSourceRows(sourceRows)
                : this.getSystemWavelengthFromOperandOrPrimary(operand, sourceRows);

            const param2Raw = (operand.param2 !== undefined && operand.param2 !== null) ? String(operand.param2).trim() : '';
            const objectIndex1 = (param2Raw === '') ? 1 : Math.max(1, Math.floor(Number(param2Raw)));
            const objectIndex0 = objectIndex1 - 1;
            if (!objectRows[objectIndex0]) return null;

            const unit = parseZernikeUnit(operand.param3);
            const param4Raw = (operand.param4 !== undefined && operand.param4 !== null) ? String(operand.param4).trim() : '';
            const gridSize = (param4Raw === '') ? 32 : Math.max(8, Math.floor(Number(param4Raw)));
            const param5Raw = (operand.param5 !== undefined && operand.param5 !== null) ? String(operand.param5).trim() : '';
            const nollIndex = (param5Raw === '') ? 0 : Math.floor(Number(param5Raw));

            const opdResp = await ipcMod.runNativeOpdMap(zernikeRequest(opticalSystemData, sourceRows, objectRows, objectIndex0, wavelengthUm, gridSize, operand.__trialWavefrontSystem ?? wavefrontSystemData(operand.configId)));
            this.executionOwner?.response('Wavefront (OPD)', opdResp);
            reportReference(report, opdResp);

            const grid = Array.isArray(opdResp?.displayOpdGrid) ? opdResp.displayOpdGrid : [];
            const size = Number(opdResp?.gridSize);
            if (!Array.isArray(grid) || !Number.isFinite(size) || size < 4) return null;
            const fitted = rustZernike(grid, size, wavelengthUm, operand.param5, unit);
            if (fitted !== null) return Number.isFinite(fitted) ? fitted : 1e9;

            const wavefrontPoints: any[] = [];
            for (let iy = 0; iy < grid.length; iy++) {
                const row = grid[iy];
                if (!Array.isArray(row)) continue;
                for (let ix = 0; ix < row.length; ix++) {
                    const opd = Number(row[ix] ?? NaN);
                    if (!Number.isFinite(opd)) continue;
                    const nx = (2 * ix) / (size - 1) - 1;
                    const ny = (2 * iy) / (size - 1) - 1;
                    if (Math.hypot(nx, ny) > 1.000001) continue;
                    wavefrontPoints.push({ x: nx, y: ny, opd });
                }
            }
            if (wavefrontPoints.length === 0) return null;

            const analyzer = new WavefrontAberrationAnalyzer(createOPDCalculator(opticalSystemData, wavelengthUm));
            const fit = analyzer.fitZernikePolynomials({
                pupilCoordinates: wavefrontPoints.map((pt) => ({ x: pt.x, y: pt.y })),
                opds: wavefrontPoints.map((pt) => pt.opd * wavelengthUm)
            }, 37) as any;
            if (!fit || !fit.coefficientsWaves) return null;

            const nollToNM = (noll: number): { n: number; m: number } => {
                let j = 1;
                for (let n = 0; n <= 100; n++) {
                    const mList: number[] = [];
                    for (let mAbs = 0; mAbs <= n; mAbs++) {
                        if ((n - mAbs) % 2 === 0) {
                            if (mAbs > 0) {
                                mList.push(-mAbs);
                                mList.push(mAbs);
                            } else {
                                mList.push(0);
                            }
                        }
                    }
                    for (const mVal of mList) {
                        if (j === noll) return { n, m: mVal };
                        j++;
                    }
                }
                return { n: 0, m: 0 };
            };

            const coeffs = (unit === 'um') ? fit.coefficientsMicrons : fit.coefficientsWaves;
            if (!coeffs || typeof coeffs !== 'object') return null;

            if (nollIndex === 0) {
                let sumSq = 0;
                for (let n = 0; n <= 100; n++) {
                    for (let mAbs = 0; mAbs <= n; mAbs++) {
                        if ((n - mAbs) % 2 !== 0) continue;
                        const mVals = (mAbs === 0) ? [0] : [-mAbs, mAbs];
                        for (const m of mVals) {
                            const osaIndex = (n * (n + 2) + m) / 2;
                            if (osaIndex < 4) continue;
                            const c = readCoeff(coeffs, osaIndex);
                            sumSq += c * c;
                        }
                    }
                }
                return Math.sqrt(sumSq);
            }

            const { n, m } = nollToNM(nollIndex);
            const osaIndex = (n * (n + 2) + m) / 2;
            return readCoeff(coeffs, osaIndex);
        } catch (error) {
            if (needsWavefrontKernel(operand.configId)) throw error;
            return null;
        }
    }

    /** One single-wavelength fan for the diagram and both scalar operands.
     * Explicit µm values need not coincide with a row of the source table. */
    private async sphericalRequirementSamples(configId: any, optical: any[], wavelength: number) {
        if (!optical?.length || !(wavelength > 0) || !Number.isFinite(wavelength)) return [];
        const key = ['requirement-spherical', configId, wavelength].join(':');
        const cached = this._runtimeCache?.get(key);
        if (cached) return cached;
        const trace = async () => {
            const { runNativeSphericalAberration } = await import('../../src/desktop/ipc/client.ts');
            const image = optical.findIndex(row =>
                String(row?.['object type'] || row?.objectType || row?.object || '').trim().toLowerCase() === 'image');
            const result = await runNativeSphericalAberration({
                opticalSystemRows: optical,
                sourceRows: [{ wavelength, primary: 'Primary Wavelength' }],
                surfaceIndex: image < 0 ? optical.length - 1 : image,
                rayCount: 51, wavelengthMode: 'primary', referenceFocusMode: 'current-paraxial',
            });
            this.executionOwner?.response('Spherical aberration', result);
            const series = result?.meridionalData?.find(d => Math.abs(Number(d.wavelength) - wavelength) < 1e-9);
            return series?.points ?? [];
        };
        const pending = trace();
        this._runtimeCache?.set(key, pending);
        return pending;
    }

    async calculateSphericalAberrationUmViaNativeAsync(operand: any, opticalSystemData: any[]): Promise<number | null> {
        try {
            const { source } = this.getConfigTablesByConfigId(operand.configId);
            const wavelength = this.getSystemWavelengthFromOperandOrPrimary(operand, source);
            const pointsRaw = await this.sphericalRequirementSamples(operand.configId, opticalSystemData, wavelength);
            const points = pointsRaw
                .map((d: any) => ({
                    pupilCoordinate: toFiniteNumber(d?.pupilCoordinate, NaN),
                    longitudinalAberration: toFiniteNumber(d?.longitudinalAberration, NaN)
                }))
                .filter((d: any) => Number.isFinite(d.pupilCoordinate) && Number.isFinite(d.longitudinalAberration))
                .sort((a: any, b: any) => a.pupilCoordinate - b.pupilCoordinate);
            if (points.length === 0) return null;

            const native = rustSpherical(points);
            if (native !== null) return Number.isFinite(native) ? native : 1e9;
            const paraxial = points[0].longitudinalAberration;
            const marginal = points[points.length - 1].longitudinalAberration;
            const lsaMm = Math.abs(marginal - paraxial);
            return lsaMm * 1000;
        } catch {
            return null;
        }
    }

    async calculateLongitudinalAberrationRmsUmViaNativeAsync(operand: any, opticalSystemData: any[]): Promise<number | null> {
        try {
            const { source } = this.getConfigTablesByConfigId(operand.configId);
            const wavelength = this.getSystemWavelengthFromOperandOrPrimary(operand, source);
            const data = await this.sphericalRequirementSamples(operand.configId, opticalSystemData, wavelength);
            if (data.length === 0) return null;

            const nativeRms = longitudinalRms(data);
            if (nativeRms !== null) return nativeRms;
            let sumWeightedL = 0;
            let sumWeightedL2 = 0;
            let sumWeight = 0;

            for (let i = 1; i < data.length; i++) {
                const d = data[i];
                const r = toFiniteNumber(d?.pupilCoordinate, 0);
                const L = toFiniteNumber(d?.longitudinalAberration, 0);
                const rPrev = toFiniteNumber(data[i - 1]?.pupilCoordinate, 0);
                const weight = 2 * r * (r - rPrev);
                sumWeightedL += weight * L;
                sumWeightedL2 += weight * L * L;
                sumWeight += weight;
            }

            if (sumWeight === 0) return 0;
            const meanL = sumWeightedL / sumWeight;
            const variance = sumWeightedL2 / sumWeight - meanL * meanL;
            return Math.sqrt(Math.max(0, variance)) * 1000;
        } catch {
            return null;
        }
    }

    calculateLateralChromaticAberrationRmsUm(operand: any, opticalSystemData: any[]): number {
        try {
            if (!Array.isArray(opticalSystemData) || opticalSystemData.length === 0) return 0;
            const { source: sourceRows, object: objectRows } = this.getConfigTablesByConfigId(operand.configId);
            const normalizedRows = Array.isArray(objectRows) ? objectRows : [];

            const inferObjectFieldMode = (objects: any[]) => {
                const pickTag = (o: any) => {
                    const raw = o?.position ?? o?.fieldType ?? o?.field_type ?? o?.field ?? o?.type;
                    return (raw ?? '').toString().toLowerCase();
                };
                const tags = objects.map(pickTag).filter(Boolean);
                const hasImageHeight = tags.some((t: string) => t.includes('imageheight') || t.includes('image height'));
                if (hasImageHeight) return { mode: 'imageheight' };
                const hasRect = tags.some((t: string) => t.includes('rect') || t.includes('rectangle'));
                const hasHeight = tags.some((t: string) => t.includes('height'));
                if (hasRect || hasHeight) return { mode: 'height' };
                const hasAngle = tags.some((t: string) => t.includes('angle'));
                if (hasAngle) return { mode: 'angle' };
                const heightCandidates = objects
                    .map((o: any) => parseFloat(o?.yHeight ?? o?.y ?? NaN))
                    .filter((v: any) => Number.isFinite(v));
                if (heightCandidates.length > 0) return { mode: 'height' };
                return { mode: 'angle' };
            };

            const fieldMode = inferObjectFieldMode(normalizedRows);
            const heightMode = fieldMode.mode === 'height';
            const rawFieldValues = normalizedRows
                .map((o: any) => {
                    if (heightMode) {
                        return parseFloat(o?.yHeight ?? o?.y ?? o?.yHeightAngle ?? NaN);
                    }
                    return parseFloat(o?.yHeightAngle ?? o?.yFieldAngle ?? o?.yAngle ?? o?.fieldAngle ?? o?.y ?? NaN);
                })
                .filter((v: any) => Number.isFinite(v))
                .map((v: number) => Math.abs(v));

            if (rawFieldValues.length === 0) return 0;
            const maxFieldValue = Math.max(...rawFieldValues.map((v: number) => Number(v)));
            if (!Number.isFinite(maxFieldValue) || maxFieldValue <= 0) return 0;

            const pointCountRaw = (operand?.param1 !== undefined && operand?.param1 !== null)
                ? String(operand.param1).trim()
                : '';
            let pointCount = (pointCountRaw === '') ? 21 : Math.floor(Number(pointCountRaw));
            if (!Number.isFinite(pointCount) || pointCount < 2) pointCount = 21;
            if (pointCount > 201) pointCount = 201;

            const fieldValues: number[] = [];
            if (pointCount <= 1) {
                fieldValues.push(maxFieldValue);
            } else {
                for (let i = 0; i < pointCount; i++) {
                    const v = (maxFieldValue * i) / (pointCount - 1);
                    fieldValues.push(Number(v.toFixed(6)));
                }
            }

            const normalizeUm = (raw: any) => {
                const n = Number(raw);
                if (!Number.isFinite(n) || n <= 0) return null;
                return n > 10 ? (n / 1000) : n;
            };
            const fallbackWavelengths = [0.4358, 0.5876, 0.6563];
            const wavelengths = (() => {
                const rows = Array.isArray(sourceRows) ? sourceRows : [];
                const unique: number[] = [];
                for (const row of rows) {
                    const wl = normalizeUm(row?.wavelength ?? row?.Wavelength);
                    if (wl === null) continue;
                    if (!unique.some((w) => Math.abs(w - wl) < 1e-12)) unique.push(wl);
                    if (unique.length >= 6) break;
                }
                return unique.length > 0 ? unique : fallbackWavelengths.slice();
            })();

            // Use the actual d line when stored at higher precision (e.g. 587.5618 nm).
            const referenceWavelength = wavelengths.find(w => Math.abs(w - 0.5876) <= 0.00005) ?? 0.5876;
            if (!wavelengths.some((w) => Math.abs(w - referenceWavelength) < 1e-6)) {
                wavelengths.push(referenceWavelength);
                wavelengths.sort((a, b) => a - b);
            }

            const cfgKey = (operand?.configId !== undefined && operand?.configId !== null)
                ? String(operand.configId)
                : 'active';
            const cacheKey = [
                'lca-rms-um',
                cfgKey,
                String(maxFieldValue),
                String(pointCount),
                String(wavelengths.join(',')),
                String(fieldMode.mode),
            ].join('|');
            const cached = this._runtimeCache ? this._runtimeCache.get(cacheKey) : null;
            if (Number.isFinite(cached)) {
                return Number(cached);
            }
            // This synchronous path can only read a completed async evaluation.
            return NaN;
        } catch {
            return NaN;
        }
    }

    async calculateLateralChromaticAberrationRmsUmViaNativeAsync(operand: any, opticalSystemData: any[]): Promise<number | null> {
        try {
            const ipcMod = await import('../../src/desktop/ipc/client.ts');
            if (!ipcMod || typeof ipcMod.runNativeMagnificationChromaticAberration !== 'function') {
                return null;
            }

            if (!Array.isArray(opticalSystemData) || opticalSystemData.length === 0) return null;
            const { source: sourceRows, object: objectRows } = this.getConfigTablesByConfigId(operand.configId);
            const normalizedRows = Array.isArray(objectRows) ? objectRows : [];
            if (normalizedRows.length === 0) return null;

            const inferObjectFieldMode = (objects: any[]) => {
                const pickTag = (o: any) => {
                    const raw = o?.position ?? o?.fieldType ?? o?.field_type ?? o?.field ?? o?.type;
                    return (raw ?? '').toString().toLowerCase();
                };
                const tags = objects.map(pickTag).filter(Boolean);
                const hasImageHeight = tags.some((t: string) => t.includes('imageheight') || t.includes('image height'));
                if (hasImageHeight) return { mode: 'imageheight' };
                const hasRect = tags.some((t: string) => t.includes('rect') || t.includes('rectangle'));
                const hasHeight = tags.some((t: string) => t.includes('height'));
                if (hasRect || hasHeight) return { mode: 'height' };
                const hasAngle = tags.some((t: string) => t.includes('angle'));
                if (hasAngle) return { mode: 'angle' };
                const heightCandidates = objects
                    .map((o: any) => parseFloat(o?.yHeight ?? o?.y ?? NaN))
                    .filter((v: any) => Number.isFinite(v));
                if (heightCandidates.length > 0) return { mode: 'height' };
                return { mode: 'angle' };
            };

            const fieldMode = inferObjectFieldMode(normalizedRows);
            const imageHeightMode = fieldMode.mode === 'imageheight';
            const heightMode = fieldMode.mode === 'height';
            const rawFieldValues = normalizedRows
                .map((o: any) => {
                    if (heightMode) {
                        return parseFloat(o?.yHeight ?? o?.y ?? o?.yHeightAngle ?? NaN);
                    }
                    return parseFloat(o?.yHeightAngle ?? o?.yFieldAngle ?? o?.yAngle ?? o?.fieldAngle ?? o?.y ?? NaN);
                })
                .filter((v: any) => Number.isFinite(v))
                .map((v: number) => Math.abs(v));

            if (rawFieldValues.length === 0) return 0;
            const maxFieldValue = Math.max(...rawFieldValues.map((v: number) => Number(v)));
            if (!Number.isFinite(maxFieldValue) || maxFieldValue <= 0) return 0;

            const pointCountRaw = (operand?.param1 !== undefined && operand?.param1 !== null)
                ? String(operand.param1).trim()
                : '';
            let pointCount = (pointCountRaw === '') ? 21 : Math.floor(Number(pointCountRaw));
            if (!Number.isFinite(pointCount) || pointCount < 2) pointCount = 21;
            if (pointCount > 201) pointCount = 201;

            const fieldValues: number[] = [];
            if (pointCount <= 1) {
                fieldValues.push(maxFieldValue);
            } else {
                for (let i = 0; i < pointCount; i++) {
                    const v = (maxFieldValue * i) / (pointCount - 1);
                    fieldValues.push(Number(v.toFixed(6)));
                }
            }

            const normalizeUm = (raw: any) => {
                const n = Number(raw);
                if (!Number.isFinite(n) || n <= 0) return null;
                return n > 10 ? (n / 1000) : n;
            };
            const fallbackWavelengths = [0.4358, 0.5876, 0.6563];
            const wavelengths = (() => {
                const rows = Array.isArray(sourceRows) ? sourceRows : [];
                const unique: number[] = [];
                for (const row of rows) {
                    const wl = normalizeUm(row?.wavelength ?? row?.Wavelength);
                    if (wl === null) continue;
                    if (!unique.some((w) => Math.abs(w - wl) < 1e-12)) unique.push(wl);
                    if (unique.length >= 6) break;
                }
                return unique.length > 0 ? unique : fallbackWavelengths.slice();
            })();

            // Use the actual d line when stored at higher precision (e.g. 587.5618 nm).
            const referenceWavelength = wavelengths.find(w => Math.abs(w - 0.5876) <= 0.00005) ?? 0.5876;
            if (!wavelengths.some((w) => Math.abs(w - referenceWavelength) < 1e-6)) {
                wavelengths.push(referenceWavelength);
                wavelengths.sort((a, b) => a - b);
            }

            const cfgKey = (operand?.configId !== undefined && operand?.configId !== null)
                ? String(operand.configId)
                : 'active';
            const cacheKey = [
                'lca-rms-um',
                cfgKey,
                String(maxFieldValue),
                String(pointCount),
                String(wavelengths.join(',')),
                String(fieldMode.mode),
            ].join('|');
            const cached = this._runtimeCache ? this._runtimeCache.get(cacheKey) : null;
            if (Number.isFinite(cached)) return Number(cached);

            const response = await ipcMod.runNativeMagnificationChromaticAberration({
                opticalSystemRows: opticalSystemData,
                sourceRows,
                fieldSamples: fieldValues,
                wavelengths,
                referenceWavelength,
                heightMode,
                imageHeightMode,
                rayCount: 101,
                ringCount: 3,
                chiefRayDefinition: 'stop-center',
            } as any);
            this.executionOwner?.response('Lateral chromatic aberration', response);

            const dataByWavelength = Array.isArray(response?.dataByWavelength) ? response.dataByWavelength : [];
            const series = dataByWavelength.filter(entry => Number.isFinite(Number(entry?.wavelength))
                && Math.abs(Number(entry.wavelength) - referenceWavelength) >= 1e-6 && Array.isArray(entry.displacements));
            const native = rustStatistics('LCA_RMS_UM', 'scalar',
                series.reduce((n, entry) => n + entry.displacements.length, 0), values => {
                    let i = 0;
                    for (const entry of series) for (const d of entry.displacements) values[i++] = d == null ? NaN : Number(d);
                });
            let sumSq = native?.sumSq ?? 0;
            let count = native?.count ?? 0;
            if (!native) for (const entry of dataByWavelength) {
                const wl = Number(entry?.wavelength);
                if (!Number.isFinite(wl)) continue;
                if (Math.abs(wl - referenceWavelength) < 1e-6) continue;
                const displacements = Array.isArray(entry?.displacements) ? entry.displacements : [];
                for (const rawDisp of displacements) {
                    if (rawDisp == null) continue;
                    const dispMm = Number(rawDisp);
                    if (!Number.isFinite(dispMm)) continue;
                    sumSq += dispMm * dispMm;
                    count += 1;
                }
            }

            if (!count && wavelengths.some(w => Math.abs(w - referenceWavelength) >= 1e-6)) return null;
            const rmsUm = (count > 0) ? ((native?.rms ?? Math.sqrt(sumSq / count)) * 1000) : 0;
            this.stampRequirementBackend('lca', {
                backend: String(response?.backend || response?.meta?.backend || 'unknown'),
                route: 'ipc-wrapper',
                operand: 'LCA_RMS_UM',
                configId: operand?.configId ?? '',
                referenceWavelength,
                wavelengths,
                pointCount,
                heightMode,
                imageHeightMode,
                sampleCount: count,
                rmsUm,
            });
            if (this._runtimeCache) this._runtimeCache.set(cacheKey, rmsUm);
            return Number.isFinite(rmsUm) ? rmsUm : null;
        } catch {
            return null;
        }
    }

    calculateOpdRmsWaves(operand: any, opticalSystemData: any[]): number {
        try {
            if (!Array.isArray(opticalSystemData) || opticalSystemData.length === 0) return Number.NaN;

            const { source: sourceRows, object: objectRows } = this.getConfigTablesByConfigId(operand.configId);
            const param1Raw = (operand.param1 !== undefined && operand.param1 !== null) ? String(operand.param1).trim() : '';
            const wavelengthUm = (param1Raw === '')
                ? this.getPrimaryWavelengthFromSourceRows(sourceRows)
                : this.getSystemWavelengthFromOperandOrPrimary(operand, sourceRows);

            const param2Raw = (operand.param2 !== undefined && operand.param2 !== null) ? String(operand.param2).trim() : '';
            const objectIndex1 = (param2Raw === '') ? 1 : Math.max(1, Math.floor(Number(param2Raw)));
            const objectIndex0 = objectIndex1 - 1;
            const objRow = Array.isArray(objectRows) ? objectRows[objectIndex0] : null;
            if (!objRow || typeof objRow !== 'object') return Number.NaN;

            const param3Raw = (operand.param3 !== undefined && operand.param3 !== null) ? String(operand.param3).trim() : '';
            const sampling = (param3Raw === '') ? 32 : Math.max(8, Math.floor(Number(param3Raw)));

            const fieldSetting = toFieldSettingFromObjectRow(objRow, objectIndex0, opticalSystemData, wavelengthUm);

            const calc = createOPDCalculator(opticalSystemData, wavelengthUm);
            if (!calc || typeof (calc as any).setReferenceRay !== 'function' || typeof (calc as any).calculateOPD !== 'function') {
                return Number.NaN;
            }

            (calc as any).setReferenceRay(fieldSetting);

            const pupilCoordinates: Array<{ x: number; y: number }> = [];
            const opdsMicrons: number[] = [];
            for (let iy = 0; iy < sampling; iy++) {
                const py = -1 + (2 * iy) / (sampling - 1);
                for (let ix = 0; ix < sampling; ix++) {
                    const px = -1 + (2 * ix) / (sampling - 1);
                    if ((px * px + py * py) > 1.000001) continue;

                    const opdUm = Number(
                        typeof (calc as any).calculateOPDReferenceSphere === 'function'
                            ? (calc as any).calculateOPDReferenceSphere(px, py, fieldSetting, false)
                            : (calc as any).calculateOPD(px, py, fieldSetting)
                    );
                    if (!Number.isFinite(opdUm)) continue;

                    pupilCoordinates.push({ x: px, y: py });
                    opdsMicrons.push(opdUm);
                }
            }

            if (opdsMicrons.length <= 0) return Number.NaN;

            const fit = (typeof (calc as any)._removeBestFitPlane === 'function')
                ? (calc as any)._removeBestFitPlane(pupilCoordinates, opdsMicrons)
                : null;
            if (fit && Array.isArray(fit.residualWaves) && fit.residualWaves.length > 0) {
                const fitted = rustStatistics('OPD_RMS', 'scalar', fit.residualWaves.length,
                    values => values.set(fit.residualWaves));
                if (fitted) return fitted.rms;
                let count = 0;
                let sumSq = 0;
                for (const value of fit.residualWaves) {
                    const opdWaves = Number(value);
                    if (!Number.isFinite(opdWaves)) continue;
                    sumSq += opdWaves * opdWaves;
                    count += 1;
                }
                if (count > 0) {
                    return Math.sqrt(sumSq / count);
                }
            }

            const raw = rustStatistics('OPD_RMS', 'scalar', opdsMicrons.length, values => {
                opdsMicrons.forEach((v, i) => { values[i] = v / wavelengthUm; });
            });
            if (raw) return raw.deviation;
            let count = 0;
            let sum = 0;
            let sumSq = 0;
            for (const opdUm of opdsMicrons) {
                const opdWaves = opdUm / wavelengthUm;
                if (!Number.isFinite(opdWaves)) continue;
                sum += opdWaves;
                sumSq += opdWaves * opdWaves;
                count += 1;
            }
            if (count <= 0) return Number.NaN;
            const mean = sum / count;
            const variance = Math.max(0, (sumSq / count) - (mean * mean));
            return Math.sqrt(variance);
        } catch {
            return Number.NaN;
        }
    }

    async calculateOpdRmsWavesViaNativeAsync(operand: any, opticalSystemData: any[], report?: ReportOpd, signal?: AbortSignal): Promise<number | null> {
        try {
            const ipcMod = await import('../../src/desktop/ipc/client.ts');
            if (!ipcMod || typeof ipcMod.runNativeOpdRmsWaves !== 'function') {
                return null;
            }

            if (!Array.isArray(opticalSystemData) || opticalSystemData.length === 0) return null;
            const { source: sourceRows, object: objectRows } = this.getConfigTablesByConfigId(operand.configId, {
                preferConfigTables: true
            });
            if (!Array.isArray(objectRows) || objectRows.length === 0) return null;

            const param1Raw = (operand.param1 !== undefined && operand.param1 !== null) ? String(operand.param1).trim() : '';
            const wavelengthUm = (param1Raw === '')
                ? this.getPrimaryWavelengthFromSourceRows(sourceRows)
                : this.getSystemWavelengthFromOperandOrPrimary(operand, sourceRows);

            const param2Raw = (operand.param2 !== undefined && operand.param2 !== null) ? String(operand.param2).trim() : '';
            const objectIndex1 = (param2Raw === '') ? 1 : Math.max(1, Math.floor(Number(param2Raw)));
            const objectIndex0 = objectIndex1 - 1;
            const objRow = objectRows[objectIndex0];
            if (!objRow || typeof objRow !== 'object') return null;

            const param3Raw = (operand.param3 !== undefined && operand.param3 !== null) ? String(operand.param3).trim() : '';
            const gridSize = (param3Raw === '') ? 32 : Math.max(8, Math.floor(Number(param3Raw)));

            const input=zernikeRequest(opticalSystemData,sourceRows,objectRows,objectIndex0,wavelengthUm,gridSize,
                operand.__trialWavefrontSystem ?? wavefrontSystemData(operand.configId));
            const {cliKernel}=await import('../../src/analysis/cli-engine');
            const opdResp=await ipcMod.runNativeOpdRmsWaves(input,cliKernel(),{scalarOnly:true,signal});
            this.executionOwner?.response('Wavefront (OPD)', opdResp);
            reportReference(report, opdResp);
            const rmsWaves = opdResp?.rmsWaves;
            if (rmsWaves == null || !Number.isFinite(rmsWaves) || !(opdResp.hitCount>0)) return null;
            return operand.operand === 'OPD_RMS_UM' ? rmsWaves * wavelengthUm : rmsWaves;
        } catch (error) {
            signal?.throwIfAborted();
            if (needsWavefrontKernel(operand.configId)) throw error;
            return null;
        }
    }

    private stampRequirementBackend(kind: 'spot' | 'ta' | 'cra' | 'paraxial' | 'seidel' | 'lca' | 'distortion', payload: Record<string, any>): void {
        try {
            if (typeof window === 'undefined') return;

            const backend = String(payload?.backend || 'unknown');
            const route = String(payload?.route || 'unknown');
            const storeKey = kind === 'spot'
                ? '__cooptLastSpotSizeDebug'
                : (kind === 'ta'
                    ? '__cooptLastTransverseAberrationDebug'
                    : (kind === 'cra'
                        ? '__cooptLastChiefRayDebug'
                        : (kind === 'paraxial'
                            ? '__cooptLastParaxialMetricsDebug'
                            : (kind === 'lca'
                                ? '__cooptLastLcaDebug'
                                : (kind === 'distortion' ? '__cooptLastDistortionDebug' : '__cooptLastSeidelDebug')))));
            const currentStore = (w as any)[storeKey];
            const nextStore = (currentStore && typeof currentStore === 'object') ? currentStore : {};
            Object.assign(nextStore, {
                requirementBackend: backend,
                requirementRoute: route,
                requirementLoggedAt: new Date().toISOString(),
                ...payload,
            });
            (w as any)[storeKey] = nextStore;
            if (!(w as any).__cooptRequirementBackendLogState || typeof (w as any).__cooptRequirementBackendLogState !== 'object') {
                (w as any).__cooptRequirementBackendLogState = {};
            }
            const signature = `${backend}|${route}`;
            const prev = (w as any).__cooptRequirementBackendLogState[kind];
            if (prev !== signature) {
                (w as any).__cooptRequirementBackendLogState[kind] = signature;
                console.info(`[Requirements][${kind}] backend=${backend} route=${route}`, payload);
            }
        } catch (_) {}
    }

    async calculateTransverseAberrationRmsUmViaNativeAsync(operand: any, opticalSystemData: any[]): Promise<number | null> {
        try {
            const ipcMod = await import('../../src/desktop/ipc/client.ts');
            if (!ipcMod || typeof ipcMod.runNativeTransverseRmsUm !== 'function') {
                return null;
            }
            if (!Array.isArray(opticalSystemData) || opticalSystemData.length === 0) return null;
            const { source: sourceRows, object: objectRows } = this.getConfigTablesByConfigId(operand.configId);

            const param1Raw = (operand.param1 !== undefined && operand.param1 !== null) ? String(operand.param1).trim() : '';
            const wavelength = (param1Raw === '')
                ? this.getPrimaryWavelengthFromSourceRows(sourceRows)
                : this.getSystemWavelengthFromOperandOrPrimary(operand, sourceRows);

            const param2Raw = (operand.param2 !== undefined && operand.param2 !== null) ? String(operand.param2).trim() : '';
            const objectIndex1 = (param2Raw === '') ? 1 : Math.max(1, Math.floor(Number(param2Raw)));
            const objectIndex0 = objectIndex1 - 1;
            const objRow = Array.isArray(objectRows) ? objectRows[objectIndex0] : null;
            if (!objRow || typeof objRow !== 'object') return null;

            const positionType = String(objRow?.__cooptOriginalPosition ?? objRow?.position ?? '').trim().toLowerCase();
            if (positionType === 'imageheight') {
                // The async IPC TA route still normalizes ImageHeight rows through the object-row path,
                // which can collapse them to the on-axis field in requirements evaluation.
                // Use the already-correct local TA path for ImageHeight until the shared async route
                // is made field-setting aware.
                return this.calculateTransverseAberrationRmsUm(operand, opticalSystemData);
            }

            const param3Raw = (operand.param3 !== undefined && operand.param3 !== null) ? String(operand.param3).trim().toLowerCase() : '';
            const component = (() => {
                if (!param3Raw) return 'total';
                if (param3Raw === '1' || param3Raw === 'm' || param3Raw.includes('meri') || param3Raw.includes('tang')) return 'meridional';
                if (param3Raw === '2' || param3Raw === 's' || param3Raw.includes('sag')) return 'sagittal';
                if (param3Raw === '0' || param3Raw === 't' || param3Raw.includes('total') || param3Raw.includes('both')) return 'total';
                if (param3Raw === 'meridional' || param3Raw === 'sagittal' || param3Raw === 'total') return param3Raw;
                return 'total';
            })();

            const param4Raw = (operand.param4 !== undefined && operand.param4 !== null) ? String(operand.param4).trim() : '';
            let rayCount = (param4Raw === '') ? 51 : Math.floor(Number(param4Raw));
            if (!Number.isFinite(rayCount) || rayCount < 3) rayCount = 51;


            const imageSurfaceIndex = (() => {
                for (let i = opticalSystemData.length - 1; i >= 0; i--) {
                    const row = opticalSystemData[i];
                    const ot = String(row?.['object type'] || row?.objectType || row?.object || '').trim().toLowerCase();
                    if (ot === 'image') return i;
                }
                return Math.max(0, opticalSystemData.length - 1);
            })();

            const fieldSetting = toFieldSettingFromObjectRow(objRow, objectIndex0, opticalSystemData, wavelength);
            const fieldKey = fieldSettingCacheKey(fieldSetting);
            const cfgKey = (operand?.configId !== undefined && operand?.configId !== null)
                ? String(operand.configId)
                : 'active';
            const cacheKey = `ta-rms-native:${cfgKey}:wl=${wavelength}:obj=${objectIndex0}:surf=${imageSurfaceIndex}:rays=${rayCount}:component=${component}:field=${fieldKey}`;
            const cached = this._runtimeCache ? this._runtimeCache.get(cacheKey) : null;
            if (Number.isFinite(cached)) {
                return Number(cached);
            }

            const resp = await ipcMod.runNativeTransverseRmsUm({
                opticalSystemRows: opticalSystemData,
                sourceRows: __cooptBuildPrimaryOnlySourceRows(sourceRows, wavelength),
                objectRows: [objRow],
                surfaceIndex: imageSurfaceIndex,
                rayCount,
                wavelengthMode: 'primary',
                wavelength,
                component,
            });
            this.executionOwner?.response('Transverse aberration', resp);

            this.stampRequirementBackend('ta', {
                backend: String(resp?.backend || 'unknown'),
                route: 'ipc-transverse-rms',
                operand: 'TA_RMS_UM',
                configId: operand?.configId ?? '',
                objectIndex0,
                wavelength,
                rayCount,
                component,
            });

            const rmsUm = Number(resp?.rmsUm);
            if (!Number.isFinite(rmsUm)) return null;
            if (this._runtimeCache) this._runtimeCache.set(cacheKey, rmsUm);
            return rmsUm;
        } catch {
            return null;
        }
    }

    async calculateTransverseAberrationRmsBatchViaNativeAsync(operands: any[],
        pool?: import('../../optimization/optimizer-spot-pool').OptimizerSpotPool, checkpoint?: () => Promise<void>,
        gradientRows?: any[]
    ): Promise<Array<number | null>> {
        const rows = Array.isArray(operands) ? operands : [];
        if (rows.length === 0) return [];
        try {
            const ipcMod = await import('../../src/desktop/ipc/client.ts');
            if (!ipcMod || typeof ipcMod.runNativeTransverseRmsBatch !== 'function') {
                if (gradientRows) return rows.map(()=>null);
                return Promise.all(rows.map((operand) => this.calculateTransverseAberrationRmsUmViaNativeAsync(operand, this.getOpticalSystemDataByConfigId(operand?.configId) || [])));
            }

            const requests = [] as any[];
            const configs = new Map<any,{opticalSystemData:any[]; source:any[]; object:any[]}>();
            for (const operand of rows) {
                const id = operand?.configId;
                let config = configs.get(id);
                if (!config) {
                    config = {opticalSystemData:gradientRows ?? this.getOpticalSystemDataByConfigId(id), ...this.getConfigTablesByConfigId(id)};
                    configs.set(id,config);
                }
                const {opticalSystemData, source:sourceRows, object:objectRows} = config;
                if (!Array.isArray(opticalSystemData) || opticalSystemData.length === 0) {
                    requests.push(null);
                    continue;
                }
                const param1Raw = (operand.param1 !== undefined && operand.param1 !== null) ? String(operand.param1).trim() : '';
                const wavelength = (param1Raw === '')
                    ? this.getPrimaryWavelengthFromSourceRows(sourceRows)
                    : this.getSystemWavelengthFromOperandOrPrimary(operand, sourceRows);
                const param2Raw = (operand.param2 !== undefined && operand.param2 !== null) ? String(operand.param2).trim() : '';
                const objectIndex1 = (param2Raw === '') ? 1 : Math.max(1, Math.floor(Number(param2Raw)));
                const objectIndex0 = objectIndex1 - 1;
                const objRow = Array.isArray(objectRows) ? objectRows[objectIndex0] : null;
                if (!objRow || typeof objRow !== 'object') {
                    requests.push(null);
                    continue;
                }
                const param3Raw = (operand.param3 !== undefined && operand.param3 !== null) ? String(operand.param3).trim().toLowerCase() : '';
                const component = (() => {
                    if (!param3Raw) return 'total';
                    if (param3Raw === '1' || param3Raw === 'm' || param3Raw.includes('meri') || param3Raw.includes('tang')) return 'meridional';
                    if (param3Raw === '2' || param3Raw === 's' || param3Raw.includes('sag')) return 'sagittal';
                    if (param3Raw === '0' || param3Raw === 't' || param3Raw.includes('total') || param3Raw.includes('both')) return 'total';
                    if (param3Raw === 'meridional' || param3Raw === 'sagittal' || param3Raw === 'total') return param3Raw;
                    return 'total';
                })();
                const param4Raw = (operand.param4 !== undefined && operand.param4 !== null) ? String(operand.param4).trim() : '';
                let rayCount = (param4Raw === '') ? 51 : Math.floor(Number(param4Raw));
                if (!Number.isFinite(rayCount) || rayCount < 3) rayCount = 51;

                const imageSurfaceIndex = (() => {
                    for (let i = opticalSystemData.length - 1; i >= 0; i--) {
                        const row = opticalSystemData[i];
                        const ot = String(row?.['object type'] || row?.objectType || row?.object || '').trim().toLowerCase();
                        if (ot === 'image') return i;
                    }
                    return Math.max(0, opticalSystemData.length - 1);
                })();
                requests.push({
                    opticalSystemRows: opticalSystemData,
                    sourceRows: __cooptBuildPrimaryOnlySourceRows(sourceRows, wavelength),
                    objectRows: [objRow],
                    surfaceIndex: imageSurfaceIndex,
                    rayCount,
                    wavelengthMode: 'primary',
                    wavelength,
                    component,
                });
            }

            if (gradientRows) {
                // Never combine a refined baseline and an ordinary probe. The
                // optimizer retries the whole derivative at normal resolution.
                if (requests.some(r=>!r)) return rows.map(()=>null);
                const values = centeredTransverseRms(requests, 32);
                return requests.map((_,i)=>values[i]?.rmsUm ?? null);
            }
            const validRequests = requests.filter((request) => request && typeof request === 'object');
            if (validRequests.length === 0) return rows.map(() => null);
            if (pool && !pool.closed && validRequests.length === requests.length) {
                try {
                    return await pool.transverse(validRequests);
                } catch (error) {
                    pool.dispose(String(error));
                    await checkpoint?.();
                }
            }
            const response = await ipcMod.runNativeTransverseRmsBatch({ items: validRequests }, checkpoint);
            this.executionOwner?.response('Transverse aberration', response);
            const results = Array.isArray(response?.results) ? response.results : [];
            if (results.length !== validRequests.length) {
                return Promise.all(rows.map((operand) => this.calculateTransverseAberrationRmsUmViaNativeAsync(operand, this.getOpticalSystemDataByConfigId(operand?.configId) || [])));
            }
            const values: Array<number | null> = [];
            let resultIndex = 0;
            for (const request of requests) {
                if (!request) {
                    values.push(null);
                    continue;
                }
                const entry = results[resultIndex++];
                const rmsUm = entry?.rmsUm;
                values.push(Number.isFinite(rmsUm) ? rmsUm : null);
            }
            return values;
        } catch (error) {
            if ((error as any)?.__cooptStop) throw error;
            return rows.map(() => null);
        }
    }

    private spotConditions(operand: any, opticalSystemData: any[], options: any) {
        const useUiDefaults = (options.useUiDefaults !== undefined) ? options.useUiDefaults : true;
        const { source: sourceRows, object: objectRows } = this.getConfigTablesByConfigId(operand.configId, {
            preferConfigTables: !useUiDefaults
        });

        const param1Raw = (operand.param1 !== undefined && operand.param1 !== null) ? String(operand.param1).trim() : '';
        const wavelength = (param1Raw === '')
            ? this.getPrimaryWavelengthFromSourceRows(sourceRows)
            : this.getSystemWavelengthFromOperandOrPrimary(operand, sourceRows);

        const param2Raw = (operand.param2 !== undefined && operand.param2 !== null) ? String(operand.param2).trim() : '';
        const objectIndex1 = (param2Raw === '') ? 1 : Math.max(1, Math.floor(Number(param2Raw)));
        const objectIndex0 = objectIndex1 - 1;

        const param3Raw = (operand.param3 !== undefined && operand.param3 !== null) ? String(operand.param3).trim().toLowerCase() : '';
        const metric: 'diameter' | 'rms' = (param3Raw === 'diameter' || param3Raw === 'dia') ? 'diameter' : 'rms';

        const param4Raw = (operand.param4 !== undefined && operand.param4 !== null) ? String(operand.param4).trim() : '';
        const defaultRayCount = options.pattern === 'annular' ? 101 : 501;
        let rayCount = (param4Raw === '') ? defaultRayCount : Math.floor(Number(param4Raw));
        if (!Number.isFinite(rayCount) || rayCount < 1) rayCount = defaultRayCount;


        const meritFast = (typeof globalThis !== 'undefined' && w.__cooptMeritFastMode) || null;
        if (meritFast?.enabled === true) {
            const fastRayCount = Math.floor(Number(meritFast.spotRayCount));
            if (Number.isFinite(fastRayCount) && fastRayCount > 0) {
                rayCount = fastRayCount;
            }
        }

        const param5Raw = (operand.param5 !== undefined && operand.param5 !== null) ? String(operand.param5).trim() : '';
        let targetSurfaceNumber1: number | null = null;
        if (param5Raw !== '') {
            const parsed = Math.floor(Number(param5Raw));
            if (Number.isFinite(parsed) && parsed > 0) targetSurfaceNumber1 = parsed;
        }

        const objectRow = optimizerSpotField(objectRows?.[objectIndex0], operand.configId);
        if (!objectRow || typeof objectRow !== 'object') return null;

        const imageSurfaceIndex = (() => {
            for (let i = opticalSystemData.length - 1; i >= 0; i--) {
                const row = opticalSystemData[i];
                const ot = String(row?.['object type'] || row?.objectType || row?.object || '').trim().toLowerCase();
                if (ot === 'image') return i;
            }
            return opticalSystemData.length - 1;
        })();

        const targetSurfaceIndex = (() => {
            if (targetSurfaceNumber1 === null) return imageSurfaceIndex;
            try {
                const opts = generateSurfaceOptions(opticalSystemData);
                const hit = Array.isArray(opts)
                    ? opts.find((o: any) => Number(o?.value) === targetSurfaceNumber1 || Number(o?.surfaceId) === targetSurfaceNumber1)
                    : null;
                if (hit && Number.isInteger(hit.rowIndex) && hit.rowIndex >= 0 && hit.rowIndex < opticalSystemData.length) {
                    return hit.rowIndex;
                }
            } catch (_) {}
            const idx = targetSurfaceNumber1 - 1;
            return (idx >= 0 && idx < opticalSystemData.length) ? idx : imageSurfaceIndex;
        })();

        const surfaceNumber1 = targetSurfaceIndex + 1;
        const pattern: 'annular' | 'grid' = (options.pattern === 'grid' || options.pattern === 'annular') ? options.pattern : 'annular';
        let ringCount = (options.annularRingCount !== undefined && options.annularRingCount !== null)
            ? Math.max(1, Math.floor(Number(options.annularRingCount)))
            : 10;
        if (pattern === 'annular' && meritFast?.enabled === true) {
            const fastRingCount = Math.floor(Number(meritFast.spotAnnularRingCount));
            if (Number.isFinite(fastRingCount) && fastRingCount > 0) {
                ringCount = Math.min(ringCount, fastRingCount);
            }
        }
        return { sourceRows, objectRow, wavelength, targetSurfaceIndex, surfaceNumber1, metric, pattern, rayCount, ringCount };
    }

    // The legacy packet describes an inverse image-height solve on the
    // last plane. Never convert a requested angle or intermediate surface
    // to that convention merely to join another row's batch.
    supportsLegacySpotBatch(operand:any,data:any[]) {
        if (!data?.length || detectConjugateType(data)!=='infinite') return false;
        const conditions=this.spotConditions(operand,data,{useUiDefaults:false});
        return conditions?.objectRow?.position==='ImageHeight'
            && conditions.targetSurfaceIndex===data.length-1;
    }

    // Inputs and snapshots use the same kernel as the optimizer.
    usesSurfaceSpot(data: any[], operand: any): boolean {
        if (!data?.length) return false;
        if (data.some(usesSurfaceTrace)) return true;
        if (!['SPOT_SIZE_ANNULAR','SPOT_SIZE_RECT','SPOT_SIZE_CURRENT'].includes(operand?.operand)) return false;
        const {object} = this.getConfigTablesByConfigId(operand.configId, {preferConfigTables:true});
        return usesSurfaceSpot(data,object);
    }

    private surfaceSpot(operand: any, data: any[], options: any) {
        const conditions = this.spotConditions(operand, data, options);
        if (!conditions) throw new Error('Missing spot field');
        const spot = evaluateSurfaceSpot(data, {...conditions, variables:options.surfaceVariables},
            getRefractiveIndex, getRustRayTracingWasmSync());
        const { result, backend } = spot;
        usedRequirementKernel('surfaceSpot');
        w.__cooptLastSpotSizeDebug = {
            ok: true, impl: 'surface-v1', backend, operand: operand.operand, pattern: conditions.pattern,
            wavelength: conditions.wavelength, targetSurfaceIndex: conditions.targetSurfaceIndex,
            rayCountRequested: conditions.rayCount, rayStartsGenerated: result.pointCount,
            hits: result.passed, blocked: result.blocked, ringCount: conditions.ringCount,
        };
        return spot;
    }

    // Unlike an optimizer batch, each cell in the requirements table
    // has its own success or failure. Keep original field/wavelength order.
    async parallelSurfaceConditions(operands: any[], onFailure?: (i:number,error:unknown)=>void): Promise<(number|string)[]|undefined> {
        const native = hasOpticalHost();
        if (operands.length < (native ? 2 : 4) || w.__cooptDisableRequirementRustFirst === true
            || (!native && (!opticalWorkersEnabled() || navigator.hardwareConcurrency < 2))) return;
        const first = operands[0];
        if (!['SPOT_SIZE_ANNULAR','SPOT_SIZE_RECT'].includes(first?.operand) ||
            !operands.every(op => op.operand === first.operand && op.configId === first.configId)) return;
        const data = this.getOpticalSystemDataByConfigId(first.configId);
        if (!this.usesSurfaceSpot(data,first)) return;
        const {OptimizerSpotPool} = await import('../../optimization/optimizer-spot-pool.ts');
        // A single row starts a fresh set of WASM instances. Starting six
        // concurrently can take down WebKit when a design is replaced.
        // Long-running optimization retains its own, reusable pool.
        // Verify the saved prescription afresh. Desktop batches these fields
        // into native Rayon jobs instead of serial synchronous WebView calls.
        // Verification always uses the CPU and does not reuse optimizer state.
        let pool: InstanceType<typeof OptimizerSpotPool>;
        if (native) {
            const {nativeSurfaceSpots} = await import('../../src/desktop/ipc/surface-spots');
            const submit = nativeSurfaceSpots(() => pool.closed, () => {}, false);
            pool = new OptimizerSpotPool(new Map(), job => {
                if (!('surfaceRequest' in job)) throw Error('Expected a resolved surface spot');
                return submit(job);
            });
        } else {
            pool = new OptimizerSpotPool(new Map(), undefined, 2);
        }
        const release = () => pool.dispose();
        window.addEventListener('pagehide',release,{once:true});
        try {
            const values: (number|string)[] = [];
            // Bound message buffers even when the scope is every wavelength
            // and every user-defined field. One pool lives for this row only.
            for (let at=0; at<operands.length; at+=48) {
                values.push(...await Promise.all(operands.slice(at,at+48).map(async (op,index)=>{
                    try {
                        const last = at+index===operands.length-1;
                        return (await this.poolSurfaceSpot(op,data,pool,{includeCounts:last})).value;
                    } catch(error) {
                        if ((error as any)?.diagnostic) {
                        onFailure?.(at+index,error);
                        return 'FAIL';
                    }
                        throw error;
                    }
                })));
            }
            usedRequirementKernel('surfaceSpot');
            return values;
        } catch {
            // A blocked Worker or a startup error may use the serial kernel.
            return;
        } finally {
            window.removeEventListener('pagehide',release);
            release();
        }
    }

    private async poolSurfaceSpot(operand: any, data: any[],
        pool: import('../../optimization/optimizer-spot-pool.ts').OptimizerSpotPool, {variables,includeCounts=false,referenceOnly=false,trial}: {
            variables?: string[];
            includeCounts?: boolean;
            referenceOnly?: boolean;
            trial?: import('../../optimization/optimizer-spot-pool.ts').SpotTrial;
        } = {}) {
        const conditions = this.spotConditions(operand, data, {
            useUiDefaults:false, pattern:operand.operand==='SPOT_SIZE_RECT'?'grid':'annular',
        });
        if (!conditions) throw new Error('Missing spot field');
        const surfaceRequest=surfaceSpotRequest(data,{...conditions,variables},getRefractiveIndex);
        // Both spot patterns start at the same physical chief ray. A one-ray
        // check can reject a blocked reference but never supplies a score.
        if (referenceOnly) Object.assign(surfaceRequest,{pattern:'annular',ringCount:1,rayCount:1});
        const result=await pool.submit({surfaceRequest,metric:conditions.metric,includeCounts},trial);
        const n=variables?.length??0,packed=n*(n+1)/2;
        const withNormal=n>0 && n<=16 && !includeCounts && result.length===1+n+packed;
        if ((!withNormal && result.length!==(includeCounts?4:1+n)) || !result.every(Number.isFinite))
            throw new Error('Incomplete surface spot result');
        if (includeCounts) {
            w.__cooptLastSpotSizeDebug={
                ok:true,impl:'surface-v1',backend:pool.native?'native-rust-surface-spot-rayon':'rust-wasm',operand:operand.operand,reqRowId:operand.__reqRowId,
                pattern:conditions.pattern,wavelength:conditions.wavelength,targetSurfaceIndex:conditions.targetSurfaceIndex,
                rayCountRequested:conditions.rayCount,ringCount:conditions.ringCount,rayStartsGenerated:result[1],
                hits:result[2],blocked:result[3],
            };
        }
        return {value:result[0], gradient:variables?Array.from(result.subarray(1,1+n)):null,
            normal:withNormal?Array.from(result.subarray(1+n)):null};
    }

    async checkSpotReferences(operands:any[],pool:import('../../optimization/optimizer-spot-pool.ts').OptimizerSpotPool,
        first=-1, remember?:(index:number)=>void) {
        if (!operands.length) return;
        const data = this.getOpticalSystemDataByConfigId(operands[0].configId);
        if (!this.usesSurfaceSpot(data,operands[0])) return;
        // The previous obstruction guides the order only. Re-trace that
        // chief on this exact candidate. If it passes, verify all others.
        const probe=(op:any)=>this.poolSurfaceSpot(op,data,pool,{referenceOnly:true});
        if (operands[first]) {
            try { await probe(operands[first]); }
            catch (error) { remember?.(first); throw error; }
        }
        const checked=await Promise.allSettled(operands.map((op,i)=>i===first?null:probe(op)));
        for (const [index,result] of checked.entries()) if (result.status==='rejected') {
            remember?.(index);
            throw result.reason;
        }
    }

    surfaceSpotGradient(operand: any, data: any[], variables: string[],
        pool?: import('../../optimization/optimizer-spot-pool.ts').OptimizerSpotPool) {
        if (pool && !pool.closed) return this.poolSurfaceSpot(operand,data,pool,{variables});
        const {gradient, value, normal} = this.surfaceSpot(operand, data, {
            useUiDefaults:false, pattern:operand.operand==='SPOT_SIZE_RECT'?'grid':'annular',
            surfaceVariables:variables,
        });
        return gradient ? {value,gradient,normal} : null;
    }

    trialTrain(configId:string,rows:any[],distortion:boolean) {
        const {source,object}=this.getConfigTablesByConfigId(configId,{preferConfigTables:true});
        const wavelength=this.getPrimaryWavelengthFromSourceRows(source);
        const media=requirementTrialMedia(rows,wavelength);
        const stop=findStopSurfaceIndex(rows);
        if (!media || stop<1 || stop>=rows.length-1) return null;
        const fields=new Float64Array(distortion ? 21 : 0);
        if (distortion) {
            if (!Array.isArray(object) || !object.length || !object.every((r:any)=>
                String(r.position??'').trim().toLowerCase()==='imageheight' && !r.__cooptOriginalPosition
                && !r.__cooptImageHeightTarget && Number(r.xHeightAngle??0)===0
                && r.yHeightAngle!=null && Number.isFinite(Number(r.yHeightAngle)))) return null;
            const max=Math.max(...object.map((r:any)=>Math.abs(Number(r.yHeightAngle))));
            for(let i=0;i<fields.length;i++) fields[i]=Number((max*i/(fields.length-1)).toFixed(6));
        }
        return {stop,media,fields,wavelength,
            resolveWavelength:(req:any)=>this.getSystemWavelengthFromOperandOrPrimary(req,source)};
    }

    trialDimensions(rows:any[]) {
        const {data,shapes,supportsEdges}=packRequirementDimensions(rows);
        if (!supportsEdges || shapes) return null;
        const elements=rows.flatMap((_,i)=>data[i*dimensionStride]&elementFlag ? [i] : []);
        return {data,elements,select:(req:any)=>geometrySelection(req,rows)};
    }

    surfaceFirstOrder(operand: any, data: any[]) {
        const {source} = this.getConfigTablesByConfigId(operand.configId, {preferConfigTables:true});
        const wavelength = this.getSystemWavelengthFromOperandOrPrimary(operand,source);
        const axis = this.getParaxialAxisSelectionForOperand(operand,operand.operand);
        return requirementParaxialMetrics(data,wavelength,getParaxialMeridianFromAxis(axis));
    }

    async calculateSpotSizeUmAsync(operand: any, opticalSystemData: any[], options: any = {}): Promise<number> {
        if (this.usesSurfaceSpot(opticalSystemData,operand)) {
            await preloadRustRayTracingWasm();
            return this.surfaceSpot(operand, opticalSystemData, options).value;
        }
        try {
            if (!Array.isArray(opticalSystemData) || opticalSystemData.length === 0) return 1e9;
            const conditions = this.spotConditions(operand, opticalSystemData, options);
            if (!conditions) return 1e9;
            const { sourceRows, objectRow, wavelength, targetSurfaceIndex, surfaceNumber1, metric, pattern, rayCount, ringCount } = conditions;
            const exactChief = this.resolveExactChiefSpotPoint(
                opticalSystemData,
                objectRow,
                wavelength,
                targetSurfaceIndex,
            );
            const useCompactSpotMetric = !(
                typeof globalThis !== 'undefined'
                && (globalThis as any).__cooptDisableCompactSpotMetric === true
            );

            // Prefer desktop native Rust spot tracing on Tauri for optimizer hot path.
            const nativeSpotMetric = await this.calculateSpotSizeUmViaNativeAsync({
                opticalSystemData,
                sourceRows,
                objectRow,
                targetSurfaceIndex,
                rayCount,
                ringCount,
                pattern,
                wavelength,
                metric
            });
            if (Number.isFinite(nativeSpotMetric as any)) {
                return Number(nativeSpotMetric);
            }

            try {
                if (typeof window !== 'undefined' && w.__cooptLastSpotSizeDebug && typeof w.__cooptLastSpotSizeDebug === 'object') {
                    w.__cooptLastSpotSizeDebug.spotDiagramPath = 'async';
                    w.__cooptLastSpotSizeDebug.pattern = pattern;
                    w.__cooptLastSpotSizeDebug.targetSurfaceIndex = targetSurfaceIndex;
                    w.__cooptLastSpotSizeDebug.wavelength = wavelength;
                    w.__cooptLastSpotSizeDebug.rayCountRequested = rayCount;
                }
            } catch (_) {}

            const spotResult = await generateSpotDiagramAsync(
                opticalSystemData,
                sourceRows,
                [objectRow],
                surfaceNumber1,
                rayCount,
                ringCount,
                {
                    physicalVignetting: true,
                    pattern,
                    spotMetricReferencePoint: useCompactSpotMetric ? exactChief : null,
                    traceOptions: { ...REQUIREMENT_SPOT_TRACE_OVERRIDE }
                }
            );

            const spotMetric = spotResult?.spotData?.[0]?.spotMetric;
            if (spotMetric && Number(spotMetric.validCount) > 0) {
                const metricMm = metric === 'diameter'
                    ? Number(spotMetric.diameter)
                    : Number(spotMetric.rmsTotal);
                if (Number.isFinite(metricMm)) return metricMm * 1000;
            }

            const hits = (spotResult && Array.isArray(spotResult.spotData) && spotResult.spotData.length > 0)
                ? (spotResult.spotData[0]?.spotPoints || [])
                : [];
            if (!Array.isArray(hits) || hits.length <= 0) return 1e9;

            let chief = exactChief
                ? { x: exactChief.x, y: exactChief.y }
                : (hits.find((h: any) => h && h.isChiefRay) || null);
            if (!chief) chief = hits[0];
            if (!chief) return 1e9;

            const reduced = rustSpotMetric(hits, chief.x, chief.y, metric, 'mm');
            if (reduced !== null) return reduced;
            let maxRUm = 0;
            let sumX2 = 0;
            let sumY2 = 0;
            let n = 0;
            for (const h of hits) {
                const dxUm = (Number(h?.x) - Number(chief?.x)) * 1000;
                const dyUm = (Number(h?.y) - Number(chief?.y)) * 1000;
                if (!Number.isFinite(dxUm) || !Number.isFinite(dyUm)) continue;
                const rUm = Math.hypot(dxUm, dyUm);
                if (rUm > maxRUm) maxRUm = rUm;
                sumX2 += dxUm * dxUm;
                sumY2 += dyUm * dyUm;
                n += 1;
            }
            if (n <= 0) return 1e9;

            const rmsX = Math.sqrt(sumX2 / n);
            const rmsY = Math.sqrt(sumY2 / n);
            const rmsTotal = Math.sqrt(rmsX * rmsX + rmsY * rmsY);
            const diameter = 2 * maxRUm;
            return (metric === 'diameter') ? diameter : rmsTotal;
        } catch {
            return 1e9;
        }
    }

    async calculateSpotSizeUmViaNativeAsync(ctx: {
        opticalSystemData: any[];
        sourceRows: any[];
        objectRow: any;
        targetSurfaceIndex: number;
        rayCount: number;
        ringCount: number;
        pattern: 'annular' | 'grid';
        wavelength: number;
        metric: 'rms' | 'diameter';
    }): Promise<number | null> {
        try {
            const ipcMod = await import('../../src/desktop/ipc/client.ts');
            if (!ipcMod || typeof ipcMod.runNativeSpotRaytrace !== 'function') {
                return null;
            }

            const nativeSourceRows = __cooptBuildPrimaryOnlySourceRows(ctx.sourceRows, ctx.wavelength);
            const response = await ipcMod.runNativeSpotRaytrace({
                opticalSystemRows: ctx.opticalSystemData,
                sourceRows: nativeSourceRows,
                objectRows: [ctx.objectRow],
                surfaceIndex: ctx.targetSurfaceIndex,
                rayCount: ctx.rayCount,
                ringCount: ctx.ringCount,
                pattern: ctx.pattern,
                wavelengthMode: 'primary'
            });
            this.executionOwner?.response('Spot tracing', response);

            this.stampRequirementBackend('spot', {
                backend: String(response?.backend || 'unknown'),
                route: 'ipc-wrapper',
                operand: ctx.pattern === 'grid' ? 'SPOT_SIZE_RECT' : 'SPOT_SIZE_ANNULAR',
                targetSurfaceIndex: ctx.targetSurfaceIndex,
                wavelength: ctx.wavelength,
                rayCount: ctx.rayCount,
                ringCount: ctx.ringCount,
                pattern: ctx.pattern,
                metric: ctx.metric,
            });

            const series = Array.isArray(response?.series) ? response.series : [];
            if (series.length <= 0) return null;
            const firstSeries = series[0] as any || null;
            if (!firstSeries) return null;
            const precomputedMetric = ctx.metric === 'diameter'
                ? firstSeries?.diameterUm
                : firstSeries?.rmsUm;
            if (Number.isFinite(precomputedMetric)) {
                return precomputedMetric;
            }
            const points = Array.isArray(firstSeries?.points) ? firstSeries.points : [];
            if (points.length <= 0) return null;

            const exactChief = this.resolveExactChiefSpotPoint(
                ctx.opticalSystemData,
                ctx.objectRow,
                ctx.wavelength,
                ctx.targetSurfaceIndex,
            );
            const chief = (() => {
                if (exactChief) {
                    return { xUm: exactChief.x * 1000, yUm: exactChief.y * 1000 };
                }
                const cp = firstSeries?.chiefPointUm;
                if (cp && Number.isFinite(Number(cp?.xUm)) && Number.isFinite(Number(cp?.yUm))) {
                    return { xUm: Number(cp.xUm), yUm: Number(cp.yUm) };
                }
                const p0 = points[0];
                if (p0 && Number.isFinite(Number(p0?.xUm)) && Number.isFinite(Number(p0?.yUm))) {
                    return { xUm: Number(p0.xUm), yUm: Number(p0.yUm) };
                }
                return null;
            })();
            if (!chief) return null;

            const reduced = rustSpotMetric(points, chief.xUm, chief.yUm, ctx.metric, 'um');
            if (reduced !== null) return reduced;
            let maxRUm = 0;
            let sumX2 = 0;
            let sumY2 = 0;
            let n = 0;
            for (const p of points) {
                const xUm = Number(p?.xUm);
                const yUm = Number(p?.yUm);
                if (!Number.isFinite(xUm) || !Number.isFinite(yUm)) continue;
                const dxUm = xUm - chief.xUm;
                const dyUm = yUm - chief.yUm;
                const rUm = Math.hypot(dxUm, dyUm);
                if (rUm > maxRUm) maxRUm = rUm;
                sumX2 += dxUm * dxUm;
                sumY2 += dyUm * dyUm;
                n += 1;
            }
            if (n <= 0) return null;

            const rmsX = Math.sqrt(sumX2 / n);
            const rmsY = Math.sqrt(sumY2 / n);
            const rmsTotal = Math.sqrt(rmsX * rmsX + rmsY * rmsY);
            const diameter = 2 * maxRUm;
            return (ctx.metric === 'diameter') ? diameter : rmsTotal;
        } catch {
            return null;
        }
    }

    async calculateSpotSizeBatchViaNativeAsync(operands: any[], options: {
        uiYieldIntervalMs?: number;
        onBatchBackend?: (backend: string, result: { backend?: string; rayonWorkersObserved?: number; webWorkersObserved?: number }) => void;
        spotPool?: import('../../optimization/optimizer-spot-pool.ts').OptimizerSpotPool;
        gradientKeys?: number[];
        onGradient?: (index: number, block: Float64Array) => void;
        candidateRows?: any[];
        trial?: import('../../optimization/optimizer-spot-pool.ts').SpotTrial;
    } = {}): Promise<Array<number | null>> {
        const rows = Array.isArray(operands) ? operands : [];
        if (rows.length === 0) return [];
        try {
            const first = rows[0];
            const opticalSystemData = options.candidateRows ?? this.getOpticalSystemDataByConfigId(first?.configId);
            if (!Array.isArray(opticalSystemData) || opticalSystemData.length === 0) {
                return rows.map(() => null);
            }
            if (this.usesSurfaceSpot(opticalSystemData,first)) {
                const pool=options.spotPool;
                if (pool && !pool.closed) {
                    const values=await Promise.all(rows.map(operand=>this.poolSurfaceSpot(operand,opticalSystemData,pool,{trial:options.trial})));
                    return values.map(spot=>spot.value);
                }
                await preloadRustRayTracingWasm();
                const values = rows.map(operand => this.surfaceSpot(operand, opticalSystemData, {
                    pattern: String(operand.operand).trim().toUpperCase() === 'SPOT_SIZE_RECT' ? 'grid' : 'annular',
                    useUiDefaults: false,
                }));
                const backend = values[0].backend;
                options.onBatchBackend?.(backend, { backend });
                return values.map(spot => spot.value);
            }
            const { source: sourceRows, object: objectRows } = this.getConfigTablesByConfigId(first?.configId, {
                preferConfigTables: true,
            });
            const wavelength = String(first?.param1 ?? '').trim() === ''
                ? this.getPrimaryWavelengthFromSourceRows(sourceRows)
                : this.getSystemWavelengthFromOperandOrPrimary(first, sourceRows);
            const meritFast = (typeof globalThis !== 'undefined' && w.__cooptMeritFastMode) || null;
            const pattern = String(first?.operand ?? '').trim().toUpperCase() === 'SPOT_SIZE_RECT' ? 'grid' : 'annular';
            const defaultRayCount = pattern === 'annular' ? 101 : 501;
            const configuredRayCount = Math.floor(Number(first?.param4));
            const fastRayCount = meritFast?.enabled === true ? Math.floor(Number(meritFast.spotRayCount)) : Number.NaN;
            const rayCount = Math.max(1,
                Number.isFinite(fastRayCount) && fastRayCount > 0
                    ? fastRayCount
                    : (Number.isFinite(configuredRayCount) && configuredRayCount > 0 ? configuredRayCount : defaultRayCount)
            );
            const fastRingCount = meritFast?.enabled === true ? Math.floor(Number(meritFast.spotAnnularRingCount)) : Number.NaN;
            const ringCount = Number.isFinite(fastRingCount) && fastRingCount > 0 ? Math.min(10, fastRingCount) : 10;
            const imageSurfaceIndex = (() => {
                for (let index = opticalSystemData.length - 1; index >= 0; index--) {
                    const row = opticalSystemData[index];
                    const objectType = String(row?.['object type'] || row?.objectType || row?.object || '').trim().toLowerCase();
                    if (objectType === 'image') return index;
                }
                return opticalSystemData.length - 1;
            })();
            const targetSurfaceNumber = Math.floor(Number(first?.param5));
            const targetSurfaceIndex = (() => {
                if (!(Number.isFinite(targetSurfaceNumber) && targetSurfaceNumber > 0)) return imageSurfaceIndex;
                try {
                    const options = generateSurfaceOptions(opticalSystemData);
                    const match = Array.isArray(options)
                        ? options.find((option: any) => Number(option?.value) === targetSurfaceNumber || Number(option?.surfaceId) === targetSurfaceNumber)
                        : null;
                    if (match && Number.isInteger(match.rowIndex) && match.rowIndex >= 0 && match.rowIndex < opticalSystemData.length) {
                        return match.rowIndex;
                    }
                } catch (_) {}
                const rowIndex = targetSurfaceNumber - 1;
                return rowIndex >= 0 && rowIndex < opticalSystemData.length ? rowIndex : imageSurfaceIndex;
            })();
            const objectIndices = rows.map((operand) => {
                const objectIndex = Math.max(0, Math.floor(Number(operand?.param2) || 1) - 1);
                return objectIndex;
            });
            const uniqueObjectIndices = Array.from(new Set(objectIndices));
            const selectedObjects = uniqueObjectIndices.map((objectIndex) => optimizerSpotField(objectRows?.[objectIndex], first?.configId));
            if (selectedObjects.some((row) => !row || typeof row !== 'object')) {
                return rows.map(() => null);
            }

            if (options.spotPool) {
                if (targetSurfaceIndex !== opticalSystemData.length - 1
                    || detectConjugateType(opticalSystemData) !== 'infinite'
                    || selectedObjects.some(o => o.position !== 'ImageHeight')) return rows.map(() => null);
                const metrics = await options.spotPool.submit({
                    rows: opticalSystemData, objects: selectedObjects, wavelength,
                    pattern, count: webSpotRayCount(rayCount), rings: ringCount, gradientKeys: options.gradientKeys,
                });
                const stride = options.gradientKeys?.length ? 7 + 4 * options.gradientKeys.length : 3;
                if (metrics.length !== uniqueObjectIndices.length * stride) return rows.map(() => null);
                return rows.map((operand, i) => {
                    const offset = uniqueObjectIndices.indexOf(objectIndices[i]) * stride;
                    options.onGradient?.(i, metrics.subarray(offset, offset + stride));
                    const metric = String(operand.param3 ?? '').trim().toLowerCase();
                    return metrics[offset + (metric === 'dia' || metric === 'diameter' ? 2 : 1)];
                });
            }
            const primarySourceRows = __cooptBuildPrimaryOnlySourceRows(sourceRows, wavelength);
            const spotDiagEnabled = typeof globalThis !== 'undefined' && (globalThis as any).__COOPT_SPOT_PROFILE === true;
            const spotDiagNow = () => (typeof performance !== 'undefined' && typeof performance.now === 'function')
                ? performance.now() : Date.now();
            const preparedGenerationStartedAt = spotDiagNow();
            let preparedRaySeries: any[] | null = null;
            // Keep the published compatibility ray-generation path as the default.
            // The prepared Web path is faster, but it must remain opt-in until its
            // high-field ImageHeight/chief-ray semantics match generateSpotDiagramAsync.
            if (!isTauriRuntime() && (globalThis as any).__COOPT_PREPARED_SPOT_OPTIMIZER === true) {
                try {
                    const conjugateType = detectConjugateType(opticalSystemData) === 'finite' ? 'finite' : 'infinite';
                    const generated = selectedObjects.map((objectRow, seriesIndex) => {
                        const clonedObject = (() => {
                            try { return JSON.parse(JSON.stringify(objectRow)); } catch (_) { return { ...objectRow }; }
                        })();
                        // Match generateSpotDiagramAsync's nominal first attempt.
                        // Sampling is unchanged; only the Web transport becomes one
                        // prepared multi-field Rust/WASM request.
                        const starts = generateRayStartPointsForObject(
                            clonedObject,
                            opticalSystemData,
                            rayCount,
                            null,
                            {
                                conjugateType,
                                annularRingCount: ringCount,
                                targetSurfaceIndex,
                                useChiefRayAnalysis: false,
                                forceHighFieldChiefRayAnalysis: false,
                                chiefRaySolveMode: 'legacy',
                                aimThroughStop: false,
                                allowStopBasedOriginSolve: false,
                                wavelengthUm: wavelength,
                                pupilScale: 1,
                                pattern,
                                disableCrossExtent: true,
                                originSolveTraceBackend: 'rust',
                            },
                        );
                        if (!Array.isArray(starts) || starts.length === 0) {
                            throw new Error(`No optimizer spot rays generated for field ${seriesIndex + 1}`);
                        }
                        const rays = starts.slice(0, rayCount).map((start: any, rayIndex: number) => {
                            const pupilU = Number(start?.planeCoords?.u);
                            const pupilV = Number(start?.planeCoords?.v);
                            const centerByPlaneCoords = Number.isFinite(pupilU)
                                && Number.isFinite(pupilV)
                                && Math.abs(pupilU) <= 1e-12
                                && Math.abs(pupilV) <= 1e-12;
                            return {
                                startP: {
                                    x: Number(start?.startP?.x) || 0,
                                    y: Number(start?.startP?.y) || 0,
                                    z: Number(start?.startP?.z) || 0,
                                },
                                dir: {
                                    x: Number(start?.dir?.x) || 0,
                                    y: Number(start?.dir?.y) || 0,
                                    z: Number(start?.dir?.z) || 1,
                                },
                                wavelengthUm: wavelength,
                                pupilU: Number.isFinite(pupilU) ? pupilU : undefined,
                                pupilV: Number.isFinite(pupilV) ? pupilV : undefined,
                                isChief: start?.isChief === true
                                    || centerByPlaneCoords
                                    || (start?.isChief === undefined && rayIndex === 0),
                            };
                        });
                        return {
                            label: `Optimizer Field ${uniqueObjectIndices[seriesIndex] + 1}`,
                            hasFieldAngle: String(objectRow?.position ?? '').trim().toLowerCase().includes('angle'),
                            rays,
                        };
                    });
                    if (generated.length === selectedObjects.length && generated.every((entry) => entry.rays.length > 0)) {
                        preparedRaySeries = generated;
                    }
                } catch (error) {
                    console.warn('[Optimizer Spot] prepared batch generation failed; using compatibility route', error);
                    preparedRaySeries = null;
                }
            }
            const preparedGenerationMs = spotDiagNow() - preparedGenerationStartedAt;

            const ipcMod = await import('../../src/desktop/ipc/client.ts');
            if (!ipcMod || typeof ipcMod.runNativeSpotRaytrace !== 'function') {
                return rows.map(() => null);
            }
            const nativeRequestStartedAt = spotDiagNow();
            const response = await ipcMod.runNativeSpotRaytrace(preparedRaySeries ? {
                opticalSystemRows: opticalSystemData,
                sourceRows: primarySourceRows,
                surfaceIndex: targetSurfaceIndex,
                wavelengthMode: 'primary',
                raySeries: preparedRaySeries,
            } : {
                opticalSystemRows: opticalSystemData,
                sourceRows: primarySourceRows,
                objectRows: selectedObjects,
                surfaceIndex: targetSurfaceIndex,
                rayCount,
                ringCount,
                pattern,
                wavelengthMode: 'primary',
                independentObjectOrigins: true,
                uiYieldIntervalMs: options.uiYieldIntervalMs,
            });
            this.executionOwner?.response('Spot tracing', response);
            if (spotDiagEnabled) {
                const diag = (globalThis as any).__cooptSpotRequirementDiag || {
                    calls: 0,
                    preparedGenerationMs: 0,
                    nativeRequestMs: 0,
                    nativeTraceMs: 0,
                };
                diag.calls += 1;
                diag.preparedGenerationMs += preparedGenerationMs;
                diag.nativeRequestMs += spotDiagNow() - nativeRequestStartedAt;
                diag.nativeTraceMs += Math.max(0, Number(response?.traceMs) || 0);
                (globalThis as any).__cooptSpotRequirementDiag = diag;
            }
            const series = Array.isArray(response?.series) ? response.series : [];
            if (series.length !== selectedObjects.length) return rows.map(() => null);
            options.onBatchBackend?.(String(response.backend ?? ''), response);
            const seriesIndexByObject = new Map(uniqueObjectIndices.map((objectIndex, seriesIndex) => [objectIndex, seriesIndex]));

            return rows.map((operand, index) => {
                const seriesIndex = seriesIndexByObject.get(objectIndices[index]);
                if (!Number.isInteger(seriesIndex)) return null;
                const spotSeries = series[Number(seriesIndex)];
                const metric = String(operand?.param3 ?? '').trim().toLowerCase();
                const precomputed = metric === 'diameter' || metric === 'dia'
                    ? spotSeries?.diameterUm
                    : spotSeries?.rmsUm;
                if (Number.isFinite(precomputed)) return precomputed;
                const points = Array.isArray(spotSeries?.points) ? spotSeries.points : [];
                if (points.length === 0) return null;
                const exactChief = this.resolveExactChiefSpotPoint(
                    opticalSystemData,
                    objectRows[objectIndices[index]],
                    wavelength,
                    targetSurfaceIndex,
                );
                const responseChief = spotSeries?.chiefPointUm;
                const chiefX = exactChief ? exactChief.x * 1000 : Number(responseChief?.xUm ?? points[0]?.xUm);
                const chiefY = exactChief ? exactChief.y * 1000 : Number(responseChief?.yUm ?? points[0]?.yUm);
                if (!Number.isFinite(chiefX) || !Number.isFinite(chiefY)) return null;
                const reduced = rustSpotMetric(points, chiefX, chiefY, metric, 'um');
                if (reduced !== null) return reduced;
                let sumSquared = 0;
                let maxRadiusSquared = 0;
                let count = 0;
                for (const point of points) {
                    const dx = Number(point?.xUm) - chiefX;
                    const dy = Number(point?.yUm) - chiefY;
                    if (!Number.isFinite(dx) || !Number.isFinite(dy)) continue;
                    const radiusSquared = dx * dx + dy * dy;
                    sumSquared += radiusSquared;
                    maxRadiusSquared = Math.max(maxRadiusSquared, radiusSquared);
                    count++;
                }
                if (count === 0) return null;
                return metric === 'diameter' || metric === 'dia'
                    ? 2 * Math.sqrt(maxRadiusSquared)
                    : Math.sqrt(sumSquared / count);
            });
        } catch (error) {
            // Preserve the structured optical failure for trial rejection.
            if ((error as any)?.diagnostic || options.spotPool?.native) throw error;
            return rows.map(() => null);
        }
    }

    calculateLongitudinalAberrationRmsUm(operand: any, opticalSystemData: any[]): number {
        if (!Array.isArray(opticalSystemData) || opticalSystemData.length === 0) return 0;

        const { source: sourceRows } = this.getConfigTablesByConfigId(operand.configId);

        const param1Raw = (operand.param1 !== undefined && operand.param1 !== null) ? String(operand.param1).trim() : '';
        const wavelength = (param1Raw === '')
            ? this.getPrimaryWavelengthFromSourceRows(sourceRows)
            : this.getSystemWavelengthFromOperandOrPrimary(operand, sourceRows);

        const imageSurfaceIndex = (() => {
            for (let i = opticalSystemData.length - 1; i >= 0; i--) {
                const row = opticalSystemData[i];
                if (row && typeof row === 'object') {
                    const ot = String(row['object type'] || row.objectType || row.object || '').trim().toLowerCase();
                    if (ot === 'image') return i;
                }
            }
            return Math.max(0, opticalSystemData.length - 1);
        })();

        const results = calculateLongitudinalAberration(
            opticalSystemData,
            imageSurfaceIndex,
            [wavelength],
            51,
            { silent: true }
        ) as any;

        const meridional = (() => {
            const list = results?.meridionalData;
            if (!Array.isArray(list) || list.length === 0) return null;
            const target = list.find((d: any) => Math.abs(Number(d?.wavelength) - wavelength) < 1e-9);
            return target || list[0];
        })();

        const data = meridional?.points;
        if (!Array.isArray(data) || data.length === 0) {
            console.warn('⚠️ LA_RMS_UM: longitudinal aberration calculation failed');
            return 0;
        }
        const nativeRms = longitudinalRms(data);
        if (nativeRms !== null) return nativeRms;
        const N = data.length;

        let sumWeightedL = 0;
        let sumWeightedL2 = 0;
        let sumWeight = 0;

        for (let i = 0; i < N; i++) {
            const d = data[i];
            const r = toFiniteNumber(d.pupilCoordinate, 0);
            const L = toFiniteNumber(d.longitudinalAberration, 0);

            if (i === 0) {
                continue;
            }

            const rPrev = (i > 0) ? toFiniteNumber(data[i - 1].pupilCoordinate, 0) : 0;
            const weight = 2 * r * (r - rPrev);

            sumWeightedL += weight * L;
            sumWeightedL2 += weight * L * L;
            sumWeight += weight;
        }

        if (sumWeight === 0) return 0;

        const meanL = sumWeightedL / sumWeight;
        const variance = sumWeightedL2 / sumWeight - meanL * meanL;
        const rmsL = Math.sqrt(Math.max(0, variance));

        const rmsUm = rmsL * 1000;

        return rmsUm;
    }

    calculateSphericalAberrationUm(operand: any, opticalSystemData: any[]): number {
        if (!Array.isArray(opticalSystemData) || opticalSystemData.length === 0) return 0;

        const { source: sourceRows } = this.getConfigTablesByConfigId(operand.configId);

        const param1Raw = (operand.param1 !== undefined && operand.param1 !== null) ? String(operand.param1).trim() : '';
        const wavelength = (param1Raw === '')
            ? this.getPrimaryWavelengthFromSourceRows(sourceRows)
            : this.getSystemWavelengthFromOperandOrPrimary(operand, sourceRows);

        const imageSurfaceIndex = (() => {
            for (let i = opticalSystemData.length - 1; i >= 0; i--) {
                const row = opticalSystemData[i];
                if (row && typeof row === 'object') {
                    const ot = String(row['object type'] || row.objectType || row.object || '').trim().toLowerCase();
                    if (ot === 'image') return i;
                }
            }
            return Math.max(0, opticalSystemData.length - 1);
        })();

        const results = calculateLongitudinalAberration(
            opticalSystemData,
            imageSurfaceIndex,
            [wavelength],
            51,
            { silent: true }
        ) as any;

        const meridional = (() => {
            const list = results?.meridionalData;
            if (!Array.isArray(list) || list.length === 0) return null;
            const target = list.find((d: any) => Math.abs(Number(d?.wavelength) - wavelength) < 1e-9);
            return target || list[0];
        })();

        const rawData = meridional?.points;
        if (!Array.isArray(rawData) || rawData.length === 0) {
            console.warn('⚠️ SA: longitudinal aberration calculation failed');
            return 0;
        }

        const data = rawData
            .map((d: any) => ({
                pupilCoordinate: toFiniteNumber(d?.pupilCoordinate, NaN),
                longitudinalAberration: toFiniteNumber(d?.longitudinalAberration, NaN)
            }))
            .filter((d: any) => Number.isFinite(d.pupilCoordinate) && Number.isFinite(d.longitudinalAberration))
            .sort((a: any, b: any) => a.pupilCoordinate - b.pupilCoordinate);

        if (data.length === 0) return 0;

        const native = rustSpherical(data);
        if (native !== null) return Number.isFinite(native) ? native : 1e9;
        const paraxial = data[0].longitudinalAberration;
        const marginal = data[data.length - 1].longitudinalAberration;
        const lsaMm = Math.abs(marginal - paraxial);

        return lsaMm * 1000;
    }

    calculateTransverseAberrationRmsUm(operand: any, opticalSystemData: any[]): number {
        if (!Array.isArray(opticalSystemData) || opticalSystemData.length === 0) return 0;
        const { source: sourceRows, object: objectRows } = this.getConfigTablesByConfigId(operand.configId);

        const param1Raw = (operand.param1 !== undefined && operand.param1 !== null) ? String(operand.param1).trim() : '';
        const wavelength = (param1Raw === '')
            ? this.getPrimaryWavelengthFromSourceRows(sourceRows)
            : this.getSystemWavelengthFromOperandOrPrimary(operand, sourceRows);

        const param2Raw = (operand.param2 !== undefined && operand.param2 !== null) ? String(operand.param2).trim() : '';
        const objectIndex1 = (param2Raw === '') ? 1 : Math.max(1, Math.floor(Number(param2Raw)));
        const objectIndex0 = objectIndex1 - 1;
        const param3Raw = (operand.param3 !== undefined && operand.param3 !== null) ? String(operand.param3).trim().toLowerCase() : '';
        const component = (() => {
            if (!param3Raw) return 'total';
            if (param3Raw === '1' || param3Raw === 'm' || param3Raw.includes('meri') || param3Raw.includes('tang')) {
                return 'meridional';
            }
            if (param3Raw === '2' || param3Raw === 's' || param3Raw.includes('sag')) {
                return 'sagittal';
            }
            if (param3Raw === '0' || param3Raw === 't' || param3Raw.includes('total') || param3Raw.includes('both')) {
                return 'total';
            }
            if (param3Raw === 'meridional' || param3Raw === 'sagittal' || param3Raw === 'total') {
                return param3Raw;
            }
            return 'total';
        })();
        const param4Raw = (operand.param4 !== undefined && operand.param4 !== null) ? String(operand.param4).trim() : '';
        let rayCount = (param4Raw === '') ? 51 : Math.floor(Number(param4Raw));
        let taCrossEvalCacheKey = '';
        let taCache: Map<string, any> | undefined;
        let taCrossEvalCacheEvalXKeyApprox = '';
        let taCrossEvalCacheRunId = '';

        if (param4Raw === '') {
            try {
                const meritFast = (typeof globalThis !== 'undefined' && (globalThis as any).__cooptMeritFastMode)
                    ? (globalThis as any).__cooptMeritFastMode
                    : null;
                if (meritFast?.enabled === true && meritFast.taCrossEvalCache !== false) taCache = meritFast.transverseCache;
                taCrossEvalCacheEvalXKeyApprox = String((globalThis as any).__cooptEvalXKeyApproxTa || '').trim();
                taCrossEvalCacheRunId = String((globalThis as any).__cooptTaEvalRunId || '').trim();
            } catch (_) {
                // ignore and keep default rayCount
            }
        }

        if (!Number.isFinite(rayCount) || rayCount < 3) rayCount = 51;


        const objRow = Array.isArray(objectRows) ? objectRows[objectIndex0] : null;

        const imageSurfaceIndex = (() => {
            for (let i = opticalSystemData.length - 1; i >= 0; i--) {
                const row = opticalSystemData[i];
                if (row && typeof row === 'object') {
                    const ot = String(row['object type'] || row.objectType || row.object || '').trim().toLowerCase();
                    if (ot === 'image') return i;
                }
            }
            return Math.max(0, opticalSystemData.length - 1);
        })();

        if (String(objRow?.position).toLowerCase() === 'imageheight') {
            const scalar = centeredTransverseRms([{opticalSystemRows:opticalSystemData, objectRows:[objRow],
                surfaceIndex:imageSurfaceIndex, wavelength, rayCount, component}])[0];
            if (scalar) return scalar.rmsUm;
        }
        const fieldSetting = toFieldSettingFromObjectRow(objRow, objectIndex0, opticalSystemData, wavelength);
        const fieldKey = fieldSettingCacheKey(fieldSetting);

        const cfgKey = (operand?.configId !== undefined && operand?.configId !== null)
            ? String(operand.configId)
            : 'active';

        if (taCache && taCrossEvalCacheEvalXKeyApprox && taCrossEvalCacheRunId) {
            taCrossEvalCacheKey = [
                'ta-fast-cross',
                taCrossEvalCacheRunId,
                cfgKey,
                String(wavelength),
                String(objectIndex0),
                String(imageSurfaceIndex),
                String(rayCount),
                fieldKey,
                taCrossEvalCacheEvalXKeyApprox
            ].join('|');
        }

        const taCacheKey = [
            'ta-rms',
            cfgKey,
            String(wavelength),
            String(objectIndex0),
            String(imageSurfaceIndex),
            String(rayCount),
            fieldKey,
            String(opticalSystemData.length)
        ].join('|');

        let results: any = null;
        try {
            if (taCache && taCrossEvalCacheKey) {
                results = taCache.get(taCrossEvalCacheKey);
                if (results) {
                    taCache.delete(taCrossEvalCacheKey);
                    taCache.set(taCrossEvalCacheKey, results);
                }
            }

            const cached = this._runtimeCache ? this._runtimeCache.get(taCacheKey) : null;
            if (!results && cached) {
                results = cached;
            } else if (!results) {
                results = calculateTransverseAberration(
                    opticalSystemData,
                    imageSurfaceIndex,
                    [fieldSetting],
                    wavelength,
                    rayCount,
                    { lightweight: true }
                ) as any;
                if (this._runtimeCache) this._runtimeCache.set(taCacheKey, results);
                if (taCache && taCrossEvalCacheKey) {
                    if (taCache.size >= __taFastCrossEvalCacheMax) taCache.delete(taCache.keys().next().value!);
                    taCache.set(taCrossEvalCacheKey, results);
                }
            }
        } catch (err) {
            console.warn('⚠️ TA_RMS_UM: transverse aberration calculation failed', err);
            return Number.NaN;
        }

        const collectStats = (series: any[]) => {
            let sumSq = 0;
            let count = 0;
            if (!Array.isArray(series)) return { sumSq, count };
            const stats = transverseStatistics(series);
            if (stats) return { sumSq: stats.sumSq, count: stats.count };
            for (let i = 0; i < series.length; i++) {
                const item = series[i];
                const pts = item?.points;
                if (!Array.isArray(pts)) continue;
                for (let j = 0; j < pts.length; j++) {
                    const t = toFiniteNumber(pts[j]?.transverseAberration, NaN);
                    if (!Number.isFinite(t)) continue;
                    sumSq += t * t;
                    count++;
                }
            }
            return { sumSq, count };
        };

        const meridionalStats = collectStats(results?.meridionalData);
        const sagittalStats = collectStats(results?.sagittalData);

        // SELECT VALUES BASED ON COMPONENT PARAMETER
        let sumSq = 0;
        let count = 0;
        let effectiveComponent = component;
        if (component === 'meridional') {
            sumSq = meridionalStats.sumSq;
            count = meridionalStats.count;
            if (count === 0 && sagittalStats.count > 0) {
                sumSq = sagittalStats.sumSq;
                count = sagittalStats.count;
                effectiveComponent = 'sagittal-fallback';
            }
        } else if (component === 'sagittal') {
            sumSq = sagittalStats.sumSq;
            count = sagittalStats.count;
            if (count === 0 && meridionalStats.count > 0) {
                sumSq = meridionalStats.sumSq;
                count = meridionalStats.count;
                effectiveComponent = 'meridional-fallback';
            }
        } else {
            // 'total' or default: combine both
            sumSq = meridionalStats.sumSq + sagittalStats.sumSq;
            count = meridionalStats.count + sagittalStats.count;
        }

        if (count <= 0) {
            if (shouldEmitOptimizationWarning('ta-rms-no-data')) {
                console.warn('⚠️ TA_RMS_UM: no transverse aberration data points', {
                    component,
                    meridionalCount: meridionalStats.count,
                    sagittalCount: sagittalStats.count
                });
            }
            // Return NaN so optimizer can treat it as invalid-current penalty,
            // instead of a misleading constant zero landscape.
            return Number.NaN;
        }

        if (effectiveComponent !== component) {
            if (shouldEmitOptimizationWarning('ta-rms-fallback')) {
                console.warn('⚠️ TA_RMS_UM: requested component had no data, using fallback', {
                    requested: component,
                    used: effectiveComponent,
                    rayCount,
                    wavelength,
                    objectIndex0
                });
            }
        }

        const rmsMm = Math.sqrt(sumSq / count);
        const resultUm = rmsMm * 1000;
        return resultUm;
    }

    calculateChiefRayAngleDeg(operand: any, opticalSystemData: any[]): number {
        if (!Array.isArray(opticalSystemData) || opticalSystemData.length === 0) return 0;

        const { source: sourceRows, object: objectRows } = this.getConfigTablesByConfigId(operand.configId);

        const param1Raw = (operand.param1 !== undefined && operand.param1 !== null) ? String(operand.param1).trim() : '';
        const objectIndex1 = (param1Raw === '') ? 1 : Math.max(1, Math.floor(Number(param1Raw)));
        const objectIndex0 = objectIndex1 - 1;

        const param2Raw = (operand.param2 !== undefined && operand.param2 !== null) ? String(operand.param2).trim() : '';
        const wavelength = (param2Raw === '')
            ? this.getPrimaryWavelengthFromSourceRows(sourceRows)
            : this.getSystemWavelengthFromOperandOrPrimary({ ...operand, param1: operand?.param2 }, sourceRows);

        const param4Raw = (operand.param4 !== undefined && operand.param4 !== null) ? String(operand.param4).trim() : '';
        let rayCount = (param4Raw === '') ? 51 : Math.floor(Number(param4Raw));
        if (!Number.isFinite(rayCount) || rayCount < 3) rayCount = 51;


        const objRow = Array.isArray(objectRows) ? objectRows[objectIndex0] : null;
        if (!objRow || typeof objRow !== 'object') return 1e9;

        const renderCrossBeamAngle = this.calculateChiefRayAngleDegViaRenderCrossBeam(operand, opticalSystemData);
        if (Number.isFinite(renderCrossBeamAngle as any)) {
            return Number(renderCrossBeamAngle);
        }

        const imageSurfaceIndex = opticalSystemData.findIndex((row: any) => {
            const raw = row?.['object type'] ?? row?.object ?? row?.Object ?? row?.type ?? '';
            const normalized = String(raw ?? '').trim().toLowerCase().replace(/[\s_-]+/g, '');
            return normalized === 'image' || normalized.startsWith('image');
        });
        const targetSurfaceIndex = imageSurfaceIndex >= 0 ? imageSurfaceIndex : Math.max(0, opticalSystemData.length - 1);

        const isCoordTransRow = (row: any) => {
            const st = String(row?.surfType ?? row?.['surf type'] ?? row?.surface_type ?? '').trim().toLowerCase();
            return st === 'coord trans' || st === 'coordinate break' || st === 'coordtrans' || st === 'coordinatebreak' || st === 'ct';
        };
        const isObjectRow = (row: any) => {
            const raw = row?.['object type'] ?? row?.object ?? row?.Object ?? '';
            return String(raw ?? '').trim().toLowerCase() === 'object';
        };
        const isGapRow = (row: any) => String(row?.elementKind ?? '').trim() === 'Gap';
        const isThinLensBackRow = (row: any) => {
            const blockType = String(row?.elementKind ?? '').trim().toLowerCase();
            if (blockType !== 'thinlens' && blockType !== 'paraxial') return false;
            return String(row?.surfaceRole ?? '').trim().toLowerCase() === 'back';
        };
        const imagePathPointIndex = (() => {
            if (imageSurfaceIndex < 0) return null;
            let count = 0;
            for (let index = 0; index <= imageSurfaceIndex; index += 1) {
                const row = opticalSystemData[index];
                if (isCoordTransRow(row) || isObjectRow(row) || isGapRow(row) || isThinLensBackRow(row)) continue;
                count += 1;
            }
            return count > 0 ? count : null;
        })();

        const conjugateType = detectConjugateType(opticalSystemData) === 'finite' ? 'finite' : 'infinite';
        const rowPosRaw = String(objRow?.position ?? objRow?.fieldType ?? objRow?.type ?? '').trim().toLowerCase();
        const isImageHeightRow = rowPosRaw.includes('imageheight');
        const resolvedObjectRow = rowPosRaw.includes('imageheight')
            ? (() => {
                try {
                    return convertImageHeightToEffectiveObject(
                        objRow,
                        opticalSystemData,
                        wavelength,
                        conjugateType,
                        {
                            skipTsValidation: true,
                            validationTraceBackend: 'rust',
                            disableSolveCache: true,
                            disableWarmStartCache: true,
                        }
                    ) || objRow;
                } catch {
                    return objRow;
                }
            })()
            : objRow;

        const generationOptions = {
            pattern: 'annular' as const,
            wavelengthUm: wavelength,
            conjugateType: conjugateType as 'finite' | 'infinite',
            pupilScale: 1,
            aimThroughStop: true,
            useChiefRayAnalysis: true,
            allowStopBasedOriginSolve: true,
            originSolveTraceBackend: 'rust' as const,
            imageHeightValidationTraceBackend: 'rust' as const,
            targetSurfaceIndex,
            disableCrossExtent: true,
            crossType: 'both' as const,
            exactCrossBeamSampling: true,
            displayAxisAlignedSampling: isImageHeightRow,
            preserveChiefNormalEmissionPlane: true,
        };

        const chiefOnlyRayStarts = isImageHeightRow
            ? generateRayStartPointsForObject(
                resolvedObjectRow,
                opticalSystemData,
                1,
                null,
                generationOptions,
            )
            : null;

        const rayStarts = generateRayStartPointsForObject(
            resolvedObjectRow,
            opticalSystemData,
            Math.max(3, rayCount),
            null,
            generationOptions,
        );
        const starts = Array.isArray(rayStarts) ? rayStarts : [];
        if (starts.length === 0) return 1e9;

        const expectedChiefOrigin = (rayStarts as any)?.expectedChiefOrigin;
        const getCandidateScore = (candidate: any) => {
            const planeU = Number(candidate?.planeCoords?.u);
            const planeV = Number(candidate?.planeCoords?.v);
            if (Number.isFinite(planeU) && Number.isFinite(planeV)) {
                return Math.hypot(planeU, planeV);
            }
            const sx = Number(candidate?.startP?.x);
            const sy = Number(candidate?.startP?.y);
            const sz = Number(candidate?.startP?.z);
            const ox = Number(expectedChiefOrigin?.x);
            const oy = Number(expectedChiefOrigin?.y);
            const oz = Number(expectedChiefOrigin?.z);
            if ([sx, sy, sz, ox, oy, oz].every(Number.isFinite)) {
                return Math.hypot(sx - ox, sy - oy, sz - oz);
            }
            return Number.POSITIVE_INFINITY;
        };
        const chiefIndex = starts.reduce((bestIndex: number, candidate: any, candidateIndex: number) => {
            const score = getCandidateScore(candidate);
            const bestScore = getCandidateScore(starts[bestIndex]);
            return score < bestScore ? candidateIndex : bestIndex;
        }, 0);

        const fallbackChiefStart = (Array.isArray(chiefOnlyRayStarts) && chiefOnlyRayStarts[0])
            ? chiefOnlyRayStarts[0]
            : (starts[chiefIndex] || starts[0]);
        const chiefOrigin = resolvedObjectRow?.__cooptImageHeightSolve?.chiefRay?.origin;
        const chiefDir = resolvedObjectRow?.__cooptImageHeightSolve?.chiefRay?.dir;
        const ox = Number(chiefOrigin?.x);
        const oy = Number(chiefOrigin?.y);
        const oz = Number(chiefOrigin?.z);
        const vx = Number(chiefDir?.x);
        const vy = Number(chiefDir?.y);
        const vz = Number(chiefDir?.z);
        const chiefStart = [ox, oy, oz, vx, vy, vz].every(Number.isFinite)
            ? {
                ...(fallbackChiefStart && typeof fallbackChiefStart === 'object' ? fallbackChiefStart : {}),
                startP: { x: ox, y: oy, z: oz },
                dir: { x: vx, y: vy, z: vz },
                planeCoords: fallbackChiefStart?.planeCoords ?? { u: 0, v: 0 },
                description: fallbackChiefStart?.description || 'Chief requirement ray (exact ImageHeight solver)',
            }
            : fallbackChiefStart;
        if (!chiefStart?.startP || !chiefStart?.dir) return 1e9;

        const traceOptions = {
            allowNonStrict: true,
            useRustWasm: true,
            requireRustWasm: true,
            disableWasmRayTracing: false,
            __renderImageHeightRustPreferred: true,
        };
        const rayPath = traceRay(
            opticalSystemData,
            { pos: chiefStart.startP, dir: chiefStart.dir, wavelength },
            1.0,
            null,
            targetSurfaceIndex,
            traceOptions,
        );
        if (!Array.isArray(rayPath) || rayPath.length < 2) return 1e9;

        let p0 = rayPath[rayPath.length - 2];
        let p1 = rayPath[rayPath.length - 1];
        if (imagePathPointIndex !== null) {
            if (imagePathPointIndex >= 1 && imagePathPointIndex < rayPath.length) {
                p1 = rayPath[imagePathPointIndex];
                p0 = rayPath[imagePathPointIndex - 1];
            } else if (imageSurfaceIndex >= 0) {
                for (let index = rayPath.length - 1; index >= 1; index -= 1) {
                    const pointSurfaceIndex = Number(rayPath[index]?.surfaceIndex ?? rayPath[index]?.surface ?? rayPath[index]?.surfaceIdx);
                    if (Number.isInteger(pointSurfaceIndex) && pointSurfaceIndex === imageSurfaceIndex) {
                        p1 = rayPath[index];
                        p0 = rayPath[index - 1];
                        break;
                    }
                }
            }
        }

        const dx = Number(p1?.x) - Number(p0?.x);
        const dy = Number(p1?.y) - Number(p0?.y);
        const dz = Number(p1?.z) - Number(p0?.z);
        const norm = Math.hypot(dx, dy, dz);
        if (!(Number.isFinite(norm) && norm > 1e-12)) return 1e9;

        const ux = dx / norm;
        const uy = dy / norm;
        const uz = dz / norm;
        const angleDeg = rustChiefAngle(ux, uy, uz) ?? Math.atan2(Math.hypot(ux, uy), Math.abs(uz)) * 180 / Math.PI;
        return Number.isFinite(angleDeg) ? Math.abs(angleDeg) : 1e9;
    }

    async calculateChiefRayAngleDegViaNativeAsync(operand: any, opticalSystemData: any[]): Promise<number | null> {
        try {
            const ipcMod = await import('../../src/desktop/ipc/client.ts');
            if (!ipcMod || typeof ipcMod.runNativeChiefRayAngle !== 'function') {
                return null;
            }
            if (!Array.isArray(opticalSystemData) || opticalSystemData.length === 0) return null;

            const { source: sourceRows, object: objectRows } = this.getConfigTablesByConfigId(operand.configId);

            const param1Raw = (operand.param1 !== undefined && operand.param1 !== null) ? String(operand.param1).trim() : '';
            const objectIndex1 = (param1Raw === '') ? 1 : Math.max(1, Math.floor(Number(param1Raw)));
            const objectIndex0 = objectIndex1 - 1;
            const objRow = Array.isArray(objectRows) ? objectRows[objectIndex0] : null;
            if (!objRow || typeof objRow !== 'object') return null;

            const param2Raw = (operand.param2 !== undefined && operand.param2 !== null) ? String(operand.param2).trim() : '';
            const wavelength = (param2Raw === '')
                ? this.getPrimaryWavelengthFromSourceRows(sourceRows)
                : this.getSystemWavelengthFromOperandOrPrimary({ ...operand, param1: operand?.param2 }, sourceRows);

            const resp = await ipcMod.runNativeChiefRayAngle({
                opticalSystemRows: opticalSystemData,
                sourceRows: __cooptBuildPrimaryOnlySourceRows(sourceRows, wavelength),
                objectRows: [objRow],
            });
            this.executionOwner?.response('Chief ray', resp);

            this.stampRequirementBackend('cra', {
                backend: String(resp?.backend || 'unknown'),
                route: 'ipc-wrapper',
                operand: 'CRA_DEG',
                configId: operand?.configId ?? '',
                objectIndex0,
                wavelength,
            });

            const value = Number(resp?.chiefRayAngleDeg);
            return Number.isFinite(value) ? value : null;
        } catch {
            return null;
        }
    }

    async calculateChiefRayAngleDegViaRenderAsync(operand: any, opticalSystemData: any[]): Promise<number | null> {
        try {
            const calculator = (window as any)?.__cooptCalculateRenderChiefAngleDegForRequirement
                || (window as any)?.opener?.__cooptCalculateRenderChiefAngleDegForRequirement;
            if (typeof calculator === 'function') {
                const { source: sourceRows, object: objectRows } = this.getConfigTablesByConfigId(operand.configId);
                const param1Raw = (operand.param1 !== undefined && operand.param1 !== null) ? String(operand.param1).trim() : '';
                const objectIndex1 = (param1Raw === '') ? 1 : Math.max(1, Math.floor(Number(param1Raw)));
                const objectIndex0 = objectIndex1 - 1;
                const param4Raw = (operand.param4 !== undefined && operand.param4 !== null) ? String(operand.param4).trim() : '';
                const rayCount = (param4Raw === '') ? 51 : Math.floor(Number(param4Raw));
                const response = await calculator({
                    opticalSystemRows: opticalSystemData,
                    objectRows,
                    sourceRows,
                    objectIndex0,
                    rayCount: Number.isFinite(rayCount) && rayCount > 0 ? rayCount : 51,
                });
                const angle = Number(response?.angleDeg);
                if (response?.ok === true && Number.isFinite(angle)) {
                    return angle;
                }
            }
        } catch (_) {}
        return this.calculateChiefRayAngleDegViaRenderCrossBeam(operand, opticalSystemData);
    }

    calculateChiefRayAngleDegViaRenderCrossBeam(operand: any, opticalSystemData: any[]): number | null {
        try {
            if (!Array.isArray(opticalSystemData) || opticalSystemData.length === 0) return null;

            const { source: sourceRows, object: objectRows } = this.getConfigTablesByConfigId(operand.configId);

            const param1Raw = (operand.param1 !== undefined && operand.param1 !== null) ? String(operand.param1).trim() : '';
            const objectIndex1 = (param1Raw === '') ? 1 : Math.max(1, Math.floor(Number(param1Raw)));
            const objectIndex0 = objectIndex1 - 1;
            const objRow = Array.isArray(objectRows) ? objectRows[objectIndex0] : null;
            if (!objRow || typeof objRow !== 'object') return null;

            const param2Raw = (operand.param2 !== undefined && operand.param2 !== null) ? String(operand.param2).trim() : '';
            const wavelength = (param2Raw === '')
                ? this.getPrimaryWavelengthFromSourceRows(sourceRows)
                : this.getSystemWavelengthFromOperandOrPrimary({ ...operand, param1: operand?.param2 }, sourceRows);

            const param4Raw = (operand.param4 !== undefined && operand.param4 !== null) ? String(operand.param4).trim() : '';
            let rayCount = (param4Raw === '') ? 51 : Math.floor(Number(param4Raw));
            if (!Number.isFinite(rayCount) || rayCount < 1) rayCount = 51;


            const imageSurfaceIndex = opticalSystemData.findIndex((row: any) => {
                const raw = row?.['object type'] ?? row?.object ?? row?.Object ?? row?.type ?? '';
                const normalized = String(raw ?? '').trim().toLowerCase().replace(/[\s_-]+/g, '');
                return normalized === 'image' || normalized.startsWith('image');
            });
            const targetSurfaceIndex = imageSurfaceIndex >= 0 ? imageSurfaceIndex : Math.max(0, opticalSystemData.length - 1);

            const isCoordTransRow = (row: any) => {
                const st = String(row?.surfType ?? row?.['surf type'] ?? row?.surface_type ?? '').trim().toLowerCase();
                return st === 'coord trans' || st === 'coordinate break' || st === 'coordtrans' || st === 'coordinatebreak' || st === 'ct';
            };
            const isObjectRow = (row: any) => {
                const raw = row?.['object type'] ?? row?.object ?? row?.Object ?? '';
                return String(raw ?? '').trim().toLowerCase() === 'object';
            };
            const isGapRow = (row: any) => String(row?.elementKind ?? '').trim() === 'Gap';
            const isThinLensBackRow = (row: any) => {
                const blockType = String(row?.elementKind ?? '').trim().toLowerCase();
                if (blockType !== 'thinlens' && blockType !== 'paraxial') return false;
                return String(row?.surfaceRole ?? '').trim().toLowerCase() === 'back';
            };
            const imagePathPointIndex = (() => {
                if (imageSurfaceIndex < 0) return null;
                let count = 0;
                for (let index = 0; index <= imageSurfaceIndex; index += 1) {
                    const row = opticalSystemData[index];
                    if (isCoordTransRow(row) || isObjectRow(row) || isGapRow(row) || isThinLensBackRow(row)) continue;
                    count += 1;
                }
                return count > 0 ? count : null;
            })();

            const conjugateType = detectConjugateType(opticalSystemData) === 'finite' ? 'finite' : 'infinite';
            const rowPosRaw = String(objRow?.position ?? objRow?.fieldType ?? objRow?.type ?? '').trim().toLowerCase();
            const getImageHeightTargetForRequirement = (row: any): { x: number; y: number } | null => {
                const positionNorm = String(row?.position ?? '')
                    .trim()
                    .toLowerCase()
                    .replace(/[\s_-]+/g, '');
                const effectivePositionNorm = String(row?.__cooptEffectivePosition ?? '')
                    .trim()
                    .toLowerCase()
                    .replace(/[\s_-]+/g, '');
                const isRawImageHeightRow = positionNorm === 'imageheight' && !effectivePositionNorm;
                const tableX = Number(row?.xHeightAngle);
                const tableY = Number(row?.yHeightAngle);
                if (isRawImageHeightRow && Number.isFinite(tableX) && Number.isFinite(tableY)) {
                    return { x: tableX, y: tableY };
                }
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
            };
            const imageHeightTarget = getImageHeightTargetForRequirement(objRow);
            const imageHeightAxis: 'YZ' | 'XZ' | 'BOTH' = imageHeightTarget
                ? (Math.abs(Number(imageHeightTarget.y)) >= Math.abs(Number(imageHeightTarget.x)) ? 'YZ' : 'XZ')
                : 'BOTH';
            const scopedImageHeightRow = imageHeightTarget
                ? {
                    ...objRow,
                    __cooptCrossSectionAxis: imageHeightAxis,
                    __cooptOriginalImageHeightTarget: objRow?.__cooptOriginalImageHeightTarget ?? imageHeightTarget,
                }
                : objRow;
            const resolvedObjectRow = rowPosRaw.includes('imageheight')
                ? (() => {
                    try {
                        return convertImageHeightToEffectiveObject(
                            scopedImageHeightRow,
                            opticalSystemData,
                            wavelength,
                            conjugateType,
                            {
                                skipTsValidation: true,
                                validationTraceBackend: 'rust',
                                disableSolveCache: true,
                                disableWarmStartCache: true,
                            }
                        ) || objRow;
                    } catch {
                        return objRow;
                    }
                })()
                : objRow;

            const toNum = (v: any) => {
                const n = Number(v);
                return Number.isFinite(n) ? n : 0;
            };

            const collectChief3DFromRays = (rays: any[], targetObjectIndex: number): number | null => {
                if (!Array.isArray(rays) || rays.length === 0) return null;
                let maxChief3D = Number.NEGATIVE_INFINITY;
                const pickPath = (ray: any): any[] | null => {
                    const candidatePaths = [ray?.rayPath, ray?.rayPathToTarget, ray?.path, ray?.originalRay?.rayPath];
                    for (const candidate of candidatePaths) {
                        if (Array.isArray(candidate) && candidate.length >= 2) return candidate;
                    }
                    return null;
                };

                for (const ray of rays) {
                    const rayObjectIndexRaw = Number(ray?.objectIndex ?? ray?.originalRay?.objectIndex);
                    const rayObjectIndex = Number.isFinite(rayObjectIndexRaw) ? Math.max(0, Math.floor(rayObjectIndexRaw)) : 0;
                    if (rayObjectIndex !== targetObjectIndex) continue;

                    const typeLabel = String(ray?.originalRay?.type ?? ray?.type ?? '').trim().toLowerCase();
                    if (!typeLabel.includes('chief')) continue;
                    const path = pickPath(ray);
                    if (!Array.isArray(path) || path.length < 2) continue;

                    let p0 = path[path.length - 2];
                    let p1 = path[path.length - 1];
                    if (imagePathPointIndex !== null) {
                        if (imagePathPointIndex >= 1 && imagePathPointIndex < path.length) {
                            p1 = path[imagePathPointIndex];
                            p0 = path[imagePathPointIndex - 1];
                        } else if (imageSurfaceIndex >= 0) {
                            for (let index = path.length - 1; index >= 1; index -= 1) {
                                const pointSurfaceIndex = Number(path[index]?.surfaceIndex ?? path[index]?.surface ?? path[index]?.surfaceIdx);
                                if (Number.isInteger(pointSurfaceIndex) && pointSurfaceIndex === imageSurfaceIndex) {
                                    p1 = path[index];
                                    p0 = path[index - 1];
                                    break;
                                }
                            }
                        }
                    }

                    const dx = Number(p1?.x) - Number(p0?.x);
                    const dy = Number(p1?.y) - Number(p0?.y);
                    const dz = Number(p1?.z) - Number(p0?.z);
                    const norm = Math.hypot(dx, dy, dz);
                    if (!(Number.isFinite(norm) && norm > 1e-12)) continue;
                    const ux = dx / norm;
                    const uy = dy / norm;
                    const uz = dz / norm;
                    const angleDeg = rustChiefAngle(ux, uy, uz) ?? Math.atan2(Math.hypot(ux, uy), Math.abs(uz)) * 180 / Math.PI;
                    if (Number.isFinite(angleDeg)) {
                        maxChief3D = Math.max(maxChief3D, Math.abs(angleDeg));
                    }
                }

                return Number.isFinite(maxChief3D) ? maxChief3D : null;
            };

            if (imageHeightTarget) {
                const crossType: 'vertical' | 'horizontal' | 'both' = imageHeightAxis === 'YZ' ? 'vertical' : (imageHeightAxis === 'XZ' ? 'horizontal' : 'both');
                const exactOptions = {
                    pattern: imageHeightAxis === 'BOTH' ? 'annular' as const : 'grid' as const,
                    wavelengthUm: wavelength,
                    conjugateType: conjugateType as 'finite' | 'infinite',
                    pupilScale: 1,
                    aimThroughStop: true,
                    useChiefRayAnalysis: true,
                    allowStopBasedOriginSolve: true,
                    originSolveTraceBackend: 'rust' as const,
                    imageHeightValidationTraceBackend: 'rust' as const,
                    targetSurfaceIndex,
                    disableCrossExtent: true,
                    crossType,
                    exactCrossBeamSampling: true,
                    displayAxisAlignedSampling: true,
                    preserveChiefNormalEmissionPlane: true,
                };
                const chiefOnlyRayStarts = generateRayStartPointsForObject(
                    resolvedObjectRow,
                    opticalSystemData,
                    1,
                    null,
                    exactOptions,
                );
                const fallbackChiefStart = Array.isArray(chiefOnlyRayStarts) ? chiefOnlyRayStarts[0] : null;
                const chiefOrigin = resolvedObjectRow?.__cooptImageHeightSolve?.chiefRay?.origin;
                const chiefDir = resolvedObjectRow?.__cooptImageHeightSolve?.chiefRay?.dir;
                const ox = Number(chiefOrigin?.x);
                const oy = Number(chiefOrigin?.y);
                const oz = Number(chiefOrigin?.z);
                const vx = Number(chiefDir?.x);
                const vy = Number(chiefDir?.y);
                const vz = Number(chiefDir?.z);
                const chiefStart = [ox, oy, oz, vx, vy, vz].every(Number.isFinite)
                    ? {
                        ...(fallbackChiefStart && typeof fallbackChiefStart === 'object' ? fallbackChiefStart : {}),
                        startP: { x: ox, y: oy, z: oz },
                        dir: { x: vx, y: vy, z: vz },
                    }
                    : fallbackChiefStart;
                if (chiefStart?.startP && chiefStart?.dir) {
                    const traceOptions = {
                        allowNonStrict: true,
                        useRustWasm: true,
                        requireRustWasm: true,
                        disableWasmRayTracing: false,
                        __renderImageHeightRustPreferred: true,
                    };
                    const rayPath = traceRay(
                        opticalSystemData,
                        { pos: chiefStart.startP, dir: chiefStart.dir, wavelength },
                        1.0,
                        null,
                        targetSurfaceIndex,
                        traceOptions,
                    );
                    const exactAngle = collectChief3DFromRays([{ rayPath, objectIndex: objectIndex0, type: 'chief' }], objectIndex0);
                    if (Number.isFinite(exactAngle as any)) {
                        return Number(exactAngle);
                    }
                }
            }

            let rays: any[] = [];
            const isImageHeightObjectRowForRequirement = (row: any): boolean => {
                const posNorm = String(row?.position ?? row?.fieldType ?? row?.type ?? '').trim().toLowerCase().replace(/[\s_-]+/g, '');
                const storedTarget = row?.__cooptImageHeightTarget;
                return posNorm.includes('imageheight') || !!(
                    storedTarget
                    && Number.isFinite(Number(storedTarget.x))
                    && Number.isFinite(Number(storedTarget.y))
                );
            };
            const crossBeamObjectRows = Array.isArray(objectRows)
                ? objectRows
                    .map((row: any, index: number) => ({
                        ...(row && typeof row === 'object' ? row : {}),
                        objectIndex: Number.isFinite(Number(row?.objectIndex)) ? Number(row.objectIndex) : index,
                    }))
                    .filter((row: any) => !isImageHeightObjectRowForRequirement(row))
                : [];
            if (conjugateType === 'infinite') {
                const objectAngles = crossBeamObjectRows.map((row: any) => ({
                    x: toNum(row?.xHeightAngle ?? row?.x),
                    y: toNum(row?.yHeightAngle ?? row?.y),
                    objectIndex: Number.isFinite(Number(row?.objectIndex)) ? Number(row.objectIndex) : 0,
                }));
                if (objectAngles.length === 0) return null;
                const result: any = generateInfiniteSystemCrossBeam(opticalSystemData, objectAngles, {
                    rayCount,
                    debugMode: false,
                    wavelength,
                    useRustWasm: true,
                    crossType: 'both',
                    targetSurfaceIndex,
                    angleUnit: 'deg',
                    chiefZ: -20,
                });
                const objectResults = Array.isArray(result?.objectResults)
                    ? result.objectResults
                    : (Array.isArray(result?.results) ? result.results : []);
                for (const entry of objectResults) {
                    const traced = Array.isArray(entry?.tracedRays) ? entry.tracedRays : (Array.isArray(entry?.rays) ? entry.rays : []);
                    rays.push(...traced);
                }
                if (rays.length === 0 && Array.isArray(result?.allTracedRays)) rays = result.allTracedRays;
                if (rays.length === 0 && Array.isArray(result?.tracedRays)) rays = result.tracedRays;
                if (rays.length === 0 && Array.isArray(result)) rays = result;
            } else {
                const allObjectPositions = crossBeamObjectRows.map((row: any) => ({
                    x: toNum(row?.xHeightAngle ?? row?.x ?? row?.height ?? row?.heightX),
                    y: toNum(row?.yHeightAngle ?? row?.y ?? row?.height ?? row?.heightY),
                    z: 0,
                    objectIndex: Number.isFinite(Number(row?.objectIndex)) ? Number(row.objectIndex) : 0,
                }));
                if (allObjectPositions.length === 0) return null;
                const result: any = generateCrossBeam(opticalSystemData, allObjectPositions, {
                    rayCount,
                    debugMode: false,
                    wavelength,
                    useRustWasm: true,
                    crossType: 'both',
                });
                if (Array.isArray(result?.allTracedRays)) rays = result.allTracedRays;
                else if (Array.isArray(result?.tracedRays)) rays = result.tracedRays;
                else if (Array.isArray(result)) rays = result;
            }

            const renderChiefDeg = collectChief3DFromRays(rays, objectIndex0);
            return Number.isFinite(renderChiefDeg as any) ? Number(renderChiefDeg) : null;
        } catch {
            return null;
        }
    }

    async calculatePrimarySystemMetricViaNativeAsync(operand: any, opticalSystemData: any[], key: string): Promise<number | null> {
        try {
            const normalizedKey = String(key ?? '').trim().toUpperCase();
            const supported = new Set([
                'FL', 'EFL', 'BFL', 'IMD', 'OBJD', 'TSL',
                'BEXP', 'EXPD', 'EXPP', 'ENPD', 'ENPP', 'ENPM',
                'PMAG', 'FNO_OBJ', 'FNO_IMG', 'FNO_WRK', 'NA_OBJ', 'NA_IMG',
            ]);
            if (!supported.has(normalizedKey)) return null;
            if (!Array.isArray(opticalSystemData) || opticalSystemData.length === 0) return null;

            const axis = this.getParaxialAxisSelectionForOperand(operand, normalizedKey);
            if (axis === 'X') return null;

            const ipcMod = await import('../../src/desktop/ipc/client.ts');
            if (!ipcMod || typeof ipcMod.runNativeParaxialMetrics !== 'function') {
                return null;
            }

            const { source: sourceRows, object: objectRows } = this.getConfigTablesByConfigId(operand?.configId);
            const wavelength = this.getSystemWavelengthFromOperandOrPrimary(operand, sourceRows);
            const cfgKey = operand?.configId ? String(operand.configId) : 'active';
            const cacheKey = `primary-metrics-native:${cfgKey}:wl=${wavelength}`;
            const cached = this._runtimeCache ? this._runtimeCache.get(cacheKey) : null;
            let metrics = cached;
            if (!metrics) {
                const resp = await ipcMod.runNativeParaxialMetrics({
                    opticalSystemRows: opticalSystemData,
                    sourceRows: __cooptBuildPrimaryOnlySourceRows(sourceRows, wavelength),
                    objectRows,
                });
                this.executionOwner?.response('Paraxial calculation', resp);
                metrics = (resp && typeof resp.metrics === 'object' && resp.metrics)
                    ? resp.metrics
                    : null;
                if (!metrics) return null;
                this.stampRequirementBackend('paraxial', {
                    backend: String(resp?.backend || 'unknown'),
                    route: 'ipc-wrapper',
                    operand: normalizedKey,
                    configId: operand?.configId ?? '',
                    wavelength,
                });
                if (this._runtimeCache) this._runtimeCache.set(cacheKey, metrics);
            }

            const value = Number(metrics?.[normalizedKey]);
            return Number.isFinite(value) ? value : null;
        } catch {
            return null;
        }
    }

    async calculateMtfRequirementAsync(operand: any, opticalSystemData: any[]): Promise<number> {
        if (!Array.isArray(opticalSystemData) || opticalSystemData.length === 0) return 0;

        const { source: sourceRows, object: objectRows } = this.getConfigTablesByConfigId(operand?.configId);
        if (String(operand?.param1 ?? '').trim().toUpperCase() === 'ALL_WEIGHTED'
            || /^geometric/i.test(String(operand?.param3 ?? ''))) {
            // Sum the complex transfers at a common detector position before taking the modulus.
            const {evaluateTransfer, operandTransferRequest, operandMtfValue} = await import('../../evaluation/pupil-transfer');
            const fast = w.__cooptMeritFastMode;
            const primary = this.getSystemWavelengthFromOperandOrPrimary(operand, sourceRows);
            const request = operandTransferRequest(operand, opticalSystemData, sourceRows, objectRows, primary,
                fast?.enabled ? fast.mtfSamplingSize : undefined);
            const result = await evaluateTransfer(request);
            return operandMtfValue(operand, result.tangential.mtf[0], result.sagittal.mtf[0]);
        }
        const wavelength = this.getSystemWavelengthFromOperandOrPrimary(operand, sourceRows);
        const objectIndex = Math.max(0, Math.floor(Number(operand?.param2 || 1)) - 1);
        const objectOverride = Array.isArray(objectRows) ? objectRows[objectIndex] : null;
        if (!objectOverride) return 0;

        const operandType = String(operand?.operand ?? '').trim().toUpperCase();
        const mtfTypeRaw = operandType === 'MTFT' || operandType === 'MTFS' || operandType === 'MTFA'
            ? operandType
            : String(operand?.param3 ?? 'MTFA').trim().toUpperCase();
        const mtfType = mtfTypeRaw === 'MTFT' || mtfTypeRaw === 'MTFS' ? mtfTypeRaw : 'MTFA';
        const frequency = Math.max(0, Number(operand?.param4) || 10);
        const requestedSampling = Math.floor(Number(operand?.param5) || 32);
        const samplingOptions = new Set([16, 32, 64, 128, 256, 512, 1024, 2048, 4096]);
        const configuredSampling = samplingOptions.has(requestedSampling) ? requestedSampling : 32;
        const meritFast = (typeof globalThis !== 'undefined' && w.__cooptMeritFastMode) || null;
        const fastSampling = Math.floor(Number(meritFast?.mtfSamplingSize));
        const sampling = meritFast?.enabled === true && samplingOptions.has(fastSampling)
            ? Math.max(16, fastSampling)
            : Math.max(16, configuredSampling);
        const scenarioId = (() => {
            try {
                return String((w as any).__cooptScenarioOverride?.[String(operand?.configId ?? '')] ?? '');
            } catch (_) {
                return '';
            }
        })();
        const objectSignature = JSON.stringify(objectOverride);
        const cacheKey = [
            'mtf-requirement',
            String(operand?.configId ?? ''),
            scenarioId,
            wavelength,
            objectIndex,
            objectSignature,
            frequency,
            sampling,
        ].join(':');
        let metrics = this._runtimeCache ? this._runtimeCache.get(cacheKey) : null;
        if (!metrics) {
            metrics = (async () => {
                const result = await showMTFDiagram({
                    wavelengthMicrons: wavelength,
                    objectIndex,
                    objectOverride,
                    opticalSystemRowsOverride: opticalSystemData,
                    maxFrequencyLpmm: frequency,
                    targetFrequencyLpmm: frequency,
                    samplingSize: sampling,
                    skipPlot: true,
                    showDiffractionLimit: false,
                    fastSampleOnly: true,
                });
                const traces = Array.isArray(result?.traces) ? result.traces : [];
                const tangentialTrace = traces.find((trace: any) => /tangential|meridional/i.test(String(trace?.name ?? '')));
                const sagittalTrace = traces.find((trace: any) => /sagittal/i.test(String(trace?.name ?? '')));
                return {
                    tangential: Number(tangentialTrace?.y?.[0]),
                    sagittal: Number(sagittalTrace?.y?.[0]),
                };
            })();
            if (this._runtimeCache) this._runtimeCache.set(cacheKey, metrics);
        }
        metrics = await metrics;
        const tangential = Number(metrics?.tangential);
        const sagittal = Number(metrics?.sagittal);
        const value = rustMtf(mtfType, tangential, sagittal);
        if (value !== null) return Number.isFinite(value) ? value : 1e9;

        if (mtfType === 'MTFT') return Number.isFinite(tangential) ? tangential : 0;
        if (mtfType === 'MTFS') return Number.isFinite(sagittal) ? sagittal : 0;
        if (Number.isFinite(tangential) && Number.isFinite(sagittal)) return 0.5 * (tangential + sagittal);
        if (Number.isFinite(tangential)) return tangential;
        if (Number.isFinite(sagittal)) return sagittal;
        return 0;
    }

    async calculateSeidelTotalViaNativeAsync(operand: any, opticalSystemData: any[], key: string): Promise<number | null> {
        try {
            const normalizedKey = String(key ?? '').trim().toUpperCase();
            const supported = new Set([
                'TOT3_SPH', 'TOT3_COMA', 'TOT3_ASTI', 'TOT3_FCUR',
                'TOT3_DIST', 'TOT3_PETZ', 'TOT_LCA', 'TOT_TCA',
            ]);
            if (!supported.has(normalizedKey)) return null;
            if (!Array.isArray(opticalSystemData) || opticalSystemData.length < 2) return null;

            const ipcMod = await import('../../src/desktop/ipc/client.ts');
            if (!ipcMod || typeof ipcMod.runNativeSeidel !== 'function') {
                return null;
            }

            const { source: sourceRows, object: objectRows } = this.getConfigTablesByConfigId(operand?.configId);
            const modeRaw = (operand?.param2 !== undefined && operand?.param2 !== null) ? String(operand.param2).trim() : '';
            const afocal = modeRaw === '1';
            const refFLRaw = (operand?.param4 !== undefined && operand?.param4 !== null) ? String(operand.param4).trim() : '';
            const refFLNum = (refFLRaw === '') ? NaN : Number(refFLRaw);
            const primaryWavelength = this.getPrimaryWavelengthFromSourceRows(sourceRows);
            const param1Raw = (operand?.param1 !== undefined && operand?.param1 !== null) ? String(operand.param1).trim() : '';
            const selectedWavelength = (param1Raw === '')
                ? primaryWavelength
                : this.getSystemWavelengthFromOperandOrPrimary(operand, sourceRows);
            const chromatic = normalizedKey === 'TOT_LCA' || normalizedKey === 'TOT_TCA';
            const referenceWavelengthUm = chromatic ? primaryWavelength : selectedWavelength;
            if (chromatic && !afocal) {
                // An unpowered start prescription cannot be normalized by its focal length.
                // Use the same validity check as the analytical Seidel evaluation.
                const focal = calculateFocalLength(opticalSystemData, primaryWavelength);
                const f = typeof focal === 'object' && focal ? focal.average : focal;
                if (!Number.isFinite(f) || Math.abs(Number(f)) < 1e-10) return null;
                if (refFLNum > 0) return null; // explicit normalization is handled by the analytical path
            }

            const cfgKey = operand?.configId ? String(operand.configId) : 'active';
            const cacheKey = `seidel-native:${cfgKey}:mode=${afocal ? 'afocal' : 'imaging'}:wl=${referenceWavelengthUm}:refFL=${Number.isFinite(refFLNum) && refFLNum !== 0 ? refFLNum : 'auto'}`;
            const cached = this._runtimeCache ? this._runtimeCache.get(cacheKey) : null;
            let response = cached;
            if (!response) {
                response = await ipcMod.runNativeSeidel({
                    opticalSystemRows: opticalSystemData,
                    sourceRows: __cooptBuildPrimaryOnlySourceRows(sourceRows, referenceWavelengthUm),
                    objectRows,
                    afocal,
                    referenceWavelengthUm: Number.isFinite(referenceWavelengthUm) ? referenceWavelengthUm : undefined,
                });
                this.executionOwner?.response('Seidel coefficients', response);
                if (!response || typeof response !== 'object') return null;
                this.stampRequirementBackend('seidel', {
                    backend: String((response as any)?.backend || 'unknown'),
                    route: 'ipc-wrapper',
                    operand: normalizedKey,
                    configId: operand?.configId ?? '',
                    wavelengthUm: referenceWavelengthUm,
                    afocal,
                });
                if (this._runtimeCache) this._runtimeCache.set(cacheKey, response);
            }

            const totals = (response as any)?.totals;
            const coeffs = Array.isArray((response as any)?.surfaceCoefficients) ? (response as any).surfaceCoefficients : [];
            const scope = this.resolveMeritScopeSelection(operand?.param3, opticalSystemData, operand?.configId);
            const selectedSurfaceIds = scope.kind === 'subsystem' ? scope.ids : null;

            const fieldKey = normalizedKey === 'TOT3_SPH' ? 'I'
                : normalizedKey === 'TOT3_COMA' ? 'II'
                : normalizedKey === 'TOT3_ASTI' ? 'III'
                : normalizedKey === 'TOT3_PETZ' ? 'P'
                : normalizedKey === 'TOT3_FCUR' ? 'IV'
                : normalizedKey === 'TOT3_DIST' ? 'V'
                : normalizedKey === 'TOT_LCA' ? 'LCA'
                : 'TCA';

            let value = NaN;
            if (scope.kind === 'total') {
                value = Number(totals?.[fieldKey]);
            } else if (scope.kind === 'surface') {
                const selectedSurface = Number(scope.surface);
                const coeff = coeffs.find((entry: any) => {
                    if (!entry) return false;
                    const surfaceIndex = Number(entry.surfaceIndex);
                    const surfaceId = Number(opticalSystemData?.[surfaceIndex]?.id);
                    return surfaceId === selectedSurface || surfaceIndex === selectedSurface;
                });
                value = coeff ? Number(coeff[fieldKey]) : NaN;
            } else if ((scope.kind === 'subsystem') && selectedSurfaceIds && selectedSurfaceIds.size > 0) {
                const selected: number[] = [];
                for (const coeff of coeffs) {
                    if (!coeff) continue;
                    const surfaceIndex = Number(coeff.surfaceIndex);
                    const surfaceId = Number(opticalSystemData?.[surfaceIndex]?.id);
                    if (!(selectedSurfaceIds.has(surfaceId) || selectedSurfaceIds.has(surfaceIndex))) continue;
                    const coeffValue = Number(coeff[fieldKey]);
                    if (!Number.isFinite(coeffValue)) continue;
                    selected.push(coeffValue);
                }
                value = rustSeidelSum(normalizedKey,selected);
            }

            return Number.isFinite(value) ? value : null;
        } catch {
            return null;
        }
    }

    calculateSpotSizeUm(operand: any, opticalSystemData: any[], options: any = {}): number {
        if (this.usesSurfaceSpot(opticalSystemData,operand)) return this.surfaceSpot(operand, opticalSystemData, options).value;
        const getLastRayTraceFailureForThisEval = () => {
            try {
                if (typeof window === 'undefined') return null;
                const f = w.__lastRayTraceFailure;
                if (!f || typeof f !== 'object') return null;
                const ts = Number(f.evaluationTimestamp);
                if (!Number.isFinite(ts)) return null;
                const now = Date.now();
                if (now - ts > 5000) return null;
                return f;
            } catch {
                return null;
            }
        };

        const stampSpotDebug = (partial: any) => {
            try {
                if (typeof window === 'undefined') return;
                if (!w.__cooptLastSpotSizeDebug) {
                    w.__cooptLastSpotSizeDebug = {};
                }
                Object.assign(w.__cooptLastSpotSizeDebug, partial);
            } catch (_) {}
        };

        try {
            stampSpotDebug({
                ok: false,
                reason: 'started',
                at: new Date().toISOString(),
                operand: operand.operand,
                configId: operand.configId,
                param1: operand.param1,
                param2: operand.param2,
                param3: operand.param3,
                param4: operand.param4,
                impl: null,
                pattern: options.pattern,
                useUiDefaults: options.useUiDefaults,
                useUiTables: options.useUiTables,
                targetSurfaceIndex: null,
                rayCountRequested: null,
                rayStartsGenerated: null,
                hits: null,
                wavelength: null,
                fastModeEnabled: null,
                apertureLimitMm: null,
                retryRayCount: null,
                retryApertureLimitMm: null,
                retryHits: null,
                earlyAbortReason: null,
                resultUm: null
            });
        } catch (_) {}

        try {
            if (!Array.isArray(opticalSystemData) || opticalSystemData.length === 0) {
                stampSpotDebug({ ok: false, reason: 'no-optical-data', resultUm: 1e9 });
                return 1e9;
            }

            const useUiDefaults = (options.useUiDefaults !== undefined) ? options.useUiDefaults : true;

            const { source: sourceRows, object: objectRows } = this.getConfigTablesByConfigId(operand.configId, {
                preferConfigTables: !useUiDefaults
            });
            const param1Raw = (operand.param1 !== undefined && operand.param1 !== null) ? String(operand.param1).trim() : '';
            let wavelength: number;
            try {
                wavelength = (param1Raw === '')
                    ? this.getPrimaryWavelengthFromSourceRows(sourceRows)
                    : this.getSystemWavelengthFromOperandOrPrimary(operand, sourceRows);
            } catch (err) {
                stampSpotDebug({ ok: false, reason: 'wavelength-error', resultUm: 1e9 });
                return 1e9;
            }

            const param2Raw = (operand.param2 !== undefined && operand.param2 !== null) ? String(operand.param2).trim() : '';
            const objectIndex1 = (param2Raw === '') ? 1 : Math.max(1, Math.floor(Number(param2Raw)));
            const objectIndex0 = objectIndex1 - 1;

            const param3Raw = (operand.param3 !== undefined && operand.param3 !== null) ? String(operand.param3).trim().toLowerCase() : '';
            const metric = (param3Raw === 'diameter' || param3Raw === 'dia') ? 'diameter' : 'rms';

            // param5: Target surface number (1-based), empty = image surface
            const param5Raw = (operand.param5 !== undefined && operand.param5 !== null) ? String(operand.param5).trim() : '';
            let targetSurfaceNumber1: number | null = null;
            if (param5Raw !== '') {
                const parsed = Math.floor(Number(param5Raw));
                if (Number.isFinite(parsed) && parsed > 0) {
                    targetSurfaceNumber1 = parsed;
                }
            }

            const param4Raw = (operand.param4 !== undefined && operand.param4 !== null) ? String(operand.param4).trim() : '';
            const defaultRayCount = options.pattern === 'annular' ? 101 : 501;
            let rayCount = (param4Raw === '') ? defaultRayCount : Math.floor(Number(param4Raw));
            if (!Number.isFinite(rayCount) || rayCount < 1) rayCount = defaultRayCount;


            const useUiTables = (options.useUiTables !== undefined) ? options.useUiTables : useUiDefaults;

            const meritFast = (typeof globalThis !== 'undefined' && w.__cooptMeritFastMode) || null;
            const fastModeEnabled = !!(meritFast && typeof meritFast === 'object');

            if (meritFast?.enabled === true) {
                const fastRayCount = Math.floor(Number(meritFast.spotRayCount));
                if (Number.isFinite(fastRayCount) && fastRayCount > 0) {
                    rayCount = fastRayCount;
                }
            }

            const rayCountOverride = options.rayCountOverride;
            if (Number.isFinite(rayCountOverride) && rayCountOverride > 0) {
                rayCount = Math.floor(rayCountOverride);
            }

            const imageSurfaceIndex = (() => {
                for (let i = opticalSystemData.length - 1; i >= 0; i--) {
                    const row = opticalSystemData[i];
                    if (row && typeof row === 'object') {
                        const ot = String(row['object type'] || row.objectType || row.object || '').trim().toLowerCase();
                        if (ot === 'image') return i;
                    }
                }
                return opticalSystemData.length - 1;
            })();

            stampSpotDebug({ wavelength, fastModeEnabled, imageSurfaceIndex });

            const objRow = Array.isArray(objectRows) ? objectRows[objectIndex0] : null;
            try {
                if (typeof window !== 'undefined' && w.__cooptLastSpotSizeDebug && typeof w.__cooptLastSpotSizeDebug === 'object') {
                    const src0 = Array.isArray(sourceRows) ? sourceRows[0] : null;
                    const primary = Array.isArray(sourceRows)
                        ? (sourceRows.find((r: any) => r && r.primary && String(r.primary).toLowerCase().includes('primary')) || sourceRows[0])
                        : null;
                    w.__cooptLastSpotSizeDebug.objectRowSummary = objRow ? {
                        id: objRow.id,
                        position: objRow.position,
                        x: objRow.x,
                        y: objRow.y,
                        z: objRow.z,
                        angle: objRow.angle,
                        xHeightAngle: objRow.xHeightAngle,
                        yHeightAngle: objRow.yHeightAngle,
                        objectX: objRow['object x'],
                        objectY: objRow['object y']
                    } : null;
                    w.__cooptLastSpotSizeDebug.sourceRow0Summary = src0 ? { wavelength: src0.wavelength, primary: src0.primary } : null;
                    w.__cooptLastSpotSizeDebug.primarySourceRowSummary = primary ? { wavelength: primary.wavelength, primary: primary.primary } : null;
                }
            } catch (_) {}
            if (!objRow || typeof objRow !== 'object') {
                stampSpotDebug({ ok: false, reason: 'no-object-row', resultUm: 1e9 });
                return 1e9;
            }

            const fieldSetting = toFieldSettingFromObjectRow(objRow, objectIndex0, opticalSystemData, wavelength);

            // Always use spot-diagram path, but control UI settings usage
            stampSpotDebug({ impl: 'spot-diagram', useUiDefaults });

            const isOperandActiveConfig = (() => {
                try {
                    const systemConfig = tryLoadSystemConfigurations() || {};
                    const activeConfigId = (systemConfig?.activeConfigId !== undefined && systemConfig?.activeConfigId !== null)
                        ? String(systemConfig.activeConfigId)
                        : '';
                    const operandConfigId = (operand.configId !== undefined && operand.configId !== null)
                        ? String(operand.configId)
                        : '';
                    return activeConfigId && operandConfigId && activeConfigId === operandConfigId;
                } catch {
                    return false;
                }
            })();

            const isCurrentOperand = !operand.configId || String(operand.configId).trim() === '';

            const hasOptOverride = (() => {
                try {
                    if (typeof globalThis === 'undefined') return false;
                    const g = globalThis as any;
                    return Array.isArray(g.__cooptOpticalSystemRowsOverride) && g.__cooptOpticalSystemRowsOverride.length > 0;
                } catch {
                    return false;
                }
            })();
            const forceOpticalSystemData = !!(options.forceOpticalSystemData || (hasOptOverride && !useUiDefaults));
            const useUiTablesEffective = !forceOpticalSystemData && (useUiTables || (!useUiDefaults && (isOperandActiveConfig || isCurrentOperand)));

            const getUiTableRowsForSpot = () => {
                if (useUiTablesEffective && (isOperandActiveConfig || isCurrentOperand)) {
                    try {
                        const tblOpt = getTableOpticalSystem();
                        const tblObj = getTableObject();
                        const tblSrc = getTableSource();
                        const optData = (tblOpt && typeof tblOpt.getData === 'function') ? tblOpt.getData()
                            : (Array.isArray(tblOpt) ? tblOpt : null);
                        const objData = (tblObj && typeof tblObj.getData === 'function') ? tblObj.getData()
                            : (Array.isArray(tblObj) ? tblObj : null);
                        const srcData = (tblSrc && typeof tblSrc.getData === 'function') ? tblSrc.getData()
                            : (Array.isArray(tblSrc) ? tblSrc : null);
                        if (Array.isArray(optData) && optData.length > 0) {
                            return {
                                optical: optData,
                                object: Array.isArray(objData) ? objData : [],
                                source: Array.isArray(srcData) ? srcData : []
                            };
                        }
                    } catch (_) {}
                }
                return null;
            };

            const uiTableRows = getUiTableRowsForSpot();

            const uiObjectSourceFallback = (() => {
                if (!options.forceOpticalSystemData && !uiTableRows && !useUiDefaults && (isOperandActiveConfig || isCurrentOperand)) {
                    try {
                        const objTbl = getTableObject();
                        const srcTbl = getTableSource();
                        const objData = (objTbl && typeof objTbl.getData === 'function') ? objTbl.getData()
                            : (Array.isArray(objTbl) ? objTbl : null);
                        const srcData = (srcTbl && typeof srcTbl.getData === 'function') ? srcTbl.getData()
                            : (Array.isArray(srcTbl) ? srcTbl : null);
                        if (Array.isArray(objData) || Array.isArray(srcData)) {
                            return {
                                object: Array.isArray(objData) ? objData : [],
                                source: Array.isArray(srcData) ? srcData : []
                            };
                        }
                    } catch (_) {}
                }
                return null;
            })();

            const uiOpticalFallback = (() => {
                if (!options.forceOpticalSystemData && !uiTableRows && !useUiDefaults && (isOperandActiveConfig || isCurrentOperand)) {
                    try {
                        const tbl = getTableOpticalSystem();
                        if (tbl && typeof tbl.getData === 'function') {
                            const data = tbl.getData();
                            return Array.isArray(data) ? data : null;
                        }
                        return Array.isArray(tbl) ? tbl : null;
                    } catch (_) { return null; }
                }
                return null;
            })();

            const overrideOpticalRows = (() => {
                try {
                    if (!forceOpticalSystemData || options.forceOpticalSystemData) return null;
                    if (typeof globalThis === 'undefined') return null;
                    const g = globalThis as any;
                    return Array.isArray(g.__cooptOpticalSystemRowsOverride) ? g.__cooptOpticalSystemRowsOverride : null;
                } catch {
                    return null;
                }
            })();

            const spotOpticalRows = uiTableRows
                ? uiTableRows.optical
                : (overrideOpticalRows || (Array.isArray(uiOpticalFallback) ? uiOpticalFallback : opticalSystemData));
            const spotObjectRowsForOperand = uiTableRows ? uiTableRows.object : (uiObjectSourceFallback?.object || objectRows);
            const spotSourceRowsForOperand = uiTableRows ? uiTableRows.source : (uiObjectSourceFallback?.source || sourceRows);

            try {
                const first3 = Array.isArray(spotOpticalRows)
                    ? spotOpticalRows.slice(0, 3).map((r: any) => ({
                        type: r['object type'] || r.objectType,
                        thickness: r.thickness,
                        radius: r.radius,
                        semiDiameter: r['semi diameter']
                    }))
                    : null;
                const last3 = Array.isArray(spotOpticalRows)
                    ? spotOpticalRows.slice(-3).map((r: any) => ({
                        type: r['object type'] || r.objectType,
                        thickness: r.thickness,
                        radius: r.radius,
                        semiDiameter: r['semi diameter']
                    }))
                    : null;
                stampSpotDebug({
                    spotOpticalRowsLength: Array.isArray(spotOpticalRows) ? spotOpticalRows.length : null,
                    spotOpticalRowsSource: uiTableRows
                        ? 'uiTableRows.optical'
                        : (uiOpticalFallback ? 'uiOpticalFallback' : 'opticalSystemData'),
                    spotObjectRowsSource: uiTableRows
                        ? 'uiTableRows.object'
                        : (uiObjectSourceFallback ? 'uiObjectSourceFallback' : 'objectRows'),
                    spotSourceRowsSource: uiTableRows
                        ? 'uiTableRows.source'
                        : (uiObjectSourceFallback ? 'uiObjectSourceFallback' : 'sourceRows'),
                    spotOpticalRowsPreview: { first3, last3 }
                });
            } catch (_) {}

            let obj2 = Array.isArray(spotObjectRowsForOperand) ? spotObjectRowsForOperand[objectIndex0] : null;
            if (!obj2 || typeof obj2 !== 'object') {
                const fallbackObj = Array.isArray(objectRows) ? objectRows[objectIndex0] : null;
                if (fallbackObj && typeof fallbackObj === 'object') {
                    obj2 = fallbackObj;
                }
            }
            if (!obj2 || typeof obj2 !== 'object') {
                stampSpotDebug({ ok: false, reason: 'no-object-row-ui', resultUm: 1e9 });
                return 1e9;
            }

            try {
                stampSpotDebug({
                    objectRowUsedSummary: obj2 ? {
                        id: obj2.id,
                        position: obj2.position,
                        x: obj2.x,
                        y: obj2.y,
                        z: obj2.z,
                        angle: obj2.angle,
                        xHeightAngle: obj2.xHeightAngle,
                        yHeightAngle: obj2.yHeightAngle,
                        objectX: obj2['object x'],
                        objectY: obj2['object y']
                    } : null
                });
            } catch (_) {}

            const lastSpotSettings = (() => {
                if (!useUiDefaults) return {};
                try {
                    return loadLastSpotSettings();
                } catch {
                    return {};
                }
            })();

            const forceSpotDiagramPrimary = !options.pattern || options.pattern === 'current';

            const resolveSurfaceIndexFromSurfaceId = (surfaceIdRaw: any, rows: any[]): number | null => {
                try {
                    const sid = Math.floor(Number(surfaceIdRaw));
                    if (!Number.isFinite(sid) || sid <= 0 || !Array.isArray(rows) || rows.length === 0) return null;

                    const opts = generateSurfaceOptions(rows);
                    const hit = Array.isArray(opts)
                        ? opts.find((o: any) => Number(o?.value) === sid || Number(o?.surfaceId) === sid)
                        : null;
                    if (hit && Number.isInteger(hit.rowIndex) && hit.rowIndex >= 0 && hit.rowIndex < rows.length) {
                        return hit.rowIndex;
                    }

                } catch (_) {}
                return null;
            };

            const uiSurfaceIndex = (() => {
                // If param5 is specified, use it as the target surface (1-based to 0-based)
                if (targetSurfaceNumber1 !== null) {
                    const resolved = resolveSurfaceIndexFromSurfaceId(targetSurfaceNumber1, spotOpticalRows);
                    if (resolved !== null) {
                        return resolved;
                    }
                }
                // Otherwise, use UI settings only if useUiDefaults is true
                if (!useUiDefaults) return null;
                
                const idx = Number(lastSpotSettings.surfaceRowIndex);
                if (Number.isFinite(idx) && idx >= 0) return idx;
                const sel = document.getElementById('surface-number-select') as HTMLSelectElement | null;
                if (sel && sel.value) {
                    const resolved = resolveSurfaceIndexFromSurfaceId(sel.value, spotOpticalRows);
                    if (resolved !== null) return resolved;
                }
                return null;
            })();

            const targetSurfaceIndex = uiSurfaceIndex ?? imageSurfaceIndex;

            stampSpotDebug({ targetSurfaceIndex, uiSurfaceIndex });

            const pattern = (() => {
                if (options.pattern && options.pattern !== 'current') return options.pattern;
                
                // Only read from UI if useUiDefaults is true
                if (!useUiDefaults) return 'annular';

                const gridBtn = document.getElementById('grid-pattern-btn');
                const annularBtn = document.getElementById('annular-pattern-btn');
                if (gridBtn && annularBtn) {
                    if (gridBtn.classList.contains('active')) return 'grid';
                    if (annularBtn.classList.contains('active')) return 'annular';
                }

                try {
                    const p = getRayEmissionPattern();
                    if (p === 'grid' || p === 'annular') return p;
                } catch (_) {}

                return 'annular';
            })();

            stampSpotDebug({ pattern });

            const effectiveAnnularRingCount = (() => {
                const capForFastMode = (value: number) => {
                    if (meritFast?.enabled !== true) return value;
                    const fastRingCount = Math.floor(Number(meritFast.spotAnnularRingCount));
                    return Number.isFinite(fastRingCount) && fastRingCount > 0
                        ? Math.min(value, fastRingCount)
                        : value;
                };
                if (options.annularRingCount !== undefined && options.annularRingCount !== null) {
                    return capForFastMode(Math.max(1, Math.floor(Number(options.annularRingCount))));
                }

                // Requirements default: annular uses 10 rings (matches inspector/spec note).
                // Rectangle/grid ignores ring count, so this mainly affects annular operands.
                if (!useUiDefaults) return capForFastMode(10);

                const ringCount = Number(lastSpotSettings.ringCount);
                if (Number.isFinite(ringCount) && ringCount > 0) return capForFastMode(Math.floor(ringCount));

                const sel = document.getElementById('ring-count-select') as HTMLSelectElement | null;
                if (sel && sel.value) {
                    const v = Number(sel.value);
                    if (Number.isFinite(v) && v > 0) return capForFastMode(Math.floor(v));
                }

                return capForFastMode(3);
            })();

            const surfaceNumber1 = targetSurfaceIndex + 1;

            try {
                const attemptPatterns = (() => {
                    const primary = (pattern === 'grid' || pattern === 'annular') ? pattern : 'annular';
                    const alternate = primary === 'annular' ? 'grid' : 'annular';
                    return [primary, alternate];
                })();

                for (let attemptIndex = 0; attemptIndex < attemptPatterns.length; attemptIndex++) {
                    const patternAttempt = attemptPatterns[attemptIndex];
                    const spotResult = generateSpotDiagram(
                        spotOpticalRows,
                        spotSourceRowsForOperand,
                        [obj2],
                        surfaceNumber1,
                        rayCount,
                        effectiveAnnularRingCount,
                        {
                            physicalVignetting: true,
                            pattern: patternAttempt
                        }
                    );

                    const hits = (spotResult && Array.isArray(spotResult.spotData) && spotResult.spotData.length > 0)
                        ? (spotResult.spotData[0]?.spotPoints || [])
                        : [];
                    if (!Array.isArray(hits) || hits.length <= 0) {
                        stampSpotDebug({
                            ok: false,
                            reason: attemptIndex === 0 ? 'spot-diagram-no-rays' : 'spot-diagram-no-rays-after-retry',
                            hits: 0,
                            resultUm: 1e9,
                            patternAttempt,
                            attemptIndex
                        });
                        continue;
                    }

                    const exactChief = this.resolveExactChiefSpotPoint(
                        spotOpticalRows,
                        obj2,
                        wavelength,
                        targetSurfaceIndex,
                    );
                    // Fix: spot-diagram.ts saves as 'isChiefRay', not 'isChief'
                    let chief = exactChief
                        ? { x: exactChief.x, y: exactChief.y }
                        : (hits.find((h: any) => h.isChiefRay) || null);
                    if (!chief) {
                        const cx = hits.reduce((sum: number, h: any) => sum + h.x, 0) / hits.length;
                        const cy = hits.reduce((sum: number, h: any) => sum + h.y, 0) / hits.length;
                        let bestIdx = 0;
                        let bestDist = Infinity;
                        for (let i = 0; i < hits.length; i++) {
                            const h = hits[i];
                            const d = Math.hypot(h.x - cx, h.y - cy);
                            if (d < bestDist) {
                                bestDist = d;
                                bestIdx = i;
                            }
                        }
                        chief = hits[bestIdx] || hits[0];
                    }

                    const reduced = rustSpotMetric(hits, chief.x, chief.y, metric, 'mm');
                    let maxRUm = 0;
                    let sumX2 = 0;
                    let sumY2 = 0;
                    let n = reduced === null ? 0 : hits.length;
                    if (reduced === null) for (const h of hits) {
                        const dxUm = (h.x - chief.x) * 1000;
                        const dyUm = (h.y - chief.y) * 1000;
                        const rUm = Math.hypot(dxUm, dyUm);
                        if (rUm > maxRUm) maxRUm = rUm;
                        sumX2 += dxUm * dxUm;
                        sumY2 += dyUm * dyUm;
                        n++;
                    }

                    if (n <= 0) {
                        stampSpotDebug({
                            ok: false,
                            reason: attemptIndex === 0 ? 'no-valid-hits' : 'no-valid-hits-after-retry',
                            hits: 0,
                            resultUm: 1e9,
                            patternAttempt,
                            attemptIndex
                        });
                        continue;
                    }

                    const rmsX = Math.sqrt(sumX2 / n);
                    const rmsY = Math.sqrt(sumY2 / n);
                    const rmsTotal = Math.sqrt(rmsX * rmsX + rmsY * rmsY);
                    const diameter = 2 * maxRUm;

                    const valueUm = reduced ?? ((metric === 'diameter') ? diameter : rmsTotal);

                    stampSpotDebug({
                        ok: true,
                        reason: (attemptIndex === 0) ? 'ok' : 'ok-after-pattern-retry',
                        hits: hits.length,
                        resultUm: valueUm,
                        patternAttempt,
                        attemptIndex
                    });

                    return valueUm;
                }

                stampSpotDebug({ ok: false, reason: 'spot-diagram-no-rays-all-patterns', hits: 0, resultUm: 1e9 });
                return 1e9;
            } catch (err) {
                stampSpotDebug({
                    ok: false,
                    reason: 'spot-diagram-exception',
                    hits: 0,
                    resultUm: 1e9,
                    errorMessage: String((err && (err as any).message !== undefined) ? (err as any).message : err),
                    errorStack: (err && (err as any).stack) ? String((err as any).stack) : ''
                });
                return 1e9;
            }
        } catch (err) {
            stampSpotDebug({
                ok: false,
                reason: 'exception',
                hits: 0,
                legacyFallbackHits: null,
                rayStartsGenerated: null,
                lastRayTraceFailure: null,
                errorMessage: String((err && (err as any).message !== undefined) ? (err as any).message : err),
                errorStack: (err && (err as any).stack) ? String((err as any).stack) : ''
            });
            return 1e9;
        } finally {
            try {
                if (typeof window !== 'undefined' && w.__cooptLastSpotSizeDebug && typeof w.__cooptLastSpotSizeDebug === 'object') {
                    const r = String(w.__cooptLastSpotSizeDebug.reason ?? '');
                    const ok = w.__cooptLastSpotSizeDebug.ok;
                    if (r === 'started' && ok === false) {
                        w.__cooptLastSpotSizeDebug.reason = 'early-return-without-stamp';
                        w.__cooptLastSpotSizeDebug.ok = false;
                        w.__cooptLastSpotSizeDebug.resultUm = w.__cooptLastSpotSizeDebug.resultUm ?? 1e9;
                        w.__cooptLastSpotSizeDebug.earlyReturnStage = w.__cooptLastSpotSizeDebug.spotDiagStage ?? null;
                        w.__cooptLastSpotSizeDebug.lastRayTraceFailure = w.__cooptLastSpotSizeDebug.lastRayTraceFailure ?? getLastRayTraceFailureForThisEval?.();
                    }
                }
            } catch (_) {}
        }
    }

    getSurfaceIndexBySurfaceId(opticalSystemData: any[], surfaceId1Based: any): number {
        const sNum = Number.isFinite(Number(surfaceId1Based)) ? Math.floor(Number(surfaceId1Based)) : NaN;
        if (!Number.isFinite(sNum) || sNum < 0) return -1;

        const byId = Array.isArray(opticalSystemData)
            ? opticalSystemData.findIndex(r => r && Number(r.id) === sNum)
            : -1;
        if (byId >= 0) return byId;

        if (Array.isArray(opticalSystemData)) {
            const idx1 = sNum;
            if (idx1 >= 0 && idx1 < opticalSystemData.length) return idx1;
            const idx0 = sNum - 1;
            if (idx0 >= 0 && idx0 < opticalSystemData.length) return idx0;
        }

        return -1;
    }

    getSemidiaFromSurfaceRow(surfaceRow: any): number {
        if (!surfaceRow) return Infinity;
        const v = surfaceRow.semidia ?? surfaceRow['Semi Diameter'] ?? surfaceRow['semi diameter'];
        const n = Number(v);
        return (Number.isFinite(n) && n > 0) ? n : Infinity;
    }

    isInfiniteConjugateFromObjectRow(opticalSystemData: any[]): boolean {
        const t = opticalSystemData?.[0]?.thickness;
        if (t === Infinity) return true;
        const s = (t === undefined || t === null) ? '' : String(t).trim().toUpperCase();
        return (s === 'INF' || s === 'INFINITY');
    }

    normalizeDir(x: number, y: number, z: number): { x: number; y: number; z: number } {
        const nx = Number(x);
        const ny = Number(y);
        const nz = Number(z);
        const L = Math.sqrt(nx * nx + ny * ny + nz * nz);
        if (!Number.isFinite(L) || L <= 0) return { x: 0, y: 0, z: 1 };
        return { x: nx / L, y: ny / L, z: nz / L };
    }

    traceRayToSurfaceIndex(opticalSystemData: any[], ray0: any, surfaceIndex: number): any {
        const p = traceRay(opticalSystemData, ray0, 1.0, null, undefined) as any;
        if (!p || !Array.isArray(p)) return null;
        const hit = p[surfaceIndex + 1];
        if (!hit) return null;
        return hit;
    }

    resolveExactChiefSpotPoint(opticalSystemData: any[], objectRow: any, wavelength: number, targetSurfaceIndex: number): { x: number; y: number } | null {
        try {
            if (!Array.isArray(opticalSystemData) || opticalSystemData.length === 0) return null;
            if (!objectRow || typeof objectRow !== 'object') return null;
            if (!Number.isFinite(wavelength) || wavelength <= 0) return null;
            if (!Number.isInteger(targetSurfaceIndex) || targetSurfaceIndex < 0 || targetSurfaceIndex >= opticalSystemData.length) return null;

            const rayStarts = generateRayStartPointsForObject(
                objectRow,
                opticalSystemData,
                1,
                null,
                {
                    pattern: 'annular',
                    annularRingCount: 1,
                    wavelengthUm: wavelength,
                    aimThroughStop: true,
                    useChiefRayAnalysis: true,
                    allowStopBasedOriginSolve: true,
                    originSolveTraceBackend: 'rust',
                    strictChiefDirectionSolve: true,
                    targetSurfaceIndex,
                    imageHeightValidationTraceBackend: 'rust',
                }
            ) as any;

            const chiefOrigin = rayStarts?.expectedChiefOrigin ?? rayStarts?.[0]?.startP ?? null;
            const chiefDir = rayStarts?.expectedChiefDir ?? rayStarts?.[0]?.dir ?? null;
            if (!chiefOrigin || !chiefDir) return null;

            const hitGlobal = traceRayHitPoint(
                opticalSystemData,
                {
                    pos: {
                        x: Number(chiefOrigin.x),
                        y: Number(chiefOrigin.y),
                        z: Number(chiefOrigin.z),
                    },
                    dir: {
                        x: Number(chiefDir.x),
                        y: Number(chiefDir.y),
                        z: Number(chiefDir.z),
                    },
                    wavelength,
                },
                1.0,
                targetSurfaceIndex,
                {
                    useRustWasm: true,
                    requireRustWasm: false,
                    allowNonStrict: true,
                }
            ) as any;
            if (!hitGlobal) return null;

            const surfaceInfo = calculateSurfaceOrigins(opticalSystemData)?.[targetSurfaceIndex] || null;
            const hitLocal = surfaceInfo ? transformPointToLocal(hitGlobal, surfaceInfo) : hitGlobal;
            const x = Number(hitLocal?.x);
            const y = Number(hitLocal?.y);
            if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
            return { x, y };
        } catch {
            return null;
        }
    }

    solveCrossRayToStopEdgeY(opticalSystemData: any[], stopIndex: number, stopRadius: number, wavelength: number): any {
        const isInfinite = this.isInfiniteConjugateFromObjectRow(opticalSystemData);
        const objectRow = opticalSystemData && opticalSystemData[0];
        const renderDist = (objectRow && typeof objectRow.objectRenderDistance === 'number') ? objectRow.objectRenderDistance : 0;
        const zStart = isInfinite ? -Math.abs(renderDist) : 0;
        const targetY = stopRadius;

        const evalFunc = (u: number) => {
            const uNum = Number(u);
            if (!Number.isFinite(uNum)) return { ok: false, blocked: true, value: Infinity };

            let ray0: any;
            if (isInfinite) {
                ray0 = {
                    pos: { x: 0, y: uNum, z: zStart },
                    dir: { x: 0, y: 0, z: 1 },
                    wavelength
                };
            } else {
                ray0 = {
                    pos: { x: 0, y: 0, z: zStart },
                    dir: this.normalizeDir(0, uNum, 1),
                    wavelength
                };
            }

            const hit = this.traceRayToSurfaceIndex(opticalSystemData, ray0, stopIndex);
            if (!hit) {
                return { ok: false, blocked: true, value: Infinity, ray0 };
            }
            const yStop = Number(hit.y);
            if (!Number.isFinite(yStop)) {
                return { ok: false, blocked: true, value: Infinity, ray0 };
            }
            return { ok: true, blocked: false, value: yStop - targetY, yStop, ray0 };
        };

        const f0 = evalFunc(0);
        if (!f0.ok && !f0.ray0) return null;

        let lo = 0;
        let hi = isInfinite ? Math.max(1e-6, stopRadius) : 0.05;

        let flo = f0.ok ? f0.value : -Infinity;
        let fhiObj = evalFunc(hi);
        let tries = 0;

        while (tries < 40) {
            if (fhiObj.ok) {
                if (fhiObj.value >= 0) break;
            } else if (fhiObj.blocked) {
                break;
            }
            hi *= 2;
            fhiObj = evalFunc(hi);
            tries++;
        }

        if (!(fhiObj.ok && fhiObj.value >= 0) && !fhiObj.blocked) {
            return null;
        }

        let bestRay0 = (fhiObj && fhiObj.ray0) ? fhiObj.ray0 : (f0.ray0 || null);
        for (let it = 0; it < 50; it++) {
            const mid = (lo + hi) * 0.5;
            const fm = evalFunc(mid);
            if (fm.ray0) bestRay0 = fm.ray0;

            if (fm.ok) {
                if (Math.abs(fm.value) < 1e-7) {
                    bestRay0 = fm.ray0;
                    break;
                }
                if (fm.value >= 0) {
                    hi = mid;
                    fhiObj = fm;
                } else {
                    lo = mid;
                    flo = fm.value;
                }
            } else {
                hi = mid;
            }
        }

        return bestRay0;
    }

    calculateClearanceVsSemidia(operand: any, opticalSystemData: any[]): number {
        if (!Array.isArray(opticalSystemData) || opticalSystemData.length === 0) return 0;

        const surfaceId = Number.isFinite(Number(operand?.param1)) ? Math.floor(Number(operand.param1)) : NaN;
        if (!Number.isFinite(surfaceId)) return 0;

        const { source: sourceRows } = this.getConfigTablesByConfigId(operand.configId);
        const wlRow = (operand?.param2 !== undefined && operand?.param2 !== null && String(operand.param2).trim() !== '')
            ? Number(operand.param2)
            : NaN;
        const wavelength = Number.isFinite(wlRow)
            ? this.getWavelengthFromSourceRows(sourceRows, wlRow)
            : this.getPrimaryWavelengthFromSourceRows(sourceRows);

        const marginRaw = Number(operand?.param3);
        const margin = Number.isFinite(marginRaw) ? marginRaw : 0;

        const surfIndex = this.getSurfaceIndexBySurfaceId(opticalSystemData, surfaceId);
        if (surfIndex < 0) return 0;

        const semidia = this.getSemidiaFromSurfaceRow(opticalSystemData[surfIndex]);
        if (!Number.isFinite(semidia) || semidia === Infinity) return 0;

        const stopIndex = findStopSurfaceIndex(opticalSystemData);
        if (stopIndex < 0) return 0;
        const stopRadius = this.getSemidiaFromSurfaceRow(opticalSystemData[stopIndex]);
        if (!Number.isFinite(stopRadius) || stopRadius === Infinity) return 0;

        const cfgKey = operand?.configId ? String(operand.configId) : 'active';
        const cacheKey = `clrh-real:${cfgKey}:wl=${wavelength}`;

        let cached = this._runtimeCache ? this._runtimeCache.get(cacheKey) : null;
        if (!cached) {
            const ray0 = this.solveCrossRayToStopEdgeY(opticalSystemData, stopIndex, stopRadius, wavelength);
            if (!ray0) return 0;

            const fullPath = traceRay(opticalSystemData, ray0, 1.0, null, null);
            cached = { ray0, fullPath };
            if (this._runtimeCache) this._runtimeCache.set(cacheKey, cached);
        }

        const fullPath = cached.fullPath;
        if (!fullPath || !Array.isArray(fullPath)) {
            return 1e6;
        }

        const hit = fullPath[surfIndex + 1];
        if (!hit) {
            return 1e6;
        }
        const rayY = Math.abs(Number(hit.y));
        if (!Number.isFinite(rayY)) return 1e6;

        const violation = rayY + margin - semidia;
        return violation > 0 ? violation : 0;
    }

    getConfigTablesByConfigId(configId: any, _options: { preferConfigTables?: boolean } = {}): { source: any[]; object: any[] } {
        try {
            const systemConfig = tryLoadSystemConfigurations();
            const activeConfigId = (systemConfig?.activeConfigId !== undefined && systemConfig?.activeConfigId !== null)
                ? String(systemConfig.activeConfigId)
                : '';

            const isConfigSwitching = (() => {
                try {
                    return typeof window !== 'undefined' && (w as any).__configurationSwitching === true;
                } catch {
                    return false;
                }
            })();

            let targetConfigId = configId;
            if (!targetConfigId) {
                targetConfigId = activeConfigId;
            }
            const targetIdStr = (targetConfigId !== undefined && targetConfigId !== null) ? String(targetConfigId) : '';

            // During a run the hidden tables may still belong to a previous project.
            const useSnapshot = isConfigSwitching || w.__cooptPreferRuntimeSystemConfig === true
                || w.__cooptOptimizerIsRunning === true;
            if (activeConfigId && targetIdStr === activeConfigId && !useSnapshot) {
                return {
                    source: getSourceRows({}),
                    object: (typeof window !== 'undefined' && w.getObjectRows)
                        ? w.getObjectRows()
                        : (w.tableObject ? w.tableObject.getData() : [])
                };
            }

            const config = systemConfig?.configurations?.find((c: any) => String(c.id) === String(targetIdStr));
            if (!config) {
                return {
                    source: getSourceRows({}),
                    object: (typeof window !== 'undefined' && w.getObjectRows) ? w.getObjectRows() : (w.tableObject ? w.tableObject.getData() : [])
                };
            }
            return {
                source: Array.isArray(config.source) ? config.source : getSourceRows({}),
                object: Array.isArray(config.object)
                    ? config.object.filter((row: any) => row && row.enabled !== false)
                    : ((typeof window !== 'undefined' && w.getObjectRows) ? w.getObjectRows() : (w.tableObject ? w.tableObject.getData() : []))
            };
        } catch {
            return {
                source: getSourceRows({}),
                object: (typeof window !== 'undefined' && w.getObjectRows) ? w.getObjectRows() : (w.tableObject ? w.tableObject.getData() : [])
            };
        }
    }

    getWavelengthFromSourceRows(sourceRows: any[], sourceIndex1Based: any): number {
        const idx = Number.isFinite(Number(sourceIndex1Based)) ? Math.floor(Number(sourceIndex1Based)) : 1;
        const index0 = Math.max(0, idx - 1);
        const row = Array.isArray(sourceRows) ? sourceRows[index0] : null;
        const wl = row
            ? Number(
                row.wavelength
                ?? row.Wavelength
                ?? row.lambda
                ?? row.Lambda
            )
            : NaN;
        return (Number.isFinite(wl) && wl > 0) ? wl : 0.5875618;
    }

    getPrimaryWavelengthFromSourceRows(sourceRows: any[]): number {
        if (!Array.isArray(sourceRows) || sourceRows.length === 0) return 0.5875618;
        const isPrimaryRow = (r: any): boolean => {
            if (!r || typeof r !== 'object') return false;
            const flags = [
                r?.primary,
                r?.Primary,
                r?.['Primary Wavelength'],
                r?.isPrimary,
                r?.primaryWavelength,
                r?.primary_flag
            ];
            return flags.some((f: any) => {
                if (f === true) return true;
                if (f === 1) return true;
                const s = String(f ?? '').trim().toLowerCase();
                return s === '1' || s === 'true' || s === 'yes' || s === 'on' || s === 'primary' || s === 'primary wavelength' || s.includes('primary');
            });
        };
        const primaryRow = sourceRows.find((r: any) => isPrimaryRow(r));
        const wl = primaryRow ? Number(primaryRow.wavelength ?? primaryRow.Wavelength) : NaN;
        if (Number.isFinite(wl) && wl > 0) return wl;

        try {
            if (typeof window !== 'undefined' && typeof w.getPrimaryWavelength === 'function') {
                const byApi = Number(w.getPrimaryWavelength());
                if (Number.isFinite(byApi) && byApi > 0) return byApi;
            }
        } catch (_) {}

        const dLine = 0.5875618;
        let bestWl = NaN;
        let bestDiff = Infinity;
        for (const row of sourceRows) {
            const candidate = Number(row?.wavelength ?? row?.Wavelength);
            if (!Number.isFinite(candidate) || candidate <= 0) continue;
            const diff = Math.abs(candidate - dLine);
            if (diff < bestDiff) {
                bestDiff = diff;
                bestWl = candidate;
            }
        }
        return (Number.isFinite(bestWl) && bestWl > 0) ? bestWl : dLine;
    }

    getSystemWavelengthFromOperandOrPrimary(operand: any, sourceRows: any[]): number {
        const raw = (operand && operand.param1 !== undefined && operand.param1 !== null) ? String(operand.param1).trim() : '';
        if (raw === '') {
            return this.getPrimaryWavelengthFromSourceRows(sourceRows);
        }

        const n = Number(raw);
        if (!Number.isFinite(n) || n <= 0) {
            return this.getPrimaryWavelengthFromSourceRows(sourceRows);
        }

        const s = raw.toLowerCase();
        const isNonIntegerLiteral = (s.includes('.') || s.includes('e')) && Math.abs(n - Math.round(n)) > 1e-12;
        const looksLikeWavelengthUm = (n < 1) || isNonIntegerLiteral;
        if (looksLikeWavelengthUm) return n;

        const idx1 = Math.floor(n);
        if (idx1 > 0) return this.getWavelengthFromSourceRows(sourceRows, idx1);
        return this.getPrimaryWavelengthFromSourceRows(sourceRows);
    }

    safeFiniteNumberOrZero(v: any): number {
        const n = Number(v);
        return Number.isFinite(n) ? n : 0;
    }

    computeTotalSystemLengthMm(opticalSystemData: any[]): number {
        if (!Array.isArray(opticalSystemData) || opticalSystemData.length === 0) return 0;
        let total = 0;
        for (const row of opticalSystemData) {
            const tRaw = row ? row.thickness : undefined;
            if (tRaw === undefined || tRaw === null) continue;
            const s = String(tRaw).trim().toUpperCase();
            if (s === 'INF' || s === 'INFINITY') continue;
            const t = Number(tRaw);
            if (Number.isFinite(t)) total += t;
        }
        return total;
    }

    computeObjectDistanceMm(opticalSystemData: any[]): number {
        const tRaw = opticalSystemData?.[0]?.thickness;
        if (tRaw === undefined || tRaw === null) return 0;
        const s = String(tRaw).trim().toUpperCase();
        if (s === 'INF' || s === 'INFINITY') return 0;
        const t = Number(tRaw);
        return Number.isFinite(t) ? t : 0;
    }

    getParaxialAxisSelectionForOperand(operand: any, key: string): '' | 'X' | 'Y' {
        if (key === 'EFL') return normalizeParaxialAxisSelection(operand?.param3);
        if (key === 'EFFL') return normalizeParaxialAxisSelection(operand?.param4);
        if (key === 'FL' || key === 'BFL' || key === 'IMD') return normalizeParaxialAxisSelection(operand?.param2);
        return '';
    }

    getPrimarySystemMetricsCached(operand: any, opticalSystemData: any[]): any {
        const { source: sourceRows } = this.getConfigTablesByConfigId(operand?.configId);
        const wavelength = this.getSystemWavelengthFromOperandOrPrimary(operand, sourceRows);
        const cfgKey = operand?.configId ? String(operand.configId) : 'active';
        const param2 = operand?.param2 ? String(operand.param2) : '';
        const axis = this.getParaxialAxisSelectionForOperand(operand, String(operand?.operand ?? '').trim());
        const cacheKey = `primary-metrics:${cfgKey}:wl=${wavelength}:p2=${param2}:axis=${axis}`;

        const cached = this._runtimeCache ? this._runtimeCache.get(cacheKey) : null;
        if (cached) return cached;

        const nativeMetrics = requirementParaxialMetrics(opticalSystemData, wavelength, getParaxialMeridianFromAxis(axis));
        if (nativeMetrics) {
            usedRequirementKernel('paraxial');
            this._runtimeCache?.set(cacheKey, nativeMetrics);
            return nativeMetrics;
        }
        const paraxial = calculateParaxialData(opticalSystemData, wavelength);
        const meridian = getParaxialMeridianFromAxis(axis);

        const fl = this.safeFiniteNumberOrZero(readParaxialMeridianScalar(paraxial?.focalLength, axis));

        const bfl = this.safeFiniteNumberOrZero(readParaxialMeridianScalar(paraxial?.backFocalLength, axis));

        const imd = this.safeFiniteNumberOrZero(readParaxialMeridianScalar(paraxial?.imageDistance, axis));
        const finalAlpha = Number(paraxial?.finalAlpha);

        const eflTrace = calculateFullSystemParaxialTrace(opticalSystemData, wavelength, meridian) as any;
        const efl = (eflTrace && Number.isFinite(eflTrace.finalAlpha) && Math.abs(eflTrace.finalAlpha) > 1e-12)
            ? (1.0 / eflTrace.finalAlpha)
            : 0;

        const totalLength = this.computeTotalSystemLengthMm(opticalSystemData);
        const objd = this.computeObjectDistanceMm(opticalSystemData);

        const exitPupilDetails = paraxial?.exitPupilDetails;
        const newSpecPupils = paraxial?.newSpecPupils;
        const exitPupil = newSpecPupils?.exitPupil;
        const entrancePupil = newSpecPupils?.entrancePupil;

        const expd = this.safeFiniteNumberOrZero((exitPupilDetails as any)?.diameter ?? (exitPupil as any)?.diameter ?? paraxial?.exitPupilDiameter);
        const exPosOrigin = this.safeFiniteNumberOrZero((exitPupilDetails as any)?.position ?? (exitPupil as any)?.position);
        const exppFromImage = (Number.isFinite(exPosOrigin) && Number.isFinite(imd)) ? (exPosOrigin - imd) : 0;

        const betaExpRaw = (typeof (exitPupil as any)?.betaExp === 'number') ? (exitPupil as any).betaExp
            : (typeof (exitPupilDetails as any)?.betaExp === 'number') ? (exitPupilDetails as any).betaExp
            : (typeof (exitPupilDetails as any)?.magnification === 'number') ? (exitPupilDetails as any).magnification
            : (typeof exitPupil?.magnification === 'number') ? exitPupil.magnification
            : NaN;
        const betaExp = this.safeFiniteNumberOrZero(betaExpRaw);

        const enpd = this.safeFiniteNumberOrZero(entrancePupil?.diameter ?? paraxial?.entrancePupilDiameter);
        const enpp = this.safeFiniteNumberOrZero(entrancePupil?.position);
        const enpm = this.safeFiniteNumberOrZero(entrancePupil?.magnification);

        let pmag = 0;
        if (objd > 0 && Number.isFinite(finalAlpha) && Math.abs(finalAlpha) > 1e-12) {
            const initialAlpha = -1.0 / objd;
            pmag = initialAlpha / finalAlpha;
        }

        let fnoWrk = 0;
        if (Number.isFinite(exPosOrigin) && Number.isFinite(imd) && expd > 0) {
            fnoWrk = (-exPosOrigin + imd) / expd;
        }

        let fnoObj = 0;
        if (Math.abs(pmag) > 1e-12 && Number.isFinite(fnoWrk)) {
            fnoObj = Math.abs(fnoWrk / pmag);
        }

        let fnoImg = 0;
        if (fl > 0 && enpd > 0) {
            fnoImg = fl / enpd;
        }

        let naImg = 0;
        let naObj = 0;
        if (Number.isFinite(fnoWrk) && Math.abs(fnoWrk) > 1e-12) {
            naImg = 1.0 / (2.0 * fnoWrk);
            if (Number.isFinite(pmag)) {
                naObj = Math.abs(naImg * pmag);
            }
        }

        const metrics = {
            FL: this.safeFiniteNumberOrZero(fl),
            EFL: this.safeFiniteNumberOrZero(efl),
            BFL: this.safeFiniteNumberOrZero(bfl),
            IMD: this.safeFiniteNumberOrZero(imd),
            OBJD: this.safeFiniteNumberOrZero(objd),
            TSL: this.safeFiniteNumberOrZero(totalLength),
            BEXP: this.safeFiniteNumberOrZero(betaExp),
            EXPD: this.safeFiniteNumberOrZero(expd),
            EXPP: this.safeFiniteNumberOrZero(exppFromImage),
            ENPD: this.safeFiniteNumberOrZero(enpd),
            ENPP: this.safeFiniteNumberOrZero(enpp),
            ENPM: this.safeFiniteNumberOrZero(enpm),
            PMAG: this.safeFiniteNumberOrZero(pmag),
            FNO_OBJ: this.safeFiniteNumberOrZero(fnoObj),
            FNO_IMG: this.safeFiniteNumberOrZero(fnoImg),
            FNO_WRK: this.safeFiniteNumberOrZero(fnoWrk),
            NA_OBJ: this.safeFiniteNumberOrZero(naObj),
            NA_IMG: this.safeFiniteNumberOrZero(naImg),
        };

        if (this._runtimeCache) this._runtimeCache.set(cacheKey, metrics);
        return metrics;
    }

    calculatePrimarySystemMetric(operand: any, opticalSystemData: any[], key: string): number {
        if (!Array.isArray(opticalSystemData) || opticalSystemData.length === 0) return 0;

        if (key === 'EFL') {
            const rawScope = (() => {
                const param4 = String(operand?.param4 ?? '').trim();
                if (param4) return param4;
                return String(operand?.param2 ?? '').trim();
            })();
            const scope = this.resolveMeritScopeSelection(rawScope, opticalSystemData, operand?.configId);
            if (scope.kind === 'subsystem') {
                const { source: sourceRows } = this.getConfigTablesByConfigId(operand?.configId);
                const wavelength = this.getSystemWavelengthFromOperandOrPrimary(operand, sourceRows);
                const axis = this.getParaxialAxisSelectionForOperand(operand, key);
                return this._calculateEFLForSurfaceRange(
                    opticalSystemData,
                    scope.startSurf,
                    scope.endSurf,
                    wavelength,
                    axis
                );
            }
        }

        if (key === 'EFFL') {
            const { source: sourceRows } = this.getConfigTablesByConfigId(operand?.configId);
            const wavelength = this.getSystemWavelengthFromOperandOrPrimary(operand, sourceRows);
            const axis = this.getParaxialAxisSelectionForOperand(operand, key);
            const startSurf = parseInt(operand?.param2, 10) || 1;
            const endSurf = parseInt(operand?.param3, 10) || (opticalSystemData.length - 2);
            return this._calculateEFLForSurfaceRange(opticalSystemData, startSurf, endSurf, wavelength, axis);
        }
        
        const metrics = this.getPrimarySystemMetricsCached(operand, opticalSystemData);
        return this.safeFiniteNumberOrZero(metrics ? metrics[key] : 0);
    }

    subsystemSelection(rows: any[], groupId: string, configId: any) {
        const project = w.__cooptSystemConfig ?? tryLoadSystemConfigurations();
        const config = project?.configurations?.find((c: any) => String(c.id) === String(configId || project.activeConfigId));
        const group = config?.opticalSubsystems?.find((g: any) => g.id === groupId && g.source === 'rows');
        if (!group) return null;
        const members = new Set(group.rows.map(surfaceIdentity));
        const ids = rows.flatMap((r, i) => members.has(r.configurationSurfaceId) && i > 0 && i < rows.length - 1 ? [i] : []);
        return ids.length ? {kind:'subsystem', value:groupId, startSurf:ids[0], endSurf:ids[ids.length-1], ids:new Set(ids)} : null;
    }

    _calculateEFLForSurfaceRange(opticalSystemData: any[], startSurf: number, endSurf: number, wavelength: number, axis: '' | 'X' | 'Y' = ''): number {
        try {
            const rangeData = this._buildIsolatedSurfaceRangeSystem(opticalSystemData, startSurf, endSurf);
            if (!rangeData) return 0;
            
            // Calculate paraxial trace for this isolated system
            const meridian = getParaxialMeridianFromAxis(axis);
            const native = requirementParaxialMetrics(rangeData, wavelength, meridian);
            if (!native) {
                const group = requirementCardinal(rangeData, wavelength, null, meridian);
                if (group && Number.isFinite(group.conjugate)) return group.conjugate;
            }
            if (native) return native.EFL;
            const eflTrace = calculateFullSystemParaxialTrace(rangeData, wavelength, meridian) as any;
            const efl = (eflTrace && Number.isFinite(eflTrace.finalAlpha) && Math.abs(eflTrace.finalAlpha) > 1e-12)
                ? (1.0 / eflTrace.finalAlpha)
                : 0;
            return this.safeFiniteNumberOrZero(efl);
        } catch (err) {
            console.error('[EFL Range] Error calculating EFL:', err);
            return 0;
        }
    }

    _buildIsolatedSystemFromLensSurfaces(lensSurfaces: any[], label: string): any[] | null {
        if (!Array.isArray(lensSurfaces) || lensSurfaces.length === 0) return null;

        return [
            {
                'object type': 'Object',
                'thickness': Infinity,
                'radius': Infinity,
                'comment': `Virtual Object for ${label}`
            },
            ...lensSurfaces,
            {
                'object type': 'Image',
                'thickness': 0,
                'radius': Infinity,
                'comment': `Virtual Image for ${label}`
            }
        ];
    }

    _buildIsolatedSurfaceRangeSystem(opticalSystemData: any[], startSurf: number, endSurf: number): any[] | null {
        const normalizedRange = this._expandPrincipalPointSurfaceRange(opticalSystemData, startSurf, endSurf);
        if (!normalizedRange) return null;

        return this._buildSubsystemBySurfaceIds(
            opticalSystemData,
            normalizedRange.startSurf,
            normalizedRange.endSurf
        );
    }

    _calculatePrincipalPointsForSurfaceRange(opticalSystemData: any[], startSurf: number, endSurf: number, wavelength: number): any | null {
        try {
            const normalizedRange = this._expandPrincipalPointSurfaceRange(opticalSystemData, startSurf, endSurf);
            if (!normalizedRange) return null;

            const rangeData = this._buildSubsystemBySurfaceIds(
                opticalSystemData,
                normalizedRange.startSurf,
                normalizedRange.endSurf
            );
            if (!rangeData) return null;
            return calculatePrincipalPointPositions(rangeData, wavelength);
        } catch (err) {
            console.error('[PP Range] Error calculating principal points:', err);
            return null;
        }
    }

    _expandPrincipalPointSurfaceRange(opticalSystemData: any[], startSurf: number, endSurf: number): { startSurf: number; endSurf: number } | null {
        if (!Array.isArray(opticalSystemData) || opticalSystemData.length === 0) return null;

        const normalizedStart = Number.isFinite(Number(startSurf)) ? Number(startSurf) : 1;
        let normalizedEnd = Number.isFinite(Number(endSurf)) ? Number(endSurf) : normalizedStart;
        if (normalizedEnd < normalizedStart) return null;

        const endRow = opticalSystemData.find((row) => Number(row?.id) === normalizedEnd);
        const endBlockId = String(endRow?.elementId ?? '').trim();
        const endBlockType = String(endRow?.elementKind ?? '').trim().toLowerCase();

        if ((endBlockType === 'paraxial' || endBlockType === 'thinlens') && endBlockId) {
            for (const row of opticalSystemData) {
                if (!row || isGapOpticalRow(row) || isCoordTransOpticalRow(row)) continue;

                const blockId = String(row.elementId ?? '').trim();
                if (blockId !== endBlockId) continue;

                const blockType = String(row.elementKind ?? '').trim().toLowerCase();
                const surfaceRole = String(row.surfaceRole ?? '').trim().toLowerCase();
                if ((blockType === 'paraxial' || blockType === 'thinlens') && surfaceRole === 'back') {
                    const backSurfaceId = Number(row.id);
                    if (Number.isFinite(backSurfaceId)) {
                        normalizedEnd = Math.max(normalizedEnd, backSurfaceId);
                    }
                    break;
                }
            }
        }

        return { startSurf: normalizedStart, endSurf: normalizedEnd };
    }

    _buildSubsystemBySurfaceIds(opticalSystemData: any[], startSurf: number, endSurf: number): any[] | null {
        if (!Array.isArray(opticalSystemData) || opticalSystemData.length === 0) return null;

        const normalizedStart = Number.isFinite(Number(startSurf)) ? Number(startSurf) : 1;
        const normalizedEnd = Number.isFinite(Number(endSurf)) ? Number(endSurf) : (opticalSystemData.length - 2);
        if (normalizedEnd < normalizedStart) return null;

        const subSystemData: any[] = [];
        const objectSurfaceIdNum = Number(opticalSystemData[0]?.id);
        const objectSurfaceId = Number.isFinite(objectSurfaceIdNum) ? objectSurfaceIdNum : 1;

        if (normalizedStart === objectSurfaceId) {
            subSystemData.push(opticalSystemData[0]);
        } else {
            subSystemData.push({
                surface: 0,
                'object type': 'Object',
                thickness: Infinity,
                radius: Infinity,
                comment: 'Virtual Object'
            });
        }

        for (let i = 1; i < opticalSystemData.length - 1; i++) {
            const surface = opticalSystemData[i];
            const surfaceIdNum = Number(surface?.id);
            if (!Number.isFinite(surfaceIdNum)) continue;
            if (surfaceIdNum >= normalizedStart && surfaceIdNum <= normalizedEnd) {
                subSystemData.push({ ...surface, id: surfaceIdNum });
            }
        }

        if (subSystemData.length <= 1) return null;

        subSystemData.push({
            surface: subSystemData.length,
            'object type': 'Image',
            thickness: 0,
            radius: Infinity,
            comment: 'Image'
        });

        return subSystemData;
    }

    calculatePrincipalPointMetric(operand: any, opticalSystemData: any[], metricKey: 'PP1' | 'PP2'): number {
        try {
            if (!Array.isArray(opticalSystemData) || opticalSystemData.length < 3) return 0;

            const { source: sourceRows } = this.getConfigTablesByConfigId(operand?.configId);
            const wavelength = this.getSystemWavelengthFromOperandOrPrimary(operand, sourceRows);
            const modeRaw = String(operand?.param4 ?? '').trim().toUpperCase();
            const param2Raw = String(operand?.param2 ?? '').trim();

            let startSurf = parseInt(operand?.param2, 10) || 1;
            let endSurf = parseInt(operand?.param3, 10) || (opticalSystemData.length - 2);

            const wantsZoomGroup = modeRaw === 'ZG' || (!!param2Raw && !Number.isFinite(Number(param2Raw)));
            if (wantsZoomGroup) {
                const range = this.subsystemSelection(opticalSystemData, param2Raw.replace(/^SYS:/,''), operand?.configId);
                if (!range) {
                    console.warn(`[PP] Could not find zoom group "${param2Raw}"`);
                    return 0;
                }
                startSurf = range.startSurf;
                endSurf = range.endSurf;
            }

            const principalPoints = this._calculatePrincipalPointsForSurfaceRange(
                opticalSystemData,
                startSurf,
                endSurf,
                wavelength
            );

            if (!principalPoints) return 0;

            const value = metricKey === 'PP1'
                ? principalPoints.frontPrincipalFromFirstSurfaceMm
                : principalPoints.rearPrincipalFromLastSurfaceMm;
            return this.safeFiniteNumberOrZero(value);
        } catch (err) {
            console.error(`[PP] Error calculating ${metricKey}:`, err);
            return 0;
        }
    }

    calculateSeidelTotal(operand: any, opticalSystemData: any[], totalKey: string): number {
        if (!opticalSystemData || opticalSystemData.length < 2) return 0;

        const { source: sourceRows, object: objectRows } = this.getConfigTablesByConfigId(operand.configId);

        const modeRaw = (operand?.param2 !== undefined && operand?.param2 !== null) ? String(operand.param2).trim() : '';
        const mode = modeRaw === '1' ? 1 : 0;
        const isAfocal = mode === 1;
        return this._calculateSeidelTotalSingleMode(
            operand, opticalSystemData, totalKey, sourceRows, objectRows, isAfocal
        );
    }

    _calculateSeidelTotalSingleMode(operand: any, opticalSystemData: any[], totalKey: string, sourceRows: any[], objectRows: any[], isAfocal: boolean): number {
        const scope = this.resolveMeritScopeSelection(operand?.param3, opticalSystemData, operand?.configId);
        const s1 = scope.kind === 'surface' ? scope.surface : 0;
        const selectedSurfaceIds = scope.kind === 'subsystem' ? scope.ids : null;

        const refFLRaw = (operand && operand.param4 !== undefined && operand.param4 !== null) ? String(operand.param4).trim() : '';
        const refFLNum = (refFLRaw === '') ? 0 : Number(refFLRaw);
        const referenceFocalLengthAfocal = (Number.isFinite(refFLNum) && refFLNum !== 0) ? refFLNum : undefined;
        const referenceFocalLengthOverrideImaging = (Number.isFinite(refFLNum) && refFLNum !== 0) ? refFLNum : 0;

        const primaryWavelength = this.getPrimaryWavelengthFromSourceRows(sourceRows);

        const param1Raw = (operand && operand.param1 !== undefined && operand.param1 !== null) ? String(operand.param1).trim() : '';
        const selectedWavelength = (param1Raw === '')
            ? primaryWavelength
            : this.getSystemWavelengthFromOperandOrPrimary(operand, sourceRows);

        const chromatic = totalKey === 'LCA' || totalKey === 'TCA';
        const unavailable = chromatic ? NaN : 0;
        const baseWavelength = chromatic ? primaryWavelength : selectedWavelength;
        const scopedOpticalSystemData = opticalSystemData;

        const cfgKey = operand.configId ? String(operand.configId) : 'active';
        const scopeKey = scope.kind === 'surface'
            ? `surface:${s1}`
            : scope.kind === 'block'
                ? `block:${scope.value}`
                : scope.kind === 'zoom'
                    ? `zoom:${scope.value}`
                    : 'total';
        const cacheKey = `seidel:${cfgKey}:mode=${isAfocal ? 'afocal' : 'imaging'}:wl=${baseWavelength}:scope=${scopeKey}:refFL=${(isAfocal ? (referenceFocalLengthAfocal ?? 'auto') : (referenceFocalLengthOverrideImaging === 0 ? 'auto' : referenceFocalLengthOverrideImaging))}:key=${totalKey}`;
        if (this._runtimeCache && this._runtimeCache.has(cacheKey)) {
            return this._runtimeCache.get(cacheKey);
        }

        try {
            let seidel: any;

            if (isAfocal) {
                let stopIndex = scopedOpticalSystemData.findIndex((row: any) => row && (row['object type'] === 'Stop' || row.object === 'Stop'));
                if (stopIndex === -1) {
                    const fallback = findStopSurfaceIndex ? findStopSurfaceIndex(scopedOpticalSystemData) : -1;
                    stopIndex = (fallback >= 0) ? fallback : 1;
                }

                seidel = calculateAfocalSeidelCoefficientsIntegrated(
                    scopedOpticalSystemData,
                    baseWavelength,
                    stopIndex,
                    objectRows,
                    referenceFocalLengthAfocal ?? 100
                );
            } else {
                seidel = calculateSeidelCoefficients(
                    scopedOpticalSystemData,
                    baseWavelength,
                    objectRows as any,
                    { referenceFocalLengthOverride: referenceFocalLengthOverrideImaging }
                );
            }

            let v = NaN;
            if (scope.kind === 'total') {
                v = seidel?.totals ? Number(seidel.totals[totalKey]) : NaN;
            } else {
                const coeffs = seidel?.surfaceCoefficients;
                if (scope.kind === 'surface') {
                    const c = Array.isArray(coeffs)
                        ? (
                            coeffs.find((sc: any) => sc && Number(scopedOpticalSystemData?.[Number(sc.surfaceIndex)]?.id) === Number(s1))
                            || coeffs.find((sc: any) => sc && Number(sc.surfaceIndex) === Number(s1))
                        )
                        : null;
                    v = c ? Number(c[totalKey]) : NaN;
                } else if ((scope.kind === 'subsystem') && Array.isArray(coeffs) && selectedSurfaceIds && selectedSurfaceIds.size > 0) {
                    const selected: number[] = [];
                    for (const coeff of coeffs) {
                        if (!coeff) continue;
                        const surfaceIndex = Number(coeff.surfaceIndex);
                        const surfaceId = Number(scopedOpticalSystemData?.[surfaceIndex]?.id);
                        const isSelected = (Number.isFinite(surfaceId) && selectedSurfaceIds.has(surfaceId))
                            || (Number.isFinite(surfaceIndex) && selectedSurfaceIds.has(surfaceIndex));
                        if (!isSelected) continue;
                        const value = Number(coeff[totalKey]);
                        if (!Number.isFinite(value)) continue;
                        selected.push(value);
                    }
                    v = rustSeidelSum(operand.operand,selected);
                }
            }

            const value = Number.isFinite(v) ? v : unavailable;

            if (this._runtimeCache) this._runtimeCache.set(cacheKey, value);
            return value;
        } catch (e) {
            console.warn('⚠️ Seidel total evaluation failed:', e);
            if (this._runtimeCache) this._runtimeCache.set(cacheKey, unavailable);
            return unavailable;
        }
    }

    // Use the same eligibility, height and sag kernel for the aggregate,
    // the per-element display and the SQP feasibility projection.
    elementEdges(operand: any, rows = this.getOpticalSystemDataByConfigId(operand.configId)) {
        if (!rows?.length) return [];
        const packed = packRequirementDimensions(rows);
        const cache = new Map([['dimension-rows:' + String(operand.configId || 'active'), packed]]);
        return rows.flatMap((row, i) => {
            if (!(packed.data[i * dimensionStride] & elementFlag)) return [];
            const height = [Number(operand.param2), Number(row.semidia), 10]
                .find(v => Number.isFinite(v) && v > 0)!;
            const current = geometryRequirement({...operand, operand:'EDGE', param1:String(i+1)},rows,cache)
                ?? calculateRequirementElementEdgeThicknessAtRow(rows,i,height,String(operand.param3??''));
            return [{from:i, to:i+1, material:String(row.material), height, current}];
        });
    }

    getOpticalSystemDataByConfigId(configId: any): any[] {
        const system = w.__cooptSystemConfig ?? tryLoadSystemConfigurations();
        const id = String(configId ?? '').trim() || String(system?.activeConfigId ?? '');
        const config = system?.configurations?.find((c: any) => String(c.id) === id || c.name === id);
        const trial = w.__cooptPrescriptionOverride?.[String(config?.id ?? id)];
        if (Array.isArray(trial)) {
            const rows = primaryTraceRows({opticalSubsystems:trial});
            if (rows) return rows;
        }
        return primaryTraceRows(config) ?? config?.opticalSystem ?? getOpticalSystemRows({});
    }

    calculateEFFL(operand: any, opticalSystemData: any[]): number {
        if (!opticalSystemData || opticalSystemData.length === 0) {
            console.warn('EFFL計算: 光学系データがありません');
            return 0;
        }

        const startSurf = parseInt(operand.param2) || 1;
        const endSurf = parseInt(operand.param3) || (opticalSystemData.length - 2);

        const sourceRows = this.getConfigTablesByConfigId(operand.configId).source;
        const param1Raw = (operand && operand.param1 !== undefined && operand.param1 !== null)
            ? String(operand.param1).trim()
            : '';
        const wavelength = (param1Raw === '')
            ? this.getPrimaryWavelengthFromSourceRows(sourceRows)
            : this.getSystemWavelengthFromOperandOrPrimary(operand, sourceRows);

        const subSystemData = this._buildSubsystemBySurfaceIds(opticalSystemData, startSurf, endSurf);
        if (!subSystemData) {
            console.warn(`❌ EFFL計算失敗: 面${startSurf}〜${endSurf}, subsystem build failed`);
            return 0;
        }

        const objectDistance = Number(subSystemData[0]?.thickness);
        const axis = this.getParaxialAxisSelectionForOperand(operand, 'EFFL');
        const group = requirementCardinal(subSystemData, wavelength, null, getParaxialMeridianFromAxis(axis));
        if (group && Number.isFinite(group.conjugate)) return group.conjugate;
        const initialAlpha = Number.isFinite(objectDistance) && objectDistance !== 0 ? -1 / objectDistance : 0;
        const paraxialResult = requirementBasis(subSystemData, wavelength, 1, initialAlpha)
            ?? calculateFullSystemParaxialTrace(subSystemData, wavelength) as any;

        if (!paraxialResult || Math.abs(paraxialResult.finalAlpha) < 1e-10) {
            console.warn(`❌ EFFL計算失敗: 面${startSurf}〜${endSurf}, 波長${wavelength}μm`);
            return 0;
        }

        const efl = 1.0 / paraxialResult.finalAlpha;
        return efl;
    }

    getData(): any[] {
        return this.operands;
    }

    updateParameterHeaders(rowData: any): void {
        const operand = rowData.operand;
        const definition = OPERAND_DEFINITIONS[operand];

        console.log('🔄 Updating parameter headers for operand:', operand, definition);

        if (!operand || !definition || !definition.parameters) {
            const paramFields = ['param1', 'param2', 'param3', 'param4'];
            paramFields.forEach((field: string) => {
                const column = this.table.getColumn(field);
                if (column) {
                    const headerElement = column.getElement().querySelector('.tabulator-col-title');
                    if (headerElement) {
                        headerElement.textContent = '-';
                        console.log(`  ✓ Set ${field} header to: -`);
                    }
                }
            });
            return;
        }

        const paramFields = ['param1', 'param2', 'param3', 'param4'];

        paramFields.forEach((field: string) => {
            const column = this.table.getColumn(field);
            if (!column) return;

            const headerElement = column.getElement().querySelector('.tabulator-col-title');
            if (!headerElement) return;

            const paramDef = Array.isArray(definition.parameters)
                ? definition.parameters.find((p: any) => p && p.key === field)
                : null;

            if (paramDef && paramDef.label) {
                headerElement.textContent = paramDef.label;
                console.log(`  ✓ Set ${field} header to: ${paramDef.label}`);
            } else {
                headerElement.textContent = '-';
                console.log(`  ✓ Set ${field} header to: -`);
            }
        });
    }

    resetParameterHeaders(): void {
        const defaultTitles: Record<string, string> = {
            param1: '-',
            param2: '-',
            param3: '-',
            param4: '-'
        };

        Object.entries(defaultTitles).forEach(([field, title]: [string, string]) => {
            const column = this.table.getColumn(field);
            if (column) {
                const headerElement = column.getElement().querySelector('.tabulator-col-title');
                if (headerElement) {
                    headerElement.textContent = title;
                }
            }
        });
    }

    setData(data: any[]): void {
        if (!Array.isArray(data)) {
            console.warn('Merit Function setData: 無効なデータ形式');
            return;
        }

        const { operands, droppedInvalidEffl } = this.normalizeMeritOperands(data);
        this.operands = operands;
        this.updateRowNumbers();

        if (droppedInvalidEffl.length > 0) {
            console.warn('⚠️ Merit Function: dropped invalid EFFL operands that reference non-existent surfaces:', droppedInvalidEffl.map((operand: any) => ({
                id: operand?.id,
                configId: operand?.configId,
                range: `${operand?.param2}-${operand?.param3}`
            })));
        }

        if (this.table) {
            this.table.setData(this.operands);
        }
    }

    loadFromStorage(): void {
        try {
            const data = loadMeritFunctionTableData();
            if (Array.isArray(data) && data.length > 0) {
                const { operands, droppedInvalidEffl } = this.normalizeMeritOperands(data);
                this.operands = operands;
                if (droppedInvalidEffl.length > 0) {
                    console.warn('⚠️ Merit Function: removed invalid EFFL operands from storage:', droppedInvalidEffl.map((operand: any) => ({
                        id: operand?.id,
                        configId: operand?.configId,
                        range: `${operand?.param2}-${operand?.param3}`
                    })));
                    saveMeritFunctionTableData(this.operands as any);
                }
            }
        } catch (error) {
            console.error('❌ Merit Function ローカルストレージ読み込みエラー:', error);
        }
    }

    saveToStorage(): void {
        try {
            saveMeritFunctionTableData(this.operands as any);
            console.log('✅ Merit Function データをローカルストレージに保存しました:', this.operands.length, '件');
        } catch (error) {
            console.error('❌ Merit Function ローカルストレージ保存エラー:', error);
        }
    }

    getConfigurationList(): Record<string, string> {
        try {
            const systemConfig = tryLoadSystemConfigurations();
            if (!systemConfig || !systemConfig.configurations) {
                console.log('📋 Configuration リスト: デフォルト (Current のみ)');
                return { "": 'Current' };
            }

            const activeConfig = systemConfig.configurations.find((c: any) => c.id === systemConfig.activeConfigId);
            const activeConfigName = activeConfig ? activeConfig.name : '';

            const configList: Record<string, string> = { "": `Current (${activeConfigName})` };
            systemConfig.configurations.forEach((config: any) => {
                configList[String(config.id)] = config.name;
            });

            console.log('📋 Configuration リスト:', configList);
            return configList;
        } catch (error) {
            console.error('Configuration リスト取得エラー:', error);
            return { "": 'Current' };
        }
    }

    getMeritScopeOptions(rowData: any): Record<string, string> {
        const options: Record<string, string> = { '0': '0 (Total)' };

        try {
            const opticalSystemData = this.getOpticalSystemDataByConfigId(rowData?.configId);
            if (Array.isArray(opticalSystemData) && opticalSystemData.length > 0) {
                for (let i = 1; i < opticalSystemData.length; i++) {
                    const row = opticalSystemData[i];
                    const surfaceId = Number(row?.id);
                    if (!Number.isFinite(surfaceId)) continue;

                    const objectType = String(row?.['object type'] ?? row?.objectType ?? row?.object ?? '').trim();
                    const comment = String(row?.comment ?? '').trim();
                    const suffix = objectType ? ` ${objectType}` : (comment ? ` ${comment}` : '');
                    options[String(surfaceId)] = `${surfaceId} (Surface ${surfaceId}${suffix ? `: ${suffix}` : ''})`;
                }
            }
        } catch (error) {
            console.warn('[Merit Scope] Failed to build surface options:', error);
        }

        const project = w.__cooptSystemConfig ?? tryLoadSystemConfigurations();
        const config = project?.configurations?.find((c:any) => String(c.id) === String(rowData?.configId || project.activeConfigId));
        const rows = this.getOpticalSystemDataByConfigId(config?.id);
        for (const group of config?.opticalSubsystems ?? []) {
            if (this.subsystemSelection(rows, group.id, config.id)) options['SYS:'+group.id] = group.name;
        }
        return options;
    }

    formatMeritScopeValue(rowData: any, value: any): string {
        const raw = String(value ?? '0').trim();
        const options = this.getMeritScopeOptions(rowData);
        return options[raw] || raw || '0 (Total)';
    }

    resolveMeritScopeSelection(rawValue: any, opticalSystemData: any[], configId: any): any {
        const value = String(rawValue ?? '0').trim();
        if (!value || value === '0' || value.toUpperCase() === 'ALL') {
            return { kind: 'total', value: '0' };
        }

        if (/^\d+$/.test(value)) {
            return { kind: 'surface', value, surface: Math.max(0, Math.floor(Number(value))) };
        }

        const selected = this.subsystemSelection(opticalSystemData, value.replace(/^SYS:/,''), configId);
        if (selected) return selected;
        return { kind: 'total', value: '0' };
    }

    getSurfaceList(rowData: any): any {
        const operandType = rowData?.operand || '';
        const isSpotSizeOperand = operandType.startsWith('SPOT_SIZE');
        
        if (!isSpotSizeOperand) {
            return {};
        }

        try {
            const opticalSystemData = this.getOpticalSystemDataByConfigId(rowData?.configId);
            if (!Array.isArray(opticalSystemData) || opticalSystemData.length === 0) {
                return { '': '(Image)' };
            }

            const surfaceList: any = { '': '(Image)' };
            
            for (let i = 0; i < opticalSystemData.length; i++) {
                const row = opticalSystemData[i];
                if (!row) continue;
                
                const surfaceNumber = i;
                const objectType = String(row['object type'] || row.objectType || row.object || '').trim();
                const comment = String(row.comment || '').trim();
                
                let label = `S${surfaceNumber}`;
                if (objectType) {
                    label += ` (${objectType})`;
                } else if (comment) {
                    label += ` (${comment})`
                }
                
                surfaceList[String(surfaceNumber + 1)] = label;
            }
            
            return surfaceList;
        } catch (err) {
            console.warn('Surface list generation error:', err);
            return { '': '(Image)' };
        }
    }

    getConfigName(configId: any): string {
        if (!configId && configId !== 0) {
            try {
                const systemConfig = tryLoadSystemConfigurations();
                if (systemConfig && systemConfig.configurations) {
                    const activeConfig = systemConfig.configurations.find((c: any) => c.id === systemConfig.activeConfigId);
                    if (activeConfig) {
                        return `Current (${activeConfig.name})`;
                    }
                }
            } catch (e) {
                console.warn('Active config名取得エラー:', e);
            }
            return 'Current';
        }

        try {
            const systemConfig = tryLoadSystemConfigurations();
            if (!systemConfig || !systemConfig.configurations) {
                return 'Current';
            }

            const config = systemConfig.configurations.find((c: any) => String(c.id) === String(configId));
            return config ? config.name : 'Current';
        } catch (error) {
            console.error('Config 名取得エラー:', error);
            return 'Current';
        }
    }
}

const __cooptInitMeritFunctionEditor = (): boolean => {
    try {
        if (typeof window === 'undefined') return false;

        if (w.meritFunctionEditor) {
            w.meritFunctionEditor.initializeTable();
            w.meritFunctionEditor.initializeEventListeners();
            return true;
        }
        
        w.meritFunctionEditor = new MeritFunctionEditor();

        try {
            if (!w.__cooptLastSpotSizeDebug) {
                w.__cooptLastSpotSizeDebug = {
                    ok: false,
                    reason: 'not-evaluated',
                    targetSurfaceIndex: null,
                    rayCountRequested: null,
                    rayStartsGenerated: null,
                    legacyFallbackHits: null,
                    wavelength: null,
                    fastModeEnabled: null,
                    lastRayTraceFailure: null
                };
            }
        } catch (_) {}
        return true;
    } catch (error) {
        console.error('❌ Merit Function Editor初期化エラー:', error);
        return false;
    }
};

// Expose initializer for React fallback (GitHub Pages can miss auto-init timing).
try {
    if (typeof window !== 'undefined') {
        (window as any).__cooptInitMeritFunctionEditor = __cooptInitMeritFunctionEditor;
    }
} catch (_) {}

const __cooptScheduleMeritFunctionInit = (): void => {
    if (__cooptInitMeritFunctionEditor()) return;

    if (typeof window !== 'undefined') {
        if (w.__cooptReactMounted) {
            setTimeout(() => __cooptInitMeritFunctionEditor(), 50);
        } else {
            window.addEventListener('coopt:react-mounted', () => {
                setTimeout(() => __cooptInitMeritFunctionEditor(), 100);
            }, { once: true });
        }

        let retryCount = 0;
        const maxRetries = 20;
        const retryInterval = setInterval(() => {
            retryCount++;
            if (__cooptInitMeritFunctionEditor() || retryCount >= maxRetries) {
                clearInterval(retryInterval);
            }
        }, 100);
    }
};

if (typeof document !== 'undefined' && document?.addEventListener) {
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => {
            __cooptScheduleMeritFunctionInit();
        });
    } else {
        __cooptScheduleMeritFunctionInit();
    }
}

export { MeritFunctionEditor, OPERAND_DEFINITIONS };

try {
    if (typeof globalThis !== 'undefined') {
        w.__cooptSummarizeSpotSizeDebug = function __cooptSummarizeSpotSizeDebug() {
            const byId = w.__cooptSpotSizeDebugByReqRowId;
            if (!byId || typeof byId !== 'object') return {};
            const out: any = {};
            for (const [k, v] of Object.entries(byId)) {
                if (!v || typeof v !== 'object') continue;
                out[k] = {
                    ok: (v as any).ok,
                    reason: (v as any).reason,
                    configId: (v as any).configId,
                    reqRowIndex: (v as any).reqRowIndex,
                    reqOp: (v as any).reqOp,
                    objectIndex0: (v as any).objectIndex0,
                    hits: (v as any).hits,
                    resultUm: (v as any).resultUm,
                    spotDiagFailureAnySummary: (v as any).spotDiagFailureAnySummary,
                    targetSurfaceIndex: (v as any).targetSurfaceIndex,
                    uiSurfaceIdUsed: (v as any).uiSurfaceIdUsed,
                    uiSurfaceIndexResolved: (v as any).uiSurfaceIndexResolved,
                    imageSurfaceIndex: (v as any).imageSurfaceIndex,
                    opticalSystemSurfaceCount: (v as any).opticalSystemSurfaceCount,
                    targetRowObjectType: (v as any).targetRowObjectType,
                    targetRowSurfType: (v as any).targetRowSurfType,
                    settingsSurfaceIdUsed: (v as any).settingsSurfaceIdUsed,
                    settingsRowIndexUsed: (v as any).settingsRowIndexUsed,
                    objectRowKeys: (v as any).objectRowKeys,
                    objectRowSummary: (v as any).objectRowSummary,
                    error: (v as any).error
                };
            }
            return out;
        };

        w.__cooptPrintSpotSizeDebugTable = function __cooptPrintSpotSizeDebugTable() {
            const o = w.__cooptSummarizeSpotSizeDebug ? w.__cooptSummarizeSpotSizeDebug() : {};
            const rows = Object.entries(o).map(([reqRowId, v]: [string, any]) => ({
                reqRowId,
                ok: v.ok,
                reason: v.reason,
                configId: v.configId,
                reqRowIndex: v.reqRowIndex,
                objectIndex0: v.objectIndex0,
                hits: v.hits,
                resultUm: v.resultUm,
                targetSurfaceIndex: v.targetSurfaceIndex,
                uiSurfaceIdUsed: v.uiSurfaceIdUsed,
                opticalSystemSurfaceCount: v.opticalSystemSurfaceCount,
                targetRowObjectType: v.targetRowObjectType,
                targetRowSurfType: v.targetRowSurfType,
                objectKeysN: Array.isArray(v.objectRowKeys) ? v.objectRowKeys.length : null,
                objectSummary: v.objectRowSummary,
                error: v.error
            }));
            try { console.table(rows); } catch (_) { /* ignore */ }
            return rows;
        };
    }
} catch (_) {}
