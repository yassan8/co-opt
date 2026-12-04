import { createDefaultConfiguration } from '../data/table-configuration';
import { isCurrentProject, serializePrescriptionProject } from '../data/project-format';
import { createSequentialPrescription, primaryTraceRows } from '../data/optical-subsystems';
import { installAppearance } from '../src/shared/appearance.ts';
import { setUiLabel, setUiTitle, uiText } from '../src/shared/ui-language.ts';
// ui/dom-event-handlers.ts
// DOM event handlers orchestration: comprehensive UI management for the entire application

// Typed window reference to avoid TypeScript 'as any' syntax in compiled output
declare global {
  interface Window {
    [key: string]: any;
  }
}
const w: Record<string, any> = window;
const RENDER_DESIGN_INTENT_SYNC_KEY = 'coopt.render.designIntentLiveSync';

function __cooptIsRenderDesignIntentLiveSyncEnabled(): boolean {
    try {
        const stored = localStorage.getItem(RENDER_DESIGN_INTENT_SYNC_KEY);
        if (stored === null) {
            localStorage.setItem(RENDER_DESIGN_INTENT_SYNC_KEY, 'true');
            return true;
        }
        return stored === 'true';
    } catch (_) {
        return true;
    }
}

function __cooptGetSystemConfig(): any {
    try {
        if (typeof w.loadSystemConfigurations === 'function') {
            return w.loadSystemConfigurations();
        }
    } catch (_) {}

    const rowsMateriallyDiffer = (a: any[], b: any[]): boolean => {
        if (!Array.isArray(a) || !Array.isArray(b)) return true;
        if (a.length !== b.length) return true;
        const keys = [
            'id', 'object type', 'surfType', 'radius', 'radiusX', 'radiusY', 'thickness', 'semidia',
            'material', 'conic', 'coef1', 'coef2', 'coef3', 'coef4', 'coef5', 'coef6', 'coef7', 'coef8', 'coef9', 'coef10'
        ];
        for (let i = 0; i < a.length; i++) {
            const left = a[i] || {};
            const right = b[i] || {};
            for (const key of keys) {
                const lv = String(left?.[key] ?? '').trim();
                const rv = String(right?.[key] ?? '').trim();
                if (lv !== rv) return true;
            }
        }
        return false;
    };
    try {
        return loadSystemConfigurations();
    } catch (_) {
        return null;
    }
}

function __cooptCloneSystemConfig(): any {
    try {
        const cfg = __cooptGetSystemConfig();
        return cfg && typeof cfg === 'object' ? JSON.parse(JSON.stringify(cfg)) : null;
    } catch (_) {
        return null;
    }
}

function __cooptCloneCanonicalSystemConfig(): any {
    try {
        const persistedConfig = (typeof loadPersistedSystemConfigurationsFromTableConfig === 'function')
            ? loadPersistedSystemConfigurationsFromTableConfig()
            : null;
        if (persistedConfig && typeof persistedConfig === 'object' && Array.isArray(persistedConfig.configurations) && persistedConfig.configurations.length > 0) {
            return JSON.parse(JSON.stringify(persistedConfig));
        }
    } catch (_) {}
    return __cooptCloneSystemConfig();
}

function __cooptPublishRuntimeSystemConfigSnapshot(systemConfig: any, deferMs = 1500): void {
    try {
        const cloned = systemConfig && typeof systemConfig === 'object'
            ? JSON.parse(JSON.stringify(systemConfig))
            : null;
        if (!cloned) return;
        w.__cooptSystemConfig = cloned;
        w.__cooptPreferRuntimeSystemConfig = true;
        w.__cooptDeferDerivedUiUntil = Date.now() + Math.max(0, Number(deferMs) || 0);
    } catch (_) {}
}

function cooptLoadCanonicalDesignIntentSystemConfig(): any {
    try {
        const persistedConfig = (typeof loadPersistedSystemConfigurationsFromTableConfig === 'function')
            ? loadPersistedSystemConfigurationsFromTableConfig()
            : null;
        if (persistedConfig && Array.isArray(persistedConfig.configurations) && persistedConfig.configurations.length > 0) {
            return persistedConfig;
        }
    } catch (_) {}
    try {
        return (typeof loadSystemConfigurations === 'function') ? loadSystemConfigurations() : null;
    } catch (_) {
        return null;
    }
}

// Import statements (all .ts → .js for ESM runtime)
import { getGlassDataWithSellmeier, findSimilarGlassNames, findSimilarGlassesByNdVd } from '../data/glass.ts';
import { openGlassMapWindow } from '../data/glass-map.ts';
import { resolveSubstrateDispersion } from '../analysis/material-dispersion.ts';
import { PRESCRIPTION_VERSION } from '../data/surface-schema';
import { getOrCreateCooptWindowSyncSenderId, requestUpdateSurfaceNumberSelect } from '../core/window-facade.ts';
import { 
    getCompressedStringFromLocation, 
    decodeAllDataFromCompressedString,
    encodeAllDataToCompressedString,
    buildShareUrlFromCompressedString
} from '../utils/url-share.ts';
import { getWindowDebugBagValue } from '../utils/window-debug-bag.ts';
import { setupOpticalSystemChangeListeners, setupAnalysisWindows } from './event-handlers.ts';
import { parseZMXArrayBufferToOpticalSystemRows } from '../import-export/zemax-import.ts';
import { listDesignVariables } from '../optimization/design-variables.ts';
import { calculateParaxialData, getRefractiveIndex } from '../raytracing/core/ray-paraxial.ts';
import {
    loadSystemConfigurations as loadSystemConfigurationsFromTableConfig,
    loadPersistedSystemConfigurations as loadPersistedSystemConfigurationsFromTableConfig,
    saveSystemConfigurations as saveSystemConfigurationsFromTableConfig,
    saveCurrentToActiveConfiguration as saveCurrentToActiveConfigurationFromTableConfig,
    loadActiveConfigurationToTables as loadActiveConfigurationToTablesFromTableConfig,
    clearAllPersistedState,
    getLensSectionInputBinding,
    normalizeLensSectionAnalysisInputs,
    setLensSectionInputBinding,
    type LensSectionInputBinding,
    type LensSectionPort
} from '../data/table-configuration.ts';
import {
    loadTableData as loadSourceTableData,
    saveTableData as saveSourceTableData,
    tryLoadPersistedTableData as tryLoadPersistedSourceTableData
} from '../data/table-source.ts';
import {
    loadTableData as loadOpticalSystemTableData,
    saveTableData as saveOpticalSystemTableData
} from '../data/table-optical-system.ts';
import {
    loadTableData as loadMeritFunctionTableData,
    saveTableData as saveMeritFunctionTableData
} from '../data/table-merit-function.ts';
import {
    loadTableData as loadObjectTableData,
    saveTableData as saveObjectTableData
} from '../data/table-object.ts';
import {
    loadTableData as loadSystemRequirementsTableData,
    saveTableData as saveSystemRequirementsTableData
} from '../data/table-system-requirements.ts';
import { loadBundledExampleProjectJson } from '../utils/default-project-loader.ts';
import { createOptimizationActivityGuard } from '../utils/optimization-activity-guard.ts';
import { isTauriRuntime } from '../src/desktop/runtime.ts';
import { saveJsonFromNativeDialog } from '../src/desktop/adapters/file.ts';
import { basenameFromPath } from '../src/desktop/runtime.ts';
import {
    requiresExpandedRowsForDesignIntentChange,
    requiresZoomUiRefreshForDesignIntentChange,
    reconcileDesignIntentVariableValues,
    syncDesignIntentParameterToVariable
} from './design-intent-refresh-policy.ts';
import { clearOptimizerStop } from '../src/desktop/ipc/client.ts';
import { createOPDCalculator, createWavefrontAnalyzer } from '../evaluation/wavefront/wavefront.ts';
import { getLastWavefrontMap, getLastWavefrontMeta, patchLastWavefrontMap } from '../evaluation/wavefront/last-wavefront-runtime.ts';

// Type definitions
type BlockType = string;
type FieldValue = string | number | boolean | null | undefined;
type ChangeRecord = {
    blockId: string;
    blockType: BlockType;
    variable?: string;
    kind?: string;
    role?: string;
    oldValue: FieldValue;
    newValue: FieldValue;
};

// Default stop semiDiameter constant
const DEFAULT_STOP_SEMI_DIAMETER = 10;
const COOPT_AUTO_APERTURE_MARGIN_FACTOR = 1.03;
const COOPT_AUTO_APERTURE_MARGIN_MM = 0.01;

function __cooptApplyAutoApertureMargin(radiusMm: number, factor = COOPT_AUTO_APERTURE_MARGIN_FACTOR, absoluteMm = COOPT_AUTO_APERTURE_MARGIN_MM): number {
    const radius = Number(radiusMm);
    if (!(Number.isFinite(radius) && radius > 0)) return radius;
    const marginFactor = Number.isFinite(Number(factor)) && Number(factor) >= 1 ? Number(factor) : COOPT_AUTO_APERTURE_MARGIN_FACTOR;
    const marginMm = Number.isFinite(Number(absoluteMm)) && Number(absoluteMm) >= 0 ? Number(absoluteMm) : COOPT_AUTO_APERTURE_MARGIN_MM;
    return Math.max(radius * marginFactor, radius + marginMm);
}

function __cooptAppendImageHeightDiagToSystemData(record: any): void {
    try {
        const textarea = (document.getElementById('system-data')
            || document.getElementById('systemData')
            || document.querySelector('textarea[data-system-data]')
            || document.querySelector('#system-data, #systemData, textarea.system-data')) as HTMLTextAreaElement | null;
        if (!textarea) return;
        const line = `[ImageHeightDiag] ${String(record?.label ?? 'unknown')} ${JSON.stringify(record)}`;
        textarea.value = textarea.value ? `${textarea.value}\n${line}` : line;
    } catch (_) {}
}

function __cooptSetSystemDataText(text: string): void {
    const value = String(text ?? '');
    try {
        w.__cooptSystemDataText = value;
    } catch (_) {}
    try {
        localStorage.setItem('coopt.systemDataText', value);
    } catch (_) {}
    try {
        if (typeof w.__cooptPushSystemDataText === 'function') {
            w.__cooptPushSystemDataText(value);
            return;
        }
    } catch (_) {}
    try {
        const textarea = (document.getElementById('system-data')
            || document.getElementById('systemData')
            || document.querySelector('textarea[data-system-data]')
            || document.querySelector('#system-data, #systemData, textarea.system-data')) as HTMLTextAreaElement | null;
        if (textarea) textarea.value = value;
    } catch (_) {}
}

function __cooptSummarizeImageHeightDiag(record: any): string {
    const label = String(record?.label ?? 'unknown');
    const renderErrorX = Number(record?.renderError?.x);
    const renderErrorY = Number(record?.renderError?.y);
    const solveErrorX = Number(record?.error?.x ?? record?.solve?.error?.x);
    const solveErrorY = Number(record?.error?.y ?? record?.solve?.error?.y);
    if (Number.isFinite(renderErrorX) || Number.isFinite(renderErrorY)) {
        return `ImageHeightDiag ${label}\nrenderError: x=${Number.isFinite(renderErrorX) ? renderErrorX.toFixed(6) : 'n/a'}, y=${Number.isFinite(renderErrorY) ? renderErrorY.toFixed(6) : 'n/a'}`;
    }
    if (Number.isFinite(solveErrorX) || Number.isFinite(solveErrorY)) {
        return `ImageHeightDiag ${label}\nsolveError: x=${Number.isFinite(solveErrorX) ? solveErrorX.toFixed(6) : 'n/a'}, y=${Number.isFinite(solveErrorY) ? solveErrorY.toFixed(6) : 'n/a'}`;
    }
    return `ImageHeightDiag ${label}`;
}

function setupImageHeightDiagnosticsBridge(): void {
    if ((window as any).__cooptImageHeightDiagBridgeBound === true) return;
    (window as any).__cooptImageHeightDiagBridgeBound = true;

    window.addEventListener('message', (event) => {
        try {
            if (event?.data?.type !== 'COOPT_IMAGEHEIGHT_DIAG') return;
            const record = event.data.payload;
            const logs = Array.isArray((window as any).__COOPT_IMAGEHEIGHT_DIAG_LOGS)
                ? (window as any).__COOPT_IMAGEHEIGHT_DIAG_LOGS
                : [];
            logs.push(record);
            if (logs.length > 50) logs.splice(0, logs.length - 50);
            (window as any).__COOPT_IMAGEHEIGHT_DIAG_LOGS = logs;
            (window as any).__COOPT_LAST_IMAGEHEIGHT_DIAG = record;
        } catch (error) {
            console.warn('⚠️ [ImageHeightDiag] Failed to receive diagnostic message:', error);
        }
    });
}

// ============================================================================
// PARAMETER SLIDER HELPER FUNCTIONS
// ============================================================================

/**
 * Get display precision for parameter values
 */
function __zmxPickPrimaryWavelengthMicrons(wavelengthsFromWAVE: number[]): number {
    if (!Array.isArray(wavelengthsFromWAVE) || wavelengthsFromWAVE.length === 0) return NaN;
    return wavelengthsFromWAVE[0];
}

function __zmxReadSemidiaMm(row: any): number {
    const sd = row?.semidia ?? row?.['semidia(mm)'] ?? row?.semidiameter;
    const n = Number(sd);
    return Number.isFinite(n) ? n : NaN;
}

function __zmxReadPositiveFiniteSemidiaMm(row: any): number | null {
    const n = __zmxReadSemidiaMm(row);
    return Number.isFinite(n) && n > 0 ? n : null;
}

function __zmxIsPhysicalOpticalRow(row: any): boolean {
    if (!row || typeof row !== 'object') return false;
    const objectType = String(row?.['object type'] ?? row?.object ?? '').trim().toLowerCase();
    if (objectType === 'object' || objectType === 'stop' || objectType === 'image') return false;
    const surfType = String(row?.surfType ?? row?.['surf type'] ?? '').trim().toLowerCase().replace(/\s+/g, '');
    if (surfType === 'coordtrans' || surfType === 'coordbreak' || surfType === 'coordinatebreak') return false;
    return true;
}

function __zmxIsImageOpticalRow(row: any): boolean {
    if (!row || typeof row !== 'object') return false;
    const objectType = String(row?.['object type'] ?? row?.object ?? row?.Object ?? '').trim().toLowerCase();
    return objectType === 'image' || objectType.startsWith('image');
}

function __zmxGetRayPathPointIndexForSurfaceIndex(rows: any[], surfaceIndex0: number): number | null {
    if (!Array.isArray(rows)) return null;
    const sIdx = Number(surfaceIndex0);
    if (!Number.isInteger(sIdx) || sIdx < 0 || sIdx >= rows.length) return null;
    const row = rows[sIdx];
    const surfType = String(row?.surfType ?? row?.['surf type'] ?? '').trim().toLowerCase().replace(/\s+/g, '');
    const objectType = String(row?.['object type'] ?? row?.object ?? row?.Object ?? '').trim().toLowerCase();
    const blockType = String(row?._blockType ?? row?.blockType ?? '').trim().toLowerCase();
    const isSkippedRow = objectType === 'object'
        || surfType === 'coordtrans'
        || surfType === 'coordinatebreak'
        || surfType === 'ct'
        || blockType === 'gap'
        || blockType === 'airgap';
    if (isSkippedRow) return null;

    let count = 0;
    for (let i = 0; i <= sIdx; i++) {
        const r = rows[i];
        const st = String(r?.surfType ?? r?.['surf type'] ?? '').trim().toLowerCase().replace(/\s+/g, '');
        const ot = String(r?.['object type'] ?? r?.object ?? r?.Object ?? '').trim().toLowerCase();
        const bt = String(r?._blockType ?? r?.blockType ?? '').trim().toLowerCase();
        if (ot === 'object') continue;
        if (st === 'coordtrans' || st === 'coordinatebreak' || st === 'ct') continue;
        if (bt === 'gap' || bt === 'airgap') continue;
        count++;
    }
    return count > 0 ? count : null;
}

function __zmxTransformPointToSurfaceLocal(globalPoint: any, surfaceInfo: any): { x: number; y: number; z: number } | null {
    if (!globalPoint || !surfaceInfo?.origin) return null;
    const translated = {
        x: Number(globalPoint.x) - Number(surfaceInfo.origin.x),
        y: Number(globalPoint.y) - Number(surfaceInfo.origin.y),
        z: Number(globalPoint.z) - Number(surfaceInfo.origin.z)
    };
    if (!Number.isFinite(translated.x) || !Number.isFinite(translated.y) || !Number.isFinite(translated.z)) return null;

    const mInv = surfaceInfo?.inverseRotationMatrix;
    if (Array.isArray(mInv) && Array.isArray(mInv[0])) {
        return {
            x: mInv[0][0] * translated.x + mInv[0][1] * translated.y + mInv[0][2] * translated.z,
            y: mInv[1][0] * translated.x + mInv[1][1] * translated.y + mInv[1][2] * translated.z,
            z: mInv[2][0] * translated.x + mInv[2][1] * translated.y + mInv[2][2] * translated.z
        };
    }

    const m = surfaceInfo?.rotationMatrix;
    if (Array.isArray(m) && Array.isArray(m[0])) {
        return {
            x: m[0][0] * translated.x + m[1][0] * translated.y + m[2][0] * translated.z,
            y: m[0][1] * translated.x + m[1][1] * translated.y + m[2][1] * translated.z,
            z: m[0][2] * translated.x + m[1][2] * translated.y + m[2][2] * translated.z
        };
    }

    return translated;
}

function __zmxResolveImageSurfaceSemidiaFromChiefRays(rows: any[], wavelengthMicrons: number, objectRows: any[] = []): number | null {
    try {
        if (!Array.isArray(rows) || rows.length === 0) return null;
        const imageSurfaceIndex = rows.findIndex((row: any) => __zmxIsImageOpticalRow(row));
        if (imageSurfaceIndex < 0) return null;

        const isInfinite = __zmxIsInfiniteConjugateFromObjectRow(rows[0]);
        const rowsForTrace = __zmxBuildRowsForSemidiaTrace(rows);
        const traceObjectSamples = (Array.isArray(objectRows) ? objectRows : [])
            .map((row: any) => {
                const sourceIndex = Array.isArray(objectRows) ? objectRows.indexOf(row) : -1;
                const sample = {
                    x: Number(row?.xHeightAngle ?? row?.x ?? row?.fieldX ?? 0),
                    y: Number(row?.yHeightAngle ?? row?.y ?? row?.fieldY ?? 0),
                    ...(Number.isFinite(Number(row?.z)) ? { z: Number(row.z) } : {}),
                    ...(sourceIndex >= 0 ? { objectIndex: sourceIndex } : {})
                };
                const normalized = __cooptNormalizeObjectSampleForTrace(sample, row, rowsForTrace, wavelengthMicrons, isInfinite) as any;
                if (sourceIndex >= 0 && (normalized?.objectIndex === undefined || normalized?.objectIndex === null)) {
                    normalized.objectIndex = sourceIndex;
                }
                return normalized;
            })
            .filter((sample: any) => Number.isFinite(Number(sample?.x)) && Number.isFinite(Number(sample?.y)));
        if (traceObjectSamples.length === 0) return null;

        const tracedRows = isInfinite
            ? rowsForTrace.map((row: any, index: number) => (index === 0 ? { ...(row || {}), thickness: 0 } : row))
            : rowsForTrace;
        const rays = isInfinite
            ? (typeof w.generateInfiniteSystemCrossBeam === 'function'
                ? w.generateInfiniteSystemCrossBeam(tracedRows, traceObjectSamples.map((sample: any) => ({
                    x: Number(sample?.x) || 0,
                    y: Number(sample?.y) || 0,
                    ...(Number.isInteger(Number(sample?.objectIndex)) ? { objectIndex: Number(sample.objectIndex) } : {})
                })), {
                    rayCount: 1,
                    wavelength: wavelengthMicrons,
                    debugMode: false,
                    crossType: 'both',
                    targetSurfaceIndex: imageSurfaceIndex,
                    angleUnit: 'deg',
                    chiefZ: -20
                })
                : null)
            : (typeof w.generateCrossBeam === 'function'
                ? w.generateCrossBeam(tracedRows, traceObjectSamples.map((sample: any) => ({
                    x: Number(sample?.x) || 0,
                    y: Number(sample?.y) || 0,
                    z: Number(sample?.z) || 0,
                    ...(Number.isInteger(Number(sample?.objectIndex)) ? { objectIndex: Number(sample.objectIndex) } : {})
                })), {
                    rayCount: 1,
                    wavelength: wavelengthMicrons,
                    debugMode: false,
                    crossType: 'both'
                })
                : null);
        if (!rays) return null;

        let tracedRays: any[] = [];
        if (Array.isArray(rays?.allTracedRays)) {
            tracedRays = rays.allTracedRays;
        } else if (Array.isArray(rays?.objectResults)) {
            for (const objResult of rays.objectResults) {
                if (Array.isArray(objResult?.tracedRays)) tracedRays.push(...objResult.tracedRays);
            }
        } else if (Array.isArray(rays?.rays)) {
            tracedRays = rays.rays;
        }
        if (tracedRays.length === 0) return null;

        const chiefRays = tracedRays.filter((ray: any) => {
            const type = String(ray?.beamType ?? ray?.type ?? ray?.side ?? ray?.role ?? '').trim().toLowerCase();
            return !type || type.includes('chief') || type.includes('center') || type.includes('middle');
        });
        const candidateRays = chiefRays.length > 0 ? chiefRays : tracedRays;
        const pointIndex = __zmxGetRayPathPointIndexForSurfaceIndex(tracedRows, imageSurfaceIndex);
        const calcSurfaceOrigins = (w as any).calculateSurfaceOrigins || (w as any).mainDebugFunctions?.calculateSurfaceOrigins;
        const surfaceInfoList = typeof calcSurfaceOrigins === 'function' ? calcSurfaceOrigins(tracedRows) : null;
        const imageSurfaceInfo = Array.isArray(surfaceInfoList) ? surfaceInfoList[imageSurfaceIndex] : null;

        let maxHeight = 0;
        for (const ray of candidateRays) {
            const rayPath = Array.isArray(ray?.rayPath)
                ? ray.rayPath
                : (Array.isArray(ray?.rayPathToTarget)
                    ? ray.rayPathToTarget
                    : (Array.isArray(ray?.path) ? ray.path : null));
            if (!Array.isArray(rayPath) || rayPath.length === 0) continue;

            let imagePoint = null;
            if (pointIndex !== null && pointIndex >= 0 && pointIndex < rayPath.length) {
                const direct = rayPath[pointIndex];
                if (direct && Number.isFinite(Number(direct.x)) && Number.isFinite(Number(direct.y))) {
                    imagePoint = direct;
                }
            }
            if (!imagePoint) {
                for (let i = rayPath.length - 1; i >= 0; i--) {
                    const p = rayPath[i];
                    const pSurfaceIndex = Number(p?.surfaceIndex ?? p?.surface ?? p?.surfaceIdx);
                    if (Number.isInteger(pSurfaceIndex) && pSurfaceIndex === imageSurfaceIndex) {
                        if (Number.isFinite(Number(p?.x)) && Number.isFinite(Number(p?.y))) {
                            imagePoint = p;
                            break;
                        }
                    }
                }
            }
            if (!imagePoint) continue;

            const localPoint = imageSurfaceInfo
                ? (__zmxTransformPointToSurfaceLocal(imagePoint, imageSurfaceInfo) || imagePoint)
                : imagePoint;
            const height = Math.max(Math.abs(Number(localPoint?.x) || 0), Math.abs(Number(localPoint?.y) || 0));
            if (Number.isFinite(height)) maxHeight = Math.max(maxHeight, height);
        }

        return maxHeight > 0 ? maxHeight : null;
    } catch (err) {
        console.warn('[autoCalculateMissingSemidia] ImageSurface chief-ray semidia resolution failed:', err);
        return null;
    }
}

function __zmxIsMissingSemidia(row: any): boolean {
    const sd = row?.semidia ?? row?.['semidia(mm)'] ?? row?.semidiameter;
    if (sd === undefined || sd === null) return true;
    if (String(sd).trim() === '') return true;
    const n = Number(sd);
    return !Number.isFinite(n) || n <= 0;
}

function __zmxGetMaxPositiveSemidiaMmFromRows(rows: any[]): number | null {
    let max = 0;
    for (const r of rows) {
        const n = __zmxReadSemidiaMm(r);
        if (Number.isFinite(n) && n > max) max = n;
    }
    return max > 0 ? max : null;
}

function __cooptGetMaxImageHeightTargetMmFromObjectRows(objectRows: any[]): number | null {
    if (!Array.isArray(objectRows) || objectRows.length === 0) return null;
    let maxTarget = 0;
    for (const row of objectRows) {
        const posNorm = String(row?.position ?? '').trim().toLowerCase().replace(/[\s_-]+/g, '');
        if (posNorm !== 'imageheight') continue;
        const x = Math.abs(Number(row?.xHeightAngle) || 0);
        const y = Math.abs(Number(row?.yHeightAngle) || 0);
        maxTarget = Math.max(maxTarget, x, y);
    }
    return maxTarget > 0 ? maxTarget : null;
}

function __zmxGetStopRadiusMmFromRows(rows: any[]): number | null {
    for (const r of rows) {
        const ot = String(r?.['object type'] ?? r?.object ?? '').toLowerCase();
        if (ot === 'stop') {
            const n = __zmxReadSemidiaMm(r);
            return Number.isFinite(n) && n > 0 ? n : null;
        }
    }
    return null;
}

function __zmxGetStopSurfaceIndex(rows: any[]): number {
    if (!Array.isArray(rows)) return -1;
    for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        const ot = String(r?.['object type'] ?? r?.object ?? '').trim().toLowerCase();
        if (ot === 'stop') return i;
    }
    return -1;
}

function __zmxEvaluateEntrancePupilForStopSemidia(rows: any[], stopIndex: number, wavelengthMicrons: number, stopSemidiaMm: number): number | null {
    if (!Array.isArray(rows) || stopIndex < 0 || stopIndex >= rows.length) return null;
    if (!(Number.isFinite(stopSemidiaMm) && stopSemidiaMm > 0)) return null;

    try {
        const cloned = rows.map((r: any) => ({ ...(r || {}) }));
        cloned[stopIndex].semidia = stopSemidiaMm;
        const paraxial = calculateParaxialData(cloned, wavelengthMicrons);
        const enpd = Number(paraxial?.entrancePupilDiameter);
        return Number.isFinite(enpd) && enpd > 0 ? enpd : null;
    } catch (_) {
        return null;
    }
}

function __zmxBacksolveStopSemidiaFromEnpd(rows: any[], wavelengthMicrons: number, targetEnpdMm: number): number | null {
    const target = Number(targetEnpdMm);
    if (!(Number.isFinite(target) && target > 0)) return null;

    const stopIndex = __zmxGetStopSurfaceIndex(rows);
    if (stopIndex < 0) return null;

    const minSd = 1e-4;
    let loSd = Math.max(minSd, target * 0.02);
    let hiSd = Math.max(1, target * 1.5);

    let loEnpd = __zmxEvaluateEntrancePupilForStopSemidia(rows, stopIndex, wavelengthMicrons, loSd);
    let hiEnpd = __zmxEvaluateEntrancePupilForStopSemidia(rows, stopIndex, wavelengthMicrons, hiSd);

    for (let i = 0; i < 24 && (!Number.isFinite(hiEnpd as number) || (hiEnpd as number) < target); i++) {
        hiSd *= 1.8;
        hiEnpd = __zmxEvaluateEntrancePupilForStopSemidia(rows, stopIndex, wavelengthMicrons, hiSd);
        if (hiSd > 1e6) break;
    }
    for (let i = 0; i < 24 && Number.isFinite(loEnpd as number) && (loEnpd as number) > target && loSd > minSd; i++) {
        loSd = Math.max(minSd, loSd / 1.8);
        loEnpd = __zmxEvaluateEntrancePupilForStopSemidia(rows, stopIndex, wavelengthMicrons, loSd);
        if (loSd <= minSd) break;
    }

    let bestSd: number | null = null;
    let bestErr = Infinity;

    const consider = (sd: number, enpd: number | null) => {
        if (!(Number.isFinite(sd) && sd > 0)) return;
        if (!(Number.isFinite(enpd as number) && (enpd as number) > 0)) return;
        const err = Math.abs((enpd as number) - target);
        if (err < bestErr) {
            bestErr = err;
            bestSd = sd;
        }
    };

    consider(loSd, loEnpd);
    consider(hiSd, hiEnpd);

    const hasBracket = Number.isFinite(loEnpd as number)
        && Number.isFinite(hiEnpd as number)
        && (((loEnpd as number) - target) * ((hiEnpd as number) - target) <= 0);

    if (hasBracket) {
        let leftSd = loSd;
        let rightSd = hiSd;
        let leftEnpd = loEnpd as number;
        let rightEnpd = hiEnpd as number;

        for (let i = 0; i < 36; i++) {
            const midSd = (leftSd + rightSd) / 2;
            const midEnpdRaw = __zmxEvaluateEntrancePupilForStopSemidia(rows, stopIndex, wavelengthMicrons, midSd);
            if (!Number.isFinite(midEnpdRaw as number) || (midEnpdRaw as number) <= 0) break;
            const midEnpd = midEnpdRaw as number;
            consider(midSd, midEnpd);

            if (Math.abs(midEnpd - target) <= 1e-4) break;

            if ((leftEnpd - target) * (midEnpd - target) <= 0) {
                rightSd = midSd;
                rightEnpd = midEnpd;
            } else {
                leftSd = midSd;
                leftEnpd = midEnpd;
            }

            if (Math.abs(rightSd - leftSd) <= 1e-8 * Math.max(1, midSd)) break;
        }
    } else {
        const low = Math.max(minSd, target * 0.005);
        const high = Math.max(hiSd, target * 20);
        const span = Math.log(high / low);
        const samples = 40;
        for (let i = 0; i <= samples; i++) {
            const t = i / samples;
            const sd = low * Math.exp(span * t);
            const enpd = __zmxEvaluateEntrancePupilForStopSemidia(rows, stopIndex, wavelengthMicrons, sd);
            consider(sd, enpd);
        }
    }

    return (Number.isFinite(bestSd as number) && (bestSd as number) > 0) ? (bestSd as number) : null;
}

