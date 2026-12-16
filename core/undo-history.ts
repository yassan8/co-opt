// Typed window reference to avoid TypeScript 'as any' syntax in compiled output
declare global {
  interface Window {
    [key: string]: any;
  }
}
const w: Record<string, any> = window;

/**
 * Undo/Redo System for Co-Opt
 * Implements Command Pattern for system-wide undo functionality
 */

import { storageGetItem, storageSetItem } from '../utils/local-storage-gateway.ts';
import { surfaceIdentity } from '../data/optical-subsystems';
import type { Configuration } from '../data/table-configuration';
import { loadPersistedSystemConfigurations } from '../data/table-configuration.ts';
import { loadTableData as loadSourceTableData, saveTableData as saveSourceTableData } from '../data/table-source.ts';
import { loadTableData as loadObjectTableData, saveTableData as saveObjectTableData } from '../data/table-object.ts';
import { loadTableData as loadSystemRequirementsTableData, saveTableData as saveSystemRequirementsTableData } from '../data/table-system-requirements.ts';

interface SystemRequirement {
  id: string;
  [key: string]: any;
}

interface SourceData {
  id: string;
  [key: string]: any;
}

interface ObjectData {
  id: string;
  [key: string]: any;
}

interface SystemConfigurations {
  configurations: Configuration[];
  activeConfigId: string;
}

// ============================================================================
// Base Command Class
// ============================================================================

export class Command {
  id: string;
  description: string;
  timestamp: number;

  constructor(description: string, timestamp?: number) {
    this.id = this.generateUUID();
    this.description = description;
    this.timestamp = timestamp || Date.now();
  }
  
  generateUUID(): string {
    return 'cmd_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);
  }
  
  execute(): void {
    throw new Error('execute() must be implemented by subclass');
  }
  
  undo(): void {
    throw new Error('undo() must be implemented by subclass');
  }
  
  redo(): void {
    this.execute();
  }
}

function requestDesignIntentUiRefresh(options: any = {}): boolean {
  try {
    if (typeof w.__cooptScheduleDesignIntentUiRefresh === 'function') {
      w.__cooptScheduleDesignIntentUiRefresh(options);
      return true;
    }
  } catch (_) {}
  return false;
}

function loadCanonicalDesignIntentSystemConfig(): any {
  try {
    const persistedConfig = loadPersistedSystemConfigurations();
    if (persistedConfig && Array.isArray(persistedConfig.configurations) && persistedConfig.configurations.length > 0) {
      return persistedConfig;
    }
  } catch (_) {}
  try {
    return w.loadSystemConfigurations?.();
  } catch (_) {
    return null;
  }
}

// ============================================================================
// Specific Command Types
// ============================================================================

/**
 * Undo a field edit on the authored sequential surface.
 */
export class SetSurfaceFieldCommand extends Command {
  configId: string;
  surfaceId: string;
  field: string;
  oldValue: any;
  newValue: any;

  constructor(configId: string, surfaceId: string, field: string, oldValue: any, newValue: any) {
    super(`Set surface ${surfaceId} ${field} from ${oldValue} to ${newValue}`);
    this.configId = configId;
    this.surfaceId = surfaceId;
    this.field = field;
    this.oldValue = oldValue;
    this.newValue = newValue;
  }
  
  execute(): void { this.apply(this.newValue); }
  undo(): void { this.apply(this.oldValue); }

  private apply(value: any): void {
    const project = w.loadSystemConfigurations();
    const config = project.configurations.find((c: Configuration) => String(c.id) === String(this.configId));
    const group = config?.opticalSubsystems?.find((g: any) => g.source === 'rows' && g.id === 'sequential');
    const row = group?.rows.find((r: any) => surfaceIdentity(r) === this.surfaceId);
    if (!row) return;
    row[this.field] = value;
    this.saveAndRefresh(project);
  }

  saveAndRefresh(sysConfig: SystemConfigurations): void {
    if (w.saveSystemConfigurations) {
      w.saveSystemConfigurations(sysConfig);
    }
    
    // Reload table to reflect changes
    if (w.loadActiveConfigurationToTables) {
      w.loadActiveConfigurationToTables();
    }
    
    if (w.refreshAllUI) {
      w.refreshAllUI();
    }
  }
}

