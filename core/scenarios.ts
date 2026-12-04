// Typed window reference to avoid TypeScript 'as any' syntax in compiled output
declare global {
  interface Window {
    [key: string]: any;
  }
}
const w: Record<string, any> = window;

import { loadSystemConfigurations, saveSystemConfigurations } from '../data/table-configuration.ts';
import { primaryTraceRows } from '../data/optical-subsystems';
import { getDesignVariableValue } from '../optimization/design-variables';
import type { Configuration } from '../data/table-configuration';

interface Scenario {
  id: string;
  name: string;
  weight: number;
  overrides: Record<string, any>;
}

interface ExpandResult {
  rows: any[];
  issues: Array<{ severity: string; phase: string; message: string }>;
}

interface ScenarioResult {
  ok: boolean;
  reason?: string;
  id?: string;
  issues?: any[];
}

function isPlainObject(v: any): v is Record<string, any> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function cloneJson<T>(v: T): T | null {
  try {
    // structuredClone is not guaranteed everywhere; JSON clone is enough for our schema.
    return JSON.parse(JSON.stringify(v));
  } catch {
    return null;
  }
}

function loadSystemConfigurationsRaw(): any {
  try {
    if (typeof localStorage === 'undefined') return null;
    return loadSystemConfigurations();
  } catch {
    return null;
  }
}

function saveSystemConfigurationsRaw(systemConfig: any): boolean {
  try {
    if (typeof localStorage === 'undefined') return false;
    saveSystemConfigurations(systemConfig);
    return true;
  } catch {
    return false;
  }
}

function getActiveConfigRef(systemConfig: any): Configuration | null {
  if (!systemConfig || !Array.isArray(systemConfig.configurations)) return null;
  const activeId = systemConfig.activeConfigId;
  return systemConfig.configurations.find(c => c && String(c.id) === String(activeId)) || systemConfig.configurations[0] || null;
}

function ensureScenarioContainer(activeCfg: Configuration): void {
  if (!activeCfg) return;
  if (!Array.isArray(activeCfg.scenarios) || activeCfg.scenarios.length === 0) {
    activeCfg.scenarios = [
      {
        id: 'base',
        name: 'Base',
        weight: 1,
        overrides: {}
      }
    ];
  }
  if (!activeCfg.activeScenarioId) {
    activeCfg.activeScenarioId = String(activeCfg.scenarios[0].id);
  }
}

function findScenario(activeCfg: Configuration, scenarioId: string): Scenario | null {
  if (!activeCfg || !Array.isArray(activeCfg.scenarios)) return null;
  const id = String(scenarioId);
  return activeCfg.scenarios.find(s => s && String(s.id) === id) || null;
}

function refreshUI(): void {
  try {
    if (w.ConfigurationManager && typeof w.ConfigurationManager.loadActiveConfigurationToTables === 'function') {
      w.ConfigurationManager.loadActiveConfigurationToTables();
    }
  } catch (_) {}


  try {
    if (w.meritFunctionEditor && typeof w.meritFunctionEditor.calculateMerit === 'function') {
      w.meritFunctionEditor.calculateMerit();
    }
  } catch (_) {}
}

export function listScenarios(): Array<{ id: string; name: string; weight: number }> {
  const systemConfig = loadSystemConfigurationsRaw();
  const activeCfg = getActiveConfigRef(systemConfig);
  if (!activeCfg) return [];
  ensureScenarioContainer(activeCfg);
  return (activeCfg.scenarios || []).map(s => ({ id: s.id, name: s.name, weight: s.weight }));
}

export function addScenario(name: string = 'Scenario', weight: number = 1): ScenarioResult {
  const systemConfig = loadSystemConfigurationsRaw();
  if (!systemConfig) return { ok: false, reason: 'systemConfigurations not found.' };
  const activeCfg = getActiveConfigRef(systemConfig);
  if (!activeCfg) return { ok: false, reason: 'Active configuration not found.' };
  ensureScenarioContainer(activeCfg);

  const id = `scn_${Date.now()}`;
  if (!activeCfg.scenarios) activeCfg.scenarios = [];
  activeCfg.scenarios.push({ id, name: String(name), weight: Number(weight) || 1, overrides: {} });
  activeCfg.activeScenarioId = id;

  saveSystemConfigurationsRaw(systemConfig);
  refreshUI();
  return { ok: true, id };
}

