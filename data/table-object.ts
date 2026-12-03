import { setUiLabel, setUiTitle } from '../src/shared/ui-language.ts';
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
  const json = localStorage.getItem(STORAGE_KEY);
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
  const json = localStorage.getItem(STORAGE_KEY);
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
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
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

function scheduleRenderObjectRowsSync(): void {
  if (!hasWindow) return;
  if (objectRowsRenderSyncTimer !== null) {
    clearTimeout(objectRowsRenderSyncTimer);
  }
  objectRowsRenderSyncTimer = setTimeout(() => {
    objectRowsRenderSyncTimer = null;
    try {
      const objectRows = tableObject && typeof tableObject.getData === 'function' ? tableObject.getData() : [];
      const opticalRows = typeof w.getOpticalSystemRows === 'function'
        ? w.getOpticalSystemRows(w.tableOpticalSystem)
        : [];
      if (!Array.isArray(opticalRows) || opticalRows.length === 0) return;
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
        localStorage.setItem('coopt.renderSyncRequest', JSON.stringify({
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
  let selectedRowId: number | null = null;
  let draggedObjectRowId: string | null = null;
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

  const deselectRow = (): void => {
    selectedRowId = null;
    rowWrappers.forEach(w => w._setSelected(false));
  };

  const selectRowById = (rowId: number): void => {
    selectedRowId = rowId;
    rowWrappers.forEach(w => w._setSelected(Number(w.getData().id) === Number(rowId)));
  };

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

  const clearDropIndicator = (rowEl: HTMLTableRowElement | null): void => {
    if (!rowEl) return;
    rowEl.style.boxShadow = '';
  };

  const moveObjectRow = (fromId: string, toId: string, position: 'before' | 'after'): void => {
    const beforeRows = getData();
    if (!Array.isArray(beforeRows) || beforeRows.length < 2) return;

    const fromIndex = beforeRows.findIndex(row => String(row?.id) === String(fromId));
    const toIndex = beforeRows.findIndex(row => String(row?.id) === String(toId));
    if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) return;

    const afterRows = beforeRows.slice();
    const [movedRow] = afterRows.splice(fromIndex, 1);
    if (!movedRow) return;

    let insertIndex = toIndex;
    if (position === 'after') insertIndex += 1;
    if (fromIndex < insertIndex) insertIndex -= 1;
    insertIndex = Math.max(0, Math.min(afterRows.length, insertIndex));
    afterRows.splice(insertIndex, 0, movedRow);

    const selectedRow = selectedRowId == null
      ? null
      : afterRows.find(row => String(row?.id) === String(selectedRowId)) || null;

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
    selectedRowId = selectedRow ? Number(selectedRow.id) : null;
    rerender();
    saveTableData(getData());
    emit('dataChanged');
  };

  const rerender = (): void => {
    if (!container) return;
    container.innerHTML = '';

    const table = document.createElement('table');
    table.className = 'glass-search-table';

    const thead = document.createElement('thead');
    const headerRow = document.createElement('tr');
    const headers = ['Field', 'On', xTitle, yTitle, 'Position'];
    headers.forEach(text => {
      const th = document.createElement('th');
      setUiLabel(th, text);
      headerRow.appendChild(th);
    });
    thead.appendChild(headerRow);
    table.appendChild(thead);

    const tbody = document.createElement('tbody');
    rowWrappers = [];

    data.forEach((rawRow, idx) => {
      const rowData = normalizeRow(rawRow, idx + 1);
      data[idx] = rowData;

      const tr = document.createElement('tr');
      if (Number(rowData.id) === Number(selectedRowId)) tr.classList.add('selected');

      const wrapper: RowWrapper = {
        getData: () => ({ ...rowData }),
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
        select: () => {
          deselectRow();
          selectRowById(rowData.id);
        },
        _setSelected: (selected: boolean) => {
          if (selected) tr.classList.add('selected');
          else tr.classList.remove('selected');
        },
      };
      rowWrappers.push(wrapper);

      tr.addEventListener('click', (e) => {
        deselectRow();
        selectRowById(rowData.id);
        emit('rowClick', e, wrapper);
      });

      if (data.length > 1) {
        tr.addEventListener('dragover', (e: DragEvent) => {
          if (!draggedObjectRowId || draggedObjectRowId === String(rowData.id)) return;
          e.preventDefault();
          if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
          const rect = tr.getBoundingClientRect();
          const isBefore = e.clientY < rect.top + rect.height / 2;
          tr.style.boxShadow = isBefore
            ? 'inset 0 2px 0 #2563eb'
            : 'inset 0 -2px 0 #2563eb';
        });

        tr.addEventListener('dragleave', (e: DragEvent) => {
          const related = e.relatedTarget as Node | null;
          if (related && tr.contains(related)) return;
          clearDropIndicator(tr);
        });

        tr.addEventListener('drop', (e: DragEvent) => {
          if (!draggedObjectRowId || draggedObjectRowId === String(rowData.id)) return;
          e.preventDefault();
          e.stopPropagation();
          const rect = tr.getBoundingClientRect();
          const position: 'before' | 'after' = e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
          clearDropIndicator(tr);
          moveObjectRow(draggedObjectRowId, String(rowData.id), position);
        });
      }

      // id
      const tdId = document.createElement('td');
      const idWrap = document.createElement('div');
      idWrap.style.display = 'flex';
      idWrap.style.alignItems = 'center';
      idWrap.style.gap = '6px';

      const dragHandle = document.createElement('span');
      dragHandle.textContent = '⠿';
      setUiTitle(dragHandle, "Drag to reorder");
      dragHandle.className = 'glass-search-drag-handle';
      dragHandle.draggable = data.length > 1;

      const idLabel = document.createElement('span');
      idLabel.textContent = String(rowData.id ?? '');

      idWrap.appendChild(dragHandle);
      idWrap.appendChild(idLabel);
      tdId.appendChild(idWrap);
      tr.appendChild(tdId);

      // enabled (On/Off)
      const tdEnabled = document.createElement('td');
      const inputEnabled = document.createElement('input');
      inputEnabled.type = 'checkbox';
      inputEnabled.checked = rowData.enabled !== false;
      setUiTitle(inputEnabled, "Enable field for chief-ray related calculations");
      inputEnabled.addEventListener('change', () => {
        const oldValue = rowData.enabled !== false;
        rowData.enabled = inputEnabled.checked;

        if (w.undoHistory && !w.undoHistory.isExecuting && oldValue !== rowData.enabled) {
          const cfg = w.getActiveConfiguration?.();
          if (cfg) {
            const cmd = new w.SetObjectFieldCommand(
              cfg.id,
              rowData.id,
              'enabled',
              oldValue,
              rowData.enabled
            );
            w.undoHistory.record(cmd);
          }
        }

        saveTableData(getData());
        emit('cellEdited', createCellEvent('enabled', rowData.enabled, rowData));
        emit('dataChanged');
      });
      tdEnabled.appendChild(inputEnabled);
      tr.appendChild(tdEnabled);

      if (data.length > 1) {
        dragHandle.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
        });

        dragHandle.addEventListener('dragstart', (e: DragEvent) => {
          draggedObjectRowId = String(rowData.id);
          tr.classList.add('dragging');
          if (e.dataTransfer) {
            e.dataTransfer.effectAllowed = 'move';
            e.dataTransfer.setData('text/plain', String(rowData.id));
          }
          e.stopPropagation();
        });

        dragHandle.addEventListener('dragend', () => {
          draggedObjectRowId = null;
          tr.classList.remove('dragging');
          clearDropIndicator(tr);
        });
      }

      // xHeightAngle
      const tdX = document.createElement('td');
      const inputX = document.createElement('input');
      inputX.type = 'text';
      inputX.value = (rowData.xHeightAngle ?? '') === 0 ? '0' : (rowData.xHeightAngle ?? '').toString();
      inputX.style.width = '100%';
      inputX.addEventListener('change', () => {
        const oldValue = rowData.xHeightAngle;
        rowData.xHeightAngle = normalizeNumberLike(inputX.value);
        
        // Record undo command
        if (w.undoHistory && !w.undoHistory.isExecuting && oldValue !== rowData.xHeightAngle) {
          const cfg = w.getActiveConfiguration?.();
          if (cfg) {
            const cmd = new w.SetObjectFieldCommand(
              cfg.id,
              rowData.id,
              'xHeightAngle',
              oldValue,
              rowData.xHeightAngle
            );
            w.undoHistory.record(cmd);
          }
        }
        
        saveTableData(getData());
        emit('cellEdited', createCellEvent('xHeightAngle', rowData.xHeightAngle, rowData));
        emit('dataChanged');
      });
      tdX.appendChild(inputX);
      tr.appendChild(tdX);

      // yHeightAngle
      const tdY = document.createElement('td');
      const inputY = document.createElement('input');
      inputY.type = 'text';
      inputY.value = (rowData.yHeightAngle ?? '') === 0 ? '0' : (rowData.yHeightAngle ?? '').toString();
      inputY.style.width = '100%';
      inputY.addEventListener('change', () => {
        const oldValue = rowData.yHeightAngle;
        rowData.yHeightAngle = normalizeNumberLike(inputY.value);
        if (rowData.position === 'Angle') {
          rowData.angle = rowData.yHeightAngle;
        }
        
        // Record undo command
        if (w.undoHistory && !w.undoHistory.isExecuting && oldValue !== rowData.yHeightAngle) {
          const cfg = w.getActiveConfiguration?.();
          if (cfg) {
            const cmd = new w.SetObjectFieldCommand(
              cfg.id,
              rowData.id,
              'yHeightAngle',
              oldValue,
              rowData.yHeightAngle
            );
            w.undoHistory.record(cmd);
          }
        }
        
        saveTableData(getData());
        emit('cellEdited', createCellEvent('yHeightAngle', rowData.yHeightAngle, rowData));
        emit('dataChanged');
      });
      tdY.appendChild(inputY);
      tr.appendChild(tdY);

      // position
      const tdPos = document.createElement('td');
      const selectPos = document.createElement('select');
      [['Angle', 'Angle'], ['Rectangle', 'Height Rect'], ['ImageHeight', 'Image Height']].forEach(([v, label]) => {
        const opt = document.createElement('option');
        opt.value = v;
        setUiLabel(opt, label);
        selectPos.appendChild(opt);
      });
      selectPos.value = rowData.position;
      selectPos.style.width = '100%';
      selectPos.addEventListener('change', () => {
        const oldValue = rowData.position;
        rowData.position = selectPos.value;
        if (rowData.position === 'Angle') {
          rowData.angle = rowData.yHeightAngle;
        }
        if (normalizePositionValue(rowData.position) !== 'ImageHeight') clearImageHeightInternalState(rowData);
        
        // Record undo command
        if (w.undoHistory && !w.undoHistory.isExecuting && oldValue !== rowData.position) {
          const cfg = w.getActiveConfiguration?.();
          if (cfg) {
            const cmd = new w.SetObjectFieldCommand(
              cfg.id,
              rowData.id,
              'position',
              oldValue,
              rowData.position
            );
            w.undoHistory.record(cmd);
          }
        }
        
        saveTableData(getData());
        emit('cellEdited', createCellEvent('position', rowData.position, rowData));
        emit('dataChanged');
      });
      tdPos.appendChild(selectPos);
      tr.appendChild(tdPos);

      tbody.appendChild(tr);
    });

    table.appendChild(tbody);
    container.appendChild(table);
  };

  const replaceData = (rows: ObjectRow[]): Promise<void> => {
    data = safeCloneRows(rows).map((r, idx) => normalizeRow(r, idx + 1));
    renumberIds(data);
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
