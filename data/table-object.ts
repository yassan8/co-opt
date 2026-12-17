import { storageGetItem, storageSetItem } from '../utils/local-storage-gateway.ts';
import { uiText } from '../src/shared/ui-language.ts';
import { primaryTraceRows } from './optical-subsystems';
import { publishInputSheet } from './analysis-input-sheet';
import type { SheetEdit } from '../src/ui/components/LensSheet';
// Typed window reference to avoid TypeScript 'as any' syntax in compiled output
declare global {
  interface Window {
    [key: string]: any;
  }
}
const w: Record<string, any> = window;
import { persistRowsToActiveAnalysisSet } from './table-configuration.ts';

// データの保存・復元用キー
const STORAGE_KEY = "objectTableData";

interface ObjectRow {
  id: number;
  enabled?: boolean;
  xHeightAngle: number | string;
  yHeightAngle: number | string;
  position: string;
  angle?: number | string;
}

interface RowWrapper {
  getData: () => ObjectRow;
  delete: () => void;
  select: () => void;
  _setSelected: (selected: boolean) => void;
}

interface CellEvent {
  getField: () => string;
  getValue: () => any;
  getRow: () => { getData: () => ObjectRow };
}

interface TableObjectAPI {
  on: (eventName: string, handler: (...args: any[]) => void) => void;
  getData: () => ObjectRow[];
  setData: (rows: ObjectRow[]) => Promise<void>;
  replaceData: (rows: ObjectRow[]) => Promise<void>;
  getDataCount: () => number;
  getRows: () => RowWrapper[];
  getSelectedRows: () => RowWrapper[];
  addRow: (row: Partial<ObjectRow>, top?: boolean, index?: number | null) => Promise<void>;
  deselectRow: () => void;
  _setColumnTitles: (xTitle: string, yTitle: string) => void;
  _applyGlobalPosition: (positionValue: string) => void;
  __cooptIsDom?: boolean;
  __cooptContainer?: HTMLElement | null;
  __cooptListenersBound?: boolean;
}

// 初期データ
const initialTableData: ObjectRow[] = [
  {
    id: 1,
    enabled: true,
    xHeightAngle: 0,
    yHeightAngle: 0,
    position: "Rectangle",
    angle: 0
  },
  {
    id: 2,
    enabled: true,
    xHeightAngle: 0,
    yHeightAngle: 5,
    position: "Rectangle",
    angle: 5
  },
  {
    id: 3,
    enabled: true,
    xHeightAngle: 0,
    yHeightAngle: 10,
    position: "Rectangle",
    angle: 10
  }
];

// ローカルストレージからデータを取得
export function loadTableData(): ObjectRow[] {
  if (typeof localStorage === 'undefined' || !localStorage) {
    return initialTableData;
  }
  const json = storageGetItem(STORAGE_KEY);
  if (json) {
    try {
      const parsed = JSON.parse(json);
      return parsed;
    } catch (e) {
      console.warn('⚠️ [TableObject] Parse error:', e);
      console.warn("保存データの読み込みに失敗しました。初期データを使用します。");
    }
  }
  return initialTableData;
}

