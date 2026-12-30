import { verifyDiscreteGroups } from './discrete-groups';
import type { LensDrawings } from './lens-drawings';
import type { DiscreteGroup } from './discrete-table';
import { resolveAutoRadii } from './auto-aperture';
import { isCurrentProject } from './project-format';
import { createSequentialPrescription, lensSurface, primaryTraceRows } from './optical-subsystems';
// Typed window reference to avoid TypeScript 'as any' syntax in compiled output
declare global {
  interface Window {
    [key: string]: any;
  }
}
const w: Record<string, any> = window;

// System Configuration管理モジュール
// 複数のConfigurationを保存・切り替え可能にする

import { PRESCRIPTION_VERSION, DEFAULT_STOP_SEMI_DIAMETER } from './surface-schema.ts';
import type { DesignConnection, PortRoute, PortRouteSet } from './surface-schema';
import { storageGetItem, storageSetItem, storageRemoveItem } from '../utils/local-storage-gateway.ts';
import { getGlassDataWithSellmeier } from './glass.ts';
import { tryLoadPersistedTableData as tryLoadPersistedSystemRequirementsTableData } from './table-system-requirements.ts';
import { migrateConfigurationLensLimits } from './lens-constraints';
import { resolvePickups } from './lens-cell-controls';
import { invalidateLensRequirements } from './configuration-lens-values';

interface SaveConfigurationOptions {
  updateRunSettings?: Record<string, unknown>;
}

const STORAGE_KEY = "systemConfigurations";

const CONFIG_DEBUG = !!(typeof globalThis !== 'undefined' && w.__CONFIG_DEBUG);
const cfgLog = (...args: any[]): void => { if (CONFIG_DEBUG) console.log(...args); };
const cfgWarn = (...args: any[]): void => { if (CONFIG_DEBUG) console.warn(...args); };

let warnedActiveConfigNotFound = false;

function idsEqual(a: any, b: any): boolean {
  return String(a ?? '') === String(b ?? '');
}

export function shouldPreferImportedOpticalRows(cfg: any): boolean {
  try {
    if (!cfg || typeof cfg !== 'object') return false;
    const metadata = cfg.metadata && typeof cfg.metadata === 'object' ? cfg.metadata : null;
    const hasExplicitRows = Array.isArray(cfg.opticalSystem) && cfg.opticalSystem.length > 0;
    if (!hasExplicitRows) return false;
    return cfg.opticalSubsystems?.some((group: any) => group.id === 'sequential' && group.source === 'rows') || !!(metadata?.importRowsPreferred || metadata?.importAnalyzeMode);
  } catch (_) {
    return false;
  }
}

function cloneSystemConfiguration<T>(value: T): T | null {
  try {
    return JSON.parse(JSON.stringify(value));
  } catch (_) {
    return null;
  }
}

function loadPersistedSystemConfigurationsFromStorage(): SystemConfiguration | null {
  try {
    const json = storageGetItem(STORAGE_KEY);
    if (!json) return null;
    return normalizeLoadedSystemConfiguration(JSON.parse(json) as SystemConfiguration);
  } catch (_) {
    return null;
  }
}

export function loadPersistedSystemConfigurations(): SystemConfiguration | null {
  return loadPersistedSystemConfigurationsFromStorage();
}

function normalizeLoadedSystemConfiguration(systemConfig: SystemConfiguration | null | undefined): SystemConfiguration | null {
  if (!systemConfig || typeof systemConfig !== 'object') return null;
  if (!isCurrentProject({configurations:systemConfig})) return null;
  if (!Array.isArray(systemConfig.toleranceStudies)) systemConfig.toleranceStudies = [];

  for (const cfg of systemConfig.configurations) {
    if (!cfg || typeof cfg !== 'object') continue;
    if (!cfg.metadata || typeof cfg.metadata !== 'object') cfg.metadata = {} as ConfigurationMetadata;
    if (!cfg.metadata.created) cfg.metadata.created = new Date().toISOString();
    if (!cfg.metadata.modified) cfg.metadata.modified = cfg.metadata.created;
    if (cfg.metadata.locked === undefined) cfg.metadata.locked = false;
    if (!cfg.systemData || typeof cfg.systemData !== 'object') {
      cfg.systemData = { referenceFocalLength: '' };
    }
    if (cfg.name === undefined || cfg.name === null) {
      cfg.name = `Config ${String(cfg.id ?? '') || ''}`.trim() || 'Config';
    }
    migrateConfigurationLensLimits(cfg);
    backfillMissingGlassPropertiesForConfiguration(cfg);
    normalizeLensSectionAnalysisInputs(cfg);
  }

  return systemConfig;
}

function loadRuntimeSystemConfigurations(): SystemConfiguration | null {
  try {
    const runtimeConfig = cloneSystemConfiguration<SystemConfiguration>(w.__cooptSystemConfig);
    return normalizeLoadedSystemConfiguration(runtimeConfig);
  } catch (_) {
    return null;
  }
}

function shouldPreferRuntimeSystemConfigurations(): boolean {
  try {
    return !!w.__cooptPreferRuntimeSystemConfig;
  } catch (_) {
    return false;
  }
}

function hasOpticalValue(value: any): boolean {
  return String(value ?? '').trim() !== '';
}

function backfillOpticalPropertiesFromMaterial(target: any, suffix = ''): void {
  if (!target || typeof target !== 'object') return;

  const materialKey = `material${suffix}`;
  const rindexKey = `rindex${suffix}`;
  const abbeKey = `abbe${suffix}`;
  const vdKey = `vd${suffix}`;
  const material = String(target[materialKey] ?? '').trim();
  if (!material || material.toUpperCase() === 'AIR') return;

  const glass = getGlassDataWithSellmeier(material);
  if (!glass || glass.personal) return;

  if (!hasOpticalValue(target[rindexKey]) && Number.isFinite(glass.nd)) {
    target[rindexKey] = String(glass.nd);
  }

  if (!hasOpticalValue(target[abbeKey]) && !hasOpticalValue(target[vdKey]) && Number.isFinite(glass.vd)) {
    target[abbeKey] = String(glass.vd);
  }
}

