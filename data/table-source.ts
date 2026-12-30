import { storageGetItem, storageSetItem } from '../utils/local-storage-gateway.ts';
import { uiText } from '../src/shared/ui-language.ts';
import { publishInputSheet } from './analysis-input-sheet';
import type { SheetEdit } from '../src/ui/components/LensSheet';
// Typed window reference to avoid TypeScript 'as any' syntax in compiled output
declare global {
  interface Window {
    [key: string]: any;
  }
}
const w: Record<string, any> = window;

import { getOrCreateCooptWindowSyncSenderId } from '../core/window-facade.ts';
import { persistRowsToActiveAnalysisSet } from './table-configuration.ts';

// メモ　物体高だけでなく画角も扱えるようにする

interface SourceRow {
  id: number;
  wavelength: number | string;
  weight: number | string;
  primary: string;
  angle?: number;
}

interface RowWrapper {
  getData: () => SourceRow;
  delete: () => void;
  select: () => void;
  _setSelected: (selected: boolean) => void;
}

interface CellEvent {
  getField: () => string;
  getValue: () => any;
  getRow: () => { getData: () => SourceRow };
}

interface TableSourceAPI {
  on: (eventName: string, handler: (...args: any[]) => void) => void;
  getData: () => SourceRow[];
  setData: (rows: SourceRow[]) => Promise<void>;
  replaceData: (rows: SourceRow[]) => Promise<void>;
  getDataCount: () => number;
  getSelectedRows: () => RowWrapper[];
  getRows: () => RowWrapper[];
  addRow: (row: Partial<SourceRow>, addToTop?: boolean, position?: number | RowWrapper | null) => Promise<void>;
  deselectRow: () => void;
  redraw: () => void;
  blockRedraw: () => void;
  restoreRedraw: () => void;
  __cooptIsDom?: boolean;
  __cooptContainer?: HTMLElement;
}

// 初期データ (g-C線の色収差評価用)
const initialTableData: SourceRow[] = [
  {
    id: 1,
    wavelength: 0.475,  // Optalix comparison wavelength 475 nm
    weight: 1.0,
    primary: "",
    angle: 0
  },
  {
    id: 2,
    wavelength: 0.5875618,
    weight: 1.0,
    primary: "Primary Wavelength",
    angle: 5
  },
  {
    id: 3,
    wavelength: 0.6562725,  // C線
    weight: 1.0,
    primary: "",
    angle: 10
  }
];

// データの保存・復元用キー
const STORAGE_KEY = "sourceTableData";

// ローカルストレージからデータを取得
export function loadTableData(): SourceRow[] {
  if (typeof localStorage === 'undefined' || !localStorage) {
    return initialTableData;
  }
  const json = storageGetItem(STORAGE_KEY);
  if (json) {
    try {
      const parsed = JSON.parse(json);
      return parsed;
    } catch (e) {
      console.warn('⚠️ [TableSource] Parse error:', e);
      console.warn("保存データの読み込みに失敗しました。初期データを使用します。");
    }
  }
  return initialTableData;
}