function __zmxResolveSearchRadiusMm(rows: any[], entrancePupilDiameterMm?: number): number {
    const stopRad = __zmxGetStopRadiusMmFromRows(rows);
    if (Number.isFinite(stopRad) && (stopRad as number) > 0) return stopRad as number;

    const enpd = Number(entrancePupilDiameterMm);
    if (Number.isFinite(enpd) && enpd > 0) return enpd / 2;

    const maxSemidia = __zmxGetMaxPositiveSemidiaMmFromRows(rows);
    if (Number.isFinite(maxSemidia) && (maxSemidia as number) > 0) return maxSemidia as number;

    return 10;
}

function __zmxIsInfiniteConjugateFromObjectRow(objectRow: any): boolean {
    const t = objectRow?.thickness;
    if (t === Infinity) return true;
    const s = String(t ?? '').trim();
    return /^inf(inity)?$/i.test(s);
}

function __zmxBuildRowsForSemidiaTrace(rows: any[]): any[] {
    const cloned = Array.isArray(rows) ? rows.map((r: any) => ({ ...(r || {}) })) : [];
    const baseMax = __zmxGetMaxPositiveSemidiaMmFromRows(cloned);
    const hugeSemidia = Math.max(1000, Number.isFinite(baseMax as number) ? Number(baseMax) * 20 : 1000);
    const hugeDiameter = hugeSemidia * 2;

    for (const row of cloned) {
        if (!row || typeof row !== 'object') continue;
        const objType = String(row?.['object type'] ?? row?.object ?? '').trim().toLowerCase();
        const surfType = String(row?.surfType ?? row?.['surf type'] ?? row?.type ?? '').trim().toLowerCase();

        if (objType === 'stop') continue;
        if (objType === 'object' || objType === 'image') continue;
        if (surfType === 'coord trans' || surfType === 'coordinate transform' || surfType === 'ct' || surfType === 'coordtrans' || surfType === 'coordinatetransform') continue;

        row.semidia = hugeSemidia;
        row.__cooptActualSemidia = hugeSemidia;
        row.__cooptExplicitApertureSemidia = hugeSemidia;
        row._apertureWidth = hugeDiameter;
        row._apertureHeight = hugeDiameter;
        row.apertureWidth = hugeDiameter;
        row.apertureHeight = hugeDiameter;
        row.apertureX = hugeDiameter;
        row.apertureY = hugeDiameter;
        row.apertureWidthMm = hugeDiameter;
        row.apertureHeightMm = hugeDiameter;
    }

    return cloned;
}

function __zmxApplyChiefRaySemidiaFloorFromImageHeight(rows: any[], wavelengthMicrons: number, objectRows: any[] = [], options: { apertureMarginFactor?: number; apertureMarginMm?: number } = {}): void {
    try {
        if (!Array.isArray(rows) || rows.length === 0 || !Array.isArray(objectRows) || objectRows.length === 0) return;
        const resolved = __cooptResolveMaxImageHeightObjectSample(objectRows);
        if (!resolved || !objectRows[resolved.index]) return;

        const imageSurfaceIndex = rows.findIndex((row: any) => __zmxIsImageOpticalRow(row));
        const rowsForTrace = __zmxBuildRowsForSemidiaTrace(rows);
        const generateChiefRay = typeof w.generateRayStartPointsForObject === 'function' ? w.generateRayStartPointsForObject : null;
        const traceRayFn = typeof w.traceRay === 'function' ? w.traceRay : null;
        const calcSurfaceOrigins = (w as any).calculateSurfaceOrigins || (w as any).mainDebugFunctions?.calculateSurfaceOrigins;
        if (typeof generateChiefRay !== 'function' || typeof traceRayFn !== 'function' || typeof calcSurfaceOrigins !== 'function') return;

        const rayStarts = generateChiefRay(objectRows[resolved.index], rowsForTrace, 1, null, {
            wavelengthUm: wavelengthMicrons,
            wavelength: wavelengthMicrons,
            aimThroughStop: true,
            useChiefRayAnalysis: true,
            allowStopBasedOriginSolve: true,
            ...(imageSurfaceIndex >= 0 ? { targetSurfaceIndex: imageSurfaceIndex } : {})
        });
        if (!Array.isArray(rayStarts) || rayStarts.length === 0) return;

        const chiefRay = rayStarts[0];
        if (!chiefRay?.startP || !chiefRay?.dir) return;

        const tracedPath = traceRayFn(
            rowsForTrace,
            {
                pos: chiefRay.startP,
                dir: chiefRay.dir,
                wavelength: wavelengthMicrons,
            },
            1.0,
            null,
            imageSurfaceIndex >= 0 ? imageSurfaceIndex : null,
            { allowNonStrict: true, requireWasmRayTracing: false, disableWasmRayTracing: false }
        );
        if (!Array.isArray(tracedPath) || tracedPath.length === 0) return;

        const surfaceInfoList = calcSurfaceOrigins(rowsForTrace);
        const updates: string[] = [];

        for (let surfaceIndex = 0; surfaceIndex < rows.length; surfaceIndex += 1) {
            const row = rows[surfaceIndex];
            if (!__zmxIsPhysicalOpticalRow(row)) continue;

            const pointIndex = __zmxGetRayPathPointIndexForSurfaceIndex(rowsForTrace, surfaceIndex);
            let point = null;
            if (pointIndex !== null && pointIndex >= 0 && pointIndex < tracedPath.length) {
                point = tracedPath[pointIndex];
            }
            if (!point) {
                for (let pathIndex = tracedPath.length - 1; pathIndex >= 0; pathIndex -= 1) {
                    const candidate = tracedPath[pathIndex];
                    const candidateSurfaceIndex = Number(candidate?.surfaceIndex ?? candidate?.surface ?? candidate?.surfaceIdx);
                    if (Number.isInteger(candidateSurfaceIndex) && candidateSurfaceIndex === surfaceIndex) {
                        point = candidate;
                        break;
                    }
                }
            }
            if (!point || !Number.isFinite(Number(point.x)) || !Number.isFinite(Number(point.y))) continue;

            const surfaceInfo = Array.isArray(surfaceInfoList) ? surfaceInfoList[surfaceIndex] : null;
            const localPoint = surfaceInfo ? (__zmxTransformPointToSurfaceLocal(point, surfaceInfo) || point) : point;
            const chiefRadiusRaw = Math.hypot(Number(localPoint?.x) || 0, Number(localPoint?.y) || 0);
            if (!(Number.isFinite(chiefRadiusRaw) && chiefRadiusRaw > 0)) continue;
            const chiefRadius = __cooptApplyAutoApertureMargin(chiefRadiusRaw, options?.apertureMarginFactor, options?.apertureMarginMm);

            const prev = __zmxReadPositiveFiniteSemidiaMm(row);
            if (prev === null || chiefRadius > prev + 1e-6) {
                row.semidia = chiefRadius;
                updates.push(`Surface ${Number.isFinite(Number(row?.surf)) ? Number(row.surf) : surfaceIndex} chief=${chiefRadius.toFixed(6)}mm`);
            }
        }

        if (updates.length > 0) {
            console.log('[autoCalculateMissingSemidia] Chief-ray aperture floors:', updates);
        }
    } catch (err) {
        console.warn('[autoCalculateMissingSemidia] Chief-ray aperture floor failed:', err);
    }
}

function __zmxResolveMaxObjectAnglesDeg(objectRows: any[]): { x: number; y: number } {
    let maxX = 0;
    let maxY = 0;
    if (!Array.isArray(objectRows)) return { x: 0, y: 0 };

    for (const row of objectRows) {
        if (!row || typeof row !== 'object') continue;
        const x = Number(row?.xHeightAngle ?? row?.x ?? row?.fieldX ?? 0);
        const y = Number(row?.yHeightAngle ?? row?.y ?? row?.fieldY ?? 0);
        if (Number.isFinite(x)) maxX = Math.max(maxX, Math.abs(x));
        if (Number.isFinite(y)) maxY = Math.max(maxY, Math.abs(y));
    }
    return { x: maxX, y: maxY };
}

function __zmxResolveLargestObjectSample(objectRows: any[]): { x: number; y: number; z?: number } | null {
    if (!Array.isArray(objectRows) || objectRows.length === 0) return null;

    let best: { x: number; y: number; z?: number } | null = null;
    let bestRadius = -1;
    for (const row of objectRows) {
        if (!row || typeof row !== 'object') continue;
        const x = Number(row?.xHeightAngle ?? row?.x ?? row?.fieldX ?? 0);
        const y = Number(row?.yHeightAngle ?? row?.y ?? row?.fieldY ?? 0);
        const z = Number(row?.z ?? 0);
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        const radius = Math.sqrt(x * x + y * y);
        if (radius <= bestRadius) continue;
        bestRadius = radius;
        best = Number.isFinite(z) ? { x, y, z } : { x, y };
    }

    return bestRadius > 0 ? best : null;
}

function __cooptResolveMaxImageHeightObjectSample(objectRows: any[]): { index: number; sample: { x: number; y: number; z?: number } } | null {
    if (!Array.isArray(objectRows) || objectRows.length === 0) return null;

    let bestIndex = -1;
    let bestSample: { x: number; y: number; z?: number } | null = null;
    let bestHeight = -1;
    for (let index = 0; index < objectRows.length; index++) {
        const row = objectRows[index];
        if (!row || typeof row !== 'object') continue;
        const posNorm = String(row?.position ?? row?.object ?? row?.objectType ?? '').trim().toLowerCase();
        if (posNorm !== 'imageheight') continue;
        const x = Number(row?.xHeightAngle ?? row?.x ?? row?.fieldX ?? 0);
        const y = Number(row?.yHeightAngle ?? row?.y ?? row?.fieldY ?? 0);
        const z = Number(row?.z ?? 0);
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        const height = Math.abs(y);
        if (height <= bestHeight) continue;
        bestHeight = height;
        bestIndex = index;
        bestSample = Number.isFinite(z) ? { x, y, z } : { x, y };
    }

    if (bestIndex < 0 || !bestSample || bestHeight <= 0) return null;
    return { index: bestIndex, sample: bestSample };
}

function __cooptNormalizeObjectSampleForTrace(sample: { x: number; y: number; z?: number }, sourceRow: any, opticalRows: any[], wavelengthMicrons: number, isInfinite: boolean): { x: number; y: number; z?: number } {
    if (!sample || typeof sample !== 'object') return { x: 0, y: 0 };
    const posNorm = String(sourceRow?.position ?? '').trim().toLowerCase();
    if (posNorm !== 'imageheight') return sample;

    const targetX = Number(sample?.x ?? 0);
    const targetY = Number(sample?.y ?? 0);

    try {
        if (typeof w.convertImageHeightToEffectiveObject === 'function') {
            const effective = w.convertImageHeightToEffectiveObject(sourceRow, opticalRows, wavelengthMicrons, isInfinite ? 'infinite' : 'finite');
            return {
                x: Number(effective?.xHeightAngle ?? effective?.x ?? targetX) || 0,
                y: Number(effective?.yHeightAngle ?? effective?.y ?? targetY) || 0,
                z: Number(effective?.z ?? sample?.z ?? 0) || 0,
            };
        }
    } catch (_) {}

    return sample;
}

function __zmxFormatLargestObjectConditionSummary(objectRows: any[]): string | null {
    if (!Array.isArray(objectRows) || objectRows.length === 0) return null;

    let bestIndex = -1;
    let bestRow: any = null;
    let bestRadius = -1;
    for (let index = 0; index < objectRows.length; index++) {
        const row = objectRows[index];
        if (!row || typeof row !== 'object') continue;
        const x = Number(row?.xHeightAngle ?? row?.x ?? row?.fieldX ?? 0);
        const y = Number(row?.yHeightAngle ?? row?.y ?? row?.fieldY ?? 0);
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        const radius = Math.sqrt(x * x + y * y);
        if (radius <= bestRadius) continue;
        bestRadius = radius;
        bestIndex = index;
        bestRow = row;
    }

    if (!bestRow || bestIndex < 0 || bestRadius <= 0) return null;

    return __zmxFormatObjectConditionSummary(bestRow, bestIndex);
}

function __zmxFormatObjectConditionSummary(row: any, index: number): string | null {
    if (!row || typeof row !== 'object' || index < 0) return null;

    const x = Number(row?.xHeightAngle ?? row?.x ?? row?.fieldX ?? 0);
    const y = Number(row?.yHeightAngle ?? row?.y ?? row?.fieldY ?? 0);
    const z = Number(row?.z ?? 0);
    const position = String(row?.position ?? row?.object ?? row?.objectType ?? '').trim();
    const isAngle = position.toLowerCase() === 'angle';
    const units = isAngle ? 'deg' : 'mm';
    const parts = [`Object ${index + 1}`, position || (isAngle ? 'Angle' : 'ImageHeight')];
    parts.push(`x=${x.toFixed(3)} ${units}`);
    parts.push(`y=${y.toFixed(3)} ${units}`);
    if (!isAngle && Number.isFinite(z) && Math.abs(z) > 1e-9) parts.push(`z=${z.toFixed(3)} mm`);
    return parts.join(' | ');
}

function __cooptFormatMaxImageHeightConditionSummary(objectRows: any[]): string | null {
    const resolved = __cooptResolveMaxImageHeightObjectSample(objectRows);
    if (!resolved) return null;

    const row = objectRows[resolved.index] ?? null;
    const x = Number(resolved.sample.x ?? 0);
    const y = Number(resolved.sample.y ?? 0);
    const z = Number(resolved.sample.z ?? 0);
    const position = String(row?.position ?? row?.object ?? row?.objectType ?? 'ImageHeight').trim();
    const isAngle = position.toLowerCase() === 'angle';
    const units = isAngle ? 'deg' : 'mm';
    const parts = [`Object ${resolved.index + 1}`, position || 'ImageHeight'];
    parts.push(`maxY=${Math.abs(y).toFixed(3)} ${units}`);
    parts.push(`x=${x.toFixed(3)} ${units}`);
    parts.push(`y=${y.toFixed(3)} ${units}`);
    if (!isAngle && Number.isFinite(z) && Math.abs(z) > 1e-9) parts.push(`z=${z.toFixed(3)} mm`);
    return parts.join(' | ');
}

function __zmxSolveCrossRayToStopCoordAxis(
    rows: any[],
    stopIndex: number,
    primaryWavelength: number,
    targetAxis: 'x' | 'y',
    isInfinite: boolean,
    searchRadiusMm: number
): number | null {
    try {
        let lo = 0;
        let hi = Math.max(2, Number(searchRadiusMm) * 2);
        const maxIter = 12;
        const tol = 1e-4;

        for (let iter = 0; iter < maxIter; iter++) {
            const mid = (lo + hi) / 2;
            const rays = isInfinite
                ? (typeof w.generateInfiniteSystemCrossBeam === 'function'
                    ? w.generateInfiniteSystemCrossBeam(rows, [{ x: targetAxis === 'x' ? mid : 0, y: targetAxis === 'y' ? mid : 0 }], {
                        rayCount: 1,
                        wavelength: primaryWavelength,
                        debugMode: false
                    })
                    : null)
                : (typeof w.generateCrossBeam === 'function'
                    ? w.generateCrossBeam(rows, [{ x: targetAxis === 'x' ? mid : 0, y: targetAxis === 'y' ? mid : 0, z: 0 }], {
                        rayCount: 1,
                        wavelength: primaryWavelength,
                        debugMode: false
                    })
                    : null);

            if (!rays) return null;
            const tracedRay = Array.isArray(rays?.allTracedRays) && rays.allTracedRays.length > 0
                ? rays.allTracedRays[0]
                : (Array.isArray(rays?.objectResults) && rays.objectResults.length > 0 && Array.isArray(rays.objectResults[0]?.tracedRays) && rays.objectResults[0].tracedRays.length > 0
                    ? rays.objectResults[0].tracedRays[0]
                    : (Array.isArray(rays?.rays) && rays.rays.length > 0 ? rays.rays[0] : null));
            if (!tracedRay) return null;

            const rayPath = Array.isArray(tracedRay?.rayPath)
                ? tracedRay.rayPath
                : (Array.isArray(tracedRay?.rayPathToTarget) ? tracedRay.rayPathToTarget : null);
            if (!Array.isArray(rayPath)) return null;
            const stopPos = rayPath[stopIndex];
            if (!stopPos) return null;

            const coord = targetAxis === 'x' ? stopPos.x : stopPos.y;
            if (!Number.isFinite(coord)) return null;

            if (Math.abs(coord) < tol) return mid;
            if (coord > 0) hi = mid;
            else lo = mid;
        }

        return (lo + hi) / 2;
    } catch (_) {
        return null;
    }
}

function __zmxApplySemidiaOverridesFromMarginalRays(rows: any[], wavelengthMicrons: number, objectRows: any[] = [], options: { forceOverwriteSemidia?: boolean; strictMaxImageHeightMarginalOnly?: boolean; apertureMarginFactor?: number; apertureMarginMm?: number } = {}): void {
    const stopIndex = rows.findIndex((r: any) => {
        const ot = String(r?.['object type'] ?? r?.object ?? '').toLowerCase();
        return ot === 'stop';
    });
    if (stopIndex < 0) return;

    const objectRow = rows[0];
    const isInfinite = __zmxIsInfiniteConjugateFromObjectRow(objectRow);

    const rowsForTrace = __zmxBuildRowsForSemidiaTrace(rows);
    const strictMaxImageHeightMarginalOnly = options?.strictMaxImageHeightMarginalOnly === true;

    const enpdHintMm = Number((rows as any)?.__zmxEntrancePupilDiameterMm);
    const searchRadiusMm = __zmxResolveSearchRadiusMm(rows, Number.isFinite(enpdHintMm) ? enpdHintMm : undefined);
    let sampleX = searchRadiusMm;
    let sampleY = searchRadiusMm;

    const maxObjectAngles = isInfinite ? __zmxResolveMaxObjectAnglesDeg(objectRows) : { x: 0, y: 0 };
    const hasObjectAngles = isInfinite && (maxObjectAngles.x > 0 || maxObjectAngles.y > 0);

    if (hasObjectAngles) {
        if (maxObjectAngles.x > 0) sampleX = maxObjectAngles.x;
        if (maxObjectAngles.y > 0) sampleY = maxObjectAngles.y;
    } else {
        const crossX = __zmxSolveCrossRayToStopCoordAxis(rowsForTrace, stopIndex, wavelengthMicrons, 'x', isInfinite, searchRadiusMm);
        const crossY = __zmxSolveCrossRayToStopCoordAxis(rowsForTrace, stopIndex, wavelengthMicrons, 'y', isInfinite, searchRadiusMm);
        sampleX = Number.isFinite(crossX) ? crossX : searchRadiusMm;
        sampleY = Number.isFinite(crossY) ? crossY : searchRadiusMm;
    }

    const candidateObjectRows = (Array.isArray(objectRows) ? objectRows : []).filter((row: any) => {
        if (!row || typeof row !== 'object') return false;
        const posNorm = String(row?.position ?? row?.object ?? row?.objectType ?? '').trim().toLowerCase();
        if (strictMaxImageHeightMarginalOnly && posNorm !== 'imageheight') return false;
        const x = Number(row?.xHeightAngle ?? row?.x ?? row?.fieldX ?? 0);
        const y = Number(row?.yHeightAngle ?? row?.y ?? row?.fieldY ?? 0);
        return Number.isFinite(x) && Number.isFinite(y);
    });

    const prioritizedObjectRows = (() => {
        if (!strictMaxImageHeightMarginalOnly || candidateObjectRows.length === 0) return candidateObjectRows;

        const withRadius = candidateObjectRows
            .map((row: any) => {
                const x = Number(row?.xHeightAngle ?? row?.x ?? row?.fieldX ?? 0);
                const y = Number(row?.yHeightAngle ?? row?.y ?? row?.fieldY ?? 0);
                return { row, radius: Math.hypot(x, y) };
            })
            .filter((entry) => Number.isFinite(entry.radius));

        const offAxis = withRadius.filter((entry) => entry.radius > 1e-9);
        const chosen = offAxis.length > 0 ? offAxis : withRadius;
        chosen.sort((a, b) => b.radius - a.radius);
        return chosen.map((entry) => entry.row);
    })();

    const objectSamples = prioritizedObjectRows
        .map((row: any) => {
            const sourceIndex = Array.isArray(objectRows) ? objectRows.indexOf(row) : -1;
            const sample = {
                x: Number(row?.xHeightAngle ?? row?.x ?? row?.fieldX ?? 0),
                y: Number(row?.yHeightAngle ?? row?.y ?? row?.fieldY ?? 0),
                ...(Number.isFinite(Number(row?.z)) ? { z: Number(row.z) } : {}),
                ...(sourceIndex >= 0 ? { objectIndex: sourceIndex } : {})
            };
            const normalized = __cooptNormalizeObjectSampleForTrace(sample, row, rowsForTrace, wavelengthMicrons, isInfinite) as any;
            if (sourceIndex >= 0 && (normalized?.objectIndex === undefined || normalized?.objectIndex === null)) {
                normalized.objectIndex = sourceIndex;
            }
            return normalized;
        })
        .filter((sample: any) => Number.isFinite(Number(sample?.x)) && Number.isFinite(Number(sample?.y)));

    if (objectSamples.length === 0 && (!Number.isFinite(sampleX) || !Number.isFinite(sampleY) || sampleX <= 0 || sampleY <= 0)) return;

    const traceObjectSamples = objectSamples.length > 0
        ? objectSamples
        : (isInfinite
            ? [{ x: sampleX, y: 0 }, { x: 0, y: sampleY }]
            : [{ x: sampleX, y: 0, z: 0 }, { x: 0, y: sampleY, z: 0 }]);

    const rays = isInfinite
        ? (typeof w.generateInfiniteSystemCrossBeam === 'function'
            ? w.generateInfiniteSystemCrossBeam(rowsForTrace, traceObjectSamples.map((sample: any) => ({
                x: Number(sample?.x) || 0,
                y: Number(sample?.y) || 0,
                ...(Number.isInteger(Number(sample?.objectIndex)) ? { objectIndex: Number(sample.objectIndex) } : {})
            })), {
                rayCount: strictMaxImageHeightMarginalOnly ? 3 : 13,
                wavelength: wavelengthMicrons,
                debugMode: false,
                crossType: strictMaxImageHeightMarginalOnly ? 'vertical' : 'both'
            })
            : null)
        : (typeof w.generateCrossBeam === 'function'
            ? w.generateCrossBeam(rowsForTrace, traceObjectSamples.map((sample: any) => ({
                x: Number(sample?.x) || 0,
                y: Number(sample?.y) || 0,
                z: Number(sample?.z) || 0,
                ...(Number.isInteger(Number(sample?.objectIndex)) ? { objectIndex: Number(sample.objectIndex) } : {})
            })), {
                rayCount: strictMaxImageHeightMarginalOnly ? 3 : 13,
                wavelength: wavelengthMicrons,
                debugMode: false,
                crossType: strictMaxImageHeightMarginalOnly ? 'vertical' : 'both'
            })
            : null);

    if (!rays) return;

    // Support multiple return formats
    let allRays: any[] = [];
    if (Array.isArray(rays.allTracedRays)) {
        // Preferred infinite-system format: already traced rays with rayPath
        allRays = rays.allTracedRays;
    } else if (Array.isArray(rays.rays)) {
        // Old format: {rays: [...]}
        allRays = rays.rays;
    } else if (Array.isArray(rays.objectResults)) {
        // New format: {objectResults: [{tracedRays:[...]}]} or fallback variants
        for (const objResult of rays.objectResults) {
            if (Array.isArray(objResult?.tracedRays)) {
                allRays.push(...objResult.tracedRays);
            } else if (Array.isArray(objResult?.rays)) {
                allRays.push(...objResult.rays);
            } else if (Array.isArray(objResult?.crossBeamRays)) {
                allRays.push(...objResult.crossBeamRays);
            }
        }
    }

    if (allRays.length === 0) return;

    const filteredRays = strictMaxImageHeightMarginalOnly
        ? allRays.filter((ray: any) => {
            const side = String(ray?.side ?? ray?.originalRay?.side ?? ray?.name ?? '').trim().toLowerCase();
            if (!side) return true;
            if (side === 'upper' || side === 'lower' || side === 'chief' || side === 'center' || side === 'middle') return true;
            if (side.includes('upper') || side.includes('lower') || side.includes('chief') || side.includes('center')) return true;
            return false;
        })
        : allRays;

    if (filteredRays.length === 0) return;

    const calcSurfaceOrigins = (w as any).calculateSurfaceOrigins || (w as any).mainDebugFunctions?.calculateSurfaceOrigins;
    const surfaceInfoList = typeof calcSurfaceOrigins === 'function' ? calcSurfaceOrigins(rowsForTrace) : null;
    const surfacePointIndices = rows.map((_: any, surfaceIndex: number) => __zmxGetRayPathPointIndexForSurfaceIndex(rowsForTrace, surfaceIndex));

    const maxBySurface = new Array(rows.length).fill(0);
    const maxBySurfaceSource = new Array(rows.length).fill(null);
    for (const ray of filteredRays) {
        const rayPath = Array.isArray(ray?.rayPath)
            ? ray.rayPath
            : (Array.isArray(ray?.rayPathToTarget)
                ? ray.rayPathToTarget
                : (Array.isArray(ray?.path)
                    ? ray.path
                    : (Array.isArray(ray?.ray?.path) ? ray.ray.path : null)));
        if (!Array.isArray(rayPath)) continue;
        for (let i = 0; i < rows.length; i++) {
            const pointIndex = surfacePointIndices[i];
            if (pointIndex === null) continue;

            let p = null;
            if (pointIndex >= 0 && pointIndex < rayPath.length) {
                p = rayPath[pointIndex];
            }
            if ((!p || !Number.isFinite(Number(p.x)) || !Number.isFinite(Number(p.y))) && Array.isArray(rayPath)) {
                for (let pathIndex = rayPath.length - 1; pathIndex >= 0; pathIndex -= 1) {
                    const candidate = rayPath[pathIndex];
                    const candidateSurfaceIndex = Number(candidate?.surfaceIndex ?? candidate?.surface ?? candidate?.surfaceIdx);
                    if (Number.isInteger(candidateSurfaceIndex) && candidateSurfaceIndex === i) {
                        p = candidate;
                        break;
                    }
                }
            }
            if (!p || !Number.isFinite(Number(p.x)) || !Number.isFinite(Number(p.y))) continue;

            const surfaceInfo = Array.isArray(surfaceInfoList) ? surfaceInfoList[i] : null;
            const localPoint = surfaceInfo ? (__zmxTransformPointToSurfaceLocal(p, surfaceInfo) || p) : p;
            const rr = Math.hypot(Number(localPoint?.x) || 0, Number(localPoint?.y) || 0);
            if (rr > maxBySurface[i]) {
                maxBySurface[i] = rr;
                maxBySurfaceSource[i] = {
                    radius: rr,
                    objectIndex: Number.isInteger(Number(ray?.objectIndex)) ? Number(ray.objectIndex) : null,
                    rayType: String(ray?.type ?? ray?.side ?? ray?.role ?? ray?.name ?? 'unknown').trim() || 'unknown'
                };
            }
        }
    }
    const forceOverwriteSemidia = options?.forceOverwriteSemidia === true;
    let updateCount = 0;
    const updateSummaries: string[] = [];
    for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        if (!r || typeof r !== 'object') continue;
        const isPhysical = __zmxIsPhysicalOpticalRow(r);
        if (!isPhysical) continue;

        const wasMissing = __zmxIsMissingSemidia(r);
        const prev = __zmxReadPositiveFiniteSemidiaMm(r);
        const maxRRaw = maxBySurface[i];
        const maxR = __cooptApplyAutoApertureMargin(maxRRaw, options?.apertureMarginFactor, options?.apertureMarginMm);
        const shouldApply = forceOverwriteSemidia
            ? (wasMissing || prev === null || Math.abs(maxR - (prev ?? 0)) > 1e-6)
            : (wasMissing || prev === null);
        if (maxR > 0 && shouldApply) {
            r.semidia = maxR;
            updateCount++;
            const winner = maxBySurfaceSource[i];
            const objectIndex = Number.isInteger(Number(winner?.objectIndex)) ? Number(winner.objectIndex) : null;
            const objectSummary = objectIndex !== null && Array.isArray(objectRows) && objectRows[objectIndex]
                ? __zmxFormatObjectConditionSummary(objectRows[objectIndex], objectIndex)
                : null;
            const surfaceLabel = `Surface ${Number.isFinite(Number(r?.surf)) ? Number(r.surf) : i}`;
            const typeLabel = String(r?.type ?? r?.['object type'] ?? '').trim() || 'unknown';
            updateSummaries.push([
                `${surfaceLabel} (${typeLabel})`,
                `semidia=${maxR.toFixed(6)}mm`,
                maxRRaw > 0 ? `required=${maxRRaw.toFixed(6)}mm` : null,
                winner?.rayType ? `ray=${winner.rayType}` : null,
                objectSummary ? `winner=${objectSummary}` : null
            ].filter(Boolean).join(' | '));
        }
    }
    if (updateSummaries.length > 0) {
        console.log('[autoCalculateMissingSemidia] Aperture winners by surface:', updateSummaries);
    }
}