/**
 * Command for setting a System Requirement field
 */
export class SetRequirementCommand extends Command {
  requirementId: string;
  field: string;
  oldValue: any;
  newValue: any;

  constructor(requirementId: string, field: string, oldValue: any, newValue: any) {
    super(`Set requirement ${requirementId} ${field}`);
    this.requirementId = requirementId;
    this.field = field;
    this.oldValue = oldValue;
    this.newValue = newValue;
  }
  
  execute(): void {
    if (w.undoHistory) {
      w.undoHistory.isExecuting = true;
    }
    try {
      // Load from systemRequirementsData localStorage key
      const data: any[] = loadSystemRequirementsTableData() as any;
      const req = data.find((r: SystemRequirement) => r.id === this.requirementId);
      if (req) {
        req[this.field] = this.newValue;
        saveSystemRequirementsTableData(data as any);
        this.refreshUI();
      }
    } finally {
      if (w.undoHistory) {
        w.undoHistory.isExecuting = false;
      }
    }
  }
  
  undo(): void {
    if (w.undoHistory) {
      w.undoHistory.isExecuting = true;
    }
    try {
      // Load from systemRequirementsData localStorage key
      const data: any[] = loadSystemRequirementsTableData() as any;
      const req = data.find((r: SystemRequirement) => r.id === this.requirementId);
      if (req) {
        req[this.field] = this.oldValue;
        saveSystemRequirementsTableData(data as any);
        
        // Verify save
        const reloaded: any[] = loadSystemRequirementsTableData() as any;
        const reloadedReq = Array.isArray(reloaded)
          ? reloaded.find((r: any) => r && String(r.id) === String(this.requirementId))
          : null;
        reloadedReq?.[this.field];
        
        this.refreshUI();
      }
    } finally {
      if (w.undoHistory) {
        w.undoHistory.isExecuting = false;
      }
    }
  }
  
  refreshUI(): void {
    if (w.systemRequirementsEditor) {
      w.systemRequirementsEditor.loadFromStorage();
      
      // Check if requirement data is correct
      const req = w.systemRequirementsEditor.requirements.find((r: SystemRequirement) => r.id === this.requirementId);
      req?.[this.field];
      
      w.systemRequirementsEditor.renderTable();
      
      // Verify UI after render
      setTimeout(() => {
        const reloadedReq = w.systemRequirementsEditor.requirements.find((r: SystemRequirement) => r.id === this.requirementId);
        reloadedReq?.[this.field];
      }, 100);
    }
  }
}

/**
 * Command for setting all requirement enabled flags in a single undo step
 */
export class SetRequirementEnabledBulkCommand extends Command {
  beforeRows: any[];
  afterRows: any[];
  enabled: boolean;

  constructor(beforeRows: any[], afterRows: any[], enabled: boolean) {
    super(`Set all requirements ${enabled ? 'ON' : 'OFF'}`);
    this.beforeRows = Array.isArray(beforeRows) ? JSON.parse(JSON.stringify(beforeRows)) : [];
    this.afterRows = Array.isArray(afterRows) ? JSON.parse(JSON.stringify(afterRows)) : [];
    this.enabled = !!enabled;
  }

  execute(): void {
    if (w.undoHistory) w.undoHistory.isExecuting = true;
    try {
      saveSystemRequirementsTableData(JSON.parse(JSON.stringify(this.afterRows)) as any);
      this.refreshUI();
    } finally {
      if (w.undoHistory) w.undoHistory.isExecuting = false;
    }
  }

  undo(): void {
    if (w.undoHistory) w.undoHistory.isExecuting = true;
    try {
      saveSystemRequirementsTableData(JSON.parse(JSON.stringify(this.beforeRows)) as any);
      this.refreshUI();
    } finally {
      if (w.undoHistory) w.undoHistory.isExecuting = false;
    }
  }

  refreshUI(): void {
    if (w.systemRequirementsEditor) {
      w.systemRequirementsEditor.loadFromStorage();
      w.systemRequirementsEditor.renderTable();
      if (typeof w.systemRequirementsEditor.scheduleEvaluateAndUpdate === 'function') {
        w.systemRequirementsEditor.scheduleEvaluateAndUpdate();
      }
    }
  }
}