function backfillMissingGlassPropertiesForConfiguration(cfg: any): void {
  if (!cfg || typeof cfg !== 'object') return;

  if (Array.isArray(cfg.opticalSystem)) {
    for (const row of cfg.opticalSystem) {
      backfillOpticalPropertiesFromMaterial(row);
    }
  }


}

interface SystemData {
  imageSpace?: 'focal' | 'afocal';
  afocalReferencePlane?: 'exit-pupil' | 'image-plane';
  opdReferenceMode?: 'exit-pupil' | 'real-exit-pupil';
  literatureImportSummary?: string;
  referenceFocalLength?: string | number;
  optalixReferenceSphereRadiusMm?: number;
  entrancePupilDiameterMm?: number | null;
  paraxialWorkingFNumber?: number | null;
}

interface ConfigurationMetadata {
  literatureImportSummary?: string;
  created: string;
  modified: string;
  optimizationTarget?: any;
  locked: boolean;
  designer?: {
    type: "human" | "ai" | "imported";
    name: string;
    confidence: number | null;
  };
}

export type LensSectionInputMode = 'route' | 'local' | 'disabled';
export type LensSectionPort = 'Front' | 'Back';

export interface AnalysisSourceSet {
  id: string;
  label: string;
  rows: any[];
}

export interface AnalysisFieldSet {
  id: string;
  label: string;
  rows: any[];
}

export interface LensSectionInputBinding {
  sectionId: string;
  port: LensSectionPort;
  mode: LensSectionInputMode;
  sourceSetId: string;
  fieldSetId: string;
}

export const DEFAULT_SOURCE_SET_ID = 'source-default';
export const DEFAULT_FIELD_SET_ID = 'field-default';
const ACTIVE_SOURCE_SET_STORAGE_PREFIX = 'coopt.analysisInput.activeSourceSet.';
const ACTIVE_FIELD_SET_STORAGE_PREFIX = 'coopt.analysisInput.activeFieldSet.';

function cloneRowsForAnalysisSet(rows: any): any[] {
  if (!Array.isArray(rows)) return [];
  try {
    return JSON.parse(JSON.stringify(rows));
  } catch (_) {
    return rows.map((row: any) => row && typeof row === 'object' ? { ...row } : row);
  }
}