function autoCalculateMissingSemidia(sourceRows: any[], objectRows: any[], options: { entrancePupilDiameterMm?: number; stopSemidiaWasMissing?: boolean; forceOverwriteSemidia?: boolean; strictMaxImageHeightMarginalOnly?: boolean; apertureMarginFactor?: number; apertureMarginMm?: number } = {}): any[] | null {
    console.log('[autoCalculateMissingSemidia] START');
    const tbl = w.tableOpticalSystem || w.opticalSystemTabulator;
    const rows = (tbl && typeof tbl.getData === 'function') ? tbl.getData() : null;
    if (!Array.isArray(rows) || rows.length < 2) {
        console.warn('[autoCalculateMissingSemidia] Invalid rows:', rows);
        return null;
    }
    console.log('[autoCalculateMissingSemidia] Table loaded with', rows.length, 'rows');
    console.log('[autoCalculateMissingSemidia] Initial rows (first 5):', 
        rows.slice(0, 5).map((r: any) => ({
            surf: r?.surf,
            type: r?.type,
            object: r?.object,
            'object type': r?.['object type'],
            semidia: r?.semidia,
            radius: r?.radius,
            thickness: r?.thickness
        })));

    try {
        const primaryWavelength = (() => {
            if (typeof w.getPrimaryWavelength === 'function') {
                const wl = Number(w.getPrimaryWavelength());
                if (Number.isFinite(wl) && wl > 0) return wl;
            }
            console.warn('Primary wavelength is unavailable. Semidia auto-calculation is skipped.');
            return NaN;
        })();
        if (!Number.isFinite(primaryWavelength) || primaryWavelength <= 0) return null;

        const enpd = Number(options?.entrancePupilDiameterMm);
        const stopIndex = __zmxGetStopSurfaceIndex(rows);
        const stopSemidiaWasMissingAtImport = !!options?.stopSemidiaWasMissing;
        const shouldBacksolveStop = Number.isFinite(enpd) && enpd > 0 && stopIndex >= 0
            && (stopSemidiaWasMissingAtImport || __zmxIsMissingSemidia(rows[stopIndex]));
        if (shouldBacksolveStop) {
            const solvedStopSemidia = __zmxBacksolveStopSemidiaFromEnpd(rows, primaryWavelength, enpd);
            if (Number.isFinite(solvedStopSemidia) && solvedStopSemidia > 0) {
                rows[stopIndex].semidia = solvedStopSemidia;
                console.warn(`[autoCalculateMissingSemidia] Stop semidia backsolved from ENPD=${enpd}: ${solvedStopSemidia}`);
            } else {
                console.warn(`[autoCalculateMissingSemidia] Stop semidia backsolve failed (ENPD=${enpd}, stopIndex=${stopIndex})`);
            }
        }
        if (Number.isFinite(enpd) && enpd > 0) {
            (rows as any).__zmxEntrancePupilDiameterMm = enpd;
        }

        __zmxApplySemidiaOverridesFromMarginalRays(rows, primaryWavelength, objectRows, {
            forceOverwriteSemidia: options?.forceOverwriteSemidia === true,
            strictMaxImageHeightMarginalOnly: options?.strictMaxImageHeightMarginalOnly === true,
            apertureMarginFactor: options?.apertureMarginFactor,
            apertureMarginMm: options?.apertureMarginMm
        });
        __zmxApplyChiefRaySemidiaFloorFromImageHeight(rows, primaryWavelength, objectRows, {
            apertureMarginFactor: options?.apertureMarginFactor,
            apertureMarginMm: options?.apertureMarginMm
        });

        const imageChiefSemidia = __zmxResolveImageSurfaceSemidiaFromChiefRays(rows, primaryWavelength, objectRows);
        if (Number.isFinite(imageChiefSemidia) && (imageChiefSemidia as number) > 0) {
            console.log(`[autoCalculateMissingSemidia] ImageSurface chief-ray semidia resolved but not applied=${Number(imageChiefSemidia).toFixed(6)}mm`);
        }

        console.log('[autoCalculateMissingSemidia] Ray tracing completed. Sample rows with semidia:', 
            rows.slice(0, 5).map((r: any) => ({
                surf: r?.surf,
                type: r?.type,
                semidia: r?.semidia,
                _blockId: r?._blockId,
                _surfaceRole: r?._surfaceRole
            })));

        try {
            delete (rows as any).__zmxEntrancePupilDiameterMm;
        } catch (_) {}

        if (tbl && typeof tbl.setData === 'function') {
            tbl.setData(rows);
        }

        try {
            saveOpticalSystemTableData(rows as any);
            console.log('[autoCalculateMissingSemidia] ✅ Saved to tableOpticalSystem storage');
        } catch (err) {
            console.error('[autoCalculateMissingSemidia] ❌ Failed to save tableOpticalSystem:', err);
        }

        try {
            const systemConfig = (typeof loadSystemConfigurations === 'function')
                ? loadSystemConfigurations()
                : null;
            if (systemConfig && Array.isArray(systemConfig.configurations)) {
                const activeId = systemConfig.activeConfigId;
                const activeCfg = systemConfig.configurations.find((c: any) => c && String(c.id) === String(activeId))
                    || systemConfig.configurations[0];
                if (activeCfg && typeof activeCfg === 'object') {
                    activeCfg.opticalSystem = rows.map((r: any) => ({ ...(r || {}) }));
                    if (!activeCfg.metadata || typeof activeCfg.metadata !== 'object') activeCfg.metadata = {};
                    activeCfg.metadata.modified = new Date().toISOString();
                    if (typeof saveSystemConfigurations === 'function') {
                        saveSystemConfigurations(systemConfig);
                        console.log('[autoCalculateMissingSemidia] ✅ Saved to active configuration');
                    }
                }
            }
        } catch (err) {
            console.error('[autoCalculateMissingSemidia] ❌ Failed to save configuration:', err);
        }
        return rows;
    } catch (_) {
        return null;
    }
}

function __cooptAutoCalculateMissingDesignIntentApertures(): boolean {
    try {
        const systemConfig = (typeof loadSystemConfigurations === 'function') ? loadSystemConfigurations() : null;
        const active = systemConfig?.configurations?.find((c: any) => String(c.id) === String(systemConfig.activeConfigId));
        if (!primaryTraceRows(active)?.some(row => __zmxIsPhysicalOpticalRow(row) && __zmxIsMissingSemidia(row))) return false;

        const sourceRows = (() => {
            try {
                const activeCfg = Array.isArray(systemConfig?.configurations)
                    ? (systemConfig.configurations.find((c: any) => c && String(c.id) === String(systemConfig?.activeConfigId)) || systemConfig.configurations[0])
                    : null;
                if (Array.isArray(activeCfg?.source) && activeCfg.source.length > 0) return activeCfg.source;
            } catch (_) {}
            try { return loadSourceTableData(); } catch (_) { return []; }
        })();
        const objectRows = (() => {
            try {
                const activeCfg = Array.isArray(systemConfig?.configurations)
                    ? (systemConfig.configurations.find((c: any) => c && String(c.id) === String(systemConfig?.activeConfigId)) || systemConfig.configurations[0])
                    : null;
                if (Array.isArray(activeCfg?.object) && activeCfg.object.length > 0) return activeCfg.object;
            } catch (_) {}
            try { return loadObjectTableData(); } catch (_) { return []; }
        })();

        const updatedRows = autoCalculateMissingSemidia(sourceRows, objectRows, {});
        savePrescriptionApertures(updatedRows);
        return true;
    } catch (err) {
        console.warn('[DesignIntent] Missing aperture auto-calculation failed:', err);
        return false;
    }
}

function autoSetBlockAperturesFromLargestObjectCondition(): boolean {
    try {
        const systemConfig = (typeof loadSystemConfigurations === 'function') ? loadSystemConfigurations() : null;
        const activeCfg = Array.isArray(systemConfig?.configurations)
            ? (systemConfig.configurations.find((c: any) => c && String(c.id) === String(systemConfig?.activeConfigId)) || systemConfig.configurations[0])
            : null;
        const sourceRows = (() => {
            try {
                if (Array.isArray(activeCfg?.source) && activeCfg.source.length > 0) return activeCfg.source;
            } catch (_) {}
            try { return loadSourceTableData(); } catch (_) { return []; }
        })();
        const objectRows = (() => {
            try {
                if (Array.isArray(activeCfg?.object) && activeCfg.object.length > 0) return activeCfg.object;
            } catch (_) {}
            try { return loadObjectTableData(); } catch (_) { return []; }
        })();

        const opticalRowsForOverwriteCheck = (() => {
            try {
                if (Array.isArray(activeCfg?.opticalSystem) && activeCfg.opticalSystem.length > 0) return activeCfg.opticalSystem;
            } catch (_) {}
            try {
                const tbl = w.tableOpticalSystem || w.opticalSystemTabulator;
                const tableRows = (tbl && typeof tbl.getData === 'function') ? tbl.getData() : null;
                if (Array.isArray(tableRows) && tableRows.length > 0) return tableRows;
            } catch (_) {}
            return [];
        })();

        const hasMissingPhysicalSemidia = Array.isArray(opticalRowsForOverwriteCheck)
            && opticalRowsForOverwriteCheck.some((row: any) => __zmxIsPhysicalOpticalRow(row) && __zmxIsMissingSemidia(row));

        const representativeObjectRows = (() => {
            if (!Array.isArray(objectRows) || objectRows.length === 0) return objectRows;
            const angleRows = objectRows
                .map((row: any, index: number) => {
                    const posNorm = String(row?.position ?? row?.object ?? row?.objectType ?? '').trim().toLowerCase();
                    if (posNorm !== 'angle') return null;
                    const x = Number(row?.xHeightAngle ?? row?.x ?? row?.fieldX ?? 0);
                    const y = Number(row?.yHeightAngle ?? row?.y ?? row?.fieldY ?? 0);
                    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
                    return { row, index, radius: Math.hypot(x, y) };
                })
                .filter(Boolean) as Array<{ row: any; index: number; radius: number }>;

            if (angleRows.length === 0) return objectRows;
            angleRows.sort((a, b) => b.radius - a.radius);
            const winner = angleRows[0];
            return winner ? [winner.row] : objectRows;
        })();

        let updatedRows = autoCalculateMissingSemidia(sourceRows, representativeObjectRows, {
            forceOverwriteSemidia: hasMissingPhysicalSemidia,
            apertureMarginFactor: COOPT_AUTO_APERTURE_MARGIN_FACTOR,
            apertureMarginMm: COOPT_AUTO_APERTURE_MARGIN_MM
        } as any);
        if (!Array.isArray(updatedRows) || updatedRows.length === 0) {
            const tbl = w.tableOpticalSystem || w.opticalSystemTabulator;
            const tableRows = (tbl && typeof tbl.getData === 'function') ? tbl.getData() : null;
            if (Array.isArray(tableRows) && tableRows.length > 0) {
                updatedRows = tableRows;
            } else if (Array.isArray(activeCfg?.opticalSystem) && activeCfg.opticalSystem.length > 0) {
                updatedRows = activeCfg.opticalSystem;
            }
        }
        if (!Array.isArray(updatedRows) || updatedRows.length === 0) return false;
        savePrescriptionApertures(updatedRows);
        return true;
    } catch (err) {
        console.warn('[DesignIntent] Largest-object aperture auto-calculation failed:', err);
        return false;
    }
}

function savePrescriptionApertures(rows: any[]): void {
    if (!Array.isArray(rows)) return;
    const system = loadSystemConfigurations();
    const config = system?.configurations?.find((c: any) => String(c.id) === String(system.activeConfigId));
    const group = config?.opticalSubsystems?.find((g: any) => g.id === 'sequential' && g.source === 'rows');
    if (!group) return;
    let index = 0;
    for (const row of group.rows) {
        if (row.__commandStop && row['object type'] !== 'Stop') index++;
        const value = rows[index++]?.semidia;
        if (value != null && value !== '') row.semidia = value;
    }
    config.opticalSystem = primaryTraceRows(config);
    saveSystemConfigurations(system);
}

async function __loadAllDataObjectIntoApp(allData: any, options: { filename?: string } = {}): Promise<boolean> {
    const displayName = options?.filename || 'shared-link.json';
    try { (window as any).__cooptLastLoadFailureReason = ''; } catch (_) {}
    const failLoad = (reason: string, detail?: any): false => {
        try { (window as any).__cooptLastLoadFailureReason = String(reason || 'unknown-load-failure'); } catch (_) {}
        try { console.error('❌ [Load] ' + reason, detail); } catch (_) {}
        return false;
    };
    const candidateConfig = allData?.configurations;
    if (!isCurrentProject(allData)) return failLoad('Unsupported co-opt project format.');
    const active = candidateConfig.configurations.find((cfg: any) => String(cfg.id) === String(candidateConfig.activeConfigId));
    if (Array.isArray(allData.source)) active.source = allData.source;
    if (Array.isArray(allData.systemRequirements)) candidateConfig.systemRequirements = allData.systemRequirements;
    if (Array.isArray(allData.meritFunction)) candidateConfig.meritFunction = allData.meritFunction;
    try { localStorage.removeItem('coopt.renderSyncRequest'); } catch (_) {}
    try { delete (window as any).__cooptRenderSnapshotRows; } catch (_) {}
    try { delete (window as any).__cooptRenderSnapshotObjectRows; } catch (_) {}
    try { delete (window as any).__cooptRenderSnapshotSystemConfig; } catch (_) {}

    const loadSessionId = (() => {
        try {
            const next = Number((window as any).__cooptFileLoadSessionId || 0) + 1;
            (window as any).__cooptFileLoadSessionId = next;
            (window as any).__cooptFileLoadInProgress = true;
            return next;
        } catch (_) {
            return Date.now();
        }
    })();
    const isStaleLoadSession = (): boolean => {
        try {
            return Number((window as any).__cooptFileLoadSessionId || 0) !== Number(loadSessionId);
        } catch (_) {
            return false;
        }
    };

    try {
        // Keep a short debounce to avoid duplicate startup apply, but do not
        // block the first render handoff for several seconds.
        (window as any).__cooptSuppressStartupConfigApplyUntil = Date.now() + 1200;
    } catch (_) {}

    // File load must not race an optimizer popup. If optimization is active, block
    // the load. If the popup is only open/idle, close it and clear its transient
    // state before rebinding tables/configuration to the new design.
    try {
        const g = (typeof globalThis !== 'undefined') ? globalThis as any : null;
        const popup = g?.__cooptOptimizerSchedulerWindow;
        const popupClosed = !popup || popup.closed;
        const popupPhase = popupClosed
            ? ''
            : String(popup?.document?.getElementById('opt-phase')?.textContent || '').trim().toLowerCase();
        const popupRunDisabled = popupClosed
            ? false
            : !!popup?.document?.getElementById('opt-run')?.disabled;
        const popupStopDisabled = popupClosed
            ? true
            : !!popup?.document?.getElementById('opt-stop')?.disabled;
        const popupLooksIdle = popupClosed
            || popupPhase === ''
            || popupPhase === '-'
            || popupPhase === 'ready'
            || popupPhase === 'done'
            || popupPhase === 'stopped'
            || popupPhase === 'error'
            || (!popupRunDisabled && popupStopDisabled);

        if (g?.__cooptOptimizerIsRunning === true && !popupLooksIdle) {
            alert('Optimization is still running. Stop it or close the optimize window before loading a file.');
            return failLoad('optimization-still-running');
        }

        if (!popupClosed && popupLooksIdle) {
            try { popup.close(); } catch (_) {}
            if (g?.__cooptOptimizerSchedulerWindow === popup) {
                g.__cooptOptimizerSchedulerWindow = null;
            }
        }

        if (g?.__cooptOptimizerIsRunning === true && popupLooksIdle) {
            g.__cooptOptimizerIsRunning = false;
        }
        if (g?.__cooptOptimizerIsRunning !== true) {
            g.__cooptOpticalSystemRowsOverride = null;
        }
    } catch (_) {}

    const cfgList = Array.isArray(candidateConfig?.configurations) ? candidateConfig.configurations : [];
    const clearTransientStoragePressureKeys = (): void => {
        try {
            if (typeof localStorage === 'undefined' || !localStorage) return;
            const keys = [
                'lastWavefrontSnapshot',
                'lastPsfMeta',
                'lastPsfError',
                'spotDiagramSettingsByConfigId',
                'lastSpotDiagramSettings',
                'lastSpotSettings'
            ];
            for (const key of keys) {
                try { localStorage.removeItem(key); } catch (_) {}
            }
        } catch (_) {}
    };

    const clearTableProjectionKeys = (): void => {
        try {
            if (typeof localStorage === 'undefined' || !localStorage) return;
            const keys = [
                'sourceTableData',
                'objectTableData',
                'OpticalSystemTableData',
                'systemRequirementsData',
                'meritFunctionData',
                'systemData'
            ];
            for (const key of keys) {
                try { localStorage.removeItem(key); } catch (_) {}
            }
        } catch (_) {}
    };

    const scheduleDeferredLoadWork = (work: () => void, delayMs = 120): void => {
        const run = () => {
            window.setTimeout(() => {
                try { work(); } catch (_) {}
            }, delayMs);
        };
        try {
            const ric = (window as any).requestIdleCallback;
            if (typeof ric === 'function') {
                ric(() => run(), { timeout: Math.max(250, delayMs) });
                return;
            }
        } catch (_) {}
        try {
            window.requestAnimationFrame(() => run());
            return;
        } catch (_) {}
        run();
    };

    const verifyPersistedConfig = (expected: any): boolean => {
        try {
            const reloaded = loadSystemConfigurationsFromTableConfig();
            const expectedCfgs = Array.isArray(expected?.configurations) ? expected.configurations : [];
            const actualCfgs = Array.isArray(reloaded?.configurations) ? reloaded.configurations : [];
            if (expectedCfgs.length === 0 || actualCfgs.length === 0) return false;
            if (actualCfgs.length < expectedCfgs.length) return false;

            const expectedActiveId = expected?.activeConfigId;
            const actualActiveId = reloaded?.activeConfigId;
            if (String(expectedActiveId ?? '') !== String(actualActiveId ?? '')) return false;

            const expectedActiveCfg = expectedCfgs.find((c: any) => String(c?.id ?? '') === String(expectedActiveId ?? '')) || expectedCfgs[0];
            const actualActiveCfg = actualCfgs.find((c: any) => String(c?.id ?? '') === String(actualActiveId ?? '')) || actualCfgs[0];
            if (!expectedActiveCfg || !actualActiveCfg) return false;

            return expectedCfgs.every((cfg: any) => {
                const stored = actualCfgs.find((item: any) => String(item.id) === String(cfg.id));
                return stored && (cfg.opticalSubsystems?.length ?? 0) === (stored.opticalSubsystems?.length ?? 0)
                    && (cfg.opticalSurfaces?.length ?? 0) === (stored.opticalSurfaces?.length ?? 0);
            });
        } catch (_) {
            return false;
        }
    };

    // Save configurations to localStorage (with compact fallback) and verify persistence.
    let persistedConfigOk = false;
    try {
        saveSystemConfigurations(candidateConfig);
        persistedConfigOk = verifyPersistedConfig(candidateConfig);
        if (!persistedConfigOk) {
            clearTransientStoragePressureKeys();
            saveSystemConfigurations(candidateConfig);
            persistedConfigOk = verifyPersistedConfig(candidateConfig);
        }
    } catch (e) {
        console.error('❌ Failed to save configurations:', e);
        persistedConfigOk = false;
    }
    if (!persistedConfigOk) {
        console.error('❌ [Load] Configuration persistence failed (possible storage quota or blocked storage).');
    }

    // During an explicit file load, prefer the in-memory configuration immediately.
    // This prevents any in-flight startup/default config reload from overwriting
    // the first manual load right after Clear Cache.
    try {
        (window as any).__cooptSystemConfig = candidateConfig;
        (window as any).__cooptPreferRuntimeSystemConfig = true;
    } catch (_) {}

    // Determine effective data for tables
    let effectiveSource = allData.source;
    let effectiveObject = allData.object;
    let effectiveOpticalSystem = allData.opticalSystem;
    let effectiveMeritFunction = allData.meritFunction;
    let effectiveSystemRequirements = allData.systemRequirements;

    const stripDerivedRequirementFieldsForLoad = (rows: any): any => {
        if (!Array.isArray(rows)) return rows;
        return rows.map((row: any) => {
            if (!row || typeof row !== 'object') return row;
            const next = { ...row };
            if (next.rowType === 'memo') return next;
            try { delete next.current; } catch (_) {}
            try { delete next.status; } catch (_) {}
            try { delete next._violation; } catch (_) {}
            try { delete next._contribution; } catch (_) {}
            try { delete next.score; } catch (_) {}
            return next;
        });
    };

    // If blocks exist, use expanded active configuration
    try {
        const activeId = candidateConfig?.activeConfigId || 1;
        const activeCfg = cfgList.find((c: any) => String(c?.id ?? '') === String(activeId)) || cfgList[0];
        if (activeCfg) {
            effectiveOpticalSystem = primaryTraceRows(activeCfg) ?? activeCfg.opticalSystem ?? effectiveOpticalSystem;
            // Prefer activeConfig source/object if available
            if (activeCfg.source && Array.isArray(activeCfg.source) && activeCfg.source.length > 0) {
                effectiveSource = activeCfg.source;
            }
            if (activeCfg.object && Array.isArray(activeCfg.object) && activeCfg.object.length > 0) {
                effectiveObject = activeCfg.object;
            }
            if (!effectiveOpticalSystem && activeCfg.opticalSystem) effectiveOpticalSystem = activeCfg.opticalSystem;
        }
        if (!effectiveMeritFunction && candidateConfig?.meritFunction) effectiveMeritFunction = candidateConfig.meritFunction;
        if (!effectiveSystemRequirements && candidateConfig?.systemRequirements) effectiveSystemRequirements = candidateConfig.systemRequirements;
    } catch (_) {}

    effectiveSystemRequirements = stripDerivedRequirementFieldsForLoad(effectiveSystemRequirements);

    // Save to localStorage for table loading
    try {
        clearTableProjectionKeys();
        if (effectiveSource === undefined || effectiveSource === null) {
            effectiveSource = loadSourceTableData();
        }
        if (effectiveSource) {
            saveSourceTableData(effectiveSource as any);
        }
    } catch (_) {}

    try {
        if (effectiveObject) {
            saveObjectTableData(effectiveObject as any);
        }
    } catch (_) {}

    try {
        if (effectiveOpticalSystem) {
            saveOpticalSystemTableData(effectiveOpticalSystem as any);
        }
    } catch (_) {}

    try {
        if (effectiveSystemRequirements) {
            saveSystemRequirementsTableData(effectiveSystemRequirements as any);
        }
    } catch (_) {}

    try {
        if (effectiveMeritFunction) {
            saveMeritFunctionTableData(effectiveMeritFunction as any);
        }
    } catch (_) {}

    // Update file name display
    try {
        try {
            const { setLoadedFileState } = await import('./loaded-file-storage.ts');
            setLoadedFileState(displayName, false);
        } catch (_) {
            // ignore
        }
        const fileNameElement = document.getElementById('loaded-file-name');
        if (fileNameElement) {
            fileNameElement.textContent = displayName;
            fileNameElement.style.color = '';
        }
        try {
            window.dispatchEvent(new CustomEvent('coopt:loaded-file-updated'));
        } catch (_) {}
    } catch (_) {}

    try {
        await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
        if (!isStaleLoadSession()) {
            try {
                const tableSource = w.tableSource;
                if (tableSource && typeof tableSource.replaceData === 'function') {
                    await Promise.resolve(tableSource.replaceData(Array.isArray(effectiveSource) ? effectiveSource : []));
                } else if (tableSource && typeof tableSource.setData === 'function') {
                    await Promise.resolve(tableSource.setData(Array.isArray(effectiveSource) ? effectiveSource : []));
                }
            } catch (_) {}
            try {
                const tableObject = w.tableObject;
                if (tableObject && typeof tableObject.replaceData === 'function') {
                    await Promise.resolve(tableObject.replaceData(Array.isArray(effectiveObject) ? effectiveObject : []));
                } else if (tableObject && typeof tableObject.setData === 'function') {
                    await Promise.resolve(tableObject.setData(Array.isArray(effectiveObject) ? effectiveObject : []));
                }
            } catch (_) {}
            try {
                const tableOptical = w.tableOpticalSystem || w.opticalSystemTabulator;
                if (tableOptical && typeof tableOptical.replaceData === 'function') {
                    await Promise.resolve(tableOptical.replaceData(Array.isArray(effectiveOpticalSystem) ? effectiveOpticalSystem : []));
                } else if (tableOptical && typeof tableOptical.setData === 'function') {
                    await Promise.resolve(tableOptical.setData(Array.isArray(effectiveOpticalSystem) ? effectiveOpticalSystem : []));
                }
            } catch (_) {}
            try {
                const meritEditor = w.meritFunctionEditor;
                if (meritEditor && typeof meritEditor.setData === 'function') {
                    meritEditor.setData(Array.isArray(effectiveMeritFunction) ? effectiveMeritFunction : []);
                }
            } catch (_) {}
            try {
                const runRequirementSyncSequence = async () => {
                    const reqEditor = w.systemRequirementsEditor;
                    if (!reqEditor || isStaleLoadSession()) return;

                    if (typeof reqEditor.setData === 'function') {
                        reqEditor.setData(Array.isArray(effectiveSystemRequirements) ? effectiveSystemRequirements : []);
                    }

                    const evaluateNow = async (reason: string) => {
                        try {
                            if (typeof reqEditor.evaluateAndUpdateNow === 'function' && !isStaleLoadSession()) {
                                const p = reqEditor.evaluateAndUpdateNow({ reason, forceSilent: true, silent: true });
                                if (p && typeof p.then === 'function') {
                                    await p;
                                }
                            }
                        } catch (_) {}
                    };

                    await evaluateNow('load-file-seq-initial');

                    try {
                        if (!isStaleLoadSession()) {
                            window.dispatchEvent(new CustomEvent('coopt:requirements-updated'));
                        }
                    } catch (_) {}
                };

                scheduleDeferredLoadWork(() => {
                    void runRequirementSyncSequence();
                }, 180);
            } catch (_) {}

            if (!persistedConfigOk) {
                try {
                    (window as any).__cooptSystemConfig = candidateConfig;
                } catch (_) {}
                try {
                    if ((window as any).ConfigurationManager && typeof (window as any).ConfigurationManager.renderBlocksUI === 'function') {
                        (window as any).ConfigurationManager.renderBlocksUI();
                    }
                } catch (_) {}
            }
            scheduleDeferredLoadWork(() => {
            }, 90);
            try {
                if (typeof w.updateTransformSurfaceSelect === 'function') {
                    w.updateTransformSurfaceSelect();
                }
            } catch (_) {}

            const waitForConfigurationUI = () => {
                if (isStaleLoadSession()) return;
                const configListElement = document.getElementById('config-order-list');
                if (configListElement) {
                    if (typeof w.refreshConfigurationUI === 'function') {
                        w.refreshConfigurationUI();
                    } else if (typeof w.initializeConfigurationUI === 'function') {
                        w.initializeConfigurationUI();
                    }
                } else {
                    setTimeout(waitForConfigurationUI, 100);
                }
            };
            waitForConfigurationUI();

            try {
                if (persistedConfigOk) {
                    delete (window as any).__cooptPreferRuntimeSystemConfig;
                }
            } catch (_) {}
        }
    } catch (_) {}
    try {
        if (!isStaleLoadSession()) {
            delete (window as any).__cooptFileLoadInProgress;
        }
    } catch (_) {}

    if (!persistedConfigOk) {
        alert('Load completed partially: the file was applied to tables, but persistent storage failed.\n\nTry reducing file size or clearing old local data.');
    }

    try {
        if (!isStaleLoadSession()) {
            __cooptRequestRenderRedrawWithRows(Array.isArray(effectiveOpticalSystem) ? effectiveOpticalSystem : null);
            window.dispatchEvent(new Event('coopt:project-replaced'));
        }
    } catch (_) {}

    return true;
}