/**
 * Command for bulk-updating requirement weights in a single undo step
 */
export class SetRequirementWeightsBulkCommand extends Command {
  beforeRows: any[];
  afterRows: any[];
  descriptionSuffix: string;

  constructor(beforeRows: any[], afterRows: any[], descriptionSuffix: string) {
    super(`Set requirement weights ${String(descriptionSuffix || '').trim()}`.trim());
    this.beforeRows = Array.isArray(beforeRows) ? JSON.parse(JSON.stringify(beforeRows)) : [];
    this.afterRows = Array.isArray(afterRows) ? JSON.parse(JSON.stringify(afterRows)) : [];
    this.descriptionSuffix = String(descriptionSuffix || '').trim();
  }

  execute(): void {
    if (w.undoHistory) w.undoHistory.isExecuting = true;
    try {
      saveSystemRequirementsTableData(JSON.parse(JSON.stringify(this.afterRows)) as any);
      this.refreshUI();
    } finally {
      if (w.undoHistory) w.undoHistory.isExecuting = false;
    }
  }

  undo(): void {
    if (w.undoHistory) w.undoHistory.isExecuting = true;
    try {
      saveSystemRequirementsTableData(JSON.parse(JSON.stringify(this.beforeRows)) as any);
      this.refreshUI();
    } finally {
      if (w.undoHistory) w.undoHistory.isExecuting = false;
    }
  }

  refreshUI(): void {
    if (w.systemRequirementsEditor) {
      w.systemRequirementsEditor.loadFromStorage();
      if (typeof w.systemRequirementsEditor.syncRequirementsToSystemConfigFromStorage === 'function') {
        w.systemRequirementsEditor.syncRequirementsToSystemConfigFromStorage();
      }
      w.systemRequirementsEditor.renderTable();
      if (typeof w.systemRequirementsEditor.scheduleEvaluateAndUpdate === 'function') {
        w.systemRequirementsEditor.scheduleEvaluateAndUpdate();
      }
    }
  }
}

/**
 * Command for reordering requirements in a single undo step
 */
export class ReorderRequirementsCommand extends Command {
  beforeRows: any[];
  afterRows: any[];

  constructor(beforeRows: any[], afterRows: any[]) {
    super('Reorder requirements');
    this.beforeRows = Array.isArray(beforeRows) ? JSON.parse(JSON.stringify(beforeRows)) : [];
    this.afterRows = Array.isArray(afterRows) ? JSON.parse(JSON.stringify(afterRows)) : [];
  }

  execute(): void {
    if (w.undoHistory) w.undoHistory.isExecuting = true;
    try {
      saveSystemRequirementsTableData(JSON.parse(JSON.stringify(this.afterRows)) as any);
      this.refreshUI();
    } finally {
      if (w.undoHistory) w.undoHistory.isExecuting = false;
    }
  }

  undo(): void {
    if (w.undoHistory) w.undoHistory.isExecuting = true;
    try {
      saveSystemRequirementsTableData(JSON.parse(JSON.stringify(this.beforeRows)) as any);
      this.refreshUI();
    } finally {
      if (w.undoHistory) w.undoHistory.isExecuting = false;
    }
  }

  refreshUI(): void {
    if (w.systemRequirementsEditor) {
      w.systemRequirementsEditor.loadFromStorage();
      w.systemRequirementsEditor.renderTable();
      if (typeof w.systemRequirementsEditor.syncRequirementsToSystemConfigFromStorage === 'function') {
        w.systemRequirementsEditor.syncRequirementsToSystemConfigFromStorage();
      }
      if (typeof w.systemRequirementsEditor.scheduleEvaluateAndUpdate === 'function') {
        w.systemRequirementsEditor.scheduleEvaluateAndUpdate();
      }
    }
  }
}

export class ReorderTableRowsCommand extends Command {
  tableType: 'source' | 'object';
  beforeRows: any[];
  afterRows: any[];

