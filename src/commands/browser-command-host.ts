import {
  expandBlocksToOpticalSystemRows, isPhysicalBlockType, validateBlocksConfiguration,
} from '../../data/block-schema.ts';
import {
  getActiveAnalysisSetId, loadActiveConfigurationToTables, loadSystemConfigurations,
  saveSystemConfigurations, shouldPreferImportedOpticalRows,
} from '../../data/table-configuration.ts';
import { getAllGlassDatabases } from '../../data/glass.ts';
import { calculateParaxialData } from '../../raytracing/core/ray-paraxial.ts';
import { getOrCreateCooptWindowSyncSenderId, requestRefreshBlockInspector } from '../../core/window-facade.ts';
import { blankSurface, newLensDocument, type CommandPlan, type CommandRow, type CommandServices, type LensDocument } from './command-engine.ts';

const clone = <T>(value: T): T => structuredClone(value);
export const COMMAND_MODEL_EVENT = 'coopt:command-model-updated';
const current = (system: any) => system?.configurations?.find((cfg: any) => String(cfg.id) === String(system.activeConfigId)) ?? system?.configurations?.[0];
const metadata = (cfg: any) => cfg?.metadata?.commandWorkspace;
const isStop = (row: CommandRow) => row.__commandStop === true || String(row['object type'] ?? '').toLowerCase() === 'stop';
const numericFields = ['radius', 'thickness', 'semidia', 'conic', ...Array.from({ length: 10 }, (_, i) => `coef${i + 1}`)];
const rowFields = [...numericFields, 'material', 'surfType', 'comment', 'radiusX', 'radiusY', 'axis', 'apertureShape', 'apertureWidth', 'apertureHeight'];
function expandedRows(cfg: any): CommandRow[] {
  if (!cfg) return [];
  if (shouldPreferImportedOpticalRows(cfg)) return clone(cfg.opticalSystem);
  if (cfg.blocks?.length) return expandBlocksToOpticalSystemRows(cfg.blocks).rows;
  return clone(cfg.opticalSystem || []);
}
export function readCommandDocument(): { document: LensDocument; configId: string; owned: boolean; surfaceCount: number } {
  const system = loadSystemConfigurations();
  const cfg: any = current(system);
  if (!cfg) return { document: newLensDocument(), configId: '', owned: false, surfaceCount: 0 };
  const meta = metadata(cfg);
  const proxies = new Set((cfg.blocks || []).filter((block: any) => block.metadata?.commandStopProxy).map((block: any) => block.blockId));
  const physicalRows = expandedRows(cfg);
  const rows = physicalRows.filter(row => !proxies.has(row._blockId));
  let stopEditedOutsideCommands = false;
  for (const row of rows) {
    row.apertureShape ??= row._apertureShape || 'Circular';
    if (row._apertureWidth !== undefined) row.apertureWidth ??= row._apertureWidth;
    if (row._apertureHeight !== undefined) row.apertureHeight ??= row._apertureHeight;
    if (meta?.stopBlockId && meta.stopBlockId === row._blockId) {
      row.__commandStop = true;
      const proxy = physicalRows.find(entry => entry._blockId === row._blockId + '-stop' && proxies.has(entry._blockId));
      if (proxy) row.__commandStopSemidia = Number(proxy.semidia);
      const currentRadius = Number(proxy?.semidia ?? row.semidia);
      stopEditedOutsideCommands = Number.isFinite(meta.stopSemiDiameter) && Math.abs(currentRadius - meta.stopSemiDiameter) > 1e-9;
    }
    if (meta?.focusBlockId && meta.focusBlockId === row._blockId) row.__commandParaxialFocus = true;
  }
  const systemData = clone(cfg.systemData || {});
  if (stopEditedOutsideCommands) delete systemData.entrancePupilDiameterMm;
  const sourceId = getActiveAnalysisSetId('source', cfg);
  const fieldId = getActiveAnalysisSetId('field', cfg);
  return {
    configId: String(cfg.id), owned: meta?.version === 1, surfaceCount: rows.length,
    document: {
      title: cfg.name || 'Untitled lens', rows: rows.length ? clone(rows) : newLensDocument().rows,
      source: clone(cfg.sourceSets?.find((set: any) => set.id === sourceId)?.rows ?? cfg.source ?? []),
      fields: clone(cfg.fieldSets?.find((set: any) => set.id === fieldId)?.rows ?? cfg.object ?? []),
      systemData,
    },
  };
}
/** Keep logical command surface numbers stable; an aperture at a curved surface
 * is represented by a zero-spacing stop before that surface in the tracing model. */