// Expose loader for React toolbar handlers
if (typeof window !== 'undefined') {
    try {
        w.__loadAllDataObjectIntoApp = __loadAllDataObjectIntoApp;
        w.autoCalculateMissingSemidia = autoCalculateMissingSemidia;
        w.autoSetBlockAperturesFromLargestObjectCondition = autoSetBlockAperturesFromLargestObjectCondition;
    } catch (_) {}
}

function isReactManagedButton(el: HTMLElement | null): boolean {
    if (!el) return false;
    return el.getAttribute('data-react-handled') === '1';
}

function setupLoadAllButton(): void {
    const btn = document.getElementById('load-all-btn');
    if (!btn) return;
    if (isReactManagedButton(btn as HTMLElement)) return;

    const loadHandler = () => {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = '.json';
        input.style.display = 'none';
        
        input.addEventListener('change', async (e: Event) => {
            const target = e.target as HTMLInputElement;
            const file = target?.files?.[0];
            
            // Remove input from DOM after file selection
            try {
                if (input.parentNode) {
                    input.parentNode.removeChild(input);
                }
            } catch (_) {}
            
            if (!file) {
                console.warn('⚠️ [Load] No file selected');
                return;
            }

            try {
                const text = await file.text();
                const parsed = JSON.parse(text);
                const ok = await __loadAllDataObjectIntoApp(parsed, { filename: file.name });

                if (!ok) {
                    const reason = String((window as any).__cooptLastLoadFailureReason || '').trim();
                    throw new Error(reason ? `App loader returned false (${reason}).` : 'App loader returned false (reason unavailable; reload app and retry).');
                }
            } catch (err) {
                console.error('❌ Load failed:', err);
                alert(`Load failed: ${(err as Error)?.message || String(err)}`);
            }
        });
        
        // Add to DOM before triggering click
        document.body.appendChild(input);
        input.click();
    };
    
    const newBtn = btn.cloneNode(true) as HTMLElement;
    btn.parentNode?.replaceChild(newBtn, btn);
    newBtn.addEventListener('click', loadHandler);
}

// Setup Zemax Import Button
function __buildZemaxLoadPayload(parsed: any): any {
    if (parsed && Array.isArray(parsed.configurations)) {
        return parsed;
    }

    const rows = Array.isArray(parsed?.rows) ? parsed.rows : [];
    const sourceRows = Array.isArray(parsed?.sourceRows) ? parsed.sourceRows : [];
    const objectRows = Array.isArray(parsed?.objectRows) ? parsed.objectRows : [];

    const now = new Date().toISOString();
    return {
        configurations: [{
            id: 1,
            name: 'Config 1',
            schemaVersion: PRESCRIPTION_VERSION,
            opticalSubsystems: [createSequentialPrescription(rows)],
            source: sourceRows,
            object: objectRows,
            opticalSystem: rows,
            meritFunction: [],
            systemData: { referenceFocalLength: '' },
            metadata: {
                created: now,
                modified: now,
                locked: false,
                importedFrom: 'zemax',
                importAnalyzeMode: true,
                importRowsPreferred: true
            }
        }],
        activeConfigId: 1,
        meritFunction: [],
        systemRequirements: [],
        optimizationRules: {}
    };
}

function __normalizeZmxFilenameDefault(name: string | null | undefined): string {
    const raw = String(name ?? '').trim().replace(/\s*\(surfaces only\)\s*$/i, '');
    if (!raw) return 'co-opt-export.zmx';

    if (/\.json$/i.test(raw)) {
        return raw.replace(/\.json$/i, '.zmx');
    }
    if (/\.zmx$/i.test(raw)) {
        return raw;
    }
    return `${raw}.zmx`;
}

function setupImportZemaxButton(): void {
    const btn = document.getElementById('import-zemax-btn');
    if (!btn) return;
    if (isReactManagedButton(btn as HTMLElement)) return;

    const importHandler = () => {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = '.zmx,.otx';
        input.addEventListener('change', async (e: Event) => {
            const target = e.target as HTMLInputElement;
            const file = target?.files?.[0];

            try {
                if (input.parentNode) input.parentNode.removeChild(input);
            } catch (_) {}

            if (!file) return;

            try {
                const arrayBuffer = await file.arrayBuffer();
                const parsed: any = parseZMXArrayBufferToOpticalSystemRows(arrayBuffer);

                if (!parsed || typeof parsed !== 'object') {
                    throw new Error('Invalid Zemax parse result.');
                }
                const payload = __buildZemaxLoadPayload(parsed);
                const loaded = await __loadAllDataObjectIntoApp({ configurations: payload }, { filename: file.name });
                if (!loaded) {
                    throw new Error('Zemax import parsed, but app load step returned false.');
                }

                // Explicitly load active configuration to tables before semidia calculation
                // (__loadAllDataObjectIntoApp uses setTimeout, so table may not be loaded yet)
                // IMPORTANT: Must use the async version from table-configuration.ts with applyToUI: true
                try {
                    const { loadActiveConfigurationToTables: loadConfigToTables } = await import('../data/table-configuration.ts');
                    if (typeof loadConfigToTables === 'function') {
                        await loadConfigToTables({ applyToUI: true });
                    }
                } catch (err) {
                    console.error('[Zemax Import] ❌ Failed to load configuration to tables:', err);
                }

                try {
                    const parsedRows = Array.isArray(parsed?.rows) ? parsed.rows : [];
                    const parsedStopIndex = parsedRows.findIndex((r: any) => {
                        const ot = String(r?.['object type'] ?? r?.object ?? '').trim().toLowerCase();
                        return ot === 'stop';
                    });
                    const stopSemidiaWasMissing = (() => {
                        if (parsedStopIndex < 0) return false;
                        const stopRow = parsedRows[parsedStopIndex] || {};
                        const raw = stopRow?.semidia ?? stopRow?.semiDiameter ?? stopRow?.semiDia ?? stopRow?.['semi diameter'] ?? stopRow?.['Semi Diameter'];
                        if (raw === null || raw === undefined) return true;
                        const s = String(raw).trim();
                        if (s === '') return true;
                        const n = Number(s);
                        return !(Number.isFinite(n) && n > 0);
                    })();
                    const hasMissingSemidia = parsedRows.some((row: any, index: number) => {
                        const objectType = String(row?.['object type'] ?? row?.object ?? '').trim().toLowerCase();
                        if (objectType === 'object' || objectType === 'ct') return false;
                        if (index === 0) return false;
                        return __zmxIsMissingSemidia(row);
                    });
                    const imageSurfaceIndex = parsedRows.findIndex((row: any, index: number) => {
                        if (index === parsedRows.length - 1) return true;
                        const objectType = String(row?.['object type'] ?? row?.object ?? '').trim().toLowerCase();
                        return objectType === 'image';
                    });
                    const imageSemidiaMissing = imageSurfaceIndex < 0 || __zmxIsMissingSemidia(parsedRows[imageSurfaceIndex]);

                    if (hasMissingSemidia || stopSemidiaWasMissing) {
                        autoCalculateMissingSemidia(
                            Array.isArray(parsed?.sourceRows) ? parsed.sourceRows : [],
                            Array.isArray(parsed?.objectRows) ? parsed.objectRows : [],
                            {
                                entrancePupilDiameterMm: Number(parsed?.entrancePupilDiameterMm),
                                stopSemidiaWasMissing
                            }
                        );
                    }

                    if (!imageSemidiaMissing) {
                        (w as any).__cooptSkipImportImageSemidiaAutoFill = true;
                    }
                } catch (_) {}

                try {
                    if ((w as any).__cooptSkipImportImageSemidiaAutoFill !== true && typeof w.calculateImageSemiDiaFromChiefRays === 'function') {
                        const tryAutoImageSemidia = (triesLeft: number) => {
                            setTimeout(() => {
                                try {
                                    Promise.resolve(w.calculateImageSemiDiaFromChiefRays())
                                        .then((ok: any) => {
                                            if (ok === true) {
                                                try { if (typeof w.refreshAllUI === 'function') w.refreshAllUI(); } catch (_) {}
                                                return;
                                            }
                                            if (triesLeft > 0) {
                                                tryAutoImageSemidia(triesLeft - 1);
                                            }
                                        })
                                        .catch(() => {
                                            if (triesLeft > 0) {
                                                tryAutoImageSemidia(triesLeft - 1);
                                            }
                                        });
                                } catch (_) {
                                    if (triesLeft > 0) {
                                        tryAutoImageSemidia(triesLeft - 1);
                                    }
                                }
                            }, 200);
                        };
                        tryAutoImageSemidia(4);
                    }
                } catch (_) {}
                try {
                    delete (w as any).__cooptSkipImportImageSemidiaAutoFill;
                } catch (_) {}

                try {
                    const importedRows = Array.isArray(parsed?.rows) ? parsed.rows : null;
                    if (importedRows) savePrescriptionApertures(importedRows);
                    __cooptRequestRenderRedrawWithRows(Array.isArray(importedRows) ? importedRows : null);
                } catch (_) {}

            } catch (err) {
                console.error('❌ Zemax import failed:', err);
                alert(`Import failed: ${(err as Error)?.message || String(err)}`);
            }
        });
        document.body.appendChild(input);
        input.click();
    };
    
    const newBtn = btn.cloneNode(true) as HTMLElement;
    btn.parentNode?.replaceChild(newBtn, btn);
    newBtn.addEventListener('click', importHandler);
}

// Setup Zemax Export Button
function setupExportZemaxButton(): void {
    const btn = document.getElementById('export-zemax-btn');
    if (!btn) return;
    if (isReactManagedButton(btn as HTMLElement)) return;

    const exportHandler = async () => {
        try {
            // Get optical system rows from table
            const opticalSystemRows = w.getOpticalSystemRows ? w.getOpticalSystemRows(w.tableOpticalSystem) : [];
            const sourceRows = w.tableSource && typeof w.tableSource.getData === 'function' ? w.tableSource.getData() : [];
            const objectRows = w.tableObject && typeof w.tableObject.getData === 'function' ? w.tableObject.getData() : [];
            
            if (!opticalSystemRows || opticalSystemRows.length === 0) {
                alert('No optical system data to export');
                return;
            }

            let loadedFileName: string | null = null;
            try {
                const loadedFileStorage = await import('./loaded-file-storage.ts');
                loadedFileName = loadedFileStorage.getLoadedFileName();
            } catch (_) {
                try {
                    loadedFileName = w.__cooptLoadedFileStorage?.getLoadedFileName?.() ?? null;
                } catch (_) {}
            }
            const defaultFilename = __normalizeZmxFilenameDefault(loadedFileName);

            let filename = prompt(
                'Zemaxエクスポートのファイル名を入力してください（.zmx は自動補完）',
                defaultFilename
            );
            if (!filename) return;
            filename = filename.trim();
            if (!filename) return;
            if (!/\.zmx$/i.test(filename)) filename += '.zmx';
            
            // Generate ZMX text
            if (typeof w.generateZMXText === 'function') {
                const zmxText = w.generateZMXText(opticalSystemRows, {
                    sourceRows,
                    objectRows
                });
                
                // Download the file
                if (typeof w.downloadZMX === 'function') {
                    w.downloadZMX(zmxText, filename);
                    console.log('✅ Zemax file exported successfully');
                } else {
                    console.error('❌ downloadZMX function not available');
                    alert('Export function not available');
                }
            } else {
                console.error('❌ generateZMXText function not available');
                alert('Export function not available');
            }
        } catch (err) {
            console.error('❌ Zemax export failed:', err);
            alert(`Export failed: ${(err as Error)?.message || String(err)}`);
        }
    };
    
    const newBtn = btn.cloneNode(true) as HTMLElement;
    btn.parentNode?.replaceChild(newBtn, btn);
    newBtn.addEventListener('click', exportHandler);
}