  constructor(tableType: 'source' | 'object', beforeRows: any[], afterRows: any[]) {
    super(`Reorder ${tableType} rows`);
    this.tableType = tableType;
    this.beforeRows = Array.isArray(beforeRows) ? JSON.parse(JSON.stringify(beforeRows)) : [];
    this.afterRows = Array.isArray(afterRows) ? JSON.parse(JSON.stringify(afterRows)) : [];
  }

  execute(): void {
    this.applyRows(this.afterRows);
  }

  undo(): void {
    this.applyRows(this.beforeRows);
  }

  private applyRows(rows: any[]): void {
    if (w.undoHistory) w.undoHistory.isExecuting = true;
    try {
      const snapshot = Array.isArray(rows) ? JSON.parse(JSON.stringify(rows)) : [];
      if (this.tableType === 'source') {
        saveSourceTableData(snapshot as any);
      } else {
        saveObjectTableData(snapshot as any);
      }
      this.refreshUI();
    } finally {
      if (w.undoHistory) w.undoHistory.isExecuting = false;
    }
  }

  private refreshUI(): void {
    if (this.tableType === 'source') {
      if (w.tableSource && typeof w.loadSourceTableData === 'function' && typeof w.tableSource.replaceData === 'function') {
        const data = w.loadSourceTableData();
        w.tableSource.replaceData(data);
      }
      return;
    }

    if (w.tableObject && typeof w.loadObjectTableData === 'function' && typeof w.tableObject.replaceData === 'function') {
      const data = w.loadObjectTableData();
      w.tableObject.replaceData(data);
    }
  }
}

/**
 * Command for setting Design Intent parameter/aperture optimize mode in bulk
 */
export class SetSourceFieldCommand extends Command {
  configId: string;
  sourceId: string;
  field: string;
  oldValue: any;
  newValue: any;

  constructor(configId: string, sourceId: string, field: string, oldValue: any, newValue: any) {
    super(`Set source ${sourceId} ${field}`);
    this.configId = configId;
    this.sourceId = sourceId;
    this.field = field;
    this.oldValue = oldValue;
    this.newValue = newValue;
  }
  
  execute(): void {
    if (w.undoHistory) {
      w.undoHistory.isExecuting = true;
    }
    try {
      const data: any[] = loadSourceTableData() as any;
      const source = Array.isArray(data)
        ? data.find((s: any) => s && String(s.id) === String(this.sourceId))
        : null;
      if (source) {
        source[this.field] = this.newValue;
        saveSourceTableData(data as any);
        this.refreshUI();
      }
    } finally {
      if (w.undoHistory) {
        w.undoHistory.isExecuting = false;
      }
    }
  }
  
  undo(): void {
    if (w.undoHistory) {
      w.undoHistory.isExecuting = true;
    }
    try {
      const data: any[] = loadSourceTableData() as any;
      const source = Array.isArray(data)
        ? data.find((s: any) => s && String(s.id) === String(this.sourceId))
        : null;
      if (source) {
        source[this.field] = this.oldValue;
        saveSourceTableData(data as any);
        this.refreshUI();
      }
    } finally {
      if (w.undoHistory) {
        w.undoHistory.isExecuting = false;
      }
    }
  }
  
  refreshUI(): void {
    if (w.tableSource && w.loadSourceTableData) {
      const data = w.loadSourceTableData();
      w.tableSource.replaceData(data);
    }
  }
}

/**
 * Command for setting an Object (field point) field
 */
export class SetObjectFieldCommand extends Command {
  configId: string;
  objectId: string;
  field: string;
  oldValue: any;
  newValue: any;

  constructor(configId: string, objectId: string, field: string, oldValue: any, newValue: any) {
    super(`Set object ${objectId} ${field}`);
    this.configId = configId;
    this.objectId = objectId;
    this.field = field;
    this.oldValue = oldValue;
    this.newValue = newValue;
  }
  
  execute(): void {
    if (w.undoHistory) {
      w.undoHistory.isExecuting = true;
    }
    try {
      const data: any[] = loadObjectTableData() as any;
      const obj = Array.isArray(data)
        ? data.find((o: any) => o && String(o.id) === String(this.objectId))
        : null;
      if (obj) {
        obj[this.field] = this.newValue;
        saveObjectTableData(data as any);
        this.refreshUI();
      }
    } finally {
      if (w.undoHistory) {
        w.undoHistory.isExecuting = false;
      }
    }
  }
  