function readGlobalSourceRowsForAnalysisSet(): any[] {
  try {
    const parsed = JSON.parse(storageGetItem('sourceTableData') || 'null');
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

/** Add named analysis inputs to legacy configurations without changing legacy analysis results. */
export function normalizeLensSectionAnalysisInputs(cfg: Configuration): Configuration {
  if (!cfg || typeof cfg !== 'object') return cfg;
  const globalSourceRows = readGlobalSourceRowsForAnalysisSet();
  const legacySourceRows = globalSourceRows.length > 0 ? globalSourceRows : cloneRowsForAnalysisSet(cfg.source);
  const legacyFieldRows = cloneRowsForAnalysisSet(cfg.object);

  if (!Array.isArray(cfg.sourceSets) || cfg.sourceSets.length === 0) {
    cfg.sourceSets = [{ id: DEFAULT_SOURCE_SET_ID, label: 'Default source', rows: cloneRowsForAnalysisSet(legacySourceRows) }];
  } else {
    cfg.sourceSets = cfg.sourceSets
      .filter((set: any) => set && typeof set === 'object')
      .map((set: any, index: number) => ({
        id: String(set.id ?? '').trim() || `source-set-${index + 1}`,
        label: String(set.label ?? '').trim() || `Source set ${index + 1}`,
        rows: cloneRowsForAnalysisSet(set.rows)
      }));
  }
  if (!cfg.sourceSets.some((set) => set.id === DEFAULT_SOURCE_SET_ID)) {
    cfg.sourceSets.unshift({ id: DEFAULT_SOURCE_SET_ID, label: 'Default source', rows: cloneRowsForAnalysisSet(legacySourceRows) });
  }

  if (!Array.isArray(cfg.fieldSets) || cfg.fieldSets.length === 0) {
    cfg.fieldSets = [{ id: DEFAULT_FIELD_SET_ID, label: 'Default field', rows: cloneRowsForAnalysisSet(legacyFieldRows) }];
  } else {
    cfg.fieldSets = cfg.fieldSets
      .filter((set: any) => set && typeof set === 'object')
      .map((set: any, index: number) => ({
        id: String(set.id ?? '').trim() || `field-set-${index + 1}`,
        label: String(set.label ?? '').trim() || `Field set ${index + 1}`,
        rows: cloneRowsForAnalysisSet(set.rows)
      }));
  }
  if (!cfg.fieldSets.some((set) => set.id === DEFAULT_FIELD_SET_ID)) {
    cfg.fieldSets.unshift({ id: DEFAULT_FIELD_SET_ID, label: 'Default field', rows: cloneRowsForAnalysisSet(legacyFieldRows) });
  }

  const sourceIds = new Set(cfg.sourceSets.map((set) => set.id));
  const fieldIds = new Set(cfg.fieldSets.map((set) => set.id));
  cfg.lensSectionInputs = (Array.isArray(cfg.lensSectionInputs) ? cfg.lensSectionInputs : [])
    .filter((binding: any) => binding && typeof binding === 'object')
    .map((binding: any) => ({
      sectionId: String(binding.sectionId ?? '').trim() || 'main',
      port: String(binding.port ?? '').toLowerCase() === 'back' ? 'Back' : 'Front',
      mode: ['route', 'local', 'disabled'].includes(String(binding.mode ?? ''))
        ? binding.mode as LensSectionInputMode
        : 'route',
      sourceSetId: sourceIds.has(String(binding.sourceSetId ?? '')) ? String(binding.sourceSetId) : DEFAULT_SOURCE_SET_ID,
      fieldSetId: fieldIds.has(String(binding.fieldSetId ?? '')) ? String(binding.fieldSetId) : DEFAULT_FIELD_SET_ID
    }));
  return cfg;
}

export function getLensSectionInputBinding(
  cfg: Configuration,
  sectionId: string,
  port: LensSectionPort
): LensSectionInputBinding {
  normalizeLensSectionAnalysisInputs(cfg);
  const normalizedSectionId = String(sectionId ?? '').trim() || 'main';
  const existing = cfg.lensSectionInputs?.find((binding) => (
    binding.sectionId === normalizedSectionId && binding.port === port
  ));
  if (existing) return { ...existing };
  return {
    sectionId: normalizedSectionId,
    port,
    mode: normalizedSectionId === 'main' && port === 'Front' ? 'local' : 'route',
    sourceSetId: DEFAULT_SOURCE_SET_ID,
    fieldSetId: DEFAULT_FIELD_SET_ID
  };
}

export function setLensSectionInputBinding(cfg: Configuration, next: LensSectionInputBinding): void {
  normalizeLensSectionAnalysisInputs(cfg);
  const normalized: LensSectionInputBinding = {
    ...getLensSectionInputBinding(cfg, next.sectionId, next.port),
    ...next,
    sectionId: String(next.sectionId ?? '').trim() || 'main',
    port: next.port === 'Back' ? 'Back' : 'Front'
  };
  cfg.lensSectionInputs = (cfg.lensSectionInputs ?? []).filter((binding) => !(
    binding.sectionId === normalized.sectionId && binding.port === normalized.port
  ));
  cfg.lensSectionInputs.push(normalized);
}

export function resolveLensSectionAnalysisInput(
  cfg: Configuration,
  sectionId: string,
  port: LensSectionPort
): LensSectionInputBinding & { sourceRows: any[]; fieldRows: any[] } {
  normalizeLensSectionAnalysisInputs(cfg);
  const binding = getLensSectionInputBinding(cfg, sectionId, port);
  const sourceSet = cfg.sourceSets?.find((set) => set.id === binding.sourceSetId) ?? cfg.sourceSets?.[0];
  const fieldSet = cfg.fieldSets?.find((set) => set.id === binding.fieldSetId) ?? cfg.fieldSets?.[0];
  return {
    ...binding,
    sourceRows: cloneRowsForAnalysisSet(sourceSet?.rows),
    fieldRows: cloneRowsForAnalysisSet(fieldSet?.rows)
  };
}

/** Read the selection without replacing the set objects being edited. */
export function getActiveAnalysisSetId(kind: 'source' | 'field', cfg: Configuration): string {
  const prefix = kind === 'source' ? ACTIVE_SOURCE_SET_STORAGE_PREFIX : ACTIVE_FIELD_SET_STORAGE_PREFIX;
  const fallback = kind === 'source' ? DEFAULT_SOURCE_SET_ID : DEFAULT_FIELD_SET_ID;
  const sets = kind === 'source' ? cfg.sourceSets : cfg.fieldSets;
  const stored = String(storageGetItem(`${prefix}${String(cfg.id)}`) ?? '').trim();
  return Array.isArray(sets) && sets.some((set) => set?.id === stored) ? stored : fallback;
}

export function setActiveAnalysisSetId(kind: 'source' | 'field', cfg: Configuration, setId: string): void {
  const prefix = kind === 'source' ? ACTIVE_SOURCE_SET_STORAGE_PREFIX : ACTIVE_FIELD_SET_STORAGE_PREFIX;
  storageSetItem(`${prefix}${String(cfg.id)}`, String(setId));
}

export function persistRowsToActiveAnalysisSet(kind: 'source' | 'field', rows: any[]): void {
  try {
    const systemConfig = loadSystemConfigurations();
    const cfg = systemConfig.configurations.find((entry) => idsEqual(entry?.id, systemConfig.activeConfigId));
    if (!cfg) return;
    normalizeLensSectionAnalysisInputs(cfg);
    const activeSetId = getActiveAnalysisSetId(kind, cfg);
    const sets = kind === 'source' ? cfg.sourceSets! : cfg.fieldSets!;
    const target = sets.find((set) => set.id === activeSetId) ?? sets[0];
    if (target) target.rows = cloneRowsForAnalysisSet(rows);
    if (kind === 'source') cfg.source = cloneRowsForAnalysisSet(rows);
    else cfg.object = cloneRowsForAnalysisSet(rows);
    cfg.metadata.modified = new Date().toISOString();
    saveSystemConfigurations(systemConfig);
  } catch (_) {}
}

export interface Configuration {
  discreteGroups?: DiscreteGroup[];
  discreteSearch?: import('../optimization/discrete-search').GroupSearchSettings;
  opticalSurfaces?: import('./optical-subsystems').PhysicalSurface[];
  opticalSubsystems?: import('./optical-subsystems').OpticalSubsystem[];
  subsystemConnections?: import('./optical-subsystems').SubsystemConnection[];
  subsystemRouting?: 'explicit';
  scanAirIndex?: import('../analysis/interferometer-prescription-trace').AirIndexTable;
  interferometerPrescription?: {
    name: string;
    design: import('../import-export/optalix-interferometer').OptalixInterferometerPrescription;
    airIndex?: import('../analysis/interferometer-prescription-trace').AirIndexTable;
  };
  importedSourceSpectrum?: import('../analysis/broadband-spectrum').SourceSpectrumTable;
  meridionalScanSettings?: Omit<import('../analysis/meridional-camera-scan').MeridionalScanRequest, 'design' | 'airIndex' | 'source' | 'model'>;
  meridionalScan?: import('../analysis/calibrated-camera-scan').CameraScanBundle | import('../analysis/calibrated-camera-scan').PackedCameraScan;
  cameraScanStudy?: import('../analysis/calibrated-camera-scan').CameraScanStudy;
  meridionalScanComparison?: import('../analysis/calibrated-camera-scan').CameraScanComparison[];
  connectedScanComparison?: {
    referenceFile: string; calibrationMismatches: number;
    rows: {gapUm:number; pixels:number; unequalPixels:number; maxSignalDn:number; signalRmsDn:number; positions:number; maxHeightUm:number; heightRmsUm:number}[];
  };
  id: number | string;
  name: string;
  schemaVersion: string;

  source: any[];
  object: any[];
  opticalSystem: any[];
  systemData: SystemData;
  metadata: ConfigurationMetadata;
  meritFunction?: any[];
  scenarios?: any[];
  activeScenarioId?: string | number;
  /** Normal UI uses scene-derived routing; saved Port paths remain an advanced compatibility mode. */
  assemblyRoutingMode?: 'automatic-scene' | 'engineered-paths';
  /** Port connections between spatial surfaces and lens prescriptions. */
  designConnections?: DesignConnection[];
  /** Saved, deterministic connection traversal order for Hybrid analyses. */
  portRoutes?: PortRoute[];
  /** Measurement/reference routes grouped by receiving detector. */
  routeSets?: PortRouteSet[];
  /** Named wavelength tables selectable by Lens design launch profiles. */
  sourceSets?: AnalysisSourceSet[];
  /** Named object/field tables selectable by Lens design launch profiles. */
  fieldSets?: AnalysisFieldSet[];
  /** Front/Back launch behavior for standalone and port-routed section analysis. */
  lensSectionInputs?: LensSectionInputBinding[];
  /** Drawing inputs for the sequential subsystem, keyed by persistent face IDs. */
  lensDrawings?: LensDrawings;
  /** Versioned emitter, receiver and spectral sampling. Surface films live on their own rows. */
  physicalOptics?: Record<string,unknown>;
}

export interface SystemConfiguration {
  configurations: Configuration[];
  activeConfigId: number | string;
  meritFunction: any[];
  systemRequirements: any[];
  /** Saved sensitivity/tolerance studies; Requirements remain the pass/fail specification. */
  toleranceStudies?: any[];
  optimizationRules: Record<string, any>;
}

interface ConfigurationListItem {
  id: number | string;
  name: string;
  active: boolean;
  created: string;
  modified: string;
  locked: boolean;
}

interface LoadConfigurationOptions {
  applyToUI?: boolean;
  suppressOpticalSystemDataChanged?: boolean;
}

// 初期Configuration構造
export function createDefaultConfiguration(id: number, name: string): Configuration {
  const prescription = createSequentialPrescription([
    { ...lensSurface(0, 'Object'), thickness: 'INF' },
    { ...lensSurface(1, 'Stop'), semidia: DEFAULT_STOP_SEMI_DIAMETER }, lensSurface(2, 'Image'),
  ]);
  return {
    id: id,
    name: name,
    schemaVersion: PRESCRIPTION_VERSION,
    opticalSubsystems: [prescription],
    assemblyRoutingMode: 'automatic-scene',
    source: [
      { id: 1, wavelength: 0.4358343, weight: 1, primary: '', angle: 0 },
      { id: 2, wavelength: 0.5875618, weight: 1, primary: 'Primary Wavelength', angle: 0 },
      { id: 3, wavelength: 0.6562725, weight: 1, primary: '', angle: 0 }
    ],
    object: [
      { id: 1, xHeightAngle: 0, yHeightAngle: 0, position: 'Angle', angle: 0 },
      { id: 2, xHeightAngle: 0, yHeightAngle: 17.05, position: 'Angle', angle: 0 }
    ],
    opticalSystem: prescription.rows,
    // meritFunctionは各configから削除（グローバルに移動）
    systemData: {
      referenceFocalLength: '' // 空文字列は "Auto" を意味する
    },
    metadata: {
      created: new Date().toISOString(),
      modified: new Date().toISOString(),
      optimizationTarget: null,  // 将来のAI最適化用
      locked: false,
      designer: {
        type: "human",  // "human" | "ai" | "imported"
        name: "user",   // user name or "GPT" or "patent" etc.
        confidence: null  // AI confidence score (0-1) or null for human/imported
      }
    }
  };
}

// システム全体のConfiguration状態を管理
const defaultSystemConfig: SystemConfiguration = {
  configurations: [
    createDefaultConfiguration(1, "Config 1")
  ],
  activeConfigId: 1,
  meritFunction: [],  // グローバルなMerit Function（全configで共有、各行にconfigId指定）
  systemRequirements: [], // グローバルなSystem Requirements（全configで共有、各行にconfigId指定）
  toleranceStudies: [],
  optimizationRules: {}  // フェーズ4用（空で準備）
};

// localStorageからConfiguration全体を読み込み
// The requirements editor is mounted lazily. An unopened panel must not
// discard a loaded table. An explicit empty edit, on the other hand, is valid.
export function exportRequirements(): any[] {
  const live = (window as any).systemRequirementsEditor?.getData?.();
  if (Array.isArray(live)) return live;
  const stored = loadSystemConfigurations()?.systemRequirements;
  return Array.isArray(stored) ? stored : [];
}

export function loadSystemConfigurations(): SystemConfiguration {
  cfgLog('🔵 [Configuration] Loading system configurations from localStorage...');
  const runtimeConfig = loadRuntimeSystemConfigurations();
  if (shouldPreferRuntimeSystemConfigurations() && runtimeConfig) {
    cfgLog('🔵 [Configuration] Using runtime system config override');
    return runtimeConfig;
  }

  const json = storageGetItem(STORAGE_KEY);
  
  if (json) {
    try {
      const parsed = normalizeLoadedSystemConfiguration(JSON.parse(json) as SystemConfiguration);
      if (!parsed) throw new Error('Invalid persisted system config');
      cfgLog('🔵 [Configuration] Loaded configurations:', parsed.configurations.length);
      return parsed;
    } catch (e) {
      console.error('❌ [Configuration] Parse error; using default system config:', e);
    }
  }

  if (runtimeConfig) {
    cfgLog('🔵 [Configuration] Falling back to runtime system config');
    return runtimeConfig;
  }
  
  cfgLog('🔵 [Configuration] Using default system config');
  return defaultSystemConfig;
}

// Configuration全体を保存
export function saveSystemConfigurations(systemConfig: SystemConfiguration): void {
  cfgLog('🔵 [Configuration] Saving system configurations...');
  if (systemConfig && systemConfig.configurations) {
    const configToSave = systemConfig;
    for (const cfg of configToSave.configurations) {
      migrateConfigurationLensLimits(cfg);
      normalizeLensSectionAnalysisInputs(cfg);
    }
    // Source-table edits and project imports also pass here, outside the LDE undo transaction.
    const solvedConfigs=new Set<string>();
    for(const cfg of configToSave.configurations) {
      const solved=resolvePickups(cfg);
      verifyDiscreteGroups(cfg);
      if (!resolveAutoRadii(cfg) && !solved) continue;
      solvedConfigs.add(String(cfg.id));
      delete cfg.meridionalScan;
      delete cfg.meridionalScanComparison;
      delete cfg.connectedScanComparison;
      delete cfg.cameraScanStudy;
    }
    if(solvedConfigs.size) invalidateLensRequirements(configToSave,solvedConfigs);
    for (const cfg of configToSave.configurations) {
      const rows = primaryTraceRows(cfg);
      if (rows) cfg.opticalSystem = rows;
    }
    persistSystemConfigurations(configToSave);
    cfgLog(`💾 [Configuration] Saved ${configToSave.configurations.length} configurations`);
  } else {
    console.error('❌ [Configuration] Invalid system config, not saving:', systemConfig);
  }
}

function persistSystemConfigurations(config: SystemConfiguration) {
  try {
    w.__cooptSystemConfig = cloneSystemConfiguration(config) ?? config;
  } catch (_) {
    // ignore
  }
  storageSetItem(STORAGE_KEY, JSON.stringify(config));
}

// Drawing edits must not solve pickups, retrace auto apertures or invalidate
// optimization results on each keystroke. Merge only into the latest project.
export function updateLensDrawings(id:Configuration['id'],edit:(cfg:Configuration,activeId:SystemConfiguration['activeConfigId'])=>LensDrawings|undefined) {
  const project=loadSystemConfigurations();
  const cfg=project.configurations.find(c=>c.id===id);
  if(!cfg)throw Error('Configuration changed / 構成が変更されました。');
  if(cfg.metadata?.locked)throw Error('Locked configuration / 読取専用の構成です。');
  const previous=cfg.lensDrawings;
  const next=edit(cfg,project.activeConfigId);
  if(next)cfg.lensDrawings=next;
  else delete cfg.lensDrawings;
  persistSystemConfigurations(project);
  window.dispatchEvent(new CustomEvent('coopt:lens-drawings-updated',{detail:{id,drawings:next}}));
  return {previous,next};
}

// Projection cache helpers (legacy localStorage keys)
// Keep these in one place so other modules don't touch localStorage keys directly.
export function clearObjectTableDataProjection(): void {
  try {
    storageRemoveItem('objectTableData');
  } catch (_) {
    // ignore
  }
}

export function loadSystemDataProjection(): SystemData {
  try {
    const json = storageGetItem('systemData');
    if (!json) return { referenceFocalLength: '' };
    const parsed = JSON.parse(json);
    if (!parsed || typeof parsed !== 'object') return { referenceFocalLength: '' };
    return {
      referenceFocalLength: (parsed as any).referenceFocalLength ?? ''
    };
  } catch (_) {
    return { referenceFocalLength: '' };
  }
}

export function saveSystemDataProjection(data: SystemData): void {
  try {
    storageSetItem('systemData', JSON.stringify({
      referenceFocalLength: data?.referenceFocalLength ?? ''
    }));
  } catch (_) {
    // ignore
  }
}

export function saveReferenceFocalLengthProjection(value: string | number): void {
  saveSystemDataProjection({ referenceFocalLength: value });
}

export function clearAllPersistedState(): void {
  try {
    const keys = [
      'systemConfigurations',
      'sourceTableData',
      'objectTableData',
      'OpticalSystemTableData',
      'meritFunctionData',
      'systemRequirementsData',
      'systemData',
      'spotDiagramSettingsByConfigId',
      'spotDiagramPattern',
      'loadedFileName',
      'loadedFileWarn',
      'toolbarCollapsed',
      'lastWavefrontSnapshot',
      'lastPsfMeta',
      'lastPsfError',
      'lastSpotDiagramSettings',
      'lastSpotSettings',
      'coopt.renderSyncRequest',
      'coopt.autoRecoverDefaultLensData.v1',
      'coopt.forceInfinitePupilMode',
      'coopt.glassMap.defaultManufacturers',
      'coopt.darkMode'
    ];
    for (const key of keys) {
      try { storageRemoveItem(key); } catch (_) {}
    }
  } catch (_) {
    // ignore
  }
  try { delete w.__cooptSystemConfig; } catch (_) {}
  try { delete w.__cooptPreferRuntimeSystemConfig; } catch (_) {}
  try { delete w.__cooptLoadedFileNameRuntime; } catch (_) {}
  try { delete w.__cooptLoadedFileWarnRuntime; } catch (_) {}
}

// Legacy/non-module callers (index.html inline scripts)
try {
  if (!w.__cooptSystemDataProjection) {
    w.__cooptSystemDataProjection = {
      loadSystemDataProjection,
      saveSystemDataProjection,
      saveReferenceFocalLengthProjection,
      clearAllPersistedState
    };
  }
} catch (_) {
  // ignore
}

// アクティブなConfigurationを取得
export function getActiveConfiguration(): Configuration {
  const systemConfig = loadSystemConfigurations();
  const activeConfig = systemConfig.configurations.find(c => idsEqual(c?.id, systemConfig.activeConfigId));
  
  if (!activeConfig) {
    if (!warnedActiveConfigNotFound) {
      console.warn('⚠️ [Configuration] Active config not found, using first');
      warnedActiveConfigNotFound = true;
    }
    return systemConfig.configurations[0];
  }
  
  return activeConfig;
}

// アクティブなConfiguration IDを取得
export function getActiveConfigId(): number | string {
  const systemConfig = loadSystemConfigurations();
  return systemConfig.activeConfigId;
}

// アクティブなConfigurationを変更
export function setActiveConfiguration(configId: number | string): boolean {
  const systemConfig = loadSystemConfigurations();
  const config = systemConfig.configurations.find(c => idsEqual(c?.id, configId));
  
  if (!config) {
    console.error('❌ [Configuration] Config not found:', configId);
    return false;
  }
  
  // Preserve the config's id type (string/number) to avoid strict-equality mismatches.
  systemConfig.activeConfigId = config.id;
  saveSystemConfigurations(systemConfig);
  cfgLog(`✅ [Configuration] Active config changed to: ${config.name}`);
  return true;
}

// 現在のテーブルデータをアクティブなConfigurationに保存
export function saveCurrentToActiveConfiguration(options: SaveConfigurationOptions = {}): void {
  // Loading stores the incoming project before replacing the editor tables.
  // An autosave here would copy the previous lens, fields and sources into it.
  if (w.__cooptFileLoadInProgress) return;
  cfgLog('🔵 [Configuration] Saving current table data to active configuration...');
  
  let systemConfig = loadSystemConfigurations();
  let activeConfig = systemConfig.configurations.find(c => idsEqual(c?.id, systemConfig.activeConfigId));
  
  if (!activeConfig) {
    console.error('❌ [Configuration] Active config not found');
    return;
  }
  
  // 各テーブルからデータを取得
  // Source/Field tables edit the currently selected named sets in this config.
  normalizeLensSectionAnalysisInputs(activeConfig);
  try {
    const globalSource = w.tableSource?.getData?.();
    if (Array.isArray(globalSource)) {
      storageSetItem('sourceTableData', JSON.stringify(globalSource));
      const activeSourceSet = activeConfig.sourceSets?.find((set) => set.id === getActiveAnalysisSetId('source', activeConfig));
      if (activeSourceSet) activeSourceSet.rows = cloneRowsForAnalysisSet(globalSource);
      activeConfig.source = cloneRowsForAnalysisSet(globalSource);
    }
  } catch (_) {}
  
  // Do not wipe object rows when this window does not host the Object table
  // (e.g. optimize/render child windows).
  const objectDataFromTable = (w.tableObject && typeof w.tableObject.getData === 'function')
    ? w.tableObject.getData()
    : null;
  if (Array.isArray(objectDataFromTable)) {
    activeConfig.object = objectDataFromTable;
    const activeFieldSet = activeConfig.fieldSets?.find((set) => set.id === getActiveAnalysisSetId('field', activeConfig));
    if (activeFieldSet) activeFieldSet.rows = cloneRowsForAnalysisSet(objectDataFromTable);
  }

  const opticalRowsFromTable = (() => {
    try {
      if (typeof w.getOpticalSystemRows === 'function') {
        const rows = w.getOpticalSystemRows(w.tableOpticalSystem);
        if (Array.isArray(rows)) return rows;
      }
    } catch (_) {}
    try {
      if (w.tableOpticalSystem && typeof w.tableOpticalSystem.getData === 'function') {
        const rows = w.tableOpticalSystem.getData();
        if (Array.isArray(rows)) return rows;
      }
    } catch (_) {}
    return [];
  })();
  activeConfig.opticalSystem = primaryTraceRows(activeConfig) ?? (opticalRowsFromTable.length ? opticalRowsFromTable : activeConfig.opticalSystem);

  // Merit/Requirements are global. Preserve the current persisted values when the
  // current window does not host those editors (e.g. optimize/render child windows).
  if (w.meritFunctionEditor && typeof w.meritFunctionEditor.getData === 'function') {
    const meritRows = w.meritFunctionEditor.getData();
    if (Array.isArray(meritRows)) {
      systemConfig.meritFunction = meritRows;
    }
  }

  if (w.systemRequirementsEditor && typeof w.systemRequirementsEditor.getData === 'function') {
    const requirementRows = w.systemRequirementsEditor.getData();
    if (Array.isArray(requirementRows)) {
      systemConfig.systemRequirements = requirementRows;
    }
  }
  
  // System Data を保存（localStorageとconfigの両方）
  const refFLInput = document.getElementById('reference-focal-length') as HTMLInputElement | null;
  if (!activeConfig.systemData) {
    activeConfig.systemData = {};
  }
  if (refFLInput) activeConfig.systemData.referenceFocalLength = refFLInput.value;
  if (options.updateRunSettings) {
    systemConfig.optimizationRules = {
      ...systemConfig.optimizationRules, runSettings: options.updateRunSettings,
    };
  }
  
  // localStorageにも保存
  saveSystemDataProjection(activeConfig.systemData);
  
  // メタデータ更新
  activeConfig.metadata.modified = new Date().toISOString();
  
  saveSystemConfigurations(systemConfig);
}

// The lens editor may remount Tabulator while opening a project. Its
// renderer does not exist until tableBuilt, even though replaceData does.
export async function waitForLensTableBuild(table: any): Promise<void> {
  if (!table || table.initialized !== false || table.destroyed) return;
  await new Promise<void>(resolve => {
    const ready = () => {
      table.off('tableBuilt', ready);
      table.off('tableDestroyed', ready);
      resolve();
    };
    table.on('tableBuilt', ready);
    table.on('tableDestroyed', ready);
  });
}

// アクティブなConfigurationのデータをlocalStorageに展開（各テーブル用）
export async function loadActiveConfigurationToTables(options: LoadConfigurationOptions = {}): Promise<void> {
  const systemConfig = loadSystemConfigurations();
  // IMPORTANT: Use the active config object from this `systemConfig` instance.
  // Calling getActiveConfiguration() would reload from localStorage and return a different object,
  // so in-place mutations (e.g. auto-assigning blockId) would not persist when saving.
  const activeConfig = systemConfig.configurations.find(c => idsEqual(c?.id, systemConfig.activeConfigId)) || systemConfig.configurations[0];
  
  if (!activeConfig) {
    console.error('❌ [Configuration] No active config found');
    return;
  }

  normalizeLensSectionAnalysisInputs(activeConfig);
  const activeSourceSet = activeConfig.sourceSets?.find((set) => set.id === getActiveAnalysisSetId('source', activeConfig))
    ?? activeConfig.sourceSets?.[0];
  const activeFieldSet = activeConfig.fieldSets?.find((set) => set.id === getActiveAnalysisSetId('field', activeConfig))
    ?? activeConfig.fieldSets?.[0];
  const activeSourceRows = cloneRowsForAnalysisSet(activeSourceSet?.rows ?? activeConfig.source);
  const activeFieldRows = cloneRowsForAnalysisSet(activeFieldSet?.rows ?? activeConfig.object);
  const effectiveOpticalSystem = primaryTraceRows(activeConfig) ?? activeConfig.opticalSystem;
  // 各テーブルのlocalStorageに書き込み
  // Project the currently edited named sets into the legacy Source/Field tables.
  // Old configurations have one synthesized default set, so their behavior is unchanged.
  try {
    storageSetItem('sourceTableData', JSON.stringify(activeSourceRows));
  } catch (_) {}
  storageSetItem('objectTableData', JSON.stringify(activeFieldRows));
  if (effectiveOpticalSystem) {
    storageSetItem('OpticalSystemTableData', JSON.stringify(effectiveOpticalSystem));
  }
  
  // Merit Function はグローバルから読み込み
  if (systemConfig.meritFunction) {
    storageSetItem('meritFunctionData', JSON.stringify(systemConfig.meritFunction));
  }

  // System Requirements are global. Do not let an empty global array wipe an existing
  // persisted table cache during startup before migration/editor initialization completes.
  if (Array.isArray(systemConfig.systemRequirements) && systemConfig.systemRequirements.length > 0) {
    storageSetItem('systemRequirementsData', JSON.stringify(systemConfig.systemRequirements));
  } else {
    try {
      const persistedRequirements = tryLoadPersistedSystemRequirementsTableData();
      if (!Array.isArray(persistedRequirements)) {
        storageSetItem('systemRequirementsData', JSON.stringify([]));
      }
    } catch (_) {
      storageSetItem('systemRequirementsData', JSON.stringify([]));
    }
  }
  
  // System Data をlocalStorageに保存（リロード後も復元できるように）
  if (activeConfig.systemData) {
    saveSystemDataProjection(activeConfig.systemData);
  } else {
    saveSystemDataProjection({ referenceFocalLength: '' });
  }

  // Optional: apply to already-initialized UI (avoids full reload)
  if (options && options.applyToUI) {
    const suppressOpticalSystemDataChanged = (enabled: boolean): void => {
      const key = '__suppressOpticalSystemDataChangedDepth';
      const depth = Number(w[key] || 0);
      if (enabled) {
        w[key] = depth + 1;
        w.__suppressOpticalSystemDataChanged = true;
        return;
      }
      const next = Math.max(0, depth - 1);
      w[key] = next;
      w.__suppressOpticalSystemDataChanged = next > 0;
    };

    const applyTableData = async (table: any, data: any[]): Promise<void> => {
      if (!table || !Array.isArray(data)) {
        return;
      }
      const isOpticalSystemTable = table === w.tableOpticalSystem;
      if (isOpticalSystemTable && table.initialized === false) await waitForLensTableBuild(table);
      if (isOpticalSystemTable && (table.destroyed || table !== w.tableOpticalSystem)) return;
      try {
        if (typeof table.blockRedraw === 'function') table.blockRedraw();

        const shouldSuppress = !!(options && options.suppressOpticalSystemDataChanged && isOpticalSystemTable);
        if (shouldSuppress) {
          suppressOpticalSystemDataChanged(true);
        }

        if (typeof table.replaceData === 'function') {
          await table.replaceData(data);
        } else if (typeof table.setData === 'function') {
          await table.setData(data);
        }

        if (typeof table.redraw === 'function') table.redraw(true);
      } catch (e) {
        cfgWarn('⚠️ [Configuration] Failed to apply table data:', e);
      } finally {
        if (table === w.tableOpticalSystem) {
          // Release on next tick so async Tabulator events (dataChanged) are still suppressed.
          setTimeout(() => suppressOpticalSystemDataChanged(false), 0);
        }
        if (typeof table.restoreRedraw === 'function') table.restoreRedraw();
      }
    };

    // Update tabulator tables if present
    await applyTableData(w.tableSource, activeSourceRows);
    await applyTableData(w.tableObject, activeFieldRows);
    await applyTableData(w.tableOpticalSystem, effectiveOpticalSystem || []);

    // Update system data input (reference focal length)
    try {
      const refFLInput = document.getElementById('reference-focal-length') as HTMLInputElement | null;
      if (refFLInput) {
        refFLInput.value = activeConfig.systemData?.referenceFocalLength?.toString() ?? '';
      }
    } catch (_) {}
  }
  
  cfgLog(`✅ [Configuration] Loaded: ${activeConfig.name}`);
}

// 新しいConfigurationを追加
export function addConfiguration(name: string): number {
  const systemConfig = loadSystemConfigurations();
  
  // 新しいID生成（最大ID + 1）
  const maxId = Math.max(...systemConfig.configurations.map(c => Number(c.id) || 0), 0);
  const newId = maxId + 1;
  
  const newConfig = createDefaultConfiguration(newId, name);
  
  // 現在のアクティブなConfigurationのデータをコピー
  const activeConfig = getActiveConfiguration();
  if (activeConfig) {
    newConfig.opticalSurfaces = structuredClone(activeConfig.opticalSurfaces ?? []);
    newConfig.subsystemConnections = structuredClone(activeConfig.subsystemConnections ?? []);
    newConfig.subsystemRouting = activeConfig.subsystemRouting;
    newConfig.assemblyRoutingMode = activeConfig.assemblyRoutingMode;
    if (activeConfig.opticalSubsystems) newConfig.opticalSubsystems = structuredClone(activeConfig.opticalSubsystems);
    if (activeConfig.discreteGroups) newConfig.discreteGroups = structuredClone(activeConfig.discreteGroups);
    if (activeConfig.discreteSearch) newConfig.discreteSearch = structuredClone(activeConfig.discreteSearch);
    if (activeConfig.interferometerPrescription) {
      newConfig.interferometerPrescription = structuredClone(activeConfig.interferometerPrescription);
    }
    if (activeConfig.importedSourceSpectrum) newConfig.importedSourceSpectrum = structuredClone(activeConfig.importedSourceSpectrum);
    if (activeConfig.meridionalScanSettings) newConfig.meridionalScanSettings = structuredClone(activeConfig.meridionalScanSettings);
    newConfig.source = JSON.parse(JSON.stringify(activeConfig.source ?? []));
    newConfig.object = JSON.parse(JSON.stringify(activeConfig.object ?? []));
    newConfig.opticalSystem = JSON.parse(JSON.stringify(activeConfig.opticalSystem ?? []));
    newConfig.systemData = JSON.parse(JSON.stringify(activeConfig.systemData ?? { referenceFocalLength: '' }));
    newConfig.designConnections = JSON.parse(JSON.stringify(activeConfig.designConnections ?? []));
    newConfig.sourceSets = JSON.parse(JSON.stringify(activeConfig.sourceSets ?? []));
    newConfig.fieldSets = JSON.parse(JSON.stringify(activeConfig.fieldSets ?? []));
    if (activeConfig.lensDrawings) newConfig.lensDrawings = structuredClone(activeConfig.lensDrawings);
    if (activeConfig.physicalOptics) newConfig.physicalOptics = structuredClone(activeConfig.physicalOptics);
    newConfig.lensSectionInputs = JSON.parse(JSON.stringify(activeConfig.lensSectionInputs ?? []));
    newConfig.portRoutes = JSON.parse(JSON.stringify(activeConfig.portRoutes ?? []));
    newConfig.routeSets = JSON.parse(JSON.stringify(activeConfig.routeSets ?? []));
    if (activeConfig.meritFunction) {
      newConfig.meritFunction = JSON.parse(JSON.stringify(activeConfig.meritFunction));
    }
  }
  
  systemConfig.configurations.push(newConfig);
  saveSystemConfigurations(systemConfig);
  
  cfgLog(`✅ [Configuration] Added new configuration: ${name} (ID: ${newId})`);
  return newId;
}

// Configurationを削除
export function deleteConfiguration(configId: number | string): boolean {
  const systemConfig = loadSystemConfigurations();
  
  // 最後の1つは削除不可
  if (systemConfig.configurations.length <= 1) {
    cfgWarn('⚠️ [Configuration] Cannot delete last configuration');
    return false;
  }
  
  const index = systemConfig.configurations.findIndex(c => idsEqual(c?.id, configId));
  
  if (index === -1) {
    console.error('❌ [Configuration] Config not found:', configId);
    return false;
  }
  
  const configName = systemConfig.configurations[index].name;
  systemConfig.configurations.splice(index, 1);
  
  // アクティブなConfigurationが削除された場合、最初のConfigurationをアクティブに
  if (idsEqual(systemConfig.activeConfigId, configId)) {
    systemConfig.activeConfigId = systemConfig.configurations[0].id;
    cfgLog(`🔄 [Configuration] Active config changed to: ${systemConfig.configurations[0].name}`);
  }
  
  saveSystemConfigurations(systemConfig);
  cfgLog(`✅ [Configuration] Deleted configuration: ${configName}`);
  return true;
}

// Configurationを複製
export function duplicateConfiguration(configId: number | string): number | null {
  const systemConfig = loadSystemConfigurations();
  const sourceConfig = systemConfig.configurations.find(c => c.id === configId);
  
  if (!sourceConfig) {
    console.error('❌ [Configuration] Config not found:', configId);
    return null;
  }
  
  // 新しいID生成
  const maxId = Math.max(...systemConfig.configurations.map(c => Number(c.id) || 0), 0);
  const newId = maxId + 1;
  
  // 完全なコピーを作成
  const newConfig = JSON.parse(JSON.stringify(sourceConfig)) as Configuration;
  newConfig.id = newId;
  newConfig.name = `${sourceConfig.name} (Copy)`;
  newConfig.metadata.created = new Date().toISOString();
  newConfig.metadata.modified = new Date().toISOString();
  
  systemConfig.configurations.push(newConfig);
  saveSystemConfigurations(systemConfig);
  
  cfgLog(`✅ [Configuration] Duplicated configuration: ${newConfig.name} (ID: ${newId})`);
  return newId;
}

// Configuration名を変更
export function renameConfiguration(configId: number | string, newName: string): boolean {
  const systemConfig = loadSystemConfigurations();
  const config = systemConfig.configurations.find(c => c.id === configId);
  
  if (!config) {
    console.error('❌ [Configuration] Config not found:', configId);
    return false;
  }
  
  const oldName = config.name;
  config.name = newName;
  config.metadata.modified = new Date().toISOString();
  
  saveSystemConfigurations(systemConfig);
  cfgLog(`✅ [Configuration] Renamed: ${oldName} → ${newName}`);
  return true;
}

// Configurationの並び順を変更
export function reorderConfiguration(
  configId: number | string,
  targetConfigId: number | string,
  position: 'before' | 'after'
): boolean {
  const systemConfig = loadSystemConfigurations();
  const configs = Array.isArray(systemConfig.configurations) ? systemConfig.configurations : [];

  if (configs.length < 2) {
    return false;
  }

  const fromIndex = configs.findIndex(c => idsEqual(c?.id, configId));
  const targetIndex = configs.findIndex(c => idsEqual(c?.id, targetConfigId));

  if (fromIndex === -1 || targetIndex === -1 || fromIndex === targetIndex) {
    return false;
  }

  const reordered = configs.slice();
  const [moved] = reordered.splice(fromIndex, 1);
  if (!moved) {
    return false;
  }

  let insertIndex = targetIndex;
  if (position === 'after') insertIndex += 1;
  if (fromIndex < insertIndex) insertIndex -= 1;
  insertIndex = Math.max(0, Math.min(reordered.length, insertIndex));

  reordered.splice(insertIndex, 0, moved);
  systemConfig.configurations = reordered;
  saveSystemConfigurations(systemConfig);

  cfgLog(`✅ [Configuration] Reordered: ${String(configId)} ${position} ${String(targetConfigId)}`);
  return true;
}

// 全Configuration一覧を取得（テーブル表示用）
export function getConfigurationList(): ConfigurationListItem[] {
  const systemConfig = loadSystemConfigurations();
  return systemConfig.configurations.map(c => ({
    id: c.id,
    name: c.name,
    active: idsEqual(c.id, systemConfig.activeConfigId),
    created: c.metadata.created,
    modified: c.metadata.modified,
    locked: c.metadata.locked
  }));
}

// グローバルにエクスポート
if (typeof window !== 'undefined') {
  w.ConfigurationManager = {
    // The scripts in legacy analysis popups run outside the module graph.
    readObjectTable: () => storageGetItem('objectTableData'),
    loadSystemConfigurations,
    saveSystemConfigurations,
    getActiveConfiguration,
    getActiveConfigId,
    setActiveConfiguration,
    saveCurrentToActiveConfiguration,
    loadActiveConfigurationToTables,
    addConfiguration,
    deleteConfiguration,
    duplicateConfiguration,
    reorderConfiguration,
    renameConfiguration,
    getConfigurationList
  };
}