// Setup Optimization Buttons
function setupOptimizeDesignIntentButton(): void {
    const optimizeBtn = document.getElementById('optimize-design-intent-btn') as HTMLButtonElement | null;
    if (!optimizeBtn) return;
    if (isReactManagedButton(optimizeBtn)) return;
    optimizeBtn.addEventListener('click', async () => {
        const _gThis = (typeof globalThis !== 'undefined') ? globalThis as any : {} as any;
        const isRunningFlag = !!_gThis.__cooptOptimizerIsRunning;
        const schedulerWindow = _gThis.__cooptOptimizerSchedulerWindow;
        const isStaleRunning = isRunningFlag && (!schedulerWindow || schedulerWindow.closed);

        if (isRunningFlag && !isStaleRunning) {
            alert('Optimization is already running. Please wait for it to complete or stop it first.');
            return;
        }
        if (isStaleRunning) {
            _gThis.__cooptOptimizerIsRunning = false;
        }

        const prevDisabled = optimizeBtn.disabled;
        optimizeBtn.disabled = true;

        try {
            const opt = w.OptimizationMVP;
            if (!opt || typeof opt.run !== 'function') {
                alert('OptimizationMVP が利用できません。');
                optimizeBtn.disabled = false;
                return;
            }

            // Auto-detect scenarios
            let multiScenario = false;
            let activeCfg: any = null;
            let variableCount = 0;
            let numericVarCount = 0;
            let categoricalVarCount = 0;
            try {
                const systemConfig = __cooptCloneSystemConfig();
                const activeId = systemConfig?.activeConfigId;
                activeCfg = systemConfig?.configurations?.find((c: any) => c && c.id === activeId)
                    || systemConfig?.configurations?.[0]
                    || null;
                if (activeCfg && Array.isArray(activeCfg.scenarios) && activeCfg.scenarios.length >= 2) {
                    multiScenario = true;
                }
                const allVars = listDesignVariables(activeCfg || {});
                const numericVars = Array.isArray(allVars)
                    ? allVars.filter((v: any) => typeof v?.value === 'number' && Number.isFinite(v.value))
                    : [];
                variableCount = Array.isArray(allVars) ? allVars.length : 0;
                numericVarCount = numericVars.length;
                categoricalVarCount = Math.max(0, variableCount - numericVarCount);
            } catch (_) {}

            // Progress popup window
            let popup: Window | null = null;
            const stopFlag = { stop: false };
            let popupWatchTimer: any = null;
            let isRunning = false;
            let stopRequestedAtMs = 0;
            let lastProgressAtMs = 0;
            let lastActivityText = 'Idle';
            let scoreHistory: number[] = [];
            let lastIterForSparkline = -1;

            const formatElapsedLabel = (ms: number): string => {
                if (!Number.isFinite(ms) || ms <= 0) return '0s';
                if (ms < 1000) return `${Math.round(ms)}ms`;
                const seconds = ms / 1000;
                if (seconds < 60) return `${seconds.toFixed(seconds >= 10 ? 0 : 1)}s`;
                const minutes = Math.floor(seconds / 60);
                const remainSeconds = Math.round(seconds % 60);
                return `${minutes}m ${remainSeconds}s`;
            };

            const setPopupText = (id: string, value: string) => {
                try {
                    if (!popup || popup.closed) return;
                    const el = popup.document.getElementById(id);
                    if (el) el.textContent = value;
                } catch (_) {}
            };

            const getOptimizerGlassManufacturerLabel = (): string => {
                try {
                    const raw = JSON.parse(localStorage.getItem('coopt.glassMap.defaultManufacturers') || '[]');
                    if (!Array.isArray(raw) || raw.length === 0) return 'All manufacturers';
                    const allow = new Set(['SCHOTT', 'HOYA', 'HIKARI', 'OHARA', 'SUMITA', 'CDGM', 'SPECIAL']);
                    const normalized = raw
                        .map((value: any) => String(value ?? '').trim())
                        .filter(Boolean)
                        .filter((value: string) => allow.has(value.toUpperCase()));
                    return normalized.length > 0 ? normalized.join(', ') : 'All manufacturers';
                } catch (_) {
                    return 'All manufacturers';
                }
            };

            const describeOptimizerActivity = (p: any): string => {
                const phase = String(p?.phase ?? '').trim().toLowerCase();
                const iter = Number(p?.iter);
                const method = String(p?.method ?? '').trim().toUpperCase();
                const variableId = p?.variableId === undefined || p?.variableId === null
                    ? ''
                    : String(p.variableId);
                switch (phase) {
                    case 'prepare':
                        return 'Preparing active configuration';
                    case 'start':
                        return `Initializing ${method || 'optimizer'} state`;
                    case 'iter': {
                        const parts: string[] = [];
                        if (Number.isFinite(iter)) parts.push(`iter ${iter}`);
                        if (method) parts.push(method);
                        if (Number.isFinite(Number(p?.activeViolations))) {
                            parts.push(`active violations ${Math.max(0, Math.floor(Number(p.activeViolations)))}`);
                        }
                        return parts.length > 0 ? `Evaluating ${parts.join(' | ')}` : 'Evaluating current design';
                    }
                    case 'jacobian':
                        return Number.isFinite(iter)
                            ? `Building Jacobian at iter ${iter}`
                            : 'Building Jacobian';
                    case 'jacobian-col': {
                        const col = Number(p?.col);
                        const cols = Number(p?.cols);
                        if (Number.isFinite(col) && Number.isFinite(cols) && cols > 0) {
                            return `Building Jacobian column ${Math.floor(col)}/${Math.floor(cols)}`;
                        }
                        return 'Building Jacobian columns';
                    }
                    case 'solve':
                        return Number.isFinite(iter)
                            ? `Solving step direction at iter ${iter}`
                            : 'Solving step direction';
                    case 'candidate':
                        return variableId
                            ? `Testing candidate for ${variableId}`
                            : 'Testing candidate step';
                    case 'accept':
                        return variableId
                            ? `Accepted update for ${variableId}`
                            : 'Accepted candidate step';
                    case 'reject':
                        return variableId
                            ? `Rejected update for ${variableId}`
                            : 'Rejected candidate step';
                    case 'done':
                        return 'Optimization finished';
                    case 'stopped':
                        return 'Optimization stopped';
                    case 'error':
                        return 'Optimization failed';
                    default:
                        return phase ? `Working: ${phase}` : 'Waiting for progress update';
                }
            };

            const refreshPopupRuntimeStatus = () => {
                try {
                    if (!popup || popup.closed) return;
                    const now = Date.now();
                    const stopState = popup.document.getElementById('opt-stop-state');
                    const phaseText = String(popup.document.getElementById('opt-phase')?.textContent || '').trim().toLowerCase();
                    const terminalPhase = phaseText === 'done' || phaseText === 'stopped' || phaseText === 'error';

                    if (!terminalPhase) {
                        if (stopFlag.stop) {
                            if (stopState) setUiLabel(stopState, "Stopping...");
                            const waited = stopRequestedAtMs > 0 ? formatElapsedLabel(now - stopRequestedAtMs) : '0s';
                            setPopupText('opt-stop-detail', `Stop requested ${waited} ago. Waiting for a safe stop point.`);
                        } else {
                            if (stopState && isRunning) setUiLabel(stopState, "Running...");
                            setPopupText('opt-stop-detail', isRunning ? 'No stop requested.' : 'Idle');
                        }
                    }

                    if (lastProgressAtMs > 0) {
                        setPopupText('opt-last-update', `${formatElapsedLabel(now - lastProgressAtMs)} since last progress event`);
                    } else if (isRunning) {
                        setPopupText('opt-last-update', 'Waiting for first progress event');
                    } else {
                        setPopupText('opt-last-update', 'No updates yet');
                    }

                    setPopupText('opt-activity', lastActivityText || '-');

                    // Elapsed time counter
                    try {
                        if (runClickAtMs > 0 && isRunning) {
                            const elapsedEl = popup.document.getElementById('opt-elapsed') as HTMLElement | null;
                            if (elapsedEl) elapsedEl.textContent = formatElapsedLabel(now - runClickAtMs);
                        }
                    } catch (_) {}

                    // Pulse dot state
                    try {
                        const dot = popup.document.getElementById('opt-pulse-dot') as HTMLElement | null;
                        if (dot) {
                            if (terminalPhase) {
                                dot.className = phaseText === 'done' ? 'opt-pulse-dot done' : 'opt-pulse-dot error';
                            } else if (isRunning) {
                                dot.className = 'opt-pulse-dot running';
                            } else {
                                dot.className = 'opt-pulse-dot idle';
                            }
                        }
                    } catch (_) {}
                } catch (_) {}
            };

            try {
                popup = window.open('', 'coopt-optimizer-progress', 'width=500,height=550,resizable=yes,scrollbars=no');
                if (popup && popup.document) {
                    const baseOrigin = (window && window.location && window.location.origin) ? window.location.origin : '';
                    const faviconHref = `${baseOrigin}/favicon.svg`;
                    popup.document.open();
                    popup.document.write(`<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Optimize Progress</title>
  <base href="${baseOrigin}/" />
  <link rel="icon" type="image/svg+xml" href="${faviconHref}" />
  <style>
    @keyframes __opt_pulse{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.3;transform:scale(.78)}}
    .opt-pulse-dot{display:inline-block;width:8px;height:8px;border-radius:50%;background:#bbb;flex-shrink:0;vertical-align:middle;transition:background .4s}
    .opt-pulse-dot.running{background:#4f8cff;animation:__opt_pulse 1.35s ease-in-out infinite}
    .opt-pulse-dot.done{background:#22a854;animation:none}
    .opt-pulse-dot.error{background:#d33;animation:none}
    .opt-pulse-dot.idle{background:#bbb;animation:none}
    @keyframes __opt_fl_acc{0%{background:#c8f0d8}100%{background:transparent}}
    @keyframes __opt_fl_rej{0%{background:#f8d7da}100%{background:transparent}}
    .opt-flash-accept{animation:__opt_fl_acc .9s ease-out forwards}
    .opt-flash-reject{animation:__opt_fl_rej .9s ease-out forwards}
    #opt-iter-bar-fill{height:100%;background:linear-gradient(90deg,#4f8cff,#82b4ff);border-radius:999px;transition:width 500ms ease;width:0%}
  </style>
</head>
<body style="font-family: system-ui, -apple-system, Segoe UI, sans-serif; margin: 12px;">
<div style="display:flex; align-items:center; gap:8px; flex-wrap:nowrap; white-space:nowrap; margin-bottom:6px;">
    <div style="font-size:14px; font-weight:600; flex:0 0 auto;">Optimize Progress</div>
    <span class="opt-pulse-dot idle" id="opt-pulse-dot"></span>
    <span id="opt-elapsed" style="font-size:11px;color:#888;flex:0 0 auto;min-width:28px;font-variant-numeric:tabular-nums;"></span>
    <div id="opt-startup-progress-wrap" style="display:flex; align-items:center; gap:8px; flex:1 1 auto; min-width:0; margin:0;">
        <div style="height:6px; background:#eceef2; border-radius:999px; overflow:hidden; flex:1 1 auto; min-width:120px;">
            <div id="opt-startup-progress-bar" style="width:0%; height:100%; background:#4f8cff; transition:width 120ms linear;"></div>
        </div>
        <div id="opt-startup-progress-label" style="font-size:11px; color:#666; flex:0 0 auto;">Idle</div>
    </div>
</div>
<div style="height:4px;background:#eceef2;border-radius:999px;overflow:hidden;margin:0 0 4px;display:none" id="opt-iter-bar-wrap"><div id="opt-iter-bar-fill"></div></div>
<div id="opt-sparkline-wrap" style="background:#f7f8fa;border:1px solid #eceef2;border-radius:4px;overflow:hidden;height:54px;margin:0 0 6px;display:none"><canvas id="opt-sparkline" height="54" style="display:block;width:100%;height:54px"></canvas></div>
<div style="margin-bottom:8px; display:flex; align-items:center; gap:6px;">
    <button id="opt-run" style="padding:6px 10px;">Run</button>
    <button id="opt-stop" style="padding:6px 10px;" disabled>Stop</button>
    <span id="opt-stop-state" style="margin-left:8px; font-size:12px; color:#555;"></span>
</div>
<div style="margin:-2px 0 8px 0; font-size:11px; color:#888; line-height:1.5;">
    <div id="opt-stop-detail">Idle</div>
    <div id="opt-last-update">No updates yet</div>
</div>
<div style="margin-bottom:8px; display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
    <label style="font-size:12px; color:#555; display:flex; align-items:center; gap:6px;">
        Method
        <select id="opt-method" style="padding:4px 6px;">
            <option value="kkt" selected>AL + Gauss-Newton (July 27)</option>
            <option value="kkt-sqp">KKT-SQP</option>
            <option value="global">Global (Escape Function)</option>
            <option value="lm">Levenberg-Marquardt (LM)</option>
            <option value="cd">Coordinate Descent (CD)</option>
        </select>
    </label>
    <label style="font-size:12px; color:#555; display:flex; align-items:center; gap:6px;">
        Max Iterations
        <input id="opt-max-iter" type="number" min="1" step="1" value="5000" style="width:100px; padding:4px 6px;" />
    </label>
    <label style="font-size:12px; color:#555; display:flex; align-items:center; gap:6px;">
        W
        <input id="opt-escape-width" type="number" min="0" step="0.01" value="1" style="width:100px; padding:4px 6px;" />
    </label>
    <label style="font-size:12px; color:#555; display:flex; align-items:center; gap:6px;">
        H
        <input id="opt-escape-height" type="number" min="0" step="0.01" value="0.1" style="width:100px; padding:4px 6px;" />
    </label>
    <label style="font-size:12px; color:#555; display:flex; align-items:center; gap:6px;">
        <input id="opt-auto-render" type="checkbox" checked style="width:16px; height:16px;" />
        Auto-render on Accept
    </label>
</div>
<div style="display:flex; gap:10px; flex-direction:column;">
    <div style="display:flex; align-items:baseline;"><span style="display:inline-block; width:110px; color:#555;">Phase</span><span id="opt-phase" style="margin-left:8px;">-</span></div>
    <div style="display:flex; align-items:baseline;"><span style="display:inline-block; width:110px; color:#555;">Activity</span><span id="opt-activity" style="margin-left:8px;">Idle</span></div>
    <div style="display:flex; align-items:baseline;"><span style="display:inline-block; width:110px; color:#555;">Decision</span><span id="opt-decision" style="margin-left:8px;">-</span></div>
    <div id="opt-decision-row" style="display:flex; align-items:baseline; border-radius:3px; padding:1px 3px 1px 0;"><span style="display:inline-block; width:110px; color:#555;">Accept/Reject</span><span id="opt-decision-count" style="margin-left:8px; font-variant-numeric:tabular-nums;">0 / 0</span></div>
    <div style="display:flex; align-items:baseline;"><span style="display:inline-block; width:110px; color:#555;">Iter</span><span id="opt-iter" style="margin-left:8px;">0</span></div>
    <div style="display:flex; align-items:baseline;"><span style="display:inline-block; width:110px; color:#555;">Vars</span><span id="opt-vars" style="margin-left:8px;">-</span></div>
    <div style="display:flex; align-items:baseline;"><span style="display:inline-block; width:110px; color:#555;">Glass Mfr</span><span id="opt-glass-mfr" style="margin-left:8px;">All manufacturers</span></div>
    <div style="display:flex; align-items:baseline;"><span style="display:inline-block; width:110px; color:#555;">Req</span><span id="opt-req" style="margin-left:8px;">-</span></div>
    <div style="display:flex; align-items:baseline;"><span style="display:inline-block; width:110px; color:#555;">Res</span><span id="opt-res" style="margin-left:8px;">-</span></div>
    <div style="display:flex; align-items:baseline;"><span style="display:inline-block; width:110px; color:#555;">ReqScore(active)</span><span id="opt-cur" style="margin-left:8px;">-</span></div>
    <div style="display:flex; align-items:baseline;"><span style="display:inline-block; width:110px; color:#555;">Violation</span><span id="opt-vio" style="margin-left:8px;">-</span></div>
    <div style="display:flex; align-items:baseline;"><span style="display:inline-block; width:110px; color:#555;">Soft</span><span id="opt-soft" style="margin-left:8px;">-</span></div>
    <div style="display:flex; align-items:baseline;"><span style="display:inline-block; width:110px; color:#555;">Best</span><span id="opt-best" style="margin-left:8px;">-</span></div>
    <div style="display:flex; align-items:baseline;"><span style="display:inline-block; width:110px; color:#555;">Penalty ρ</span><span id="opt-rho" style="margin-left:8px;">-</span></div>
    <div style="display:flex; align-items:baseline;"><span style="display:inline-block; width:110px; color:#555;">Issue</span><span id="opt-issue" style="margin-left:8px;">-</span></div>
</div>
<details style="margin-top:10px; margin-bottom:10px; font-size:12px; color:#555;">
    <summary style="font-weight:600; margin-bottom:6px; cursor:pointer;">Stability Tuning</summary>
    <div style="display:grid; grid-template-columns: 180px 140px 1fr; gap:6px 10px; align-items:center; margin-top:6px;">
        <div>stepFraction</div>
        <input id="opt-step-fraction" type="number" step="0.001" value="0.02" style="width:120px; padding:4px 6px;" />
        <div>CDの初期ステップ比率（小さくすると安定）</div>

        <div>minStep</div>
        <input id="opt-min-step" type="number" step="1e-7" value="1e-6" style="width:120px; padding:4px 6px;" />
        <div>CDの最小ステップ</div>

        <div>stepDecay</div>
        <input id="opt-step-decay" type="number" step="0.05" value="0.5" style="width:120px; padding:4px 6px;" />
        <div>CDの失敗時縮小率</div>

        <div>lmLambda0</div>
        <input id="opt-lm-lambda0" type="number" step="1e-4" value="1e-3" style="width:120px; padding:4px 6px;" />
        <div>LM初期ダンピング</div>

        <div>lmLambdaUp</div>
        <input id="opt-lm-lambdaup" type="number" step="1" value="10" style="width:120px; padding:4px 6px;" />
        <div>LM拒否時の増加係数</div>

        <div>lmLambdaDown</div>
        <input id="opt-lm-lambdadown" type="number" step="0.05" value="0.3" style="width:120px; padding:4px 6px;" />
        <div>LM受理時の減少係数</div>

        <div>trustRegion</div>
        <input id="opt-trust-region" type="checkbox" checked style="width:16px; height:16px;" />
        <div>信頼領域を有効化</div>

        <div>trustRegionDelta</div>
        <input id="opt-trust-region-delta" type="number" step="0.01" value="0.05" style="width:120px; padding:4px 6px;" />
        <div>信頼領域の基本半径</div>

        <div>trustRegionDeltaMax</div>
        <input id="opt-trust-region-delta-max" type="number" step="0.1" value="1.0" style="width:120px; padding:4px 6px;" />
        <div>信頼領域の最大半径</div>

        <div>backtracking</div>
        <input id="opt-backtracking" type="checkbox" checked style="width:16px; height:16px;" />
        <div>LMのバックトラック探索</div>

        <div>backtrackingMaxTries</div>
        <input id="opt-backtracking-max-tries" type="number" step="1" value="8" style="width:120px; padding:4px 6px;" />
        <div>バックトラック試行回数</div>

        <div>fdStepFraction</div>
        <input id="opt-fd-step-fraction" type="number" step="1e-5" value="1e-4" style="width:120px; padding:4px 6px;" />
        <div>数値微分の相対ステップ</div>

        <div>fdMinStep</div>
        <input id="opt-fd-min-step" type="number" step="1e-19" value="1e-18" style="width:120px; padding:4px 6px;" />
        <div>数値微分の最小ステップ</div>

        <div>fdScaledStep</div>
        <input id="opt-fd-scaled-step" type="number" step="1e-4" value="1e-3" style="width:120px; padding:4px 6px;" />
        <div>スケール付き微分ステップ</div>

        <div>staged</div>
        <input id="opt-staged" type="checkbox" style="width:16px; height:16px;" />
        <div>係数の段階的解放</div>

        <div>stageStallLimit</div>
        <input id="opt-stage-stall-limit" type="number" step="1" value="5" style="width:120px; padding:4px 6px;" />
        <div>段階の停滞許容回数</div>

        <div>restartOnRejectStreak</div>
        <input id="opt-restart-on-reject-streak" type="number" step="1" value="8" style="width:120px; padding:4px 6px;" />
        <div>連続拒否でリスタート</div>

        <div>restartMaxCount</div>
        <input id="opt-restart-max-count" type="number" step="1" value="2" style="width:120px; padding:4px 6px;" />
        <div>リスタートの最大回数</div>

        <div>restartJitterScaled</div>
        <input id="opt-restart-jitter-scaled" type="number" step="0.005" value="0.035" style="width:120px; padding:4px 6px;" />
        <div>リスタート時のジッタ量</div>

        <div>lmExploreWhenFlat</div>
        <input id="opt-lm-explore-when-flat" type="checkbox" style="width:16px; height:16px;" />
        <div>LMが平坦時に探索を許可</div>

        <div>lmExploreTries</div>
        <input id="opt-lm-explore-tries" type="number" step="1" value="3" style="width:120px; padding:4px 6px;" />
        <div>探索ステップ試行回数</div>
    </div>
</details>
     </body>
    </html>`);
                    popup.document.close();
                    installAppearance(popup);

                    try {
                        const varsEl = popup.document.getElementById('opt-vars');
                        if (varsEl) {
                            const parts: string[] = [];
                            if (Number.isFinite(variableCount)) parts.push(String(variableCount));
                            if (Number.isFinite(numericVarCount) || Number.isFinite(categoricalVarCount)) {
                                parts.push(`(num ${numericVarCount}, cat ${categoricalVarCount})`);
                            }
                            varsEl.textContent = parts.length ? parts.join(' ') : '-';
                        }
                    } catch (_) {}

                    try {
                        const glassMfrEl = popup.document.getElementById('opt-glass-mfr');
                        if (glassMfrEl) {
                            glassMfrEl.textContent = getOptimizerGlassManufacturerLabel();
                        }
                    } catch (_) {}

                    try {
                        const stopBtn = popup.document.getElementById('opt-stop') as HTMLButtonElement | null;
                        const runBtn = popup.document.getElementById('opt-run') as HTMLButtonElement | null;
                        const stopState = popup.document.getElementById('opt-stop-state');
                        if (stopBtn) {
                            stopBtn.addEventListener('click', () => {
                                stopFlag.stop = true;
                                stopRequestedAtMs = Date.now();
                                lastActivityText = 'Stop requested from progress window';
                                try { (globalThis as any).__cooptLastUiStopReason = 'popup-stop-button'; } catch (_) {}
                                try {
                                    const _opt = w.OptimizationMVP;
                                    if (_opt && typeof _opt.stop === 'function') _opt.stop();
                                } catch (_) {}
                                try { if (stopBtn) stopBtn.disabled = true; } catch (_) {}
                                try { if (runBtn) runBtn.disabled = true; } catch (_) {}
                                if (stopState) setUiLabel(stopState, "Stopping...");
                                refreshPopupRuntimeStatus();
                            });
                        }
                        if (runBtn) {
                            runBtn.addEventListener('click', () => {
                                try {
                                    stopRequestedAtMs = 0;
                                    lastProgressAtMs = 0;
                                    lastActivityText = 'Run requested. Preparing optimizer...';
                                    if (stopState) setUiLabel(stopState, "Running...");
                                    const phaseEl = popup?.document?.getElementById('opt-phase');
                                    if (phaseEl && String(phaseEl.textContent || '').trim() === '-') {
                                        setUiLabel(phaseEl, "starting");
                                    }
                                    const startupWrap = popup?.document?.getElementById('opt-startup-progress-wrap') as HTMLElement | null;
                                    const startupBar = popup?.document?.getElementById('opt-startup-progress-bar') as HTMLElement | null;
                                    const startupLabel = popup?.document?.getElementById('opt-startup-progress-label') as HTMLElement | null;
                                    if (startupWrap) startupWrap.style.display = 'block';
                                    if (startupBar) startupBar.style.width = '5%';
                                    if (startupLabel) setUiLabel(startupLabel, "Run clicked. Preparing...");
                                    setPopupText('opt-glass-mfr', getOptimizerGlassManufacturerLabel());
                                    if (runBtn) runBtn.disabled = true;
                                    if (stopBtn) stopBtn.disabled = false;
                                    refreshPopupRuntimeStatus();
                                } catch (_) {}
                                try {
                                    const fn = w.__cooptStartOptimizationFromPopup;
                                    if (typeof fn === 'function') {
                                        window.requestAnimationFrame(() => {
                                            window.setTimeout(() => {
                                                try { fn(); } catch (_) {}
                                            }, 0);
                                        });
                                    }
                                } catch (_) {}
                            });
                        }
                    } catch (_) {}
                }
            } catch (_) {
                popup = null;
            }

            // Popup watchdog
            if (popup) {
                try {
                    _gThis.__cooptOptimizerSchedulerWindow = popup;
                    _gThis.__cooptOptimizerIsRunning = false;
                } catch (_) {}

                try {
                    (popup as any).onbeforeunload = function(e: any) {
                        if (_gThis.__cooptOptimizerIsRunning) {
                            const message = 'Optimization is still running. Closing this window may cause instability. Are you sure?';
                            e.returnValue = message;
                            return message;
                        }
                    };
                } catch (_) {}

                try {
                    popupWatchTimer = window.setInterval(() => {
                        if (!popup || popup.closed) {
                            if (_gThis.__cooptOptimizerIsRunning) {
                                alert('⚠️ Warning: Optimize Progress window was closed while optimization was running.\nThis may cause instability. Use the Stop button before closing the window.');
                                stopFlag.stop = true;
                                try { (globalThis as any).__cooptLastUiStopReason = 'popup-closed-watchdog'; } catch (_) {}
                                try {
                                    const _opt = w.OptimizationMVP;
                                    if (_opt && typeof _opt.stop === 'function') _opt.stop();
                                } catch (_) {}
                                _gThis.__cooptOptimizerIsRunning = false;
                            }
                            if (popupWatchTimer) {
                                try { window.clearInterval(popupWatchTimer); } catch (_) {}
                                popupWatchTimer = null;
                            }
                            try {
                                if (_gThis.__cooptOptimizerSchedulerWindow === popup) {
                                    _gThis.__cooptOptimizerSchedulerWindow = null;
                                }
                            } catch (_) {}
                        } else {
                            refreshPopupRuntimeStatus();
                        }
                    }, 250);
                } catch (_) {}
            }

            const totalMeritEl = document.getElementById('total-merit-value');
            let lastIssueText = '-';
            let lastReqText = '-';
            let lastResText = '-';
            let lastRhoText = '-';
            let lastVioText = '-';
            let lastSoftText = '-';
            let lastDecisionText = '-';
            let bestRequirementScore = Number.POSITIVE_INFINITY;
            let acceptCount = 0;
            let rejectCount = 0;
            let __lastReqRefreshAt = 0;
            let __lastReqDeepRefreshAt = 0;
            const __reqRefreshThrottleMs = 250;
            const __reqDeepRefreshThrottleMs = 2500;
            let optimizerWasmWarmupPromise: Promise<void> | null = null;
            let runClickAtMs = 0;
            let startupLatencyReported = false;
            let finalAutoRenderRequested = false;

            const warmupOptimizerStartup = (forceWasm = false) => {
                try {
                    if (typeof w.__cooptInitMeritFunctionEditor === 'function') {
                        w.__cooptInitMeritFunctionEditor();
                    }
                } catch (_) {}
                void forceWasm;
                if (optimizerWasmWarmupPromise) return;

                optimizerWasmWarmupPromise = import('../rust-wasm/ts/optimization/optimizer-wasm-bridge.ts')
                    .then((mod: any) => {
                        if (mod && typeof mod.preloadOptimizerWasmBridge === 'function') {
                            return mod.preloadOptimizerWasmBridge();
                        }
                        return null;
                    })
                    .then(() => undefined)
                    .catch(() => undefined);
            };

            try {
                window.setTimeout(() => warmupOptimizerStartup(false), 0);
            } catch (_) {}

            const getRequirementScoreSnapshot = () => {
                try {
                    const sre = w.systemRequirementsEditor;
                    const rows = (() => {
                        try {
                            if (sre && typeof sre.getData === 'function') {
                                const d = sre.getData();
                                if (Array.isArray(d)) return d;
                            }
                        } catch (_) {}
                        try {
                            if (sre && Array.isArray((sre as any).requirements)) {
                                return (sre as any).requirements;
                            }
                        } catch (_) {}
                        return [];
                    })();

                    const isScoreRequirement = (row: any): boolean => {
                        if (!row || typeof row !== 'object') return false;
                        const enabled = (row.enabled === undefined || row.enabled === null) ? true : !!row.enabled;
                        const operand = String(row.operand ?? '').trim();
                        const weight = Number(row.weight ?? 1);
                        if (!enabled || !operand || !(Number.isFinite(weight) && weight > 0)) return false;
                        return true;
                    };

                    const scoreRows = Array.isArray(rows) ? rows.filter((r: any) => isScoreRequirement(r)) : [];
                    let score = Number.NaN;
                    if (scoreRows.length > 0) {
                        let s = 0;
                        let finiteCount = 0;
                        for (const row of scoreRows) {
                            const c = Number(row?._contribution);
                            if (Number.isFinite(c)) {
                                if (c > 0) s += c;
                                finiteCount += 1;
                            }
                        }
                        if (finiteCount > 0 && Number.isFinite(s)) score = s;
                    }
                    return {
                        score,
                        reqCount: scoreRows.length,
                    };
                } catch (_) {
                    return { score: Number.NaN, reqCount: Number.NaN };
                }
            };

            const refreshPreRunScore = async () => {
                let score = NaN;
                let reqCount = NaN;
                try {
                    const sre = w.systemRequirementsEditor;
                    if (sre && typeof sre.evaluateAndUpdateNow === 'function') {
                        const r = sre.evaluateAndUpdateNow({ reason: 'optimize-progress-prerun' });
                        if (r && typeof (r as any).then === 'function') {
                            await r;
                        }
                    }

                    const snap = getRequirementScoreSnapshot();
                    score = snap.score;
                    reqCount = snap.reqCount;
                } catch (_) {}

                if (!Number.isFinite(score)) {
                    score = NaN;
                }

                if (!popup || popup.closed) return;
                try {
                    const doc = popup.document;
                    const curEl = doc.getElementById('opt-cur');
                    const bestEl = doc.getElementById('opt-best');
                    const reqEl = doc.getElementById('opt-req');
                    const vioEl = doc.getElementById('opt-vio');
                    const softEl = doc.getElementById('opt-soft');
                    const phaseEl = doc.getElementById('opt-phase');
                    if (curEl) curEl.textContent = Number.isFinite(score) ? score.toFixed(6) : '-';
                    if (bestEl) bestEl.textContent = Number.isFinite(score) ? score.toFixed(6) : '-';
                    if (reqEl && Number.isFinite(reqCount)) reqEl.textContent = String(Math.max(0, Math.floor(reqCount)));
                    if (vioEl) vioEl.textContent = Number.isFinite(score) ? score.toFixed(6) : '-';
                    if (softEl) softEl.textContent = Number.isFinite(score) ? '0.000000' : '-';
                    if (phaseEl && String(phaseEl.textContent || '').trim() === '-') {
                        setUiLabel(phaseEl, "ready");
                    }
                } catch (_) {}
            };

            let renderDebounceTimer: number | null = null;
            const ensureRenderPopupAndDraw = () => {
                try {
                    const renderPopup = w.popup3DWindow;
                    const hasOpenRenderPopup = !!(renderPopup && !renderPopup.closed);

                    if (!hasOpenRenderPopup) {
                        const openRender = (w as any).__cooptOpenRenderWindow || (window as any).__cooptOpenRenderWindow;
                        if (isTauriRuntime() && typeof openRender === 'function') {
                            void Promise.resolve(openRender());
                        }
                        if (typeof w.handleRender3D === 'function') {
                            w.handleRender3D();
                        } else {
                            try {
                                const openBtn = document.getElementById('open-3d-window-btn') as HTMLButtonElement | null;
                                if (openBtn && typeof openBtn.click === 'function') {
                                    openBtn.click();
                                } else if (typeof w.__open3DWindowLegacy === 'function') {
                                    w.__open3DWindowLegacy();
                                }
                            } catch (_) {}
                        }
                    }

                    // Tauri render window is a separate WebviewWindow, so use storage-based redraw sync.
                    try {
                        const g = (typeof globalThis !== 'undefined') ? (globalThis as any) : null;
                        const overrideRows = g && Array.isArray(g.__cooptOpticalSystemRowsOverride) && g.__cooptOpticalSystemRowsOverride.length > 0
                            ? g.__cooptOpticalSystemRowsOverride
                            : null;
                        const token = `${Date.now()}-ensure-render-popup`;
                        const rows = overrideRows
                            ?? (typeof w.getOpticalSystemRows === 'function' ? w.getOpticalSystemRows(w.tableOpticalSystem) : []);
                        const objectRows = typeof w.getObjectRows === 'function'
                            ? (w.getObjectRows(w.tableObject) || [])
                            : [];
                        const systemConfig = __cooptCloneSystemConfig();
                        const payload = {
                            ts: token,
                            token,
                            rows: Array.isArray(rows) ? rows : [],
                            objectRows: Array.isArray(objectRows) ? objectRows : [],
                            systemConfig,
                            senderId: getOrCreateCooptWindowSyncSenderId(),
                        };
                        localStorage.setItem('coopt.renderSyncRequest', JSON.stringify(payload));
                        if (isTauriRuntime()) {
                            void (async () => {
                                try {
                                    const mod = await import('@tauri-apps/api/event');
                                    if (mod && typeof (mod as any).emit === 'function') {
                                        await (mod as any).emit('coopt-render-sync-request', payload);
                                    }
                                } catch (_) {}
                            })();
                        }
                    } catch (_) {}

                    const drawNow = () => {
                        try {
                            const popup3D = w.popup3DWindow;
                            if (popup3D && !popup3D.closed) {
                                const drawBtn = popup3D.document?.getElementById('draw-btn');
                                if (drawBtn) drawBtn.click();
                            }
                        } catch (_) {}
                    };

                    // Debounce: cancel any pending draw timer and schedule a fresh one.
                    // This prevents render request pile-up when the optimizer accepts rapidly.
                    if (renderDebounceTimer !== null) clearTimeout(renderDebounceTimer);
                    renderDebounceTimer = window.setTimeout(() => {
                        renderDebounceTimer = null;
                        drawNow();
                    }, 120);
                } catch (_) {}
            };

            const updateProgressUI = (p: any) => {
                const phaseStr = String(p?.phase ?? '');
                lastProgressAtMs = Date.now();
                lastActivityText = describeOptimizerActivity(p);

                const setStartupProgress = (percent: number, label?: string, done?: boolean) => {
                    try {
                        if (!popup || popup.closed) return;
                        const wrap = popup.document.getElementById('opt-startup-progress-wrap') as HTMLElement | null;
                        const bar = popup.document.getElementById('opt-startup-progress-bar') as HTMLElement | null;
                        const text = popup.document.getElementById('opt-startup-progress-label') as HTMLElement | null;
                        if (wrap) wrap.style.display = 'block';
                        if (bar) bar.style.width = `${Math.max(0, Math.min(100, Number(percent) || 0))}%`;
                        if (text && label !== undefined) text.textContent = label;
                        if (done) {
                            window.setTimeout(() => {
                                try {
                                    if (!popup || popup.closed) return;
                                    const w2 = popup.document.getElementById('opt-startup-progress-wrap') as HTMLElement | null;
                                    if (w2) w2.style.display = 'none';
                                } catch (_) {}
                            }, 350);
                        }
                    } catch (_) {}
                };

                if (phaseStr === 'start') setStartupProgress(92, 'Optimization started. Waiting first iteration...');
                else if (phaseStr === 'iter' || phaseStr === 'candidate' || phaseStr === 'accept' || phaseStr === 'reject') setStartupProgress(100, 'First iteration reached', true);
                else if (phaseStr === 'done' || phaseStr === 'stopped' || phaseStr === 'error') setStartupProgress(100, 'Finished', true);

                if (!startupLatencyReported && runClickAtMs > 0) {
                    if (phaseStr === 'start' || phaseStr === 'iter' || phaseStr === 'candidate' || phaseStr === 'accept' || phaseStr === 'reject') {
                        startupLatencyReported = true;
                        const startupMs = Math.max(0, Date.now() - runClickAtMs);
                        const startupText = `startup=${startupMs}ms`;
                        try {
                            const currentIssue = String(lastIssueText || '').trim();
                            if (!currentIssue || currentIssue === '-') {
                                lastIssueText = startupText;
                            } else if (!currentIssue.includes('startup=')) {
                                lastIssueText = `${currentIssue} | ${startupText}`;
                            }
                        } catch (_) {}
                        try {
                            console.log(`⏱️ [Optimize] Run→first progress: ${startupMs} ms`);
                        } catch (_) {}
                    }
                }

                if (phaseStr === 'stopped' || phaseStr === 'done' || phaseStr === 'error') {
                    try { optimizeBtn.disabled = false; } catch (_) {}
                    isRunning = false;
                }

                if (phaseStr === 'done' && !finalAutoRenderRequested) {
                    try {
                        if (popup && !popup.closed) {
                            const autoRenderCheckbox = popup.document.getElementById('opt-auto-render') as HTMLInputElement | null;
                            if (autoRenderCheckbox && autoRenderCheckbox.checked) {
                                finalAutoRenderRequested = true;
                                window.setTimeout(() => ensureRenderPopupAndDraw(), 80);
                                window.setTimeout(() => ensureRenderPopupAndDraw(), 260);
                            }
                        }
                    } catch (_) {}
                }

                if (phaseStr === 'accept') {
                    try {
                        if (popup && !popup.closed) {
                            const autoRenderCheckbox = popup.document.getElementById('opt-auto-render') as HTMLInputElement | null;
                            if (autoRenderCheckbox && autoRenderCheckbox.checked) {
                                ensureRenderPopupAndDraw();
                            }
                        }
                    } catch (_) {}
                }

                if (phaseStr === 'accept') {
                    acceptCount++;
                    const a = (p && ('alpha' in p)) ? Number(p.alpha) : NaN;
                    const r = (p && ('rho' in p)) ? Number(p.rho) : NaN;
                    const aText = Number.isFinite(a) ? a.toFixed(6) : '-';
                    const rText = Number.isFinite(r) ? r.toFixed(6) : '-';
                    lastDecisionText = `ACCEPT (α=${aText}, ρ=${rText})`;
                    lastRhoText = rText;  // 【追加】ρを保存して後で表示
                    try {
                        if (popup && !popup.closed) {
                            const dc = popup.document.getElementById('opt-decision-row') as HTMLElement | null;
                            if (dc) { dc.className = ''; void dc.offsetWidth; dc.className = 'opt-flash-accept'; }
                        }
                    } catch (_) {}
                } else if (phaseStr === 'reject') {
                    rejectCount++;
                    lastDecisionText = 'REJECT';
                    try {
                        if (popup && !popup.closed) {
                            const dc = popup.document.getElementById('opt-decision-row') as HTMLElement | null;
                            if (dc) { dc.className = ''; void dc.offsetWidth; dc.className = 'opt-flash-reject'; }
                        }
                    } catch (_) {}
                }

                try {
                    const now = Date.now();
                    if ((now - __lastReqRefreshAt) >= __reqRefreshThrottleMs) {
                        if (phaseStr === 'start' || phaseStr === 'iter' || phaseStr === 'candidate' || phaseStr === 'accept' || phaseStr === 'reject') {
                            const sre = w.systemRequirementsEditor;
                            const payloadReqSnapshot = Array.isArray(p?.requirementSnapshots) ? p.requirementSnapshots : null;
                            const dbg = (w.__cooptLastOptimizerResidualDebug && typeof w.__cooptLastOptimizerResidualDebug === 'object')
                                ? w.__cooptLastOptimizerResidualDebug
                                : null;
                            const reqSnapshot = (payloadReqSnapshot && payloadReqSnapshot.length > 0)
                                ? payloadReqSnapshot
                                : (Array.isArray(dbg?.requirementsSnapshot) ? dbg.requirementsSnapshot : null);
                            let appliedSnapshot = false;
                            if (sre && typeof sre.applyOptimizerRequirementSnapshot === 'function' && reqSnapshot && reqSnapshot.length > 0) {
                                __lastReqRefreshAt = now;
                                appliedSnapshot = !!sre.applyOptimizerRequirementSnapshot(reqSnapshot);
                            }
                            if ((!appliedSnapshot) && sre && typeof sre.scheduleEvaluateAndUpdate === 'function' && (now - __lastReqDeepRefreshAt) >= __reqDeepRefreshThrottleMs) {
                                __lastReqRefreshAt = now;
                                __lastReqDeepRefreshAt = now;
                                sre.scheduleEvaluateAndUpdate();
                            }
                        }
                    }
                } catch (_) {}

                const snap = getRequirementScoreSnapshot();
                const tableRequirementScore = Number(snap.score);
                const displayCurrentScore = Number.isFinite(tableRequirementScore)
                    ? tableRequirementScore
                    : Number.NaN;
                if (Number.isFinite(displayCurrentScore)) {
                    bestRequirementScore = Number.isFinite(bestRequirementScore)
                        ? Math.min(bestRequirementScore, displayCurrentScore)
                        : displayCurrentScore;
                } else if (!Number.isFinite(bestRequirementScore) && Number.isFinite(tableRequirementScore)) {
                    bestRequirementScore = tableRequirementScore;
                }
                const displayBestScore = Number.isFinite(bestRequirementScore)
                    ? bestRequirementScore
                    : Number.NaN;
                if (totalMeritEl && Number.isFinite(displayCurrentScore)) {
                    totalMeritEl.textContent = displayCurrentScore.toFixed(6);
                }

                if (p && ('materialIssue' in p)) {
                    lastIssueText = (p.materialIssue === undefined || p.materialIssue === null || p.materialIssue === '')
                        ? '-'
                        : String(p.materialIssue);
                }

                // Surface the worst residual/requirement contributor
                try {
                    const dbg = (w.__cooptLastOptimizerResidualDebug && typeof w.__cooptLastOptimizerResidualDebug === 'object')
                        ? w.__cooptLastOptimizerResidualDebug
                        : null;
                    const worst = dbg && dbg.worst && typeof dbg.worst === 'object' ? dbg.worst : null;
                    const at = dbg ? Number(dbg.at) : NaN;
                    const fresh = Number.isFinite(at) ? (Date.now() - at) < 3000 : false;
                    const fmtNum = (x: any) => {
                        const n = Number(x);
                        return Number.isFinite(n) ? n.toFixed(6) : String(x ?? '-');
                    };
                    if (fresh && worst && worst.operand) {
                        const op = String(worst.operand);
                        const cfg = String(worst.configId ?? '');
                        const sid = (worst.scenarioId !== undefined && worst.scenarioId !== null && String(worst.scenarioId).trim())
                            ? String(worst.scenarioId)
                            : '';
                        const amt = fmtNum(worst.amount);
                        const curV = fmtNum(worst.current);
                        const rsn = String(worst.reason ?? '').trim();

                        const spotTag = (() => {
                            try {
                                if (!op.startsWith('SPOT_SIZE')) return '';
                                const sd = (dbg && dbg.spotDebug && typeof dbg.spotDebug === 'object') ? dbg.spotDebug : null;
                                if (!sd) return '';
                                const impl = String(sd.impl ?? '').trim();
                                const r = String(sd.reason ?? '').trim();
                                const hrRaw = sd.earlyAbortHitRate;
                                const hr = (hrRaw === null || hrRaw === undefined || hrRaw === '') ? NaN : Number(hrRaw);
                                const kind = String(sd.failPenaltyKind ?? '').trim();
                                const lf = (sd.lastRayTraceFailure && typeof sd.lastRayTraceFailure === 'object') ? sd.lastRayTraceFailure : null;
                                const ld = (lf && lf.details && typeof lf.details === 'object') ? lf.details : null;
                                const surfNo = Number(sd.blockSurfaceNumber ?? ld?.surfaceNumber);
                                const hitR = Number(sd.blockHitRadiusMm ?? ld?.hitRadiusMm);
                                const limR = Number(sd.blockApertureLimitMm ?? ld?.apertureLimitMm);
                                const surfIdx = Number(sd.targetSurfaceIndex);
                                const wl = Number(sd.wavelength);
                                const rays = Number(sd.rayCountRequested);
                                const hits = Number(sd.hits);
                                const parts: string[] = [];
                                if (impl) parts.push(impl);
                                if (r) parts.push(r);
                                if (Number.isFinite(hr)) parts.push(`hitRate=${hr.toFixed(3)}`);
                                if (kind) parts.push(kind);
                                if (Number.isFinite(surfIdx) && surfIdx >= 0) parts.push(`Sidx=${Math.floor(surfIdx)}`);
                                if (Number.isFinite(wl) && wl > 0) parts.push(`wl=${wl.toFixed(4)}um`);
                                if (Number.isFinite(rays) && rays > 0) parts.push(`rays=${Math.floor(rays)}`);
                                if (Number.isFinite(hits) && hits >= 0) parts.push(`hits=${Math.floor(hits)}`);
                                if (kind === 'PHYSICAL_APERTURE_BLOCK') {
                                    if (Number.isFinite(surfNo) && surfNo > 0) parts.push(`S${Math.floor(surfNo)}`);
                                    if (Number.isFinite(hitR) && Number.isFinite(limR) && limR > 0) {
                                        parts.push(`r=${hitR.toFixed(3)}/${limR.toFixed(3)}mm`);
                                    }
                                }
                                return parts.length > 0 ? ` [spot:${parts.join(' ')}]` : '';
                            } catch (_) {
                                return '';
                            }
                        })();

                        const tag = sid ? ` cfg=${cfg} scn=${sid}` : (cfg ? ` cfg=${cfg}` : '');
                        const reasonTag = rsn ? ` (${rsn})` : '';
                        lastIssueText = `Worst: ${op}${tag} cur=${curV} amt=${amt}${reasonTag}${spotTag}`;
                    }
                } catch (_) {}

                if (p?.requirementCount !== undefined) {
                    lastReqText = String(p.requirementCount);
                }
                if (Number.isFinite(Number(snap.reqCount))) {
                    lastReqText = String(Math.max(0, Math.floor(Number(snap.reqCount))));
                }
                if (p?.residualCount !== undefined) {
                    lastResText = String(p.residualCount);
                }
                if (p && ('rho' in p)) {
                    const r = Number(p.rho);
                    lastRhoText = Number.isFinite(r) ? r.toFixed(6) : '-';
                }
                if (Number.isFinite(tableRequirementScore)) {
                    lastVioText = tableRequirementScore.toFixed(6);
                }
                if (p && ('softPenalty' in p)) {
                    const s = Number(p.softPenalty);
                    lastSoftText = Number.isFinite(s) ? s.toFixed(6) : '-';
                }

                // Sparkline + iter progress bar
                try {
                    const iterNum = Number(p?.iter);
                    if (Number.isFinite(displayCurrentScore) && Number.isFinite(iterNum) && iterNum > lastIterForSparkline) {
                        lastIterForSparkline = iterNum;
                        scoreHistory.push(displayCurrentScore);
                        if (scoreHistory.length > 400) scoreHistory.splice(0, scoreHistory.length - 400);
                    }
                    if (popup && !popup.closed) {
                        // Iteration progress bar
                        const iterBarWrap = popup.document.getElementById('opt-iter-bar-wrap') as HTMLElement | null;
                        const iterBarFill = popup.document.getElementById('opt-iter-bar-fill') as HTMLElement | null;
                        const maxIterInput = popup.document.getElementById('opt-max-iter') as HTMLInputElement | null;
                        const maxIter = maxIterInput ? Number(maxIterInput.value) : 0;
                        if (iterBarWrap && iterBarFill && Number.isFinite(iterNum) && Number.isFinite(maxIter) && maxIter > 0) {
                            iterBarWrap.style.display = 'block';
                            const pct = Math.max(0, Math.min(99.5, (iterNum / maxIter) * 100));
                            iterBarFill.style.width = `${pct}%`;
                        }
                        // Sparkline
                        if (scoreHistory.length >= 2) {
                            const sparkWrap = popup.document.getElementById('opt-sparkline-wrap') as HTMLElement | null;
                            const canvas = popup.document.getElementById('opt-sparkline') as HTMLCanvasElement | null;
                            if (sparkWrap && canvas) {
                                sparkWrap.style.display = 'block';
                                const ctx = canvas.getContext('2d');
                                if (ctx) {
                                    const cw = canvas.offsetWidth || 460;
                                    canvas.width = cw;
                                    const ch = canvas.height;
                                    ctx.clearRect(0, 0, cw, ch);
                                    const scores = scoreHistory;
                                    const minS = Math.min(...scores);
                                    const maxS = Math.max(...scores);
                                    const rng = maxS - minS;
                                    const toY = (v: number) => rng > 1e-15 ? ch - 4 - ((v - minS) / rng) * (ch - 10) : ch / 2;
                                    const toX = (i: number) => scores.length < 2 ? cw / 2 : (i / (scores.length - 1)) * (cw - 6) + 3;
                                    // Shaded area
                                    ctx.beginPath();
                                    ctx.moveTo(toX(0), ch);
                                    for (let i = 0; i < scores.length; i++) ctx.lineTo(toX(i), toY(scores[i]));
                                    ctx.lineTo(toX(scores.length - 1), ch);
                                    ctx.closePath();
                                    ctx.fillStyle = 'rgba(79,140,255,0.10)';
                                    ctx.fill();
                                    // Line
                                    ctx.beginPath();
                                    ctx.strokeStyle = '#4f8cff';
                                    ctx.lineWidth = 1.5;
                                    for (let i = 0; i < scores.length; i++) {
                                        if (i === 0) ctx.moveTo(toX(i), toY(scores[i]));
                                        else ctx.lineTo(toX(i), toY(scores[i]));
                                    }
                                    ctx.stroke();
                                    // Current point marker
                                    ctx.beginPath();
                                    ctx.arc(toX(scores.length - 1), toY(scores[scores.length - 1]), 3, 0, Math.PI * 2);
                                    ctx.fillStyle = phaseStr === 'accept' ? '#1a7a3d' : (phaseStr === 'reject' ? '#c33' : '#4f8cff');
                                    ctx.fill();
                                    // Scale labels
                                    ctx.fillStyle = 'rgba(100,100,100,0.7)';
                                    ctx.font = '9px system-ui, sans-serif';
                                    ctx.fillText(maxS.toExponential(2), 3, 9);
                                    ctx.fillText(minS.toExponential(2), 3, ch - 2);
                                }
                            }
                        }
                    }
                } catch (_) {}

                if (popup && !popup.closed) {
                    try {
                        const doc = popup.document;
                        const setText = (id: string, v: string) => {
                            const el = doc.getElementById(id);
                            if (el) el.textContent = v;
                        };
                        setText('opt-phase', String(p?.phase ?? '-'));
                        setText('opt-activity', lastActivityText);
                        setText('opt-decision', lastDecisionText);
                        setText('opt-decision-count', `${acceptCount} / ${rejectCount}`);
                        setText('opt-iter', String(p?.iter ?? '-'));
                        setText('opt-glass-mfr', getOptimizerGlassManufacturerLabel());
                        setText('opt-req', lastReqText);
                        setText('opt-res', lastResText);
                        setText('opt-cur', Number.isFinite(displayCurrentScore) ? displayCurrentScore.toFixed(6) : '-');
                        setText('opt-vio', lastVioText);
                        setText('opt-soft', lastSoftText);
                        setText('opt-best', Number.isFinite(displayBestScore) ? displayBestScore.toFixed(6) : '-');
                        setText('opt-rho', lastRhoText);
                        setText('opt-issue', lastIssueText);

                        if (String(p?.phase) === 'stopped') {
                            setText('opt-stop-state', 'Stopped');
                            setText('opt-stop-detail', stopRequestedAtMs > 0
                                ? `Stop acknowledged after ${formatElapsedLabel(Date.now() - stopRequestedAtMs)}.`
                                : 'Stopped by request.');
                            try {
                                const btn = doc.getElementById('opt-stop') as HTMLButtonElement | null;
                                if (btn) btn.disabled = true;
                                const runBtn = doc.getElementById('opt-run') as HTMLButtonElement | null;
                                if (runBtn) runBtn.disabled = false;
                            } catch (_) {}
                        } else if (String(p?.phase) === 'done') {
                            setText('opt-stop-state', 'Done');
                            setText('opt-stop-detail', stopRequestedAtMs > 0
                                ? `Stop request completed after ${formatElapsedLabel(Date.now() - stopRequestedAtMs)}.`
                                : 'Run completed normally.');
                            try {
                                const btn = doc.getElementById('opt-stop') as HTMLButtonElement | null;
                                if (btn) btn.disabled = true;
                                const runBtn = doc.getElementById('opt-run') as HTMLButtonElement | null;
                                if (runBtn) runBtn.disabled = false;
                            } catch (_) {}
                        } else if (String(p?.phase) === 'error') {
                            setText('opt-stop-state', 'Error');
                            setText('opt-stop-detail', 'Stopped because the optimizer reported an error.');
                            try {
                                const btn = doc.getElementById('opt-stop') as HTMLButtonElement | null;
                                if (btn) btn.disabled = true;
                                const runBtn = doc.getElementById('opt-run') as HTMLButtonElement | null;
                                if (runBtn) runBtn.disabled = false;
                            } catch (_) {}
                        } else if (stopFlag.stop) {
                            setText('opt-stop-state', 'Stopping...');
                            setText('opt-stop-detail', `Stop requested ${formatElapsedLabel(Date.now() - stopRequestedAtMs)} ago. Current task: ${lastActivityText}`);
                        } else {
                            setText('opt-stop-detail', 'No stop requested.');
                        }

                        setText('opt-last-update', 'just now');
                    } catch (_) {}
                }

                if (phaseStr === 'done' || phaseStr === 'stopped') {
                    void (async () => {
                        try {
                            const sre = w.systemRequirementsEditor;
                            const shouldAwaitFinalSync = !(phaseStr === 'stopped' || stopFlag.stop);
                            let skipFinalReevalForBestSnapshot = false;
                            try {
                                const bestSnapshotState = w.__cooptOptimizeBestRequirementSnapshotApplied;
                                const appliedAt = Number(bestSnapshotState?.at ?? 0);
                                skipFinalReevalForBestSnapshot = phaseStr === 'done'
                                    && Number.isFinite(appliedAt)
                                    && appliedAt > 0
                                    && (Date.now() - appliedAt) < 10000;
                            } catch (_) {}
                            if (!skipFinalReevalForBestSnapshot && sre && typeof sre.evaluateAndUpdateNow === 'function') {
                                const r = sre.evaluateAndUpdateNow({ reason: 'optimize-progress-final-sync' });
                                if (shouldAwaitFinalSync && r && typeof (r as any).then === 'function') {
                                    await r;
                                }
                            }
                            const finalSnap = getRequirementScoreSnapshot();
                            const finalScore = Number(finalSnap.score);
                            if (!popup || popup.closed) return;
                            const doc = popup.document;
                            const setText = (id: string, v: string) => {
                                const el = doc.getElementById(id);
                                if (el) el.textContent = v;
                            };
                            if (Number.isFinite(finalScore)) {
                                bestRequirementScore = Number.isFinite(bestRequirementScore)
                                    ? Math.min(bestRequirementScore, finalScore)
                                    : finalScore;
                                setText('opt-cur', finalScore.toFixed(6));
                                setText('opt-best', bestRequirementScore.toFixed(6));
                                setText('opt-vio', finalScore.toFixed(6));
                            }
                            if (Number.isFinite(Number(finalSnap.reqCount))) {
                                setText('opt-req', String(Math.max(0, Math.floor(Number(finalSnap.reqCount)))));
                            }
                        } catch (_) {}
                    })();
                }
            };

            const startRun = async () => {
                isRunning = true;
                _gThis.__cooptOptimizerIsRunning = true;
                runClickAtMs = Date.now();
                startupLatencyReported = false;
                finalAutoRenderRequested = false;
                const optimizationActivityGuard = createOptimizationActivityGuard('legacy-optimize');

                const setPreRunProgress = (phase: string, issue?: string, iter?: string) => {
                    try {
                        if (!popup || popup.closed) return;
                        const doc = popup.document;
                        const phaseEl = doc.getElementById('opt-phase');
                        const issueEl = doc.getElementById('opt-issue');
                        const iterEl = doc.getElementById('opt-iter');
                        const startupWrap = doc.getElementById('opt-startup-progress-wrap') as HTMLElement | null;
                        const startupBar = doc.getElementById('opt-startup-progress-bar') as HTMLElement | null;
                        const startupLabel = doc.getElementById('opt-startup-progress-label') as HTMLElement | null;
                        if (phaseEl) phaseEl.textContent = String(phase || '-');
                        if (issueEl && issue !== undefined) issueEl.textContent = String(issue || '-');
                        if (iterEl && iter !== undefined) iterEl.textContent = String(iter || '-');
                        if (startupWrap) startupWrap.style.display = 'block';
                        const phaseKey = String(phase || '').toLowerCase();
                        let pct = 10;
                        if (phaseKey === 'prepare') pct = 35;
                        else if (phaseKey === 'warmup') pct = 70;
                        else if (phaseKey === 'start') pct = 88;
                        if (startupBar) startupBar.style.width = `${pct}%`;
                        if (startupLabel && issue !== undefined) startupLabel.textContent = String(issue || '');
                    } catch (_) {}
                };

                try {
                    await optimizationActivityGuard.acquire();
                    // Save state before optimization for undo
                    let beforeOptimizationState: any = null;
                    try {
                        beforeOptimizationState = __cooptCloneCanonicalSystemConfig();
                    } catch (_) {}

                    stopFlag.stop = false;
                    stopRequestedAtMs = 0;
                    lastProgressAtMs = 0;
                    try { (globalThis as any).__cooptLastUiStopReason = null; } catch (_) {}
                    acceptCount = 0;
                    rejectCount = 0;
                    bestRequirementScore = Number.POSITIVE_INFINITY;
                    lastIssueText = '-';
                    scoreHistory = [];
                    lastIterForSparkline = -1;
                    lastReqText = '-';
                    lastResText = '-';
                    lastRhoText = '-';
                    lastVioText = '-';
                    lastSoftText = '-';
                    lastDecisionText = '-';
                    lastActivityText = 'Loading active configuration';
                    setPreRunProgress('prepare', 'Loading active configuration...');
                    refreshPopupRuntimeStatus();

                    // Re-read config for each Run
                    try {
                        const systemConfig = __cooptCloneCanonicalSystemConfig();
                        const activeId = systemConfig?.activeConfigId;
                        activeCfg = systemConfig?.configurations?.find((c: any) => c && c.id === activeId)
                            || systemConfig?.configurations?.[0]
                            || null;
                        if (activeCfg && Array.isArray(activeCfg.scenarios) && activeCfg.scenarios.length >= 2) {
                            multiScenario = true;
                        } else {
                            multiScenario = false;
                        }

                        const allVars = listDesignVariables(activeCfg || {});
                        const numericVars = Array.isArray(allVars)
                            ? allVars.filter((v: any) => typeof v?.value === 'number' && Number.isFinite(v.value))
                            : [];
                        variableCount = Array.isArray(allVars) ? allVars.length : 0;
                        numericVarCount = numericVars.length;
                        categoricalVarCount = Math.max(0, variableCount - numericVarCount);

                        if (popup && !popup.closed) {
                            try {
                                const varsEl = popup.document.getElementById('opt-vars');
                                if (varsEl) {
                                    const parts: string[] = [];
                                    if (Number.isFinite(variableCount)) parts.push(String(variableCount));
                                    if (Number.isFinite(numericVarCount) || Number.isFinite(categoricalVarCount)) {
                                        parts.push(`(num ${numericVarCount}, cat ${categoricalVarCount})`);
                                    }
                                    varsEl.textContent = parts.length ? parts.join(' ') : '-';
                                }
                            } catch (_) {}
                        }
                    } catch (_) {}

                    setPreRunProgress('prepare', `Configuration loaded (vars=${variableCount}, num=${numericVarCount}, cat=${categoricalVarCount})`);

                    try {
                        if (popup && !popup.closed) {
                            const doc = popup.document;
                            const stopBtn = doc.getElementById('opt-stop') as HTMLButtonElement | null;
                            const runBtn = doc.getElementById('opt-run') as HTMLButtonElement | null;
                            const stopState = doc.getElementById('opt-stop-state');
                            const phaseEl = doc.getElementById('opt-phase');
                            if (stopBtn) stopBtn.disabled = false;
                            if (runBtn) runBtn.disabled = true;
                            if (stopState) setUiLabel(stopState, "Running...");
                            setPopupText('opt-stop-detail', 'No stop requested.');
                            setPopupText('opt-last-update', 'Waiting for first progress event');
                            if (phaseEl) setUiLabel(phaseEl, "starting");
                        }
                    } catch (_) {}

                    try { optimizeBtn.disabled = true; } catch (_) {}

                    const shouldStopNow = () => !!stopFlag.stop;

                    const resolveMaxIterations = (): number => {
                        let n = 5000;
                        try {
                            if (popup && !popup.closed) {
                                const el = popup.document.getElementById('opt-max-iter') as HTMLInputElement | null;
                                const v = el ? Number(el.value) : NaN;
                                if (Number.isFinite(v)) n = Math.trunc(v);
                            }
                        } catch (_) {}
                        if (!Number.isFinite(n) || n < 1) n = 5000;
                        return n;
                    };

                    const resolveOptParams = () => {
                        const readNum = (id: string, fallback: number): number => {
                            let v = fallback;
                            try {
                                if (popup && !popup.closed) {
                                    const el = popup.document.getElementById(id) as HTMLInputElement | null;
                                    const n = el ? Number(el.value) : NaN;
                                    if (Number.isFinite(n)) v = n;
                                }
                            } catch (_) {}
                            return v;
                        };
                        const readBool = (id: string, fallback: boolean): boolean => {
                            let v = fallback;
                            try {
                                if (popup && !popup.closed) {
                                    const el = popup.document.getElementById(id) as HTMLInputElement | null;
                                    if (el && typeof el.checked === 'boolean') v = !!el.checked;
                                }
                            } catch (_) {}
                            return v;
                        };
                        const trustRegionDelta = readNum('opt-trust-region-delta', 0.05);
                        const trustRegionDeltaMax = Math.max(trustRegionDelta, readNum('opt-trust-region-delta-max', 1.0));

                        return {
                            escapeFunctionWidth: readNum('opt-escape-width', 1),
                            escapeFunctionHeight: readNum('opt-escape-height', 0.1),
                            stepFraction: readNum('opt-step-fraction', 0.02),
                            minStep: readNum('opt-min-step', 1e-6),
                            stepDecay: readNum('opt-step-decay', 0.5),
                            lmLambda0: readNum('opt-lm-lambda0', 1e-3),
                            lmLambdaUp: readNum('opt-lm-lambdaup', 10),
                            lmLambdaDown: readNum('opt-lm-lambdadown', 0.3),
                            trustRegion: readBool('opt-trust-region', true),
                            trustRegionDelta,
                            trustRegionDeltaMax,
                            backtracking: readBool('opt-backtracking', true),
                            backtrackingMaxTries: Math.max(1, Math.floor(readNum('opt-backtracking-max-tries', 8))),
                            fdStepFraction: readNum('opt-fd-step-fraction', 1e-4),
                            fdMinStep: readNum('opt-fd-min-step', 1e-18),
                            fdScaledStep: readNum('opt-fd-scaled-step', 1e-3),
                            staged: readBool('opt-staged', false),
                            stageStallLimit: Math.max(1, Math.floor(readNum('opt-stage-stall-limit', 5))),
                            restartOnRejectStreak: Math.max(1, Math.floor(readNum('opt-restart-on-reject-streak', 8))),
                            restartMaxCount: Math.max(0, Math.floor(readNum('opt-restart-max-count', 2))),
                            restartJitterScaled: Math.max(0, readNum('opt-restart-jitter-scaled', 0.035)),
                            lmExploreWhenFlat: readBool('opt-lm-explore-when-flat', false),
                            lmExploreTries: Math.max(1, Math.floor(readNum('opt-lm-explore-tries', 3))),
                            useWasmLinearSolve: true,
                            profile: false
                        };
                    };

                    const maxIterations = resolveMaxIterations();
                    const optParams = resolveOptParams();
                    setPreRunProgress('prepare', `Options resolved (maxIter=${maxIterations})`);

                    try {
                        const convText = `maxIter=${maxIterations}`;
                        const issue = String(lastIssueText || '').trim();
                        lastIssueText = (!issue || issue === '-') ? convText : `${issue} | ${convText}`;
                    } catch (_) {}

                    setPreRunProgress('warmup', 'Initializing WASM bridge...');
                    warmupOptimizerStartup(true);
                    try {
                        if (optimizerWasmWarmupPromise) {
                            await optimizerWasmWarmupPromise;
                        }
                        setPreRunProgress('warmup', 'WASM bridge ready');
                    } catch (_) {
                        setPreRunProgress('warmup', 'WASM warmup skipped (fallback available)');
                    }

                    const resolveOptMethod = (): string => {
                        let method = 'kkt';
                        try {
                            if (popup && !popup.closed) {
                                const el = popup.document.getElementById('opt-method') as HTMLSelectElement | null;
                                const v = el ? String(el.value).toLowerCase().trim() : '';
                                if (v === 'cd' || v === 'lm' || v === 'kkt' || v === 'kkt-sqp' || v === 'global') {
                                    method = v;
                                }
                            }
                        } catch (_) {}
                        return method;
                    };

                    let result: any = null;
                    let __prevDisableRayTraceDebug: any;
                    try {
                        // Prevent undo recording during optimization
                        if (w.undoHistory) {
                            w.undoHistory.isExecuting = true;
                        }

                        // Force-disable ray-tracing detailed debug logs during optimization.
                        try {
                            __prevDisableRayTraceDebug = _gThis.__COOPT_DISABLE_RAYTRACE_DEBUG;
                        } catch (_) { __prevDisableRayTraceDebug = undefined; }
                        try {
                            _gThis.__COOPT_DISABLE_RAYTRACE_DEBUG = true;
                        } catch (_) {}

                        setPreRunProgress('start', 'Starting optimization and computing initial residuals...', '0');

                        result = await opt.run({
                            multiScenario,
                            runUntilStopped: false,
                            maxIterations,
                            method: resolveOptMethod(),
                            preferNative: isTauriRuntime(),
                            stageMaxCoef: [10],
                            ...optParams,
                            onProgress: updateProgressUI,
                            shouldStop: shouldStopNow
                        });
                        // Restore flags after successful completion.
                        // Keep the autosave guard active until post-run state capture finishes.
                        try {
                            if (__prevDisableRayTraceDebug !== undefined) _gThis.__COOPT_DISABLE_RAYTRACE_DEBUG = __prevDisableRayTraceDebug;
                            else {
                                try { delete _gThis.__COOPT_DISABLE_RAYTRACE_DEBUG; } catch (_) {}
                            }
                        } catch (_) {}

                        try {
                            _gThis.__cooptLastOptimizationSyncAt = Date.now();
                            _gThis.__cooptOptimizerIsRunning = false;
                        } catch (_) {}

                        // Clean up render state to prevent UI slowdown on subsequent operations
                        try {
                            // Clear any pending render debounce timer
                            if (renderDebounceTimer !== null) {
                                clearTimeout(renderDebounceTimer);
                                renderDebounceTimer = null;
                            }
                        } catch (_) {}

                        try {
                            // Reset draw-cross pending data and in-flight flag
                            w.__cooptDrawCrossLastData = null;
                            w.__cooptDrawCrossInFlight = false;
                        } catch (_) {}

                        try {
                            // Reset stop flag for next optimization run
                            stopFlag.stop = false;
                            stopRequestedAtMs = 0;
                        } catch (_) {}

                        try {
                            // Clear native optimizer stop state (Tauri only)
                            if (typeof clearOptimizerStop === 'function') {
                                await clearOptimizerStop();
                            }
                        } catch (_) {}

                        // Record optimization as a single undo operation
                        try {
                            if (beforeOptimizationState && w.undoHistory && result?.ok) {
                                const afterOptimizationState = __cooptCloneCanonicalSystemConfig();
                                __cooptPublishRuntimeSystemConfigSnapshot(afterOptimizationState, 60000);
                                if (JSON.stringify(beforeOptimizationState) !== JSON.stringify(afterOptimizationState)) {
                                    const applyOptimizationSnapshot = async (snapshot: any) => {
                                        if (!snapshot) return;
                                        try {
                                            delete w.__cooptPrescriptionOverride;
                                        } catch (_) {}
                                        try {
                                            delete w.__cooptScenarioOverride;
                                        } catch (_) {}
                                        try {
                                            delete w.__cooptOpticalSystemByConfigId;
                                        } catch (_) {}
                                        try {
                                            delete w.__cooptSystemConfig;
                                        } catch (_) {}
                                        try {
                                            delete (globalThis as any).__cooptOpticalSystemRowsOverride;
                                        } catch (_) {}

                                        saveSystemConfigurations(snapshot);

                                        try {
                                            if (w.ConfigurationManager && typeof w.ConfigurationManager.loadActiveConfigurationToTables === 'function') {
                                                await w.ConfigurationManager.loadActiveConfigurationToTables({ applyToUI: true });
                                            }
                                        } catch (_) {}
                                        try {
                                        } catch (_) {}
                                        try {
                                            if (typeof w.refreshAllUI === 'function') {
                                                w.refreshAllUI();
                                            }
                                        } catch (_) {}
                                        try {
                                            if (w.systemRequirementsEditor && typeof w.systemRequirementsEditor.evaluateAndUpdateNow === 'function') {
                                                await w.systemRequirementsEditor.evaluateAndUpdateNow({ reason: 'optimization-undo-redo' });
                                            }
                                        } catch (_) {}
                                        try {
                                            if (w.meritFunctionEditor && typeof w.meritFunctionEditor.calculateMerit === 'function') {
                                                w.meritFunctionEditor.calculateMerit();
                                            }
                                        } catch (_) {}
                                    };
                                    const command = {
                                        timestamp: Date.now(),
                                        __cooptOptimizationCommand: true,
                                        description: 'Optimization',
                                        name: 'Optimization',
                                        execute: async () => {
                                            await applyOptimizationSnapshot(afterOptimizationState);
                                        },
                                        undo: async () => {
                                            await applyOptimizationSnapshot(beforeOptimizationState);
                                        },
                                        redo: function() { return this.execute(); }
                                    };
                                    if (w.undoHistory) {
                                        w.undoHistory.isExecuting = false;
                                    }
                                    w.undoHistory.record(command);
                                    try {
                                        (globalThis as any).__cooptLastOptimizationUndoRecordAt = Number(command.timestamp) || Date.now();
                                    } catch (_) {}
                                    try {
                                        (globalThis as any).__cooptUndoRecordSuppressedUntil = Date.now() + 1500;
                                    } catch (_) {}
                                }
                            }
                        } catch (e) {
                        }
                    } catch (e: any) {
                        console.warn('⚠️ [Optimize] Failed:', e);
                        result = { ok: false, reason: e?.message ?? String(e) };

                        try {
                            if (__prevDisableRayTraceDebug !== undefined) _gThis.__COOPT_DISABLE_RAYTRACE_DEBUG = __prevDisableRayTraceDebug;
                            else {
                                try { delete _gThis.__COOPT_DISABLE_RAYTRACE_DEBUG; } catch (_) {}
                            }
                            _gThis.__cooptOptimizerIsRunning = false;
                        } catch (_) {}

                        if (w.undoHistory) {
                            w.undoHistory.isExecuting = false;
                        }
                    } finally {
                        await optimizationActivityGuard.release();
                        isRunning = false;
                        try {
                            if (typeof _gThis.__cooptLastOptimizationSyncAt !== 'number') {
                                _gThis.__cooptLastOptimizationSyncAt = Date.now();
                            }
                            _gThis.__cooptOptimizerIsRunning = false;
                        } catch (_) {
                        try {
                            if (w.undoHistory && w.undoHistory.isExecuting === true) {
                                w.undoHistory.isExecuting = false;
                            }
                        } catch (_) {}
                            _gThis.__cooptOptimizerIsRunning = false;
                        }
                        try { optimizeBtn.disabled = false; } catch (_) {}
                        try {
                            if (popup && !popup.closed) {
                                const doc = popup.document;
                                const stopBtn = doc.getElementById('opt-stop') as HTMLButtonElement | null;
                                const runBtn = doc.getElementById('opt-run') as HTMLButtonElement | null;
                                const stopState = doc.getElementById('opt-stop-state');
                                if (stopBtn) stopBtn.disabled = true;
                                if (runBtn) runBtn.disabled = false;
                                if (stopState && stopFlag.stop) setUiLabel(stopState, "Stopped");
                                if (stopFlag.stop) {
                                    setPopupText('opt-stop-detail', stopRequestedAtMs > 0
                                        ? `Stop completed after ${formatElapsedLabel(Date.now() - stopRequestedAtMs)}.`
                                        : 'Stopped by request.');
                                }
                            }
                        } catch (_) {}
                    }

                    if (result && result.ok === false) {
                        const reason = String(result.reason || 'Optimize did not run.');
                        try {
                            if (popup && !popup.closed) {
                                const el = popup.document.getElementById('opt-phase');
                                if (el) setUiLabel(el, "error");
                                const curEl = popup.document.getElementById('opt-cur');
                                if (curEl) curEl.textContent = reason;
                            }
                        } catch (_) {}
                        alert(reason);
                    }
                } catch (outerError) {
                    console.warn('⚠️ [Optimize] Outer error:', outerError);
                    _gThis.__cooptOptimizerIsRunning = false;
                    isRunning = false;
                }
            };

            // Expose the starter for the popup
            try {
                w.__cooptStartOptimizationFromPopup = startRun;
            } catch (_) {}

            try {
                const runBackgroundPreRunRefresh = () => {
                    if (isRunning) return;
                    Promise.resolve()
                        .then(() => refreshPreRunScore())
                        .catch(() => {});
                };

                const g: any = (typeof globalThis !== 'undefined') ? globalThis : null;
                if (g && typeof g.requestIdleCallback === 'function') {
                    g.requestIdleCallback(() => runBackgroundPreRunRefresh(), { timeout: 1500 });
                } else {
                    window.setTimeout(() => runBackgroundPreRunRefresh(), 600);
                }
            } catch (_) {}

        } catch (e) {
            console.warn('⚠️ [Optimize] Failed:', e);
            alert('Optimize の実行に失敗しました。console を確認してください。');
        } finally {
            try { optimizeBtn.disabled = prevDisabled; } catch (_) {}
            const _gThis2 = (typeof globalThis !== 'undefined') ? globalThis as any : {} as any;
            _gThis2.__cooptOptimizerIsRunning = false;
        }
    });
}