  undo(): void {
    if (w.undoHistory) {
      w.undoHistory.isExecuting = true;
    }
    try {
      const data: any[] = loadObjectTableData() as any;
      const obj = Array.isArray(data)
        ? data.find((o: any) => o && String(o.id) === String(this.objectId))
        : null;
      if (obj) {
        obj[this.field] = this.oldValue;
        saveObjectTableData(data as any);
        
        // Verify save
        const reloaded: any[] = loadObjectTableData() as any;
        const reloadedObj = Array.isArray(reloaded)
          ? reloaded.find((o: any) => o && String(o.id) === String(this.objectId))
          : null;
        reloadedObj?.[this.field];
        
        this.refreshUI();
      }
    } finally {
      if (w.undoHistory) {
        w.undoHistory.isExecuting = false;
      }
    }
  }
  
  getConfig(): Configuration {
    const sysConfig = w.loadSystemConfigurations();
    return sysConfig.configurations.find((c: Configuration) => c.name === this.configId);
  }
  
  refreshUI(): void {
    if (w.tableObject && w.loadObjectTableData) {
      const data = w.loadObjectTableData();
      w.tableObject.replaceData(data);
    }
  }
}

/**
 * Command for adding a block
 */
export class AddRowCommand extends Command {
  tableName: string;
  rowData: any;
  rowIndex: number;

  constructor(tableName: string, rowData: any, rowIndex: number, autoExecute: boolean = false) {
    super(`Add ${tableName} row`);
    this.tableName = tableName;
    this.rowData = rowData;
    this.rowIndex = rowIndex;
    if (autoExecute) {
      this.execute();
    }
  }
  
  execute(): void {
    if (w.undoHistory) w.undoHistory.isExecuting = true;
    try {
      const storageKey = this.getStorageKey();
      const data = JSON.parse(storageGetItem(storageKey) || '[]');
      data.splice(this.rowIndex, 0, this.rowData);
      storageSetItem(storageKey, JSON.stringify(data));
      
      // Temporarily set isExecuting to false for refreshUI to work properly
      if (w.undoHistory) w.undoHistory.isExecuting = false;
      this.refreshUI();
      if (w.undoHistory) w.undoHistory.isExecuting = true;
    } finally {
      if (w.undoHistory) w.undoHistory.isExecuting = false;
    }
  }
  
  undo(): void {
    if (w.undoHistory) w.undoHistory.isExecuting = true;
    try {
      const storageKey = this.getStorageKey();
      const data = JSON.parse(storageGetItem(storageKey) || '[]');
      data.splice(this.rowIndex, 1);
      storageSetItem(storageKey, JSON.stringify(data));
      
      // Temporarily set isExecuting to false for refreshUI to work properly
      if (w.undoHistory) w.undoHistory.isExecuting = false;
      this.refreshUI();
      if (w.undoHistory) w.undoHistory.isExecuting = true;
    } finally {
      if (w.undoHistory) w.undoHistory.isExecuting = false;
    }
  }
  
  getStorageKey(): string {
    const keyMap: Record<string, string> = {
      'source': 'sourceTableData',
      'object': 'objectTableData',
      'requirement': 'systemRequirementsData'
    };
    return keyMap[this.tableName] || 'sourceTableData';
  }
  
  refreshUI(): void {
    if (this.tableName === 'source' && w.tableSource && w.loadSourceTableData) {
      w.tableSource.replaceData(w.loadSourceTableData());
    } else if (this.tableName === 'object' && w.tableObject && w.loadObjectTableData) {
      w.tableObject.replaceData(w.loadObjectTableData());
    } else if (this.tableName === 'requirement' && w.systemRequirementsEditor) {
      w.systemRequirementsEditor.loadFromStorage();
      w.systemRequirementsEditor.renderTable();
      if (typeof w.systemRequirementsEditor.syncRequirementsToSystemConfigFromStorage === 'function') {
        w.systemRequirementsEditor.syncRequirementsToSystemConfigFromStorage();
      }
    }
  }
}

/**
 * Command for deleting a source/object/requirement
 */
export class DeleteRowCommand extends Command {
  tableName: string;
  rowData: any;
  rowIndex: number;