// localStorage に実データがある場合のみ読み込む（無い場合は null）
// Migration/初期化判定に使う。デフォルト値 (initialTableData) を返さない点が重要。
export function tryLoadPersistedTableData(): SourceRow[] | null {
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
export function saveTableData(data: SourceRow[]): void {
  if (typeof localStorage === 'undefined' || !localStorage) {
    return;
  }
  if (data && Array.isArray(data)) {
    storageSetItem(STORAGE_KEY, JSON.stringify(data));
    persistRowsToActiveAnalysisSet('source', data);
  } else {
    console.warn('⚠️ [TableSource] Invalid data, not saving:', data);
  }
}

// 行追加
export function addRow(data: SourceRow[], newRow: SourceRow): void {
  data.push(newRow);
}

// 行削除
export function deleteRow(data: SourceRow[], rowId: number): void {
  const idx = data.findIndex(row => row.id === rowId);
  if (idx !== -1) data.splice(idx, 1);
}

// idを1から振り直す
export function renumberIds(data: SourceRow[]): void {
  data.forEach((row, idx) => {
    row.id = idx + 1;
  });
}

// 初期データをローカルストレージから取得
const initialData = loadTableData();

const hasDocument = (typeof document !== 'undefined') && document && typeof document.getElementById === 'function';
let tableContainer = hasDocument ? document.getElementById('table-source') : null;

// 表の構成
export let tableSource: TableSourceAPI;

// ---- Pure DOM Source table (Tabulator-free) --------------------------------

const safeCloneRows = (rows: SourceRow[]): SourceRow[] => (Array.isArray(rows) ? rows.map(r => ({ ...r })) : []);

const createCellEvent = (field: string, value: any, rowData: SourceRow): CellEvent => {
  const rowObj = {
    getData: () => ({ ...rowData }),
  };
  return {
    getField: () => field,
    getValue: () => value,
    getRow: () => rowObj,
  };
};

const createDOMTableSource = (container: HTMLElement | null, initialRows: SourceRow[]): TableSourceAPI => {
  let data = safeCloneRows(initialRows);
  let dataRevision = 0;
  let selectedRowId: number | null = null;
  let rowWrappers: RowWrapper[] = [];
  const listeners = new Map<string, Array<(...args: any[]) => void>>();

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
        console.debug('⚠️ [TableSource] listener error:', e);
      }
    });
  };

  // Preview the primary wavelength while typing; Escape restores the committed wavelength.
  let previewTimer: number | undefined;
  const previewWavelength = (event: Event) => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement) || !target.closest('td[data-column="Wavelength (μm)"]') ||
        !target.closest('tr')?.querySelector('input[type="radio"]:checked')) return;
    window.clearTimeout(previewTimer);
    previewTimer = window.setTimeout(()=>{if(container?.isConnected) notifyPrimaryWavelengthChanged();},80);
  };
  container?.addEventListener('input',previewWavelength);
  container?.addEventListener('keydown',event=>{if(event.key==='Escape') previewWavelength(event);},true);

  const normalizePrimarySelection = (): void => {
    const primaryIndices = data
      .map((row, index) => ({ row, index }))
      .filter(({ row }) => row?.primary === 'Primary Wavelength')
      .map(({ index }) => index);

    if (primaryIndices.length <= 1) return;

    const keepIndex = primaryIndices[primaryIndices.length - 1];
    data.forEach((row, index) => {
      if (!row) return;
      row.primary = index === keepIndex ? 'Primary Wavelength' : '';
    });
  };

  const getData = (): SourceRow[] => safeCloneRows(data);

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
    const w = rowWrappers.find(r => r.getData().id === selectedRowId);
    return w ? [w] : [];
  };

  const moveSourceRow = (from: number, to: number): void => {
    const beforeRows = getData();
    const afterRows = safeCloneRows(beforeRows);
    const [moved] = afterRows.splice(from,1);
    afterRows.splice(to,0,moved);
    afterRows.forEach((row, index) => {
      if (row && typeof row === 'object') row.id = index + 1;
    });

    try {
      if (w.undoHistory && w.ReorderTableRowsCommand && !w.undoHistory.isExecuting) {
        const command = new w.ReorderTableRowsCommand('source', beforeRows, afterRows);
        w.undoHistory.record(command);
      }
    } catch (_) {}

    data = safeCloneRows(afterRows);
    selectedRowId = afterRows[to].id;
    rerender();
    saveTableData(getData());
  };

  const normalizeRow = (row: Partial<SourceRow>, fallbackId: number): SourceRow => {
    const normalized: any = { ...row };
    normalized.id = (normalized.id === '' || normalized.id == null)
      ? fallbackId
      : Number(normalized.id);
    if (Number.isNaN(normalized.id)) normalized.id = fallbackId;
    if (typeof normalized.primary !== 'string') normalized.primary = normalized.primary ? String(normalized.primary) : '';
    if (!('angle' in normalized)) normalized.angle = 0;
    if (!('wavelength' in normalized)) normalized.wavelength = '';
    if (!('weight' in normalized)) normalized.weight = '';
    return normalized as SourceRow;
  };

  const applyEdits = (edits: SheetEdit[]) => {
    const changed: CellEvent[] = [];
    let primaryChanged = false;
    for (const {r,c,value} of edits) {
      const row = data[r];
      const field = (['wavelength','weight','primary'] as const)[c];
      const oldValue = row[field];
      if (field === 'primary') {
        if (value !== '1') continue;
        for (const entry of data) entry.primary = entry === row ? 'Primary Wavelength' : '';
        primaryChanged = true;
      } else {
        row[field] = value.trim() === '' || !Number.isFinite(Number(value)) ? value : Number(value);
        if (field === 'wavelength' && row.primary === 'Primary Wavelength') primaryChanged = true;
      }
      if (oldValue === row[field]) continue;
      const cfg = w.getActiveConfiguration?.();
      if (cfg && w.SetSourceFieldCommand && w.undoHistory && !w.undoHistory.isExecuting)
        w.undoHistory.record(new w.SetSourceFieldCommand(cfg.id,row.id,field,oldValue,row[field]));
      changed.push(createCellEvent(field,row[field],row));
    }
    saveTableData(getData());
    rerender();
    for (const event of changed) emit('cellEdited',event);
    if (primaryChanged) notifyPrimaryWavelengthChanged();
  };

  const rerender = (): void => {
    if (!container) return;
    data = data.map((row,i)=>normalizeRow(row,i+1));
    normalizePrimarySelection();
    rowWrappers = data.map(rowData=>({
      getData: () => ({...rowData}),
      delete: () => {
        const index = data.findIndex(r => Number(r.id) === Number(rowData.id));
        if (index !== -1) {
          const deletedRow = JSON.parse(JSON.stringify(rowData));
          data.splice(index, 1);
          renumberIds(data);
          if (selectedRowId === rowData.id) selectedRowId = null;
          rerender();
          saveTableData(getData());

          // Record undo
          try {
            if (w.undoHistory && w.DeleteRowCommand && !w.undoHistory.isExecuting) {
              const cmd = new w.DeleteRowCommand('source', deletedRow, index);
              w.undoHistory.record(cmd);
            }
          } catch (e) {
          }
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
      caption:uiText('Source spectrum'), headings:['Wavelength (μm)','Weight','Primary Wavelength'], rowHeading:'Source',
      cells:data.map(row=>[
        {value:String(row.wavelength ?? ''),numeric:true},
        {value:String(row.weight ?? ''),numeric:true},
        {value:row.primary==='Primary Wavelength'?'1':'0',toggle:'radio',choices:['0','1']},
      ]),
      rowLabels:data.map(row=>String(row.id)), selectedRow:data.findIndex(row=>row.id===selectedRowId),
      onSelectRow:index=>{selectRowById(data[index].id);emit('rowClick',new Event('rowClick'),rowWrappers[index]);},
      apply:applyEdits, onMoveRow:moveSourceRow,
    });
  };

  const replaceData = async (rows: SourceRow[]): Promise<void> => {
    const next = safeCloneRows(rows).map((row,i)=>normalizeRow(row,i+1));
    const fields = (['id', 'wavelength', 'weight', 'primary'] as const);
    if (next.length!==data.length || next.some((row,i)=>fields.some(key=>row[key]!==data[i][key]))) dataRevision++;
    data = next;
    // Keep ids as-is; callers may intentionally preserve them.
    rerender();
    return Promise.resolve();
  };

  const setData = async (rows: SourceRow[]): Promise<void> => replaceData(rows);

  const addRowFn = (row: Partial<SourceRow> | undefined, _addToTop: boolean = false, position: number | RowWrapper | null = null): Promise<void> => {
    const newRow = normalizeRow(row || {}, data.length + 1);

    let insertIndex = data.length;
    if (typeof position === 'number' && Number.isFinite(position)) {
      insertIndex = Math.max(0, Math.min(data.length, Math.floor(position)));
    } else if (position && typeof (position as RowWrapper).getData === 'function') {
      const posId = (position as RowWrapper).getData()?.id;
      const idx = data.findIndex(r => Number(r.id) === Number(posId));
      if (idx !== -1) insertIndex = idx + 1;
    }

    data.splice(insertIndex, 0, newRow);
    renumberIds(data);
    rerender();
    saveTableData(getData());
    
    // Record undo
    try {
      if (w.undoHistory && w.AddRowCommand && !w.undoHistory.isExecuting) {
        const cmd = new w.AddRowCommand('source', JSON.parse(JSON.stringify(newRow)), insertIndex);
        w.undoHistory.record(cmd);
      }
    } catch (e) {
    }
    
    return Promise.resolve();
  };

  rerender();

  const api: TableSourceAPI = {
    on,
    getData,
    setData,
    replaceData,
    getDataCount,
    getSelectedRows,
    getRows,
    addRow: addRowFn,
    deselectRow,
    redraw: () => {},
    blockRedraw: () => {},
    restoreRedraw: () => {},
  };

  // Back-compat: some code probes DOM element for a tabulator instance.
  try {
    if (container) (container as any).tabulator = api;
  } catch (_) {}

  // Inform any listeners that the table is ready.
  setTimeout(() => emit('tableBuilt'), 0);

  return api;
};

if (hasDocument && tableContainer) {
  tableSource = createDOMTableSource(tableContainer, initialData);
  tableSource.__cooptIsDom = true;
  tableSource.__cooptContainer = tableContainer;
} else {
  // Headless fallback (Node/tests)
  let _data = safeCloneRows(initialData);
  tableSource = {
    on() {},
    getData: () => safeCloneRows(_data),
    setData: async (d: SourceRow[]) => { _data = safeCloneRows(d); return Promise.resolve(); },
    replaceData: async (d: SourceRow[]) => { _data = safeCloneRows(d); return Promise.resolve(); },
    getDataCount: () => _data.length,
    getSelectedRows: () => [],
    getRows: () => [],
    addRow: async (row: Partial<SourceRow>) => { _data.push({ ...row } as SourceRow); renumberIds(_data); return Promise.resolve(); },
    deselectRow: () => {},
    redraw: () => {},
    blockRedraw: () => {},
    restoreRedraw: () => {},
  };
  tableSource.__cooptIsDom = false;
}

// Expose to global scope for legacy callers
if (typeof window !== 'undefined') {
  w.tableSource = tableSource;
}

const bindSourceControls = (): void => {
  if (!hasDocument) return;
  const addSourceBtn = document.getElementById("add-source-btn");
  if (addSourceBtn && (addSourceBtn as any).dataset.cooptBound !== '1') {
    (addSourceBtn as any).dataset.cooptBound = '1';
    addSourceBtn.addEventListener("click", function(){
      if (!tableSource || typeof tableSource.getSelectedRows !== 'function') return;
      const selectedRows = tableSource.getSelectedRows();
      let insertIndex = (typeof tableSource.getDataCount === 'function') ? tableSource.getDataCount() : 0;

      if(selectedRows.length > 0){
        const selectedRow = selectedRows[0];
        if (typeof tableSource.getRows === 'function') {
          insertIndex = tableSource.getRows().indexOf(selectedRow) + 1;
        }
      }

      Promise.resolve(tableSource.addRow({
        id: (typeof tableSource.getDataCount === 'function') ? (tableSource.getDataCount() + 1) : 1,
        wavelength: "",
        weight: "",
        primary: ""
      }, false, insertIndex)).then(() => {
        const data = tableSource.getData();
        renumberIds(data);
        if (data.length === 1) {
          data[0].primary = "Primary Wavelength";
          console.log('✅ Auto-set primary wavelength for single source entry');
        } else {
          const primaryExists = data.some(row => row.primary === "Primary Wavelength");
          if (!primaryExists) {
            console.log('⚠️ Multiple sources exist but no primary wavelength is set. Please select one manually.');
          }
        }
        tableSource.replaceData(data);
        saveTableData(data);
      });
    });
  }

  const deleteSourceBtn = document.getElementById("delete-source-btn");
  if (deleteSourceBtn && (deleteSourceBtn as any).dataset.cooptBound !== '1') {
    (deleteSourceBtn as any).dataset.cooptBound = '1';
    deleteSourceBtn.addEventListener("click", function(){
      if (!tableSource || typeof tableSource.getSelectedRows !== 'function') return;
      const selectedRows = tableSource.getSelectedRows();
      if(selectedRows.length > 0){
        const deletedRowData = selectedRows[0].getData();
        const wasPrimary = deletedRowData.primary === "Primary Wavelength";
        selectedRows[0].delete();
        setTimeout(() => {
          const data = tableSource.getData();
          renumberIds(data);
          if (data.length === 1) {
            data[0].primary = "Primary Wavelength";
            console.log('✅ Auto-set primary wavelength for remaining single source entry');
          } else if (data.length > 1 && wasPrimary) {
            console.log('⚠️ Primary wavelength entry was deleted. Please select a new primary wavelength manually.');
          }
          tableSource.replaceData(data);
          saveTableData(data);
          if (data.length === 1 || wasPrimary) {
            notifyPrimaryWavelengthChanged();
          }
        }, 0);
      } else {
        alert("削除する行を選択してください。");
      }
    });
  }
};

export function mountTableSourceIfReady(): boolean {
  if (!hasDocument) return false;
  tableContainer = document.getElementById('table-source');
  if (!tableContainer) return false;
  if (tableSource && tableSource.__cooptIsDom && tableSource.__cooptContainer === tableContainer) {
    bindSourceControls();
    return true;
  }
  const rows = (tableSource && typeof tableSource.getData === 'function') ? tableSource.getData() : safeCloneRows(initialData);
  tableSource = createDOMTableSource(tableContainer, rows);
  tableSource.__cooptIsDom = true;
  tableSource.__cooptContainer = tableContainer;
  try { (tableContainer as any).tabulator = tableSource; } catch (_) {}
  if (typeof window !== 'undefined') {
    w.tableSource = tableSource;
  }
  bindSourceControls();
  return true;
}

bindSourceControls();

if (hasDocument && !tableContainer && typeof window !== 'undefined') {
  window.addEventListener('coopt:react-mounted', () => {
    try { mountTableSourceIfReady(); } catch (_) {}
  }, { once: true });
  setTimeout(() => {
    try { mountTableSourceIfReady(); } catch (_) {}
  }, 0);
}

// 主波長を取得する関数
function getPrimaryWavelength(): number {
  try {
    const prefersPersistedSourceData = (() => {
      try {
        const url = new URL(window.location.href);
        return url.searchParams.get('coopt_analysis_window') === '1'
          || url.searchParams.get('coopt_render_window') === '1';
      } catch (_) {
        return false;
      }
    })();

    const readPrimaryWavelengthFromRows = (sourceData: SourceRow[] | null | undefined): number | null => {
      if (!Array.isArray(sourceData) || sourceData.length === 0) return null;

      const isPrimaryRow = (raw: any): boolean => {
        if (raw === true || raw === 1) return true;
        const s = String(raw ?? '').trim().toLowerCase();
        return s === 'primary wavelength' || s === 'primary' || s === 'true' || s === 'yes' || s === '1';
      };

      const primaryEntries = sourceData.filter(row => isPrimaryRow(row?.primary));
      const primaryEntry = primaryEntries.length > 0 ? primaryEntries[primaryEntries.length - 1] : null;
      if (!primaryEntry) return null;

      const wavelength = parseFloat(String(primaryEntry.wavelength));
      return Number.isFinite(wavelength) ? wavelength : null;
    };

    if (prefersPersistedSourceData) {
      const persistedRows = tryLoadPersistedTableData();
      const persistedWavelength = readPrimaryWavelengthFromRows(persistedRows);
      if (persistedWavelength && persistedWavelength > 0) {
        return persistedWavelength;
      }
    }

    const editing = tableContainer?.querySelector<HTMLInputElement>('tr:has(input[type="radio"]:checked) td[data-column="Wavelength (μm)"] input');
    const preview = Number(editing?.value);
    if (Number.isFinite(preview) && preview > 0) return preview;

    if (tableSource && typeof tableSource.getData === 'function') {
      const sourceData = tableSource.getData();
      const liveWavelength = readPrimaryWavelengthFromRows(sourceData);
      if (liveWavelength && liveWavelength > 0) {
        return liveWavelength;
      }
      
      // 見つからない場合はデフォルト値（d線）
      return 0.5876;
    }
  } catch (error) {
    console.warn('❌ Error getting primary wavelength (table-source.ts):', error);
  }
  
  // エラーの場合もデフォルト値
  return 0.5876;
}

// 主波長変更通知関数
function notifyPrimaryWavelengthChanged(): void {
  // 光学システムの屈折率を更新
  if (typeof w.updateAllRefractiveIndices === 'function') {
    w.updateAllRefractiveIndices();
  }

  // System Data テキストを更新（タイミング問題回避のため少し遅延させて実行）
  try {
    setTimeout(() => {
      try {
        if (typeof w.outputParaxialDataToDebug === 'function') {
          const ta = typeof document !== 'undefined'
            ? (document.getElementById('system-data') as HTMLTextAreaElement | null)
            : null;
          if (ta) ta.value = '';
          w.outputParaxialDataToDebug(w.tableOpticalSystem ?? null);
        }
      } catch (_) {}
    }, 0);
  } catch (_) {}

  try {
    w.dispatchEvent?.(new CustomEvent('coopt:primary-wavelength-updated'));
    if (w.opener && w.opener !== w) {
      w.opener.dispatchEvent?.(new CustomEvent('coopt:primary-wavelength-updated'));
    }
  } catch (_) {}
  try { w.__cooptRefreshOpdFan?.(); } catch (_) {}
  try { w.opener?.__cooptRefreshOpdFan?.(); } catch (_) {}

  // Render uses getPrimaryWavelength() at draw time, so changing the primary
  // source wavelength must trigger a redraw to pick up the new value.
  try {
    if (typeof w.drawOpticalSystem === 'function') {
      w.drawOpticalSystem();
    }
  } catch (_) {}

  try {
    if (typeof w.__cooptRenderWindowRedraw === 'function') {
      void Promise.resolve(w.__cooptRenderWindowRedraw());
    }
  } catch (_) {}

  try {
    const popup = w.popup3DWindow;
    if (popup && !popup.closed && typeof popup.__cooptRenderWindowRedraw === 'function') {
      void Promise.resolve(popup.__cooptRenderWindowRedraw());
    }
  } catch (_) {}

  // Keep standalone/Tauri render windows in sync even when we do not have
  // direct access to their window handles.
  try {
    const payloadToken = `${Date.now()}-primary-wavelength`;
    const payload = { ts: payloadToken, token: payloadToken, rows: [], senderId: getOrCreateCooptWindowSyncSenderId() };
    storageSetItem('coopt.renderSyncRequest', JSON.stringify(payload));
  } catch (_) {}

  try {
    if (typeof w.__TAURI_INTERNALS__ !== 'undefined') {
      void (async () => {
        try {
          const mod = await import('@tauri-apps/api/event');
          if (mod && typeof (mod as any).emit === 'function') {
            const payloadToken = `${Date.now()}-primary-wavelength`;
            await (mod as any).emit('coopt-render-sync-request', {
              ts: payloadToken,
              token: payloadToken,
              rows: [],
            });
          }
        } catch (_) {}
      })();
    }
  } catch (_) {}
}

/**
 * Image面のSemi Dia自動計算を再実行（optimizeSemiDia="A"の場合）
 */
function recalculateAutoSemiDiaIfAvailable(): void {
  // Defer to next task to avoid blocking the main thread during wavelength change.
  setTimeout(() => {
    try {
      if (typeof w.autoSetBlockAperturesFromLargestObjectCondition === 'function') {
        w.autoSetBlockAperturesFromLargestObjectCondition();
      }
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

// デバッグ用：主波長変更のテスト関数
function testPrimaryWavelengthUpdate(): void {
  console.log('🧪 Testing primary wavelength update...');
  
  // 現在の主波長を表示
  const currentWavelength = getPrimaryWavelength();
  console.log(`📏 Current primary wavelength: ${currentWavelength} μm`);
  
  // window.tableSourceの状態を確認
  console.log('🔍 window.tableSource:', w.tableSource ? 'available' : 'not available');
  
  if (w.tableSource) {
    const sourceData = w.tableSource.getData();
    console.log('📊 Source table data:', sourceData);
    
    const primaryEntry = sourceData.find((row: SourceRow) => row.primary === "Primary Wavelength");
    console.log('🎯 Primary entry:', primaryEntry);
  }
  
  // 屈折率更新関数が利用可能かチェック
  console.log('🔧 updateAllRefractiveIndices available:', typeof w.updateAllRefractiveIndices);
  
  // 実際に屈折率更新を実行
  if (typeof w.updateAllRefractiveIndices === 'function') {
    console.log('▶️ Calling updateAllRefractiveIndices...');
    w.updateAllRefractiveIndices();
  }
}

// Export functions to global scope (browser only)
if (typeof window !== 'undefined') {
  if (typeof getPrimaryWavelength === 'function') {
    w.getPrimaryWavelength = getPrimaryWavelength;
  }

  if (typeof notifyPrimaryWavelengthChanged === 'function') {
    w.notifyPrimaryWavelengthChanged = notifyPrimaryWavelengthChanged;
  }
}

// デバッグ用テスト関数をグローバルに公開（browser only）
if (typeof window !== 'undefined') {
  if (typeof testPrimaryWavelengthUpdate === 'function') {
    w.testPrimaryWavelengthUpdate = testPrimaryWavelengthUpdate;
  }
}