function setupSuggestOptimizeButtons(): void {
    const btn = document.getElementById('suggest-optimize-btn');
    if (!btn) return;

    btn.addEventListener('click', async () => {
        try {
            const popup = window.open('', 'OptimizationProgress', 'width=900,height=700');
            if (!popup) {
                alert('Popup blocked. Please allow popups for this site.');
                return;
            }

            popup.document.write(`
<!DOCTYPE html>
<html>
<head>
    <meta charset="UTF-8">
    <title>Optimization Progress</title>
    <style>
        body {
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
            margin: 0;
            padding: 20px;
        } catch (_) {
            return null;
        }
            padding: 20px;
            border-radius: 8px;
            box-shadow: 0 2px 8px rgba(0,0,0,0.1);
        }
        h1 {
            margin: 0 0 20px 0;
            font-size: 24px;
            color: #333;
        }
        .progress-bar {
            width: 100%;
            height: 30px;
            background: #e0e0e0;
            border-radius: 4px;
            overflow: hidden;
            margin-bottom: 20px;
        }
        .progress-fill {
            height: 100%;
            background: linear-gradient(90deg, #4CAF50, #45a049);
            transition: width 0.3s;
            display: flex;
            align-items: center;
            justify-content: center;
            color: white;
            font-weight: bold;
        }
        .metrics {
            display: grid;
            grid-template-columns: repeat(3, 1fr);
            gap: 12px;
            margin-bottom: 20px;
        }
        .metric {
            padding: 12px;
            background: #f9f9f9;
            border-radius: 4px;
            border: 1px solid #e0e0e0;
        }
        .metric-label {
            font-size: 12px;
            color: #666;
            margin-bottom: 4px;
        }
        .metric-value {
            font-size: 18px;
            font-weight: bold;
            color: #333;
        }
        .tuning-params {
            margin-top: 20px;
            padding: 15px;
            background: #f0f8ff;
            border-radius: 4px;
        }
        .tuning-params h3 {
            margin: 0 0 12px 0;
            font-size: 16px;
        }
        .param-row {
            display: flex;
            align-items: center;
            margin-bottom: 8px;
        }
        .param-label {
            flex: 0 0 200px;
            font-size: 13px;
        }
        .param-input {
            flex: 1;
            padding: 4px 8px;
            border: 1px solid #ddd;
            border-radius: 4px;
        }
        .button-row {
            display: flex;
            gap: 12px;
            margin-top: 20px;
        }
        .btn {
            flex: 1;
            padding: 12px;
            border: none;
            border-radius: 4px;
            font-size: 14px;
            font-weight: bold;
            cursor: pointer;
            transition: background 0.2s;
        }
        .btn-start {
            background: #4CAF50;
            color: white;
        }
        .btn-start:hover {
            background: #45a049;
        }
        .btn-start:disabled {
            background: #ccc;
            cursor: not-allowed;
        }
        .btn-stop {
            background: #f44336;
            color: white;
        }
        .btn-stop:hover {
            background: #da190b;
        }
        .btn-accept {
            background: #2196F3;
            color: white;
        }
        .btn-accept:hover {
            background: #0b7dda;
        }
        .btn-reject {
            background: #ff9800;
            color: white;
        }
        .btn-reject:hover {
            background: #e68900;
        }
        .log {
            margin-top: 20px;
            padding: 12px;
            background: #f5f5f5;
            border-radius: 4px;
            max-height: 200px;
            overflow-y: auto;
            font-family: monospace;
            font-size: 12px;
        }
        .log-entry {
            margin-bottom: 4px;
        }
    </style>
</head>
<body>
    <div class="container">
        <h1>Optimization Progress</h1>
        <div class="progress-bar">
            <div class="progress-fill" id="progress" style="width: 0%">0%</div>
        </div>
        <div class="metrics">
            <div class="metric">
                <div class="metric-label">Iteration</div>
                <div class="metric-value" id="iteration">0</div>
            </div>
            <div class="metric">
                <div class="metric-label">Merit Function</div>
                <div class="metric-value" id="merit">—</div>
            </div>
            <div class="metric">
                <div class="metric-label">Best Merit</div>
                <div class="metric-value" id="best-merit">—</div>
            </div>
            <div class="metric">
                <div class="metric-label">Accepted</div>
                <div class="metric-value" id="accepted">0</div>
            </div>
            <div class="metric">
                <div class="metric-label">Rejected</div>
                <div class="metric-value" id="rejected">0</div>
            </div>
            <div class="metric">
                <div class="metric-label">Variables</div>
                <div class="metric-value" id="variables">0</div>
            </div>
        </div>
        <div class="tuning-params">
            <h3>Stability Tuning Parameters</h3>
            <div class="param-row">
                <label class="param-label">Step Fraction:</label>
                <input type="number" class="param-input" id="step-fraction" value="0.1" step="0.01" min="0.01" max="1">
            </div>
            <div class="param-row">
                <label class="param-label">Min Step:</label>
                <input type="number" class="param-input" id="min-step" value="1e-6" step="1e-7">
            </div>
            <div class="param-row">
                <label class="param-label">LM Lambda:</label>
                <input type="number" class="param-input" id="lm-lambda" value="0.001" step="0.001">
            </div>
            <div class="param-row">
                <label class="param-label">Max Iterations:</label>
                <input type="number" class="param-input" id="max-iter" value="100" step="10" min="10">
            </div>
            <div class="param-row">
                <label class="param-label">
                    <input type="checkbox" id="auto-render" checked> Auto-render on Accept
                </label>
            </div>
        </div>
        <div class="button-row">
            <button class="btn btn-start" id="start-btn">Start Optimization</button>
            <button class="btn btn-stop" id="stop-btn" disabled>Stop</button>
            <button class="btn btn-accept" id="accept-btn" disabled>Accept</button>
            <button class="btn btn-reject" id="reject-btn" disabled>Reject</button>
        </div>
        <div class="log" id="log"></div>
    </div>
    <script>
        let isRunning = false;
        let currentBest = null;
        
        function log(message) {
            const logEl = document.getElementById('log');
            const entry = document.createElement('div');
            entry.className = 'log-entry';
            entry.textContent = new Date().toLocaleTimeString() + ': ' + message;
            logEl.appendChild(entry);
            logEl.scrollTop = logEl.scrollHeight;
        }
        
        document.getElementById('start-btn').addEventListener('click', () => {
            if (isRunning) return;
            isRunning = true;
            document.getElementById('start-btn').disabled = true;
            document.getElementById('stop-btn').disabled = false;
            
            const params = {
                stepFraction: parseFloat(document.getElementById('step-fraction').value),
                minStep: parseFloat(document.getElementById('min-step').value),
                lmLambda: parseFloat(document.getElementById('lm-lambda').value),
                maxIter: parseInt(document.getElementById('max-iter').value)
            };
            
            window.opener.postMessage({ action: 'start-optimization', params }, '*');
            log('Optimization started');
        });
        
        document.getElementById('stop-btn').addEventListener('click', () => {
            if (!isRunning) return;
            isRunning = false;
            document.getElementById('start-btn').disabled = false;
            document.getElementById('stop-btn').disabled = true;
            window.opener.postMessage({ action: 'stop-optimization' }, '*');
            log('Stop requested');
        });
        
        document.getElementById('accept-btn').addEventListener('click', () => {
            window.opener.postMessage({ action: 'accept-result' }, '*');
            document.getElementById('accept-btn').disabled = true;
            document.getElementById('reject-btn').disabled = true;
            log('Result accepted');
            
            if (document.getElementById('auto-render').checked) {
                window.opener.postMessage({ action: 'request-render' }, '*');
            }
        });
        
        document.getElementById('reject-btn').addEventListener('click', () => {
            window.opener.postMessage({ action: 'reject-result' }, '*');
            document.getElementById('accept-btn').disabled = true;
            document.getElementById('reject-btn').disabled = true;
            log('Result rejected');
        });
        
        window.addEventListener('message', (e) => {
            if (e.data.type === 'optimization-progress') {
                const data = e.data;
                document.getElementById('progress').style.width = data.progress + '%';
                document.getElementById('progress').textContent = data.progress + '%';
                document.getElementById('iteration').textContent = data.iteration;
                document.getElementById('merit').textContent = data.merit?.toFixed(6) || '—';
                document.getElementById('best-merit').textContent = data.bestMerit?.toFixed(6) || '—';
                document.getElementById('accepted').textContent = data.accepted || 0;
                document.getElementById('rejected').textContent = data.rejected || 0;
                document.getElementById('variables').textContent = data.variables || 0;
            }
            
            if (e.data.type === 'optimization-complete') {
                isRunning = false;
                document.getElementById('start-btn').disabled = false;
                document.getElementById('stop-btn').disabled = true;
                document.getElementById('accept-btn').disabled = false;
                document.getElementById('reject-btn').disabled = false;
                log('Optimization complete');
            }
        });
    </script>
</body>
</html>
            `);
            popup.document.close();
            installAppearance(popup);
        } catch (err) {
            console.error('❌ Failed to open optimization popup:', err);
        }
    });
}