export function setActiveScenario(scenarioId: string): ScenarioResult {
  const systemConfig = loadSystemConfigurationsRaw();
  if (!systemConfig) return { ok: false, reason: 'systemConfigurations not found.' };
  const activeCfg = getActiveConfigRef(systemConfig);
  if (!activeCfg) return { ok: false, reason: 'Active configuration not found.' };
  ensureScenarioContainer(activeCfg);

  const scn = findScenario(activeCfg, scenarioId);
  if (!scn) return { ok: false, reason: `Scenario not found: ${scenarioId}` };

  activeCfg.activeScenarioId = String(scn.id);

  // Sync opticalSystem to the now-active scenario.
  const expanded = {rows: primaryTraceRows(activeCfg)};
  if (expanded && Array.isArray(expanded.rows)) {
    activeCfg.opticalSystem = expanded.rows;
  }

  saveSystemConfigurationsRaw(systemConfig);
  refreshUI();
  return { ok: true };
}

export function setOverride(scenarioId: string, variableId: string, value: any): ScenarioResult {
  const systemConfig = loadSystemConfigurationsRaw();
  if (!systemConfig) return { ok: false, reason: 'systemConfigurations not found.' };
  const activeCfg = getActiveConfigRef(systemConfig);
  if (!activeCfg) return { ok: false, reason: 'Active configuration not found.' };
  ensureScenarioContainer(activeCfg);

  const scn = findScenario(activeCfg, scenarioId || activeCfg.activeScenarioId || 'base');
  if (!scn) return { ok: false, reason: `Scenario not found: ${scenarioId}` };

  if (!isPlainObject(scn.overrides)) scn.overrides = {};
  if (getDesignVariableValue(activeCfg, variableId) === '') return {ok:false,reason:'Unknown prescription field'};
  scn.overrides[String(variableId)] = value;

  // Keep active scenario in sync if we changed it.
  if (String(activeCfg.activeScenarioId) === String(scn.id)) {
    const expanded = {rows: primaryTraceRows(activeCfg)};
    if (expanded && Array.isArray(expanded.rows)) {
      activeCfg.opticalSystem = expanded.rows;
    }
  }

  saveSystemConfigurationsRaw(systemConfig);
  refreshUI();
  return { ok: true };
}

export function clearOverride(scenarioId: string, variableId: string): ScenarioResult {
  const systemConfig = loadSystemConfigurationsRaw();
  if (!systemConfig) return { ok: false, reason: 'systemConfigurations not found.' };
  const activeCfg = getActiveConfigRef(systemConfig);
  if (!activeCfg) return { ok: false, reason: 'Active configuration not found.' };
  ensureScenarioContainer(activeCfg);

  const scn = findScenario(activeCfg, scenarioId || activeCfg.activeScenarioId || 'base');
  if (!scn) return { ok: false, reason: `Scenario not found: ${scenarioId}` };

  if (isPlainObject(scn.overrides)) {
    delete scn.overrides[String(variableId)];
  }

  if (String(activeCfg.activeScenarioId) === String(scn.id)) {
    const expanded = {rows: primaryTraceRows(activeCfg)};
    if (expanded && Array.isArray(expanded.rows)) {
      activeCfg.opticalSystem = expanded.rows;
    }
  }

  saveSystemConfigurationsRaw(systemConfig);
  refreshUI();
  return { ok: true };
}

export function rebuildOpticalSystemFromActiveScenario(): ScenarioResult {
  const systemConfig = loadSystemConfigurationsRaw();
  if (!systemConfig) return { ok: false, reason: 'systemConfigurations not found.' };
  const activeCfg = getActiveConfigRef(systemConfig);
  if (!activeCfg) return { ok: false, reason: 'Active configuration not found.' };

  ensureScenarioContainer(activeCfg);
  const expanded = {rows: primaryTraceRows(activeCfg)};
  if (expanded && Array.isArray(expanded.rows)) {
    activeCfg.opticalSystem = expanded.rows;
  }

  saveSystemConfigurationsRaw(systemConfig);
  refreshUI();
  return { ok: true };
}

// Global entrypoint
if (typeof window !== 'undefined') {
  w.Scenarios = {
    list: listScenarios,
    add: addScenario,
    setActive: setActiveScenario,
    setOverride,
    clearOverride,
    rebuild: rebuildOpticalSystemFromActiveScenario
  };
}