  constructor(tableName: string, rowData: any, rowIndex: number, autoExecute: boolean = false) {
    super(`Delete ${tableName} row`);
    this.tableName = tableName;
    this.rowData = rowData;
    this.rowIndex = rowIndex;
    if (autoExecute) {
      this.execute();
    }
  }
  
  execute(): void {
    if (w.undoHistory) w.undoHistory.isExecuting = true;
    try {
      const storageKey = this.getStorageKey();
      const data = JSON.parse(storageGetItem(storageKey) || '[]');
      data.splice(this.rowIndex, 1);
      storageSetItem(storageKey, JSON.stringify(data));
      
      // Temporarily set isExecuting to false for refreshUI to work properly
      if (w.undoHistory) w.undoHistory.isExecuting = false;
      this.refreshUI();
      if (w.undoHistory) w.undoHistory.isExecuting = true;
    } finally {
      if (w.undoHistory) w.undoHistory.isExecuting = false;
    }
  }
  
  undo(): void {
    if (w.undoHistory) w.undoHistory.isExecuting = true;
    try {
      const storageKey = this.getStorageKey();
      const data = JSON.parse(storageGetItem(storageKey) || '[]');
      data.splice(this.rowIndex, 0, this.rowData);
      storageSetItem(storageKey, JSON.stringify(data));
      
      // Temporarily set isExecuting to false for refreshUI to work properly
      if (w.undoHistory) w.undoHistory.isExecuting = false;
      this.refreshUI();
      if (w.undoHistory) w.undoHistory.isExecuting = true;
    } finally {
      if (w.undoHistory) w.undoHistory.isExecuting = false;
    }
  }
  
  getStorageKey(): string {
    const keyMap: Record<string, string> = {
      'source': 'sourceTableData',
      'object': 'objectTableData',
      'requirement': 'systemRequirementsData'
    };
    return keyMap[this.tableName] || 'sourceTableData';
  }
  
  refreshUI(): void {
    if (this.tableName === 'source' && w.tableSource && w.loadSourceTableData) {
      w.tableSource.replaceData(w.loadSourceTableData());
    } else if (this.tableName === 'object' && w.tableObject && w.loadObjectTableData) {
      w.tableObject.replaceData(w.loadObjectTableData());
    } else if (this.tableName === 'requirement' && w.systemRequirementsEditor) {
      w.systemRequirementsEditor.loadFromStorage();
      w.systemRequirementsEditor.renderTable();
      if (typeof w.systemRequirementsEditor.syncRequirementsToSystemConfigFromStorage === 'function') {
        w.systemRequirementsEditor.syncRequirementsToSystemConfigFromStorage();
      }
    }
  }
}

/**
 * Compound Command - groups multiple commands into one undo/redo action
 * Useful for operations that trigger multiple changes (e.g., gap auto-update)
 */
export class CompoundCommand extends Command {
  commands: Command[];

  constructor(description: string, commands?: Command[]) {
    super(description);
    this.commands = commands || [];
  }
  
  execute(): void {
    for (const cmd of this.commands) {
      cmd.execute();
    }
  }
  
  undo(): void {
    // Undo in reverse order
    for (let i = this.commands.length - 1; i >= 0; i--) {
      this.commands[i].undo();
    }
  }
  
  addCommand(command: Command): void {
    this.commands.push(command);
  }
}

// ============================================================================
// Undo History Manager
// ============================================================================

export class UndoHistory {
  undoStack: Command[];
  redoStack: Command[];
  maxSize: number;
  isExecuting: boolean;
  private readonly listeners = new Set<() => void>();

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  constructor(maxSize: number = 100) {
    this.undoStack = [];
    this.redoStack = [];
    this.maxSize = maxSize;
    this.isExecuting = false;
  }
  
  /**
   * Record a new command in the undo history
   */
  record(command: Command): void {
    if (this.isExecuting) {
      return; // Don't record undo/redo operations
    }

    this.undoStack.push(command);
    this.redoStack = []; // Clear redo stack on new command

    // Limit stack size
    if (this.undoStack.length > this.maxSize) {
      this.undoStack.shift();
    }
    
    this.notifyListeners();
  }
  