// Setup New File Button
function setupNewFileButton(): void {
    const btn = document.getElementById('new-file-btn');
    if (!btn) return;
    if (isReactManagedButton(btn as HTMLElement)) return;

    // Remove existing listener to prevent duplicates
    const newHandler = async () => {
        if (!confirm('Create new file? Current data will be cleared.')) return;
        
        try {
            clearAllPersistedState();
            
            // Create default configuration using the same structure as table-configuration.ts
            const systemConfig = {
                configurations: [createDefaultConfiguration(1, 'Config 1')],
                activeConfigId: 1,
                meritFunction: [],
                systemRequirements: [],
                optimizationRules: {}
            };
            
            try {
                const { setLoadedFileName } = await import('./loaded-file-storage.ts');
                setLoadedFileName('new-project-template.json');
            } catch (_) {}
            saveSystemConfigurations(systemConfig);
            location.reload();
        } catch (err) {
            console.error('❌ Failed to create new file:', err);
            alert('Failed to create new file. See console for details.');
        }
    };
    
    // Clone and replace to remove all old listeners
    const newBtn = btn.cloneNode(true) as HTMLElement;
    btn.parentNode?.replaceChild(newBtn, btn);
    newBtn.addEventListener('click', newHandler);
}

// Setup Save Button
function setupSaveButton(): void {
    const btn = document.getElementById('save-all-btn');
    if (!btn) return;
    if (isReactManagedButton(btn as HTMLElement)) return;

    const saveHandler = async () => {
        try {
            if (document.activeElement) (document.activeElement as HTMLElement).blur();

            // Build export data using the same logic as original JS
            const allData = buildAllDataForExport();
            const serialized = JSON.stringify(allData, null, 2);

            if (isTauriRuntime()) {
                const savedPath = await saveJsonFromNativeDialog(serialized);
                if (!savedPath) return;
                const filename = basenameFromPath(savedPath);
                try {
                    const { setLoadedFileName } = await import('./loaded-file-storage.ts');
                    setLoadedFileName(filename);
                } catch (_) {}
                try {
                    window.dispatchEvent(new CustomEvent('coopt:loaded-file-updated'));
                } catch (_) {}
                console.log('✅ データが保存されました:', savedPath);
                return;
            }

            // Get loaded filename for default
            let loadedFileName: string | null = null;
            try {
                const { getLoadedFileName } = await import('./loaded-file-storage.ts');
                loadedFileName = getLoadedFileName();
            } catch (_) {}
            let filename = 'optical_system_data.json';
            if (loadedFileName) {
                filename = loadedFileName;
            }
            if (!filename.endsWith('.json')) filename += '.json';

            const blob = new Blob([serialized], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = filename;
            a.click();
            URL.revokeObjectURL(url);
            
            // Save filename for next time
            try {
                const { setLoadedFileName } = await import('./loaded-file-storage.ts');
                setLoadedFileName(filename);
            } catch (_) {}
            
            console.log('✅ データが保存されました:', filename);
        } catch (err) {
            console.error('❌ Failed to save:', err);
            alert(`Save failed: ${(err as Error)?.message || String(err)}`);
        }
    };
    
    const newBtn = btn.cloneNode(true) as HTMLElement;
    btn.parentNode?.replaceChild(newBtn, btn);
    newBtn.addEventListener('click', saveHandler);
}

function getSanitizedConfigurationsForExport(): any {
    const parsedConfig = loadSystemConfigurations();
    const liveSource = w.tableSource ? w.tableSource.getData() : [];
    const liveObject = w.tableObject ? w.tableObject.getData() : [];
    const liveOpticalSystem = w.tableOpticalSystem ? w.tableOpticalSystem.getData() : [];
    const liveMeritFunction = w.meritFunctionEditor ? w.meritFunctionEditor.getData() : [];
    const liveSystemRequirements = w.systemRequirementsEditor ? w.systemRequirementsEditor.getData() : [];
    const refFLInput = document.getElementById('reference-focal-length') as HTMLInputElement | null;
    
    const sanitizedConfig = parsedConfig ? JSON.parse(JSON.stringify(parsedConfig)) : null;
    if (sanitizedConfig) {
        try {
            const activeId = sanitizedConfig.activeConfigId;
            const activeCfg = Array.isArray(sanitizedConfig.configurations)
                ? (sanitizedConfig.configurations.find((cfg: any) => String(cfg?.id) === String(activeId)) || sanitizedConfig.configurations[0])
                : null;
            if (activeCfg && typeof activeCfg === 'object') {
                activeCfg.source = liveSource;
                activeCfg.object = liveObject;
                activeCfg.opticalSystem = primaryTraceRows(activeCfg) ?? liveOpticalSystem;
                activeCfg.systemData = {
                    ...(activeCfg.systemData && typeof activeCfg.systemData === 'object' ? activeCfg.systemData : {}),
                    referenceFocalLength: refFLInput ? refFLInput.value : ''
                };
                if (!activeCfg.metadata || typeof activeCfg.metadata !== 'object') activeCfg.metadata = {};
                activeCfg.metadata.modified = new Date().toISOString();
            }
            sanitizedConfig.meritFunction = liveMeritFunction;
            sanitizedConfig.systemRequirements = liveSystemRequirements;
        } catch (_) {}
        try { delete sanitizedConfig.meritFunction; } catch (_) {}
        try { delete sanitizedConfig.systemRequirements; } catch (_) {}
        try {
            if (Array.isArray(sanitizedConfig.configurations)) {
                for (const cfg of sanitizedConfig.configurations) {
                    if (cfg && typeof cfg === 'object') {
                        try { delete cfg.source; } catch (_) {}
                    }
                }
            }
        } catch (_) {}
    }
    return sanitizedConfig;
}

function buildAllDataForExport(): any {
    const refFLInput = document.getElementById('reference-focal-length') as HTMLInputElement;
    const referenceFocalLength = refFLInput ? refFLInput.value : '';

    let opticalSystemData = w.tableOpticalSystem ? w.tableOpticalSystem.getData() : [];
    let activeSystemData: any = null;
    
    try {
        const systemConfig = (typeof w.loadSystemConfigurations === 'function') 
            ? w.loadSystemConfigurations() 
            : null;
        const activeId = systemConfig?.activeConfigId;
        const activeCfg = Array.isArray(systemConfig?.configurations)
            ? (systemConfig.configurations.find((c: any) => String(c?.id) === String(activeId)) || systemConfig.configurations[0])
            : null;
        activeSystemData = (activeCfg && typeof activeCfg === 'object' && activeCfg.systemData && typeof activeCfg.systemData === 'object')
            ? activeCfg.systemData
            : null;
        
        opticalSystemData = primaryTraceRows(activeCfg) ?? activeCfg?.opticalSystem ?? opticalSystemData;
    } catch (_) {}

    return serializePrescriptionProject({
        source: w.tableSource ? w.tableSource.getData() : [],
        object: w.tableObject ? w.tableObject.getData() : [],
        opticalSystem: opticalSystemData,
        meritFunction: w.meritFunctionEditor ? w.meritFunctionEditor.getData() : [],
        systemRequirements: w.systemRequirementsEditor ? w.systemRequirementsEditor.getData() : [],
        systemData: {
            ...(activeSystemData && typeof activeSystemData === 'object' ? activeSystemData : {}),
            referenceFocalLength: referenceFocalLength
        },
        configurations: getSanitizedConfigurationsForExport()
    });
}

function __compactSharePayloadValue(value: any): any {
    if (value === null || value === undefined) return undefined;
    if (Array.isArray(value)) {
        const compacted = value
            .map((item) => __compactSharePayloadValue(item))
            .filter((item) => item !== undefined);
        return compacted.length > 0 ? compacted : undefined;
    }
    if (typeof value !== 'object') {
        return value;
    }

    const compacted: any = {};
    for (const [key, raw] of Object.entries(value)) {
        if (key === 'modified') continue;
        if (key === 'referenceFocalLength' && String(raw ?? '').trim() === '') continue;
        const next = __compactSharePayloadValue(raw);
        if (next !== undefined) {
            compacted[key] = next;
        }
    }
    return Object.keys(compacted).length > 0 ? compacted : undefined;
}

function buildAllDataForShareExport(): any {
    const configurations = getSanitizedConfigurationsForExport();
    if (!configurations || !Array.isArray(configurations.configurations)) {
        return buildAllDataForExport();
    }

    const shareConfigurations = JSON.parse(JSON.stringify(configurations));
    try {
        if (Array.isArray(shareConfigurations.configurations)) {
            for (const cfg of shareConfigurations.configurations) {
                if (!cfg || typeof cfg !== 'object') continue;
                if (primaryTraceRows(cfg)) delete cfg.opticalSystem;
                if (cfg.metadata && typeof cfg.metadata === 'object') {
                    delete cfg.metadata.modified;
                    if (Object.keys(cfg.metadata).length === 0) delete cfg.metadata;
                }
                if (cfg.systemData && typeof cfg.systemData === 'object') {
                    const refFL = String(cfg.systemData.referenceFocalLength ?? '').trim();
                    if (!refFL) delete cfg.systemData.referenceFocalLength;
                    if (Object.keys(cfg.systemData).length === 0) delete cfg.systemData;
                }
            }
        }
    } catch (_) {}

    return __compactSharePayloadValue({
        configurations: shareConfigurations,
        meritFunction: w.meritFunctionEditor ? w.meritFunctionEditor.getData() : [],
        systemRequirements: w.systemRequirementsEditor ? w.systemRequirementsEditor.getData() : []
    }) ?? { configurations: shareConfigurations };
}

// Setup Load Default System Button
function setupLoadDefaultButton(): void {
    const btn = document.getElementById('load-default-btn');
    if (!btn) return;
    if (isReactManagedButton(btn as HTMLElement)) return;

    const defaultHandler = async () => {
        if (!confirm('Load default optical system? Current data will be replaced.')) return;
        
        try {
            const data = await loadBundledExampleProjectJson('default-load.json');
            
            await __loadAllDataObjectIntoApp(data, { filename: 'default-load.json' });
        } catch (err) {
            console.error('❌ Failed to load default system:', err);
            alert('Failed to load default optical system. Check console for details.');
        }
    };
    
    const newBtn = btn.cloneNode(true) as HTMLElement;
    btn.parentNode?.replaceChild(newBtn, btn);
    newBtn.addEventListener('click', defaultHandler);
}

// Setup Share URL Button
function showShareUrlLengthOnButton(urlLength: number): void {
    const btn = document.getElementById('share-url-btn') as HTMLButtonElement | null;
    if (!btn) return;

    const nextLabel = `Share URL (${urlLength} chars)`;
    const restoreMs = 8000;
    const previousTimer = Number((btn as any).__cooptShareUrlLabelTimer);
    if (Number.isFinite(previousTimer) && previousTimer > 0) {
        window.clearTimeout(previousTimer);
    }

    if (!(btn as any).__cooptShareUrlLabelOriginal) {
        (btn as any).__cooptShareUrlLabelOriginal = btn.textContent || 'Share URL';
    }

    btn.textContent = nextLabel;
    btn.title = nextLabel;

    const restoreLabel = String((btn as any).__cooptShareUrlLabelOriginal || 'Share URL');
    (btn as any).__cooptShareUrlLabelTimer = window.setTimeout(() => {
        btn.textContent = restoreLabel;
        btn.title = restoreLabel;
        (btn as any).__cooptShareUrlLabelTimer = 0;
    }, restoreMs);
}

function showShareUrlLengthBanner(urlLength: number): void {
    const bannerId = 'coopt-share-url-banner';
    let banner = document.getElementById(bannerId) as HTMLDivElement | null;
    if (!banner) {
        banner = document.createElement('div');
        banner.id = bannerId;
        banner.style.position = 'fixed';
        banner.style.top = '14px';
        banner.style.right = '14px';
        banner.style.zIndex = '2147483647';
        banner.style.padding = '10px 14px';
        banner.style.borderRadius = '10px';
        banner.style.border = '1px solid rgba(15, 23, 42, 0.14)';
        banner.style.background = 'rgba(15, 23, 42, 0.94)';
        banner.style.color = '#f8fafc';
        banner.style.fontSize = '12px';
        banner.style.fontWeight = '600';
        banner.style.letterSpacing = '0.01em';
        banner.style.boxShadow = '0 12px 30px rgba(15, 23, 42, 0.28)';
        banner.style.opacity = '0';
        banner.style.transform = 'translateY(-6px)';
        banner.style.transition = 'opacity 140ms ease, transform 140ms ease';
        banner.style.pointerEvents = 'none';
        document.body.appendChild(banner);
    }

    const message = `Share URL length: ${urlLength} chars`;
    banner.textContent = message;
    banner.title = message;
    banner.style.opacity = '1';
    banner.style.transform = 'translateY(0)';

    const previousTimer = Number((banner as any).__cooptHideTimer);
    if (Number.isFinite(previousTimer) && previousTimer > 0) {
        window.clearTimeout(previousTimer);
    }

    (banner as any).__cooptHideTimer = window.setTimeout(() => {
        banner!.style.opacity = '0';
        banner!.style.transform = 'translateY(-6px)';
        (banner as any).__cooptHideTimer = 0;
    }, 5000);
}

function announceShareUrlLength(urlLength: number): void {
    try {
        const loadedFileName = document.getElementById('loaded-file-name') as HTMLSpanElement | null;
        if (loadedFileName) {
            loadedFileName.textContent = `Share URL: ${urlLength} chars`;
            loadedFileName.style.color = '#0f766e';
        }
    } catch (_) {}

    try {
        window.dispatchEvent(new CustomEvent('coopt:share-url-generated', {
            detail: { urlLength }
        }));
    } catch (_) {}
}

function setupShareUrlButton(): void {
    const btn = document.getElementById('share-url-btn');
    if (!btn) return;
    if (isReactManagedButton(btn as HTMLElement)) return;

    const WARN_LEN = 2000;

    const shareHandler = async () => {
        try {
            if (document.activeElement) (document.activeElement as HTMLElement).blur();

            let compressed: string;
            try {
                const allData = buildAllDataForShareExport();
                compressed = await encodeAllDataToCompressedString(allData);
            } catch (e) {
                console.warn('❌ [Share] Failed to encode:', e);
                alert((e as Error)?.message || 'Failed to generate share URL');
                return;
            }

            const base = `${location.origin}${location.pathname}`;
            let url: string;
            try {
                url = buildShareUrlFromCompressedString(compressed, base);
            } catch (e) {
                console.warn('❌ [Share] Failed to build URL:', e);
                alert((e as Error)?.message || 'Failed to generate share URL');
                return;
            }

            const len = url.length;
            announceShareUrlLength(len);
            showShareUrlLengthOnButton(len);
            showShareUrlLengthBanner(len);
            if (len >= WARN_LEN) {
                const ok = confirm(`Share URL is long (${len} chars) and may not work in some apps.\n\nContinue?`);
                if (!ok) return;
            }

            // Show the length synchronously in a modal before any async clipboard call.
            prompt(`Share URL (${len} chars):`, url);

            try {
                await navigator.clipboard.writeText(url);
            } catch (e) {
                // Fallback: let user copy manually
                prompt(`Copy this URL (${len} chars):`, url);
            }
        } catch (err) {
            console.error('❌ Failed to share:', err);
            alert(`Share failed: ${(err as Error)?.message || String(err)}`);
        }
    };
    
    const newBtn = btn.cloneNode(true) as HTMLElement;
    btn.parentNode?.replaceChild(newBtn, btn);
    newBtn.addEventListener('click', shareHandler);
}

// Setup Clear Storage Button
function setupClearStorageButton(): void {
    // No-op: Clear Storage is handled by React toolbar handler.
    // This prevents legacy modal (red button) from flashing.
}

// Setup Analysis Buttons
function setupParaxialButton(): void {
    const btn = document.getElementById('calculate-paraxial-btn');
    if (!btn) return;
    if ((btn as any).dataset?.cooptBoundParaxial === '1') return;
    (btn as any).dataset.cooptBoundParaxial = '1';
    btn.addEventListener('click', async () => {
        try {
            if (typeof w.outputParaxialDataToDebug === 'function') {
                const tableOpticalSystem = w.tableOpticalSystem;
                w.outputParaxialDataToDebug(tableOpticalSystem);
            } else {
                console.error('❌ outputParaxialDataToDebug関数が見つかりません');
            }
        } catch (error) {
            console.error('❌ 近軸計算ボタンエラー:', error);
        }
    });
}

function setupSeidelButton(): void {
    const btn = document.getElementById('calculate-seidel-btn');
    if (!btn) return;
    btn.addEventListener('click', async () => {
        try {
            if (typeof w.outputSeidelCoefficientsToDebug === 'function') {
                w.outputSeidelCoefficientsToDebug();
            } else {
                console.error('❌ outputSeidelCoefficientsToDebug関数が見つかりません');
            }
        } catch (error) {
            console.error('❌ Seidel係数計算ボタンエラー:', error);
        }
    });
}

function setupSeidelAfocalButton(): void {
    const btn = document.getElementById('calculate-seidel-afocal-btn');
    if (!btn) return;
    btn.addEventListener('click', async () => {
        try {
            const { calculateAfocalSeidelCoefficientsIntegrated } = await import('../evaluation/aberrations/seidel-coefficients-afocal.js');
            const { formatSeidelCoefficients } = await import('../evaluation/aberrations/seidel-coefficients.js');

            const opticalSystemRows = w.getOpticalSystemRows ? w.getOpticalSystemRows() : [];
            const objectRows = w.getObjectTableRows ? w.getObjectTableRows() : [];
            const sourceRows = w.getSourceTableRows ? w.getSourceTableRows() : [];

            if (opticalSystemRows.length === 0) {
                console.error('❌ Optical system data is empty');
                alert('光学系データがありません。');
                return;
            }

            const wavelength = (() => {
                if (typeof w.getPrimaryWavelength === 'function') {
                    const wl = Number(w.getPrimaryWavelength());
                    if (Number.isFinite(wl) && wl > 0) return wl;
                }
                alert('Primary wavelength is unavailable. Please set Source Primary Wavelength.');
                return NaN;
            })();
            if (!Number.isFinite(wavelength) || wavelength <= 0) return;

            let stopIndex = opticalSystemRows.findIndex((row: any) =>
                row['object type'] === 'Stop' || row.object === 'Stop'
            );

            if (stopIndex === -1) {
                console.warn('⚠️ Stop surface not found, using surface 1');
                stopIndex = 1;
            }

            const refFLInput = document.getElementById('reference-focal-length') as HTMLInputElement | null;
            let referenceFocalLength: number | undefined = undefined;

            if (refFLInput) {
                const raw = refFLInput.value.trim();
                if (raw !== '' && raw.toLowerCase() !== 'auto') {
                    const parsed = parseFloat(raw);
                    referenceFocalLength = isFinite(parsed) ? parsed : undefined;
                }
            }

            const result = calculateAfocalSeidelCoefficientsIntegrated(
                opticalSystemRows,
                wavelength,
                stopIndex,
                objectRows,
                referenceFocalLength
            );

            if (!result) {
                console.error('❌ Afocal Seidel coefficients calculation failed');
                alert('アフォーカル系収差係数の計算に失敗しました。');
                return;
            }

            __cooptSetSystemDataText(formatSeidelCoefficients(result));

            if (typeof w.renderBlockContributionSummaryFromSeidel === 'function') {
                try {
                    w.renderBlockContributionSummaryFromSeidel(result, opticalSystemRows);
                } catch (e) {
                    console.warn('⚠️ Block contribution summary render failed (afocal):', e);
                }
            }
        } catch (error: any) {
            console.error('❌ アフォーカル系Seidel係数計算ボタンエラー:', error);
            alert(`エラーが発生しました: ${error.message}`);
        }
    });
}

function setupZernikeFitButton(): void {
    const btn = document.getElementById('zernike-fit-btn');
    if (!btn) return;
    if ((btn as any).dataset?.cooptBoundZernike === '1') return;
    (btn as any).dataset.cooptBoundZernike = '1';

    btn.addEventListener('click', async () => {
        try {
            const wavefrontMap = getLastWavefrontMap(w);
            const wavefrontMeta = getLastWavefrontMeta(w);
            if (!wavefrontMap || wavefrontMap?.error) {
                alert('Zernike fitting 用の波面データがありません。先に Show wavefront diagram を実行してください。');
                return;
            }

            const opticalSystemRows = (typeof w.getOpticalSystemRows === 'function')
                ? w.getOpticalSystemRows()
                : w.tableOpticalSystem;
            if (!Array.isArray(opticalSystemRows) || opticalSystemRows.length === 0) {
                alert('光学系データがありません。');
                return;
            }

            const wavelength = (() => {
                const fromMeta = Number(wavefrontMeta?.wavelength);
                if (Number.isFinite(fromMeta) && fromMeta > 0) return fromMeta;
                if (typeof w.getPrimaryWavelength === 'function') {
                    const wl = Number(w.getPrimaryWavelength());
                    if (Number.isFinite(wl) && wl > 0) return wl;
                }
                return NaN;
            })();
            if (!Number.isFinite(wavelength) || wavelength <= 0) {
                alert('Primary wavelength is unavailable. Please set Source Primary Wavelength.');
                return;
            }

            const calculator = createOPDCalculator(opticalSystemRows, wavelength);
            const analyzer = createWavefrontAnalyzer(calculator);
            let reportWavefrontMap = wavefrontMap?.referenceSphereReport || wavefrontMap;

            if (
                reportWavefrontMap?.opdMode === 'native-grid' &&
                reportWavefrontMap?.fieldSetting &&
                typeof analyzer?.generateWavefrontMap === 'function'
            ) {
                try {
                    const reportGridSize = Number.isFinite(Number(reportWavefrontMap?.gridSizeRequested))
                        ? Math.max(4, Math.floor(Number(reportWavefrontMap.gridSizeRequested)))
                        : (Number.isFinite(Number(reportWavefrontMap?.gridSize)) ? Math.max(4, Math.floor(Number(reportWavefrontMap.gridSize))) : 64);
                    const referenceReportMap = await analyzer.generateWavefrontMap(
                        reportWavefrontMap.fieldSetting,
                        reportGridSize,
                        'circular',
                        {
                            recordRays: false,
                            progressEvery: 1024,
                            opdMode: 'referenceSphere',
                            opdDisplayMode: 'pistonTiltRemoved',
                            zernikeMaxNoll: 37,
                            renderFromZernike: false,
                            skipZernikeFit: false,
                            suppressReferenceRayError: false,
                        }
                    );
                    if (referenceReportMap?.zernike?.coefficientsMicrons) {
                        reportWavefrontMap = referenceReportMap;
                    }
                } catch (_) {}
            }

            if (!reportWavefrontMap?.zernike && Array.isArray(reportWavefrontMap?.pupilCoordinates) && Array.isArray(reportWavefrontMap?.raw?.opds)) {
                const sampleCount = reportWavefrontMap.raw.opds.length;
                const maxNoll = Math.max(1, Math.min(37, sampleCount));
                if (sampleCount > 0 && typeof analyzer?.fitZernikePolynomials === 'function') {
                    const fitted = analyzer.fitZernikePolynomials({
                        pupilCoordinates: reportWavefrontMap.pupilCoordinates,
                        opds: reportWavefrontMap.raw.opds,
                        pupilRange: reportWavefrontMap?.pupilRange,
                    }, maxNoll);
                    if (reportWavefrontMap === wavefrontMap) {
                        patchLastWavefrontMap((map) => {
                            map.zernike = fitted;
                        }, { host: w, fallbackMap: reportWavefrontMap });
                    }
                    reportWavefrontMap = {
                        ...reportWavefrontMap,
                        zernike: fitted,
                    };
                }
            }

            const reportText = analyzer.formatZernikeReportText(reportWavefrontMap, { maxNoll: 37 });
            __cooptSetSystemDataText(typeof reportText === 'string' ? reportText : String(reportText ?? ''));
        } catch (error: any) {
            console.error('❌ Zernike fitting button error:', error);
            alert(`Zernike fitting failed: ${error?.message || String(error)}`);
        }
    });
}

function setupCoordinateTransformButton(): void {
    const btn = document.getElementById('coord-transform-btn');
    if (!btn) return;
    btn.addEventListener('click', () => {
        try {
            if (typeof w.displayCoordinateTransformMatrix === 'function') {
                w.displayCoordinateTransformMatrix();
            } else {
                console.error('❌ displayCoordinateTransformMatrix関数が見つかりません');
            }
        } catch (error) {
            console.error('❌ 座標変換ボタンエラー:', error);
        }
    });
}

function setupSpotDiagramButton(): void {
    const btn = document.getElementById('show-spot-diagram-btn');
    if (!btn) return;
    btn.addEventListener('click', () => {
        if (typeof w.showSpotDiagram === 'function') {
            w.showSpotDiagram();
        }
    });
}

function setupLongitudinalAberrationButton(): void {
    const btn = document.getElementById('show-longitudinal-aberration-diagram-btn');
    if (!btn) return;
    btn.addEventListener('click', () => {
        if (typeof w.showLongitudinalAberration === 'function') {
            w.showLongitudinalAberration();
        }
    });
}

function setupTransverseAberrationButton(): void {
    const btn = document.getElementById('show-transverse-aberration-diagram-btn');
    if (!btn) return;
    btn.addEventListener('click', () => {
        if (typeof w.showTransverseAberration === 'function') {
            w.showTransverseAberration();
        }
    });
}

function setupMagnificationChromaticAberrationButton(): void {
    const btn = document.getElementById('show-magnification-chromatic-aberration-btn');
    if (!btn) return;
    btn.addEventListener('click', () => {
        if (typeof w.showMagnificationChromaticAberrationDiagram !== 'function') return;

        const progressWrapper = document.getElementById('mca-progress-wrapper');
        const progressBarRaw = document.getElementById('mca-progressbar');
        const progressBarEl = progressBarRaw instanceof HTMLProgressElement ? progressBarRaw : null;
        const progressTextEl = document.getElementById('mca-progress-text');

        const setProgress = (value?: number, text?: string) => {
            try {
                if (progressWrapper) progressWrapper.style.display = 'block';
                if (progressBarEl && Number.isFinite(value)) {
                    progressBarEl.value = Math.max(0, Math.min(100, value as number));
                }
                if (progressTextEl && typeof text === 'string') {
                    progressTextEl.textContent = text;
                }
            } catch (_) {}
        };

        setProgress(0, 'Starting...');

        const onProgress = (evt: any) => {
            try {
                const p = Number(evt?.percent);
                const msg = evt?.message || evt?.phase || 'Working...';
                if (Number.isFinite(p)) setProgress(p, msg);
                else setProgress(undefined, msg);
            } catch (_) {}
        };

        const chiefRayEl = document.getElementById('mca-chief-ray-definition') as HTMLSelectElement | null;
        const chiefRayDefinition = (chiefRayEl && chiefRayEl.value) ? chiefRayEl.value : 'stop-center';

        w.showMagnificationChromaticAberrationDiagram({ onProgress, chiefRayDefinition });
    });
}

function setupDistortionButton(): void {
    const btn = document.getElementById('show-distortion-diagram-btn');
    if (!btn) return;
    if ((btn as any).__cooptDistortionBound) return;
    (btn as any).__cooptDistortionBound = true;
    btn.addEventListener('click', () => {
        if (typeof w.showDistortion === 'function') {
            w.showDistortion();
        }
    });
}

function setupIntegratedAberrationButton(): void {
    const btn = document.getElementById('show-integrated-aberration-btn');
    if (!btn) return;
    btn.addEventListener('click', () => {
        if (typeof w.showIntegratedAberration === 'function') {
            w.showIntegratedAberration();
        }
    });
}

function setupAstigmatismButton(): void {
    const btn = document.getElementById('show-astigmatism-diagram-btn');
    if (!btn) return;
    btn.addEventListener('click', () => {
        if (typeof w.showAstigmatism === 'function') {
            w.showAstigmatism();
        }
    });
}

// PSF Calculation
async function handlePSFCalculation(debugMode: boolean = false): Promise<void> {
    try {
        const tbl = w.tableOpticalSystem || w.tableOpticalSystem;
        const rows = (tbl && typeof tbl.getData === 'function') ? tbl.getData() : null;
        if (!Array.isArray(rows) || rows.length < 2) {
            alert('Optical system data not available');
            return;
        }

        const objectRows = (w.tableObject && typeof w.tableObject.getData === 'function')
            ? w.tableObject.getData()
            : [];

        const selectedObjectKey = String((document.getElementById('psf-object-select') as HTMLSelectElement)?.value ?? '0');
        const objectIndex = Number(selectedObjectKey);

        const primaryWavelength = (() => {
            if (typeof w.getPrimaryWavelength === 'function') {
                const wl = Number(w.getPrimaryWavelength());
                if (Number.isFinite(wl) && wl > 0) return wl;
            }
            alert('Primary wavelength is unavailable. Please set Source Primary Wavelength.');
            return NaN;
        })();
        if (!Number.isFinite(primaryWavelength) || primaryWavelength <= 0) return;

        const gridSize = 128;
        const zeroPadding = 'auto';
        const opdDisplayMode = 'pistonTiltRemoved';

        if (typeof w.getPSFCalculatorSingleton === 'function') {
            const calculator = await w.getPSFCalculatorSingleton();
            const result = await calculator.calculatePSF(rows, objectRows, objectIndex, primaryWavelength, {
                gridSize,
                zeroPadding,
                opdDisplayMode,
                debugMode
            });

            if (typeof w.displayPSFResult === 'function') {
                w.displayPSFResult(result);
            }
        }
    } catch (err) {
        console.error('❌ PSF calculation failed:', err);
        alert(`PSF calculation failed: ${(err as Error)?.message || String(err)}`);
    }
}

// PSF Display Settings
function setupPSFDisplaySettings(): void {
    const logScaleCheckbox = document.getElementById('psf-log-scale') as HTMLInputElement;
    const contoursCheckbox = document.getElementById('psf-contours') as HTMLInputElement;
    const characteristicsCheckbox = document.getElementById('psf-characteristics') as HTMLInputElement;

    logScaleCheckbox?.addEventListener('change', () => {
        if (typeof w.updatePSFDisplay === 'function') {
            w.updatePSFDisplay();
        }
    });

    contoursCheckbox?.addEventListener('change', () => {
        if (typeof w.updatePSFDisplay === 'function') {
            w.updatePSFDisplay();
        }
    });

    characteristicsCheckbox?.addEventListener('change', () => {
        if (typeof w.updatePSFDisplay === 'function') {
            w.updatePSFDisplay();
        }
    });
}

// PSF Display Mode Buttons
function setupPSFDisplayModeButtons(): void {
    const buttons = [
        { id: 'psf-2d-btn', mode: '2d' },
        { id: 'psf-3d-btn', mode: '3d' },
        { id: 'psf-profile-btn', mode: 'profile' },
        { id: 'psf-energy-btn', mode: 'energy' },
        { id: 'psf-wavefront-btn', mode: 'wavefront' }
    ];

    buttons.forEach(({ id, mode }) => {
        const btn = document.getElementById(id);
        if (!btn) return;

        btn.addEventListener('click', () => {
            buttons.forEach(({ id: otherId }) => {
                const otherBtn = document.getElementById(otherId);
                otherBtn?.classList.remove('active');
            });
            btn.classList.add('active');

            if (typeof w.switchPSFDisplayMode === 'function') {
                w.switchPSFDisplayMode(mode);
            }
        });
    });
}

// MTF Diagram
async function showMTFDiagram(options: {
    wavelengthMicrons?: number | 'all';
    objectIndex?: number;
    maxFrequencyLpmm?: number;
    samplingSize?: number;
} = {}): Promise<void> {
    try {
        const tbl = w.tableOpticalSystem || w.tableOpticalSystem;
        const rows = (tbl && typeof tbl.getData === 'function') ? tbl.getData() : null;
        if (!Array.isArray(rows) || rows.length < 2) {
            alert('Optical system data not available');
            return;
        }

        const wavelengthMicrons = options.wavelengthMicrons ?? 'all';
        const objectIndex = options.objectIndex ?? 0;
        const maxFrequencyLpmm = options.maxFrequencyLpmm ?? 100;
        const samplingSize = options.samplingSize ?? 128;

        if (typeof w.calculateMTF === 'function') {
            const result = await w.calculateMTF(rows, {
                wavelengthMicrons,
                objectIndex,
                maxFrequencyLpmm,
                samplingSize
            });

            if (typeof w.displayMTFResult === 'function') {
                w.displayMTFResult(result);
            }
        }
    } catch (err) {
        console.error('❌ MTF calculation failed:', err);
        alert(`MTF calculation failed: ${(err as Error)?.message || String(err)}`);
    }
}

// Configuration Management

const defaultSystemConfig = {
    configurations: [
        createDefaultConfiguration(1, "Config 1")
    ],
    activeConfigId: 1,
    optimizationRules: {}
};

export function loadSystemConfigurations(): any {
    try {
        return loadSystemConfigurationsFromTableConfig();
    } catch (e) {
        console.warn('⚠️ [Configuration] Load failed; using default system config:', e);
        return defaultSystemConfig;
    }
}

export function saveSystemConfigurations(systemConfig: any): void {
    try {
        saveSystemConfigurationsFromTableConfig(systemConfig);
        try {
            window.dispatchEvent(new CustomEvent('coopt:system-configurations-updated'));
        } catch (_) {}
    } catch (e) {
        console.warn('⚠️ [Configuration] Save failed:', e);
    }
}

function configIdsEqual(left: any, right: any): boolean {
    return String(left ?? '') === String(right ?? '');
}

export function getActiveConfiguration(): any {
    const systemConfig = loadSystemConfigurations();
    const activeConfig = systemConfig.configurations.find((c: any) => configIdsEqual(c?.id, systemConfig.activeConfigId));
    
    if (!activeConfig) {
        console.warn('⚠️ [Configuration] Active config not found, using first');
        return systemConfig.configurations[0];
    }
    
    return activeConfig;
}

export function getActiveConfigId(): number {
    const systemConfig = loadSystemConfigurations();
    return systemConfig.activeConfigId;
}

export function setActiveConfiguration(configId: number): boolean {
    const systemConfig = loadSystemConfigurations();
    const config = systemConfig.configurations.find((c: any) => configIdsEqual(c?.id, configId));
    
    if (!config) {
        console.error('❌ [Configuration] Config not found:', configId);
        return false;
    }
    
    systemConfig.activeConfigId = configId;
    saveSystemConfigurations(systemConfig);
    return true;
}

export function saveCurrentToActiveConfiguration(): void {
    saveCurrentToActiveConfigurationFromTableConfig();
}

export function loadActiveConfigurationToTables(options: any = {}): Promise<void> {
    return loadActiveConfigurationToTablesFromTableConfig(options);
}

export function addConfiguration(name: string): number {
    const systemConfig = loadSystemConfigurations();
    
    const maxId = Math.max(...systemConfig.configurations.map((c: any) => c.id), 0);
    const newId = maxId + 1;
    
    const newConfig = createDefaultConfiguration(newId, name);
    
    const activeConfig = getActiveConfiguration();
    if (activeConfig) {
        newConfig.object = JSON.parse(JSON.stringify(activeConfig.object));
        newConfig.opticalSystem = JSON.parse(JSON.stringify(activeConfig.opticalSystem));
        newConfig.meritFunction = JSON.parse(JSON.stringify(activeConfig.meritFunction));
    }
    
    systemConfig.configurations.push(newConfig);
    saveSystemConfigurations(systemConfig);
    return newId;
}

export function deleteConfiguration(configId: number): boolean {
    const systemConfig = loadSystemConfigurations();
    
    if (systemConfig.configurations.length <= 1) {
        console.warn('⚠️ [Configuration] Cannot delete last configuration');
        return false;
    }
    
    const index = systemConfig.configurations.findIndex((c: any) => configIdsEqual(c?.id, configId));
    
    if (index === -1) {
        console.error('❌ [Configuration] Config not found:', configId);
        return false;
    }
    
    const configName = systemConfig.configurations[index].name;
    systemConfig.configurations.splice(index, 1);
    
    if (configIdsEqual(systemConfig.activeConfigId, configId)) {
        systemConfig.activeConfigId = systemConfig.configurations[0].id;
    }
    
    saveSystemConfigurations(systemConfig);
    return true;
}

export function duplicateConfiguration(configId: number): number | null {
    const systemConfig = loadSystemConfigurations();
    const sourceConfig = systemConfig.configurations.find((c: any) => configIdsEqual(c?.id, configId));
    
    if (!sourceConfig) {
        console.error('❌ [Configuration] Config not found:', configId);
        return null;
    }
    
    const maxId = Math.max(...systemConfig.configurations.map((c: any) => c.id), 0);
    const newId = maxId + 1;
    
    const newConfig = JSON.parse(JSON.stringify(sourceConfig));
    newConfig.id = newId;
    newConfig.name = `${sourceConfig.name} (Copy)`;
    newConfig.metadata.created = new Date().toISOString();
    newConfig.metadata.modified = new Date().toISOString();
    
    systemConfig.configurations.push(newConfig);
    saveSystemConfigurations(systemConfig);
    return newId;
}

export function renameConfiguration(configId: number, newName: string): boolean {
    const systemConfig = loadSystemConfigurations();
    const config = systemConfig.configurations.find((c: any) => configIdsEqual(c?.id, configId));
    
    if (!config) {
        console.error('❌ [Configuration] Config not found:', configId);
        return false;
    }
    
    const oldName = config.name;
    config.name = newName;
    config.metadata.modified = new Date().toISOString();
    
    saveSystemConfigurations(systemConfig);
    return true;
}

export function getConfigurationList(): any[] {
    const systemConfig = loadSystemConfigurations();
    return systemConfig.configurations.map((c: any) => ({
        id: c.id,
        name: c.name,
        active: configIdsEqual(c?.id, systemConfig.activeConfigId),
        created: c.metadata.created,
        modified: c.metadata.modified,
        locked: c.metadata.locked
    }));
}

// Global exports
if (typeof window !== 'undefined') {
    const prev = w.ConfigurationManager;
    const base = (prev && typeof prev === 'object') ? prev : {};
    w.ConfigurationManager = {
        ...base,
        loadSystemConfigurations: base.loadSystemConfigurations || loadSystemConfigurations,
        saveSystemConfigurations: base.saveSystemConfigurations || saveSystemConfigurations,
        getActiveConfiguration: base.getActiveConfiguration || getActiveConfiguration,
        getActiveConfigId: base.getActiveConfigId || getActiveConfigId,
        setActiveConfiguration: base.setActiveConfiguration || setActiveConfiguration,
        saveCurrentToActiveConfiguration: base.saveCurrentToActiveConfiguration || saveCurrentToActiveConfigurationFromTableConfig,
        loadActiveConfigurationToTables: base.loadActiveConfigurationToTables || loadActiveConfigurationToTablesFromTableConfig,
        addConfiguration: base.addConfiguration || addConfiguration,
        deleteConfiguration: base.deleteConfiguration || deleteConfiguration,
        duplicateConfiguration: base.duplicateConfiguration || duplicateConfiguration,
        renameConfiguration: base.renameConfiguration || renameConfiguration,
        getConfigurationList: base.getConfigurationList || getConfigurationList,
    };
}

function cooptCloneJsonValue(value: any): any {
    try {
        return JSON.parse(JSON.stringify(value));
    } catch (_) {
        return value;
    }
}

let __cooptRenderSyncTimer: ReturnType<typeof setTimeout> | null = null;
let __cooptPendingRenderSyncRequest: {
    rows: any[];
    objectRows: any[];
    systemConfig: any;
} | null = null;
function __cooptRequestRenderRedrawWithRows(rowsSnapshot: any[] | null): void {
    if (!__cooptIsRenderDesignIntentLiveSyncEnabled()) {
        return;
    }


    let rows = Array.isArray(rowsSnapshot) ? rowsSnapshot.slice() : [];
    let objectRows: any[] = [];
    let runtimeSystemConfig: any = null;
    let activeConfig: any = null;

    try {
        runtimeSystemConfig = __cooptGetSystemConfig();
        activeConfig = runtimeSystemConfig?.configurations?.find((cfg: any) => cfg && String(cfg.id) === String(runtimeSystemConfig?.activeConfigId))
            || runtimeSystemConfig?.configurations?.[0]
            || null;
    } catch (_) {}

    if (!rows.length) rows = primaryTraceRows(activeConfig) ?? activeConfig?.opticalSystem ?? [];

    try {
        if (typeof w.getObjectRows === 'function') {
            const tableRows = w.getObjectRows(w.tableObject);
            if (Array.isArray(tableRows) && tableRows.length > 0) {
                objectRows = tableRows.slice();
            }
        }
    } catch (_) {}
    if (objectRows.length === 0) {
        try {
            if (Array.isArray(activeConfig?.object) && activeConfig.object.length > 0) {
                objectRows = activeConfig.object.slice();
            }
        } catch (_) {}
    }
    if (!Array.isArray(rows) || rows.length === 0) {
        return;
    }

    __cooptPendingRenderSyncRequest = {
        rows: Array.isArray(rows) ? rows.slice() : [],
        objectRows: Array.isArray(objectRows) ? objectRows.slice() : [],
        systemConfig: runtimeSystemConfig,
    };

    if (__cooptRenderSyncTimer !== null) {
        clearTimeout(__cooptRenderSyncTimer);
    }

    __cooptRenderSyncTimer = setTimeout(() => {
        __cooptRenderSyncTimer = null;
        const pending = __cooptPendingRenderSyncRequest;
        __cooptPendingRenderSyncRequest = null;
        if (!pending || !Array.isArray(pending.rows) || pending.rows.length === 0) {
            return;
        }

        // A queued edit may belong to the design that was active before a
        // command created/switched a configuration. Never replay that old geometry.
        const latestSystem = loadPersistedSystemConfigurationsFromTableConfig();
        const latestActive = latestSystem?.configurations?.find((cfg: any) => String(cfg.id) === String(latestSystem.activeConfigId));
        if ((latestActive?.metadata as any)?.commandWorkspace) {
            const pendingActive = pending.systemConfig?.configurations?.find((cfg: any) => String(cfg.id) === String(pending.systemConfig.activeConfigId));
            const sameDesign = String(pending.systemConfig?.activeConfigId) === String(latestSystem.activeConfigId)
                && pendingActive?.metadata?.modified === latestActive.metadata?.modified;
            if (!sameDesign) {
                pending.rows = primaryTraceRows(latestActive) ?? latestActive.opticalSystem ?? [];
                pending.objectRows = latestActive.object || [];
                pending.systemConfig = latestSystem;
            }
        }

        const renderRowsPayload = cooptCloneJsonValue(pending.rows) || [];
        const renderObjectRowsPayload = Array.isArray(pending.objectRows) ? (cooptCloneJsonValue(pending.objectRows) || []) : [];
        const systemConfig = (pending.systemConfig && typeof pending.systemConfig === 'object')
            ? (cooptCloneJsonValue(pending.systemConfig) || pending.systemConfig)
            : null;
        const token = `${Date.now()}-block-param`;
        const popup = (() => {
            try {
                return w.popup3DWindow && !w.popup3DWindow.closed ? w.popup3DWindow : null;
            } catch (_) {
                return null;
            }
        })();
        const hasLocalRenderTarget = typeof w.__cooptRenderWindowRedraw === 'function';
        const canUseTauriRenderSync = isTauriRuntime();
        const hasPopupDirectRedraw = !!(popup && typeof popup.__cooptRenderWindowRedraw === 'function');
        const hasPopupMessageTarget = !!(popup && typeof popup.postMessage === 'function');
        const needsExternalSync = canUseTauriRenderSync || (!hasLocalRenderTarget && !hasPopupDirectRedraw && !hasPopupMessageTarget);

        try {
            if (hasLocalRenderTarget && typeof w.__cooptRenderWindowRedraw === 'function') {
                try {
                    if (systemConfig && typeof systemConfig === 'object') {
                        w.__cooptPendingRenderSystemConfig = systemConfig;
                        w.__cooptSystemConfig = systemConfig;
                        w.__cooptPreferRuntimeSystemConfig = true;
                    }
                } catch (_) {}
                w.__cooptRenderWindowRedraw(renderRowsPayload, token, renderObjectRowsPayload);
            }
        } catch (_) {}

        try {
            if (popup && !popup.closed) {
                if (hasPopupDirectRedraw) {
                    try {
                        if (systemConfig && typeof systemConfig === 'object') {
                            popup.__cooptPendingRenderSystemConfig = systemConfig;
                            popup.__cooptSystemConfig = systemConfig;
                            popup.__cooptPreferRuntimeSystemConfig = true;
                        }
                    } catch (_) {}
                    popup.__cooptRenderWindowRedraw(renderRowsPayload, token, renderObjectRowsPayload);
                } else if (hasPopupMessageTarget) {
                    try { popup.__cooptPendingRenderRows = renderRowsPayload; } catch (_) {}
                    try { popup.__cooptPendingRenderObjectRows = renderObjectRowsPayload; } catch (_) {}
                    popup.postMessage({ action: 'request-redraw', rows: renderRowsPayload, objectRows: renderObjectRowsPayload, systemConfig, ts: token, token }, '*');
                }
            }
        } catch (_) {}

        try {
            if (needsExternalSync) {
                localStorage.setItem('coopt.renderSyncRequest', JSON.stringify({ ts: token, token, rows: renderRowsPayload, objectRows: renderObjectRowsPayload, systemConfig, senderId: getOrCreateCooptWindowSyncSenderId() }));
            }
        } catch (_) {}

        try {
            if (canUseTauriRenderSync) {
                void (async () => {
                    try {
                        const mod = await import('@tauri-apps/api/event');
                        if (mod && typeof (mod as any).emit === 'function') {
                            await (mod as any).emit('coopt-render-sync-request', { ts: token, token, rows: renderRowsPayload, objectRows: renderObjectRowsPayload, systemConfig });
                        }
                    } catch (_) {}
                })();
            }
        } catch (_) {}
    }, 90);
}

export function setupDOMEventHandlers(): void {
    try {
        setupImageHeightDiagnosticsBridge();
        setupImportZemaxButton();
        setupExportZemaxButton();
        setupOptimizeDesignIntentButton();
        setupSuggestOptimizeButtons();
        setupNewFileButton();
        setupSaveButton();
        setupShareUrlButton();
        setupLoadDefaultButton();
        setupLoadAllButton();
        setupClearStorageButton();

        
        // setupOpticalSystemChangeListeners needs to wait for React to mount the button
        // It will be called after React mount event
        
        setupParaxialButton();
        setupSeidelButton();
        setupSeidelAfocalButton();
        setupZernikeFitButton();
        setupCoordinateTransformButton();
        setupSpotDiagramButton();
        setupLongitudinalAberrationButton();
        setupTransverseAberrationButton();
        setupMagnificationChromaticAberrationButton();
        setupDistortionButton();
        setupIntegratedAberrationButton();
        setupAstigmatismButton();
        
        setupPSFDisplaySettings();
        setupPSFDisplayModeButtons();
        
    } catch (err) {
        console.error('❌ [DOM] Failed to setup event handlers:', err);
    }

    // Recover from a stale placeholder config that can hide lens data in Design Intent.
    setTimeout(() => {

    }, 50);
}

/**
 * Load design from compressed URL hash if present
 */
export async function loadFromCompressedDataHashIfPresent(): Promise<{ ok: boolean; reason?: string }> {
    const compressed = getCompressedStringFromLocation();
    if (!compressed) return { ok: false, reason: 'no_hash' };
    
    const confirmed = confirm(
        'リンクから設計を読み込みます。現在の設計は上書きされます。続行しますか？\n\n' +
        'Load design from URL? Current design will be overwritten.'
    );
    if (!confirmed) return { ok: false, reason: 'cancelled' };
    
    let allData;
    try {
        allData = await decodeAllDataFromCompressedString(compressed);
    } catch (e) {
        console.warn('❌ [URL Load] Decode failed:', e);
        alert((e as any)?.message || 'Failed to load design from URL');
        return { ok: false, reason: 'decode_failed' };
    }

    const ok = await __loadAllDataObjectIntoApp(allData, { filename: 'shared-link.json' });
    if (ok) {
        try {
            history.replaceState(null, '', `${location.origin}${location.pathname}${location.search}`);
        } catch (_) {}
    }
    return { ok };
}

// Auto-initialize on module load
if (typeof window !== 'undefined') {
    // Listen for React mount event to setup ALL handlers after React renders
    window.addEventListener('coopt:react-mounted', () => {
        // Wait a bit for React to finish rendering all components
        setTimeout(() => {
            setupDOMEventHandlers();
            setupOpticalSystemChangeListeners(null);
            setupAnalysisWindows();
        }, 200);
    });
    
    // Fallback: if React doesn't mount for some reason
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => {
            setTimeout(() => {
                setupDOMEventHandlers();
                setupOpticalSystemChangeListeners(null);
                setupAnalysisWindows();
            }, 1000);
        });
    } else {
        setTimeout(() => {
            setupDOMEventHandlers();
            setupOpticalSystemChangeListeners(null);
            setupAnalysisWindows();
        }, 1000);
    }
}
