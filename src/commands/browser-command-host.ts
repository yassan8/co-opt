import { InspectorManager } from '../../ui/editors/merit-function-inspector.ts';
import { createSequentialPrescription, sequentialTraceRows, primaryTraceRows } from '../../data/optical-subsystems';
import {
  getActiveAnalysisSetId, loadActiveConfigurationToTables, loadSystemConfigurations,
  saveSystemConfigurations,
} from '../../data/table-configuration.ts';
import { getAllGlassDatabases } from '../../data/glass.ts';
import { calculateParaxialData } from '../../raytracing/core/ray-paraxial.ts';
import { getOrCreateCooptWindowSyncSenderId } from '../../core/window-facade.ts';
import { newLensDocument, type CommandPlan, type CommandRow, type CommandServices, type LensDocument } from './command-engine.ts';

const clone = <T>(value: T): T => structuredClone(value);
export const COMMAND_MODEL_EVENT = 'coopt:command-model-updated';
const current = (system: any) => system?.configurations?.find((cfg: any) => String(cfg.id) === String(system.activeConfigId)) ?? system?.configurations?.[0];
const metadata = (cfg: any) => cfg?.metadata?.commandWorkspace;
const isStop = (row: CommandRow) => row.__commandStop === true || String(row['object type'] ?? '').toLowerCase() === 'stop';
const numericFields = ['radius', 'thickness', 'semidia', 'conic', 'coef0', ...Array.from({ length: 10 }, (_, i) => `coef${i + 1}`)];
const rowFields = [...numericFields, 'material', 'surfType', 'comment', 'radiusX', 'radiusY', 'axis', 'apertureShape', 'apertureWidth', 'apertureHeight'];
function expandedRows(cfg: any): CommandRow[] {
  if (!cfg) return [];
  const sequential = cfg.opticalSubsystems?.find((group: any) => group.id === 'sequential');
  if (sequential?.source === 'rows') return clone(sequential.rows);
  return clone(primaryTraceRows(cfg) ?? cfg.opticalSystem ?? []);

}
export function readCommandDocument(): { document: LensDocument; configId: string; owned: boolean; surfaceCount: number } {
  const system = loadSystemConfigurations();
  const cfg: any = current(system);
  if (!cfg) return { document: newLensDocument(), configId: '', owned: false, surfaceCount: 0 };
  const meta = metadata(cfg);
  const rows = expandedRows(cfg);
  const systemData = clone(cfg.systemData || {});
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
  return sequentialTraceRows(document.rows);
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
  operandParameters(operand) {
    if (!InspectorManager.getAvailableOperands().includes(operand)) return undefined;
    return InspectorManager.getOperandDefinition(operand).parameters.map((p: { key: string }) => p.key);
  },
  resolveGlass: resolveCommandGlass,
  paraxial(document) {
    const primary = document.source.find(row => row.primary)?.wavelength ?? document.source[0]?.wavelength ?? 0.5875618;
    return calculateParaxialData(toTracingRows(document), Number(primary));
  },
};
function sequentialOnly(cfg: any): void {
  if (cfg.opticalSurfaces?.length || cfg.designConnections?.length || cfg.subsystemConnections?.length || cfg.opticalSubsystems?.length > 1) {
    throw new Error('この構成は組立系です。LEN NEW で順次系を作成するか、対象のレンズ区間をGUIから編集してください。組立接続は変更していません。');
  }
  for (const row of expandedRows(cfg)) {
    if (!['spherical', 'aspheric even', 'aspheric odd', 'toric', ''].includes(String(row.surfType || '').toLowerCase()) || ['Paraxial', 'ThinLens'].includes(String(row.elementKind)) || row._thinLensFocalLengthY !== undefined || row._thinLensFocalLengthX !== undefined || row._thinLensFocalLength !== undefined || row.__cooptCombinedPower !== undefined) {
      throw new Error('特殊面・座標変換・理想レンズを含む構成は面コピーに変換できません。元のGUIで編集してください。');
    }
  }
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
      if (key.startsWith('coef') && Number(a || 0) !== Number(b || 0)) return 'S'+i+' '+key;
      if (comparable(a, numericFields.includes(key)) !== comparable(b, numericFields.includes(key))) return 'S' + i + ' ' + key + ' (' + a + ' → ' + b + ')';
    }
    for (const key of ['higherEven', 'higherOdd']) {
      const terms = expected[i][key] ?? {}, other = actual[i][key] ?? {};
      if (Object.keys(terms).length !== Object.keys(other).length || Object.keys(terms).some(k => terms[k] !== other[k])) return 'S'+i+' '+key;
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
  const rows = primaryTraceRows(cfg) ?? expandedRows(cfg);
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
  window.dispatchEvent(new CustomEvent('coopt:system-configurations-updated'));
  window.dispatchEvent(new CustomEvent(COMMAND_MODEL_EVENT));
  const system = loadSystemConfigurations(); const cfg = current(system);
  const rows = primaryTraceRows(cfg) ?? expandedRows(cfg);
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
        id: newId, name: plan.document.title, schemaVersion: '0.2', opticalSystem: [], source: [], object: [], systemData: {},
        metadata: { created: new Date().toISOString(), modified: new Date().toISOString(), locked: false },
      };
      system.configurations.push(cfg); system.activeConfigId = newId;
    }
    const previousDoc = readCommandDocument().document;
    const own = !!metadata(cfg) || plan.newLens || plan.duplicate;
    const geometryChanged = !matchingRows(previousDoc.rows, plan.document.rows) || previousDoc.rows.some((row, i) => !!row.__commandParaxialFocus !== !!plan.document.rows[i]?.__commandParaxialFocus);
    if (plan.newLens || plan.duplicate || geometryChanged) {
      if (!plan.newLens && !plan.duplicate && (cfg.opticalSurfaces?.length || cfg.opticalSubsystems?.some((g: any) => g.id !== 'sequential'))) {
        throw new Error('この構成の面は、対象の光学系を選んでLDEで編集してください。');
      }
      const group = createSequentialPrescription(clone(plan.document.rows));
      cfg.opticalSubsystems = [group];
      cfg.opticalSystem = toTracingRows(plan.document);
      if (own) cfg.metadata.commandWorkspace = { version: 1 };
    }
    cfg.name = plan.document.title;
    cfg.source = clone(plan.document.source); cfg.object = clone(plan.document.fields); cfg.systemData = clone(plan.document.systemData);
    cfg.sourceSets ||= [{ id: 'source-default', label: 'Default source', rows: clone(cfg.source) }];
    cfg.fieldSets ||= [{ id: 'field-default', label: 'Default field', rows: clone(cfg.object) }];
    for (const [kind, rows] of [['source', cfg.source], ['field', cfg.object]] as const) {
      const key = kind === 'source' ? 'sourceSets' : 'fieldSets';
      const activeSetId = getActiveAnalysisSetId(kind, cfg);
      const set = cfg[key]?.find((entry: any) => entry.id === activeSetId);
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
  const mirror = cfg.opticalSurfaces?.find((b: any) => b.id === 'measurement-mirror');
  const reference = cfg.opticalSurfaces?.some((b: any) => b.id === 'reference-mirror');
  const source = cfg.opticalSurfaces?.find((b: any) => b.id === 'source');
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