// localStorage に実データがある場合のみ読み込む（無い場合は null）
// Migration/初期化判定に使う。デフォルト値 (initialTableData) を返さない点が重要。
export function tryLoadPersistedTableData(): ObjectRow[] | null {
  if (typeof localStorage === 'undefined' || !localStorage) {
    return null;
  }
  const json = storageGetItem(STORAGE_KEY);
  if (!json) return null;
  try {
    const parsed = JSON.parse(json);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

// テーブルデータをローカルストレージに保存
export function saveTableData(data: ObjectRow[]): void {
  if (typeof localStorage === 'undefined' || !localStorage) {
    return;
  }
  if (data && Array.isArray(data)) {
    storageSetItem(STORAGE_KEY, JSON.stringify(data));
    persistRowsToActiveAnalysisSet('field', data);
  } else {
    console.warn('⚠️ [TableObject] Invalid data, not saving:', data);
  }
}

function cloneJsonSafe<T>(value: T): T {
  try {
    return JSON.parse(JSON.stringify(value));
  } catch (_) {
    return Array.isArray(value) ? (value.slice() as T) : value;
  }
}

function persistObjectRowsToActiveConfiguration(rows: ObjectRow[]): void {
  if (!hasWindow || !Array.isArray(rows)) return;
  try {
    const cfg = typeof w.loadSystemConfigurationsFromTableConfig === 'function'
      ? w.loadSystemConfigurationsFromTableConfig()
      : (typeof w.loadSystemConfigurations === 'function' ? w.loadSystemConfigurations() : null);
    if (!cfg || !Array.isArray(cfg.configurations)) return;
    const activeId = cfg.activeConfigId;
    const active = cfg.configurations.find((c: any) => String(c?.id) === String(activeId));
    if (!active) return;
    active.object = cloneJsonSafe(rows);
    if (!active.metadata || typeof active.metadata !== 'object') active.metadata = {};
    active.metadata.modified = new Date().toISOString();
    if (typeof w.saveSystemConfigurationsFromTableConfig === 'function') {
      w.saveSystemConfigurationsFromTableConfig(cfg);
    } else if (typeof w.saveSystemConfigurations === 'function') {
      w.saveSystemConfigurations(cfg);
    }
  } catch (_) {}
}

// 行追加
export function addRow(data: ObjectRow[], newRow: ObjectRow): void {
  data.push(newRow);
}

// 行削除
export function deleteRow(data: ObjectRow[], rowId: number): void {
  const idx = data.findIndex(row => row.id === rowId);
  if (idx !== -1) data.splice(idx, 1);
}

// idを1から振り直す
export function renumberIds(data: ObjectRow[]): void {
  data.forEach((row, idx) => {
    row.id = idx + 1;
  });
}

// 初期データをローカルストレージから取得
const initialData = loadTableData();

const hasDocument = (typeof document !== 'undefined') && document && typeof document.getElementById === 'function';
const hasWindow = (typeof window !== 'undefined') && window;
let tableContainer = hasDocument ? document.getElementById('table-object') : null;
let objectRowsRenderSyncTimer: ReturnType<typeof setTimeout> | null = null;
let derivedEvaluationRefreshTimer: ReturnType<typeof setTimeout> | null = null;

// 表の構成
export let tableObject: TableObjectAPI;

const scheduleDerivedEvaluationRefresh = (): void => {
  try {
    if (derivedEvaluationRefreshTimer) clearTimeout(derivedEvaluationRefreshTimer);
  } catch (_) {}
  derivedEvaluationRefreshTimer = setTimeout(() => {
    derivedEvaluationRefreshTimer = null;
    try {
      const meritEditor = w.meritFunctionEditor;
      if (meritEditor && typeof meritEditor.calculateMerit === 'function') {
        meritEditor.calculateMerit();
      }
    } catch (_) {}
    try {
      const reqEditor = w.systemRequirementsEditor;
      if (reqEditor && typeof reqEditor.scheduleEvaluateAndUpdate === 'function') {
        reqEditor.scheduleEvaluateAndUpdate();
      }
    } catch (_) {}
  }, 0);
};

// ---- Pure DOM Object table (Tabulator-free) --------------------------------

const safeCloneRows = (rows: ObjectRow[]): ObjectRow[] => (Array.isArray(rows) ? rows.map(r => ({ ...r })) : []);

const createCellEvent = (field: string, value: any, rowData: ObjectRow): CellEvent => {
  const rowObj = {
    getData: () => ({ ...rowData }),
  };
  return {
    getField: () => field,
    getValue: () => value,
    getRow: () => rowObj,
  };
};

// A deferred field-table refresh sends the entire prescription. Honor a
// paused layout both when scheduling and if the user pauses before dispatch.
const layoutSyncPaused = () => storageGetItem('coopt.render.designIntentLiveSync') === 'false';
function scheduleRenderObjectRowsSync(): void {
  if (!hasWindow) return;
  if (objectRowsRenderSyncTimer !== null) {
    clearTimeout(objectRowsRenderSyncTimer);
    objectRowsRenderSyncTimer = null;
  }
  if (layoutSyncPaused()) return;
  objectRowsRenderSyncTimer = setTimeout(() => {
    objectRowsRenderSyncTimer = null;
    if (layoutSyncPaused()) return;
    try {
      const objectRows = tableObject && typeof tableObject.getData === 'function' ? tableObject.getData() : [];
      const token = `${Date.now()}-object-rows-sync`;
      const systemConfig = (() => {
        try {
          const cfg = typeof w.loadSystemConfigurationsFromTableConfig === 'function'
            ? w.loadSystemConfigurationsFromTableConfig()
            : (typeof w.loadSystemConfigurations === 'function' ? w.loadSystemConfigurations() : null);
          return cfg && typeof cfg === 'object' ? cloneJsonSafe(cfg) : undefined;
        } catch (_) {
          return undefined;
        }
      })();
      // A field refresh may run while the optical table is still applying an LDE edit.
      // Use the same configuration snapshot for the layout and its trace rows.
      const active = systemConfig?.configurations?.find((c: any) =>
        String(c.id) === String(systemConfig.activeConfigId));
      const opticalRows = primaryTraceRows(active) ?? w.getOpticalSystemRows?.(w.tableOpticalSystem);
      if (!Array.isArray(opticalRows) || opticalRows.length === 0) return;
      try {
        if (systemConfig && typeof systemConfig === 'object') {
          w.__cooptPendingRenderSystemConfig = systemConfig;
        }
        if (typeof w.__cooptRenderWindowRedraw === 'function') {
          void Promise.resolve(w.__cooptRenderWindowRedraw(opticalRows, token, objectRows));
        }
      } catch (_) {}
      try {
        const popup = w.popup3DWindow;
        if (popup && !popup.closed && typeof popup.__cooptRenderWindowRedraw === 'function') {
          if (systemConfig && typeof systemConfig === 'object') {
            try {
              popup.__cooptPendingRenderSystemConfig = systemConfig;
              popup.__cooptSystemConfig = systemConfig;
              popup.__cooptPreferRuntimeSystemConfig = true;
            } catch (_) {}
          }
          void Promise.resolve(popup.__cooptRenderWindowRedraw(opticalRows, token, objectRows));
        }
      } catch (_) {}
      try {
        storageSetItem('coopt.renderSyncRequest', JSON.stringify({
          action: 'request-redraw',
          rows: opticalRows,
          objectRows,
          systemConfig,
          ts: token,
          token,
        }));
      } catch (_) {}
    } catch (_) {}
  }, 0);
}

const normalizeNumberLike = (v: any): number | string => {
  if (v === '' || v == null) return '';
  const n = Number(v);
  return Number.isFinite(n) ? n : v;
};

const IMAGE_HEIGHT_INTERNAL_FIELDS = [
  '__cooptImageHeightTarget',
  '__cooptImageHeightSolve',
  '__cooptOriginalPosition',
  '__cooptEffectivePosition',
  '__cooptOriginalImageHeightTarget',
  '__cooptRenderApproxImageHeight',
  '__cooptRenderApproxDebug',
  '__cooptRenderImageHeightSplit',
  '__cooptRenderImageHeightDisplayDistance',
  '__cooptImageHeightExactRender',
  '__cooptImageHeightTargetX',
  '__cooptImageHeightTargetY',
];

const normalizePositionValue = (value: any): 'Angle' | 'Rectangle' | 'ImageHeight' => {
  const compact = String(value ?? '').trim().toLowerCase().replace(/[\s_-]+/g, '');
  if (compact === 'point' || compact === 'angle' || compact === 'fieldangle') return 'Angle';
  if (compact === 'rectangle' || compact === 'heightrect' || compact === 'rect' || compact === 'height') return 'Rectangle';
  if (compact === 'imageheight' || compact === 'imageheigth') return 'ImageHeight';
  return 'Angle';
};

const clearImageHeightInternalState = (row: any): void => {
  if (!row || typeof row !== 'object') return;
  IMAGE_HEIGHT_INTERNAL_FIELDS.forEach((field) => {
    try { delete row[field]; } catch (_) { row[field] = undefined; }
  });
};

const inferColumnTitlesFromRows = (rows: ObjectRow[]): { x: string; y: string } => {
  const positions = Array.isArray(rows) ? rows.map(row => normalizePositionValue(row?.position)) : [];
  if (positions.length > 0 && positions.every(position => position === 'ImageHeight')) {
    return { x: 'X image height (mm)', y: 'Y image height (mm)' };
  }
  if (positions.length > 0 && positions.every(position => position === 'Angle')) {
    return { x: 'X angle (deg)', y: 'Y angle (deg)' };
  }
  if (positions.length > 0 && positions.every(position => position === 'Rectangle')) {
    return { x: 'X height rect (mm)', y: 'Y height rect (mm)' };
  }
  if (positions.includes('ImageHeight')) return { x: 'X image height (mm)', y: 'Y image height (mm)' };
  if (positions.includes('Rectangle')) return { x: 'X height rect (mm)', y: 'Y height rect (mm)' };
  return { x: 'X angle (deg)', y: 'Y angle (deg)' };
};

const normalizeRow = (row: Partial<ObjectRow>, fallbackId: number): ObjectRow => {
  const normalized: any = { ...row };
  normalized.id = (normalized.id === '' || normalized.id == null) ? fallbackId : Number(normalized.id);
  if (Number.isNaN(normalized.id)) normalized.id = fallbackId;
  normalized.xHeightAngle = normalizeNumberLike(normalized.xHeightAngle);
  normalized.yHeightAngle = normalizeNumberLike(normalized.yHeightAngle);
  // Spec: Position should be Angle, Rectangle, or ImageHeight. Accept UI/import label variants.
  normalized.position = normalizePositionValue(normalized.position);
  if (normalized.position !== 'ImageHeight') clearImageHeightInternalState(normalized);
  if (!('angle' in normalized)) normalized.angle = 0;
  normalized.enabled = (normalized.enabled !== false);
  return normalized as ObjectRow;
};

const createDOMTableObject = (container: HTMLElement | null, initialRows: ObjectRow[]): TableObjectAPI => {
  let data = safeCloneRows(initialRows);
  let dataRevision = 0;
  let selectedRowId: number | null = null;
  let rowWrappers: RowWrapper[] = [];
  const listeners = new Map<string, Array<(...args: any[]) => void>>();

  let xTitle = 'X value';
  let yTitle = 'Y value';

  const on = (eventName: string, handler: (...args: any[]) => void): void => {
    if (!eventName || typeof handler !== 'function') return;
    if (!listeners.has(eventName)) listeners.set(eventName, []);
    listeners.get(eventName)!.push(handler);
  };

  const emit = (eventName: string, ...args: any[]): void => {
    const handlers = listeners.get(eventName);
    if (!handlers || handlers.length === 0) return;
    handlers.forEach(fn => {
      try {
        fn(...args);
      } catch (e) {
        console.debug('⚠️ [TableObject] listener error:', e);
      }
    });
  };

  const getData = (): ObjectRow[] => safeCloneRows(data);
  const getDataCount = (): number => data.length;
  const getRows = (): RowWrapper[] => rowWrappers.slice();

  const selectRowById = (rowId: number | null): void => {
    if (selectedRowId === rowId) return;
    selectedRowId = rowId;
    rerender();
  };
  const deselectRow = () => selectRowById(null);

  const getSelectedRows = (): RowWrapper[] => {
    if (selectedRowId == null) return [];
    const w = rowWrappers.find(r => Number(r.getData().id) === Number(selectedRowId));
    return w ? [w] : [];
  };

  const setColumnTitles = (nextXTitle: string, nextYTitle: string): void => {
    if (typeof nextXTitle === 'string') xTitle = nextXTitle;
    if (typeof nextYTitle === 'string') yTitle = nextYTitle;
    rerender();
  };

  const applyGlobalPosition = (positionValue: string): void => {
    const rows = getData();
    rows.forEach(r => {
      r.position = positionValue;
      if (positionValue === 'Angle') {
        r.angle = (r.yHeightAngle === '' || r.yHeightAngle == null) ? '' : r.yHeightAngle;
      }
      if (normalizePositionValue(positionValue) !== 'ImageHeight') clearImageHeightInternalState(r);
    });
    replaceData(rows);
  };

  const moveObjectRow = (from: number, to: number): void => {
    const beforeRows = getData();
    const afterRows = safeCloneRows(beforeRows);
    const [moved] = afterRows.splice(from,1);
    afterRows.splice(to,0,moved);
    afterRows.forEach((row, index) => {
      if (row && typeof row === 'object') row.id = index + 1;
    });

    try {
      if (w.undoHistory && w.ReorderTableRowsCommand && !w.undoHistory.isExecuting) {
        const cmd = new w.ReorderTableRowsCommand('object', beforeRows, afterRows);
        w.undoHistory.record(cmd);
      }
    } catch (_) {}

    data = safeCloneRows(afterRows).map((row, index) => normalizeRow(row, index + 1));
    selectedRowId = afterRows[to].id;
    rerender();
    saveTableData(getData());
    emit('dataChanged');
  };

  const applyEdits = (edits: SheetEdit[]) => {
    const changed: CellEvent[] = [];
    for (const {r,c,value} of edits) {
      const row = data[r];
      const field = (['enabled','xHeightAngle','yHeightAngle','position'] as const)[c];
      const oldValue = row[field];
      if (field === 'enabled') row.enabled = value === '1';
      else if (field === 'position') {
        row.position = value;
        if (value !== 'ImageHeight') clearImageHeightInternalState(row);
      } else row[field] = normalizeNumberLike(value);
      if (row.position === 'Angle' && (field === 'position' || field === 'yHeightAngle')) row.angle = row.yHeightAngle;
      if (oldValue === row[field]) continue;
      const cfg = w.getActiveConfiguration?.();
      if (cfg && w.SetObjectFieldCommand && w.undoHistory && !w.undoHistory.isExecuting)
        w.undoHistory.record(new w.SetObjectFieldCommand(cfg.id,row.id,field,oldValue,row[field]));
      changed.push(createCellEvent(field,row[field],row));
    }
    saveTableData(getData());
    rerender();
    for (const event of changed) emit('cellEdited',event);
    emit('dataChanged');
  };
  const positionLabel = (value: string) => uiText(value === 'Rectangle' ? 'Height Rect' : value === 'ImageHeight' ? 'Image Height' : value);

  const rerender = (): void => {
    if (!container) return;
    data = data.map((row,i)=>normalizeRow(row,i+1));
    rowWrappers = data.map(rowData=>({
      getData: () => ({...rowData}),
      delete: () => {
        const index = data.findIndex(r => Number(r.id) === Number(rowData.id));
        if (index !== -1) {
          const deletedRow = JSON.parse(JSON.stringify(rowData));
          data.splice(index, 1);
          renumberIds(data);
          if (Number(selectedRowId) === Number(rowData.id)) selectedRowId = null;
          rerender();
          saveTableData(getData());

          // Record undo
          try {
            if (w.undoHistory && w.DeleteRowCommand && !w.undoHistory.isExecuting) {
              const cmd = new w.DeleteRowCommand('object', deletedRow, index);
              w.undoHistory.record(cmd);
            }
          } catch (e) {
          }

          emit('rowDeleted');
          emit('dataChanged');
        }
      },
      select: () => selectRowById(rowData.id),
      _setSelected: (selected:boolean) => {
        if (selected) selectRowById(rowData.id);
        else if (selectedRowId === rowData.id) deselectRow();
      },
    }));
    publishInputSheet(container,{
      dataRevision,
      caption:uiText('Field'), headings:['On',xTitle,yTitle,'Position'], rowHeading:'Field',
      cells:data.map(row=>[
        {value:row.enabled===false?'0':'1',toggle:'checkbox',choices:['0','1']},
        {value:String(row.xHeightAngle ?? ''),numeric:true},
        {value:String(row.yHeightAngle ?? ''),numeric:true},
        {value:row.position,display:positionLabel(row.position),choices:['Angle','Rectangle','ImageHeight'],choiceLabel:positionLabel},
      ]),
      rowLabels:data.map(row=>String(row.id)), selectedRow:data.findIndex(row=>row.id===selectedRowId),
      onSelectRow:index=>{selectRowById(data[index].id);emit('rowClick',new Event('rowClick'),rowWrappers[index]);},
      apply:applyEdits, onMoveRow:moveObjectRow,
    });
  };

  const replaceData = (rows: ObjectRow[]): Promise<void> => {
    const next = safeCloneRows(rows).map((row,i)=>normalizeRow(row,i+1));
    renumberIds(next);
    const fields = (['id', 'xHeightAngle', 'yHeightAngle', 'position', 'enabled'] as const);
    if (next.length!==data.length || next.some((row,i)=>fields.some(key=>row[key]!==data[i][key]))) dataRevision++;
    data = next;
    const titles = inferColumnTitlesFromRows(data);
    xTitle = titles.x;
    yTitle = titles.y;
    rerender();
    saveTableData(getData());
    emit('dataChanged');
    return Promise.resolve();
  };

  const setData = (rows: ObjectRow[]): Promise<void> => replaceData(rows);

  const addRowAt = (row: Partial<ObjectRow>, _top: boolean = false, index: number | null = null): Promise<void> => {
    const insertIndex = (typeof index === 'number' && index >= 0) ? index : data.length;
    const next = normalizeRow(row, data.length + 1);
    data.splice(insertIndex, 0, next);
    renumberIds(data);
    rerender();
    saveTableData(getData());
    
    // Record undo
    try {
      if (w.undoHistory && w.AddRowCommand && !w.undoHistory.isExecuting) {
        const cmd = new w.AddRowCommand('object', JSON.parse(JSON.stringify(next)), insertIndex);
        w.undoHistory.record(cmd);
      }
    } catch (e) {
    }
    
    emit('rowAdded');
    emit('dataChanged');
    return Promise.resolve();
  };

  const initialTitles = inferColumnTitlesFromRows(data.map((row, index) => normalizeRow(row, index + 1)));
  xTitle = initialTitles.x;
  yTitle = initialTitles.y;

  // Initial render
  rerender();

  return {
    on,
    getData,
    setData,
    replaceData,
    getDataCount,
    getRows,
    getSelectedRows,
    addRow: addRowAt,
    deselectRow,
    _setColumnTitles: setColumnTitles,
    _applyGlobalPosition: applyGlobalPosition,
  };
};

const createNoopObjectTable = (initialRows: ObjectRow[]): TableObjectAPI => {
  let data = safeCloneRows(initialRows).map((row, index) => normalizeRow(row, index + 1));
  const listeners = new Map<string, Array<(...args: any[]) => void>>();
  const on = (eventName: string, handler: (...args: any[]) => void): void => {
    if (!eventName || typeof handler !== 'function') return;
    if (!listeners.has(eventName)) listeners.set(eventName, []);
    listeners.get(eventName)!.push(handler);
  };
  const emit = (eventName: string, ...args: any[]): void => {
    const handlers = listeners.get(eventName);
    if (!handlers) return;
    handlers.forEach(fn => { try { fn(...args); } catch (_) {} });
  };
  const getData = (): ObjectRow[] => safeCloneRows(data);
  const replaceData = (rows: ObjectRow[]): Promise<void> => { data = safeCloneRows(rows).map((row, index) => normalizeRow(row, index + 1)); emit('dataChanged'); return Promise.resolve(); };
  return {
    on,
    getData,
    setData: replaceData,
    replaceData,
    getDataCount: () => data.length,
    getRows: () => [],
    getSelectedRows: () => [],
    addRow: () => Promise.resolve(),
    deselectRow: () => {},
    _setColumnTitles: () => {},
    _applyGlobalPosition: () => {},
  };
};

tableObject = tableContainer
  ? createDOMTableObject(tableContainer, initialData)
  : createNoopObjectTable(initialData);
tableObject.__cooptIsDom = !!tableContainer;
tableObject.__cooptContainer = tableContainer;

if (hasWindow) {
  w.tableObject = tableObject;
  w.objectTabulator = tableObject; // legacy name
  w.objectTable = tableObject;
}

if (tableContainer) {
  // Back-compat: some code probes the element for .tabulator
  (tableContainer as any).tabulator = tableObject;
}

const attachObjectTableListeners = (): void => {
  if (!tableObject || typeof tableObject.on !== 'function') return;
  if (tableObject.__cooptListenersBound) return;
  tableObject.__cooptListenersBound = true;

  tableObject.on("dataChanged", function() {
    updatePSFObjectSelectIfAvailable();
    updateWavefrontObjectOptionsIfAvailable();
    scheduleDerivedEvaluationRefresh();
    scheduleRenderObjectRowsSync();
  });

  tableObject.on("rowAdded", function() {
    updatePSFObjectSelectIfAvailable();
    updateWavefrontObjectOptionsIfAvailable();
    scheduleDerivedEvaluationRefresh();
  });

  tableObject.on("rowDeleted", function() {
    updatePSFObjectSelectIfAvailable();
    updateWavefrontObjectOptionsIfAvailable();
    scheduleDerivedEvaluationRefresh();
  });

  tableObject.on("cellEdited", function() {
    updatePSFObjectSelectIfAvailable();
    updateWavefrontObjectOptionsIfAvailable();
    recalculateAutoSemiDiaIfAvailable();
    scheduleDerivedEvaluationRefresh();
  });
};

const bindObjectControls = (): void => {
  if (!hasDocument) return;
  const addObjectBtn = document.getElementById("add-object-btn");
  if (addObjectBtn && (addObjectBtn as any).dataset.cooptBound !== '1') {
    (addObjectBtn as any).dataset.cooptBound = '1';
    addObjectBtn.addEventListener("click", function(){
      if (!tableObject || typeof tableObject.addRow !== 'function') return;

      const selectedRows = (typeof tableObject.getSelectedRows === 'function') ? tableObject.getSelectedRows() : [];
      let insertIndex = (typeof tableObject.getDataCount === 'function') ? tableObject.getDataCount() : 0;
      if (selectedRows.length > 0 && typeof tableObject.getRows === 'function') {
        const selectedRow = selectedRows[0];
        insertIndex = tableObject.getRows().indexOf(selectedRow) + 1;
        if (!Number.isFinite(insertIndex) || insertIndex < 0) insertIndex = (typeof tableObject.getDataCount === 'function') ? tableObject.getDataCount() : 0;
      }

      Promise.resolve(tableObject.addRow({
        id: (typeof tableObject.getDataCount === 'function') ? (tableObject.getDataCount() + 1) : 1,
        enabled: true,
        xHeightAngle: "",
        yHeightAngle: "",
        position: "Angle"
      }, false, insertIndex)).catch(() => {});
    });
  }

  const deleteObjectBtn = document.getElementById("delete-object-btn");
  if (deleteObjectBtn && (deleteObjectBtn as any).dataset.cooptBound !== '1') {
    (deleteObjectBtn as any).dataset.cooptBound = '1';
    deleteObjectBtn.addEventListener("click", function(){
      if (!tableObject || typeof tableObject.getSelectedRows !== 'function') return;
      const selectedRows = tableObject.getSelectedRows();
      if (selectedRows.length > 0 && selectedRows[0] && typeof selectedRows[0].delete === 'function') {
        selectedRows[0].delete();
      } else {
        alert("削除する行を選択してください。");
      }
    });
  }

  const objectAngleBtn = document.getElementById("object-angle-btn");
  if (objectAngleBtn && (objectAngleBtn as any).dataset.cooptBound !== '1') {
    (objectAngleBtn as any).dataset.cooptBound = '1';
    objectAngleBtn.addEventListener("click", setAngleTitles);
  }
  const objectHeightRectBtn = document.getElementById("object-height-rect-btn");
  if (objectHeightRectBtn && (objectHeightRectBtn as any).dataset.cooptBound !== '1') {
    (objectHeightRectBtn as any).dataset.cooptBound = '1';
    objectHeightRectBtn.addEventListener("click", setHeightRectTitles);
  }
  const objectImageHeightBtn = document.getElementById("object-image-height-btn");
  if (objectImageHeightBtn && (objectImageHeightBtn as any).dataset.cooptBound !== '1') {
    (objectImageHeightBtn as any).dataset.cooptBound = '1';
    objectImageHeightBtn.addEventListener("click", setImageHeightTitles);
  }

  try {
    const firstRow = (typeof tableObject?.getData === 'function' ? tableObject.getData() : [])?.[0];
    const position = String(firstRow?.position ?? '').toLowerCase();
    updateObjectModeButtons(position.includes('imageheight') ? 'image-height' : position.includes('rect') ? 'height-rect' : 'angle');
  } catch (_) {
    updateObjectModeButtons('angle');
  }
};

// タイトル変更用関数
function updateObjectModeButtons(mode: 'angle' | 'height-rect' | 'image-height'): void {
  const entries: Array<[string, typeof mode]> = [
    ['object-angle-btn', 'angle'],
    ['object-height-rect-btn', 'height-rect'],
    ['object-image-height-btn', 'image-height'],
  ];
  entries.forEach(([id, value]) => {
    const button = document.getElementById(id);
    if (!button) return;
    const active = value === mode;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-pressed', active ? 'true' : 'false');
  });
}

function setAngleTitles(): void {
  if (!tableObject) return;
  updateObjectModeButtons('angle');
  try {
    if (typeof tableObject._setColumnTitles === 'function') {
      tableObject._setColumnTitles('X angle (deg)', 'Y angle (deg)');
    }
    if (typeof tableObject._applyGlobalPosition === 'function') {
      tableObject._applyGlobalPosition('Angle');
    }
  } catch (_) {}
}

function setHeightRectTitles(): void {
  if (!tableObject) return;
  updateObjectModeButtons('height-rect');
  try {
    if (typeof tableObject._setColumnTitles === 'function') {
      tableObject._setColumnTitles('X height rect (mm)', 'Y height rect (mm)');
    }
    if (typeof tableObject._applyGlobalPosition === 'function') {
      tableObject._applyGlobalPosition('Rectangle');
    }
  } catch (_) {}
}

function setImageHeightTitles(): void {
  if (!tableObject) return;
  updateObjectModeButtons('image-height');
  try {
    if (typeof tableObject._setColumnTitles === 'function') {
      tableObject._setColumnTitles('X image height (mm)', 'Y image height (mm)');
    }
    if (typeof tableObject._applyGlobalPosition === 'function') {
      tableObject._applyGlobalPosition('ImageHeight');
    }
  } catch (_) {}
}

// PSF選択肢更新機能
function updatePSFObjectSelectIfAvailable(): void {
  // main.jsでPSF機能が利用可能かチェック
  if (typeof w.updatePSFObjectSelect === 'function') {
    w.updatePSFObjectSelect();
  }
}

attachObjectTableListeners();

/**
 * 波面収差図のObject選択オプションを更新（安全版）
 */
function updateWavefrontObjectOptionsIfAvailable(): void {
  try {
    if (typeof w.updateWavefrontObjectSelect === 'function') {
      w.updateWavefrontObjectSelect();
    }
  } catch (error) {
    console.debug('波面収差図Object選択更新スキップ（関数未定義）');
  }
}

/**
 * Object編集後に必要な自動計算のみ再実行する。
 * Design Intent aperture は明示的な Auto-set apertures 操作でのみ更新する。
 */
function recalculateAutoSemiDiaIfAvailable(): void {
  setTimeout(() => {
    try {
      if (typeof (w as any).scheduleAutoImageSemiDiaFromChiefRays === 'function') {
        (w as any).scheduleAutoImageSemiDiaFromChiefRays(180);
      } else if (typeof w.calculateImageSemiDiaFromChiefRays === 'function') {
        w.calculateImageSemiDiaFromChiefRays();
      }
    } catch (error: any) {
      console.debug('Semi Dia自動計算スキップ:', error.message);
    }
  }, 0);
}

bindObjectControls();

export function mountTableObjectIfReady(): boolean {
  if (!hasDocument) return false;
  tableContainer = document.getElementById('table-object');
  if (!tableContainer) return false;
  if (tableObject && tableObject.__cooptIsDom && tableObject.__cooptContainer === tableContainer) {
    bindObjectControls();
    attachObjectTableListeners();
    return true;
  }
  const rows = (tableObject && typeof tableObject.getData === 'function') ? tableObject.getData() : safeCloneRows(initialData);
  tableObject = createDOMTableObject(tableContainer, rows);
  tableObject.__cooptIsDom = true;
  tableObject.__cooptContainer = tableContainer;
  try { (tableContainer as any).tabulator = tableObject; } catch (_) {}
  if (hasWindow) {
    w.tableObject = tableObject;
    w.objectTabulator = tableObject;
    w.objectTable = tableObject;
  }
  attachObjectTableListeners();
  bindObjectControls();
  return true;
}

if (hasDocument && !tableContainer && hasWindow) {
  window.addEventListener('coopt:react-mounted', () => {
    try { mountTableObjectIfReady(); } catch (_) {}
  }, { once: true });
  setTimeout(() => {
    try { mountTableObjectIfReady(); } catch (_) {}
  }, 0);
}