export function toTracingRows(document: LensDocument): CommandRow[] {
  const rows: CommandRow[] = [];
  document.rows.forEach((original, i) => {
    const row = clone(original);
    if (row['object type'] !== 'Stop' && isStop(row) && i > 0 && i < document.rows.length - 1) {
      rows.push({ ...blankSurface(), 'object type': 'Stop', semidia: row.__commandStopSemidia ?? row.semidia, thickness: 0, radius: 'INF' });
      row['object type'] = '';
    }
    delete row.__commandStop;
    rows.push(row);
  });
  return rows.map((row, i) => ({ ...row, id: i }));
}
let glassNames: Map<string, string> | undefined;
export function resolveCommandGlass(raw: string): string {
  const key = String(raw || 'AIR').trim().toUpperCase();
  if (['AIR', 'VACUUM', '0'].includes(key)) return 'AIR';
  if (key === 'MIRROR') return 'MIRROR';
  if (!glassNames) {
    glassNames = new Map();
    for (const db of getAllGlassDatabases()) for (const glass of db) {
      const name = String(glass.name);
      glassNames.set(name.toUpperCase(), name);
      if (!glassNames.has(name.replace(/[-_\s]/g, '').toUpperCase())) glassNames.set(name.replace(/[-_\s]/g, '').toUpperCase(), name);
    }
  }
  const name = glassNames.get(key) || glassNames.get(key.replace(/[-_\s]/g, ''));
  if (!name) throw new Error(`ガラスが見つかりません: ${raw}。例: N-BK7、NBK7、F2、AIR。独自ガラス定義は未対応です。`);
  return name;
}
export const browserCommandServices: CommandServices = {
  resolveGlass: resolveCommandGlass,
  paraxial(document) {
    const primary = document.source.find(row => row.primary)?.wavelength ?? document.source[0]?.wavelength ?? 0.5875618;
    return calculateParaxialData(toTracingRows(document), Number(primary));
  },
};
function sequentialOnly(cfg: any): void {
  if ((cfg.blocks || []).some((block: any) => isPhysicalBlockType(block.blockType)) || cfg.designConnections?.length || cfg.sequentialGroups?.length > 1) {
    throw new Error('この構成は組立系です。LEN NEW で順次系を作成するか、対象のレンズ区間をGUIから編集してください。組立接続は変更していません。');
  }
  if ((cfg.blocks || []).some((block: any) => /zoom/i.test(block.blockType) || block.parameters?.zoomLaw || block.parameters?.zoomLaws || block.parameters?.zoomGroup || block.parameters?.zoomRole || block.parameters?.zoomGroupProfiles || block.parameters?.zoomGroupAProfile || block.parameters?.zoomGroupBProfile || block.parameters?.zoomLinkedGroupScales)) {
    throw new Error('ズーム則を持つ構成は面コピーに変換できません。LEN NEW を使用してください。');
  }
  for (const row of expandedRows(cfg)) {
    if (!['spherical', 'aspheric even', 'aspheric odd', 'toric', ''].includes(String(row.surfType || '').toLowerCase()) || ['Paraxial', 'ThinLens'].includes(String(row._blockType)) || row._thinLensFocalLengthY !== undefined || row._thinLensFocalLengthX !== undefined || row._thinLensFocalLength !== undefined || row.__cooptCombinedPower !== undefined) {
      throw new Error('特殊面・座標変換・理想レンズを含む構成は面コピーに変換できません。元のGUIで編集してください。');
    }
  }
}
function commandBlocks(document: LensDocument, existing: any[] = []): { blocks: any[]; info: any } {
  const blocks: any[] = [];
  let stopBlockId = '', focusBlockId = '', stopSemiDiameter: number | undefined;
  const id = () => `cmd-${crypto.randomUUID()}`;
  const byId = new Map(existing.map(block => [block.blockId, block]));
  const make = (blockType: string, parameters: any, blockId = id(), extra: any = {}) => {
    const previous = byId.get(blockId);
    const block = { blockId, blockType, role: previous?.role ?? null, constraints: clone(previous?.constraints ?? {}), parameters: { ...clone(previous?.parameters ?? {}), ...parameters }, variables: clone(previous?.variables ?? {}), metadata: { ...clone(previous?.metadata ?? {}), source: 'command-workspace', ...extra } };
    for (const [key, variable] of Object.entries(block.variables) as [string, any][]) if (Object.prototype.hasOwnProperty.call(parameters, key)) variable.value = parameters[key];
    return block;
  };
  document.rows.forEach((row, i) => {
    const oldId = String(row._blockId || '');
    const blockId = oldId.startsWith('cmd-') ? oldId : id();
    if (i === 0) {
      if (!['INF', 'Infinity', '0', ''].includes(String(row.radius ?? 'INF'))) throw new Error('物面の曲率は未対応です。RDY SO INF を使用してください。');
      blocks.push(make('ObjectSurface', { objectDistanceMode: row.thickness === 'INF' ? 'INF' : 'Finite', objectDistance: row.thickness === 'INF' ? 100 : Number(row.thickness), comment: row.comment || '' }, blockId));
      return;
    }
    const parameters: any = {};
    for (const key of rowFields) if (row[key] !== undefined) parameters[key] = row[key];
    parameters.radius ??= 'INF'; parameters.thickness ??= 0;
    if (i === document.rows.length - 1) {
      delete parameters.material;
      blocks.push(make('ImageSurface', parameters, blockId)); return;
    }
    if (row['object type'] === 'Stop') {
      stopBlockId = blockId; stopSemiDiameter = Number(row.semidia) || 5;
      blocks.push(make('Stop', { semiDiameter: stopSemiDiameter, comment: row.comment || '' }, blockId));
      blocks.push(make('Gap', { thickness: row.thickness || 0, material: row.__cooptGapMaterial || row.material || 'AIR' }, blockId + '-gap'));
      return;
    }
    if (isStop(row)) {
      stopBlockId = blockId; stopSemiDiameter = Number(row.__commandStopSemidia ?? row.semidia) || 5;
      blocks.push(make('Stop', { semiDiameter: stopSemiDiameter }, `${blockId}-stop`, { commandStopProxy: true }));
    }
    if (row.__commandParaxialFocus) focusBlockId = blockId;
    const block: any = make('SingleSurface', parameters, blockId);
    const optimizeNames: Record<string, string> = { radius: 'optimizeR', thickness: 'optimizeT', material: 'optimizeMaterial', conic: 'optimizeConic', semidia: 'optimizeSemiDia', rindex: 'optimizeRI', abbe: 'optimizeAbbe' };
    for (let c = 1; c <= 10; c++) optimizeNames[`coef${c}`] = `optimizeCoef${c}`;
    for (const [key, flag] of Object.entries(optimizeNames)) if (String(row[flag]).toUpperCase() === 'V') block.variables[key] = { value: parameters[key], optimize: { mode: 'V' } };
    for (const key of ['rindex', 'abbe']) if (row[key] !== undefined) parameters[key] = row[key];
    blocks.push(block);
  });
  return { blocks, info: { version: 1, stopBlockId, focusBlockId, stopSemiDiameter } };
}
function comparable(value: any, numeric: boolean): string {
  if (value === '' || value === undefined || value === null) return numeric ? '0' : '';
  if (/^(?:inf|infinity)$/i.test(String(value)) || value === Infinity) return 'INF';
  if (numeric && Number.isFinite(Number(value))) return Number(Number(value).toPrecision(10)).toString();
  return String(value).trim().toUpperCase();
}
function rowMismatch(expected: CommandRow[], actual: CommandRow[]): string {
  if (expected.length !== actual.length) return '面数';
  for (let i = 0; i < expected.length; i++) {
    for (const key of rowFields) {
      if (key === 'semidia' && (expected[i][key] === '' || expected[i][key] === undefined)) continue;
      const a = key === 'apertureShape' ? expected[i][key] || 'Circular' : expected[i][key];
      const b = key === 'apertureShape' ? actual[i][key] || 'Circular' : actual[i][key];
      if (comparable(a, numericFields.includes(key)) !== comparable(b, numericFields.includes(key))) return 'S' + i + ' ' + key + ' (' + a + ' → ' + b + ')';
    }
    if (isStop(expected[i]) !== isStop(actual[i])) return 'S' + i + ' stop';
    if (isStop(expected[i]) && comparable(expected[i].__commandStopSemidia ?? expected[i].semidia, true) !== comparable(actual[i].__commandStopSemidia ?? actual[i].semidia, true)) return 'S' + i + ' stop radius';
  }
  return '';
}
function matchingRows(expected: CommandRow[], actual: CommandRow[]): boolean { return !rowMismatch(expected, actual); }
export function syncCommandFrame(iframe: HTMLIFrameElement): void {
  const system = loadSystemConfigurations(); const cfg = current(system);
  if (!cfg || (!metadata(cfg) && iframe.title !== 'Render')) return;
  const rows = expandedRows(cfg);
  try {
    const target = iframe.contentWindow as any;
    if (!target) return;
    target.__cooptPendingRenderSystemConfig = clone(system);
    target.__cooptPendingRenderRows = clone(rows);
    target.__cooptPendingRenderObjectRows = clone(cfg.object || []);
    target.postMessage({ action: 'request-redraw', rows, objectRows: cfg.object || [], systemConfig: clone(system), ts: Date.now() }, window.location.origin);
  } catch { /* Only same-origin analysis windows participate. */ }
}
async function refreshCommandViews(): Promise<void> {
  await loadActiveConfigurationToTables({ applyToUI: true, suppressOpticalSystemDataChanged: true });
  window.refreshConfigurationUI?.();
  requestRefreshBlockInspector();
  window.dispatchEvent(new CustomEvent('coopt:system-configurations-updated'));
  window.dispatchEvent(new CustomEvent(COMMAND_MODEL_EVENT));
  const system = loadSystemConfigurations(); const cfg = current(system);
  const rows = expandedRows(cfg);
  const objectRows = cfg?.object || [];
  const payload = { senderId: getOrCreateCooptWindowSyncSenderId(), rows, objectRows, systemConfig: clone(system), ts: Date.now() };
  // The existing renderer replays this key when a new window opens or changes view.
  // Publish the same snapshot as the explicit redraw to prevent stale design replay.
  localStorage.setItem('coopt.renderSyncRequest', JSON.stringify(payload));
  for (const iframe of Array.from(document.querySelectorAll<HTMLIFrameElement>('iframe'))) {
    try { iframe.contentWindow?.postMessage({ action: 'request-redraw', ...payload }, window.location.origin); } catch { /* Closed analysis window. */ }
  }
}
async function restoreSnapshot(system: any): Promise<void> {
  saveSystemConfigurations(clone(system));
  await refreshCommandViews();
}
export async function commitCommandPlan(plan: CommandPlan, expectedConfigId: string): Promise<void> {
  if (!plan.changed) return;
  window.__cooptFlushPendingRowsToBlocks?.();
  const before: any = clone(loadSystemConfigurations());
  let system = clone(before); let cfg: any = current(system);
  if (String(cfg?.id) !== expectedConfigId) throw new Error('実行中に構成が切り替わりました。現在の構成を確認して再実行してください。');
  const history = window.undoHistory;
  const wasExecuting = history?.isExecuting;
  if (history?.isExecuting) throw new Error('取り消し処理の完了後に再実行してください。');
  if (history) history.isExecuting = true;
  try {
    if (cfg?.metadata?.locked && !plan.newLens && !plan.duplicate) throw new Error('この構成はロックされています。DUP で編集用コピーを作成してください。');
    if (plan.newLens || plan.duplicate) {
      if (plan.duplicate && !plan.newLens) sequentialOnly(cfg);
      const newId = Math.max(0, ...system.configurations.map((entry: any) => Number(entry.id) || 0)) + 1;
      cfg = {
        id: newId, name: plan.document.title, schemaVersion: '0.2', blocks: [], opticalSystem: [], source: [], object: [], systemData: {},
        metadata: { created: new Date().toISOString(), modified: new Date().toISOString(), locked: false },
      };
      system.configurations.push(cfg); system.activeConfigId = newId;
    }
    const previousDoc = readCommandDocument().document;
    const own = !!metadata(cfg) || plan.newLens || plan.duplicate;
    const geometryChanged = !matchingRows(previousDoc.rows, plan.document.rows) || previousDoc.rows.some((row, i) => !!row.__commandParaxialFocus !== !!plan.document.rows[i]?.__commandParaxialFocus);
    if (own && (plan.newLens || plan.duplicate || geometryChanged)) {
      if (!plan.newLens && !plan.duplicate) sequentialOnly(cfg);
      const built = commandBlocks(plan.document, cfg.blocks);
      cfg.blocks = built.blocks; cfg.metadata.commandWorkspace = built.info;
      delete cfg.metadata.importRowsPreferred; delete cfg.metadata.importAnalyzeMode;
      const validation = validateBlocksConfiguration(cfg).filter(issue => issue.severity === 'fatal');
      if (validation.length) throw new Error(validation.map(issue => issue.message).join('\n'));
      const expanded = expandBlocksToOpticalSystemRows(cfg.blocks);
      if (expanded.issues.some(issue => issue.severity === 'fatal')) throw new Error(expanded.issues.map(issue => issue.message).join('\n'));
      cfg.opticalSystem = expanded.rows;
    } else if (!own && geometryChanged) {
      if (cfg.blocks?.some((block: any) => isPhysicalBlockType(block.blockType))) throw new Error('組立系の面変更は対象のレンズ区間で行ってください。LEN NEW で別の順次系を作成できます。');
      if (previousDoc.rows.length !== plan.document.rows.length || previousDoc.rows.some((row, i) => isStop(row) !== isStop(plan.document.rows[i]))) throw new Error('このブロック構成の面数・絞り位置の変更には DUP で面編集用コピーを作成してください。');
      if (shouldPreferImportedOpticalRows(cfg) || !cfg.blocks?.length) cfg.opticalSystem = clone(plan.document.rows);
      else {
        if (typeof window.__cooptSyncRowsBackToActiveBlocks !== 'function') throw new Error('設計エディタの準備中です。少し待って再実行してください。');
        window.__cooptSyncRowsBackToActiveBlocks(clone(plan.document.rows));
        system = clone(loadSystemConfigurations()); cfg = current(system);
        if (!matchingRows(plan.document.rows, expandedRows(cfg))) throw new Error('この編集は現在のブロック構成で表現できません。DUP で面編集用コピーを作成してから実行してください。');
      }
    }
    cfg.name = plan.document.title;
    cfg.source = clone(plan.document.source); cfg.object = clone(plan.document.fields); cfg.systemData = clone(plan.document.systemData);
    cfg.sourceSets ||= [{ id: 'source-default', label: 'Default source', rows: clone(cfg.source) }];
    cfg.fieldSets ||= [{ id: 'field-default', label: 'Default field', rows: clone(cfg.object) }];
    for (const [kind, rows] of [['source', cfg.source], ['field', cfg.object]] as const) {
      const key = kind === 'source' ? 'sourceSets' : 'fieldSets';
      const set = cfg[key]?.find((entry: any) => entry.id === getActiveAnalysisSetId(kind, cfg));
      if (set) set.rows = clone(rows);
    }
    cfg.metadata ||= {}; cfg.metadata.modified = new Date().toISOString();
    saveSystemConfigurations(system);
    await refreshCommandViews();
    const persisted = readCommandDocument();
    if (own && !matchingRows(plan.document.rows, persisted.document.rows)) {
      throw new Error('保存後の面データが入力内容と一致しません: ' + rowMismatch(plan.document.rows, persisted.document.rows) + '。変更を取り消しました。');
    }
    const after = clone(loadSystemConfigurations());
    if (history) history.isExecuting = wasExecuting;
    history?.record?.({
      id: `command-batch-${crypto.randomUUID()}`, description: `Commands: ${plan.commands.map(c => c.text).join('; ').slice(0, 160)}`, timestamp: Date.now(),
      execute: () => restoreSnapshot(after), undo: () => restoreSnapshot(before),
    });
  } catch (error) {
    await restoreSnapshot(before);
    throw error;
  } finally { if (history) history.isExecuting = wasExecuting; }
}
export async function runCommandUndo(redo: boolean): Promise<boolean> {
  const history = window.undoHistory;
  if (!history || history.isExecuting) throw new Error('取り消し処理の準備中です。');
  const changed = redo ? history.redo() : history.undo();
  const started = performance.now();
  while (history.isExecuting) {
    if (performance.now() - started > 10000) throw new Error('取り消し処理に時間がかかっています。画面の更新を待ってください。');
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  window.dispatchEvent(new CustomEvent(COMMAND_MODEL_EVENT));
  return changed;
}
/** Commit configuration edits through the same table/Render refresh and undo history as commands. */
export async function setMeasurementMirrorOffset(id: string, offsetUm: number) {
  window.__cooptFlushPendingRowsToBlocks?.();
  const before = clone(loadSystemConfigurations());
  const system = clone(before);
  const cfg = current(system);
  if (!cfg || String(cfg.id) !== id) throw Error('構成が切り替わりました。再実行してください。');
  if (cfg.metadata?.locked) throw Error('この構成はロックされています。');
  const history = window.undoHistory;
  if (history?.isExecuting) throw Error('先の編集が完了してから再実行してください。');
  if (!Number.isFinite(offsetUm) || Math.abs(offsetUm) > 2) throw Error('変位は −2 ～ 2 µm で入力してください。');
  const mirror = cfg.blocks?.find((b: any) => b.blockId === 'measurement-mirror');
  const reference = cfg.blocks?.some((b: any) => b.blockId === 'reference-mirror');
  const source = cfg.blocks?.find((b: any) => b.blockId === 'source');
  if (!mirror || !reference || source?.parameters?.spectralSamples !== 1) throw Error('単色マイケルソン構成を選択してください。');
  // M1 centre in the bundled equal-arm Michelson reference configuration, in mm.
  const positionZmm = 101 + offsetUm / 1000;
  mirror.parameters.positionZmm = positionZmm;
  if (mirror.variables?.positionZmm) mirror.variables.positionZmm.value = positionZmm;
  if (history) history.isExecuting = true;
  try {
    await restoreSnapshot(system);
  } catch (error) {
    await restoreSnapshot(before);
    throw error;
  } finally {
    if (history) history.isExecuting = false;
  }
  const after = clone(loadSystemConfigurations());
  history?.record?.({id:crypto.randomUUID(), description:'OFFSET M1 ' + offsetUm, timestamp:Date.now(),
    execute:()=>restoreSnapshot(after), undo:()=>restoreSnapshot(before)});
}