  /**
   * Undo the last command
   */
  undo(): boolean {
    if (this.undoStack.length === 0) {
      return false;
    }

    this.isExecuting = true;
    const command = this.undoStack.pop()!;
    try {
      const result = command.undo();
      this.redoStack.push(command);
      if (result && typeof (result as any).then === 'function') {
        // Async undo: keep isExecuting=true until the promise settles to prevent
        // table-change events triggered by loadActiveConfigurationToTables from
        // being recorded as new undo commands.
        (result as Promise<any>).catch(() => {}).finally(() => {
          this.isExecuting = false;
          this.notifyListeners();
        });
      } else {
        this.isExecuting = false;
      }
      this.notifyListeners();
      return true;
    } catch (_error) {
      this.isExecuting = false;
      this.notifyListeners();
      return false;
    }
  }
  
  /**
   * Redo the last undone command
   */
  redo(): boolean {
    if (this.redoStack.length === 0) {
      return false;
    }
    
    this.isExecuting = true;
    const command = this.redoStack.pop()!;
    try {
      const result = command.execute();
      this.undoStack.push(command);
      if (result && typeof (result as any).then === 'function') {
        (result as Promise<any>).catch(() => {}).finally(() => {
          this.isExecuting = false;
          this.notifyListeners();
        });
      } else {
        this.isExecuting = false;
      }
      this.notifyListeners();
      return true;
    } catch (_error) {
      this.isExecuting = false;
      this.notifyListeners();
      return false;
    }
  }
  
  canUndo(): boolean {
    return this.undoStack.length > 0;
  }
  
  canRedo(): boolean {
    return this.redoStack.length > 0;
  }
  
  /**
   * Clear all history (called on config switch, import, load)
   */
  clear(): void {
    this.undoStack = [];
    this.redoStack = [];
    this.notifyListeners();
  }
  
  /**
   * Update UI button states
   */
  notifyListeners(): void {
    for (const listener of this.listeners) listener();
    const undoBtn = document.getElementById('undo-btn') as HTMLButtonElement | null;
    const redoBtn = document.getElementById('redo-btn') as HTMLButtonElement | null;
    
    if (undoBtn) {
      undoBtn.disabled = !this.canUndo();
      undoBtn.title = this.canUndo() 
        ? `Undo: ${this.undoStack[this.undoStack.length - 1].description}` 
        : 'Nothing to undo';
    }
    
    if (redoBtn) {
      redoBtn.disabled = !this.canRedo();
      redoBtn.title = this.canRedo() 
        ? `Redo: ${this.redoStack[this.redoStack.length - 1].description}` 
        : 'Nothing to redo';
    }
  }
  
  /**
   * Get history information for debugging
   */
  getInfo(): {
    undoStackSize: number;
    redoStackSize: number;
    canUndo: boolean;
    canRedo: boolean;
    isExecuting: boolean;
  } {
    return {
      undoStackSize: this.undoStack.length,
      redoStackSize: this.redoStack.length,
      canUndo: this.canUndo(),
      canRedo: this.canRedo(),
      isExecuting: this.isExecuting
    };
  }
}

// ============================================================================
// Global Instance & Exports
// ============================================================================

// Create global instance
if (typeof window !== 'undefined') {
  w.undoHistory = new UndoHistory();
  
  // Export command classes for use in other modules
  w.Command = Command;
  w.SetSurfaceFieldCommand = SetSurfaceFieldCommand;
  w.SetRequirementCommand = SetRequirementCommand;
  w.SetRequirementEnabledBulkCommand = SetRequirementEnabledBulkCommand;
  w.SetRequirementWeightsBulkCommand = SetRequirementWeightsBulkCommand;
  w.ReorderRequirementsCommand = ReorderRequirementsCommand;
  w.ReorderTableRowsCommand = ReorderTableRowsCommand;
  w.SetSourceFieldCommand = SetSourceFieldCommand;
  w.SetObjectFieldCommand = SetObjectFieldCommand;
  w['AddRowCommand'] = AddRowCommand;
  w.DeleteRowCommand = DeleteRowCommand;
  w.CompoundCommand = CompoundCommand;
  w.UndoHistory = UndoHistory;
}
