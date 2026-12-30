import { storageSetItem } from '../../../utils/local-storage-gateway.ts';
import { uiText } from '../../shared/ui-language';
import { parseSourceSpectrum, withSourceSpectrum } from '../../../analysis/broadband-spectrum';
import { applyHybridDesignToConfiguration, readActiveCoherentDesign } from '../../../data/coherent-config-store';
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { readInputSheet, subscribeInputSheet } from '../../../data/analysis-input-sheet';
import { LensSheet } from './LensSheet';
import {
  DEFAULT_FIELD_SET_ID,
  DEFAULT_SOURCE_SET_ID,
  getActiveAnalysisSetId,
  loadSystemConfigurations,
  normalizeLensSectionAnalysisInputs,
  persistRowsToActiveAnalysisSet,
  saveSystemConfigurations,
  setActiveAnalysisSetId,
  type AnalysisFieldSet,
  type AnalysisSourceSet,
  type Configuration
} from '../../../data/table-configuration';

type AnalysisSetKind = 'source' | 'field';
type AnalysisSet = AnalysisSourceSet | AnalysisFieldSet;

function getActiveConfigurationSnapshot(): Configuration | null {
  const system = loadSystemConfigurations();
  const config = system.configurations.find((entry) => String(entry?.id) === String(system.activeConfigId)) ?? null;
  if (config) normalizeLensSectionAnalysisInputs(config);
  return config;
}

function notifyAnalysisInputSetsChanged(): void {
  window.dispatchEvent(new CustomEvent('coopt:analysis-input-sets-updated'));
  window.dispatchEvent(new CustomEvent('coopt:system-configurations-updated'));
}

function AnalysisSetToolbar({ kind }: { kind: AnalysisSetKind }) {
  const [revision, setRevision] = useState(0);
  const config = useMemo(() => getActiveConfigurationSnapshot(), [revision]);
  const sets: AnalysisSet[] = kind === 'source' ? (config?.sourceSets ?? []) : (config?.fieldSets ?? []);
  const activeSetId = config ? getActiveAnalysisSetId(kind, config) : '';
  const defaultSetId = kind === 'source' ? DEFAULT_SOURCE_SET_ID : DEFAULT_FIELD_SET_ID;
  const tableName = kind === 'source' ? 'tableSource' : 'tableObject';
  const storageKey = kind === 'source' ? 'sourceTableData' : 'objectTableData';
  const noun = kind === 'source' ? 'Source set' : 'Field set';

  const refresh = useCallback(() => setRevision((value) => value + 1), []);
  useEffect(() => {
    window.addEventListener('coopt:analysis-input-sets-updated', refresh);
    window.addEventListener('coopt:configuration-changed', refresh);
    return () => {
      window.removeEventListener('coopt:analysis-input-sets-updated', refresh);
      window.removeEventListener('coopt:configuration-changed', refresh);
    };
  }, [refresh]);

  const applySet = useCallback(async (setId: string) => {
    const currentConfig = getActiveConfigurationSnapshot();
    if (!currentConfig) return;
    const table = (window as any)[tableName];
    const currentRows = table && typeof table.getData === 'function' ? table.getData() : [];
    persistRowsToActiveAnalysisSet(kind, currentRows);
    const refreshedConfig = getActiveConfigurationSnapshot();
    if (!refreshedConfig) return;
    const availableSets: AnalysisSet[] = kind === 'source' ? (refreshedConfig.sourceSets ?? []) : (refreshedConfig.fieldSets ?? []);
    const selected = availableSets.find((entry) => entry.id === setId) ?? availableSets[0];
    if (!selected) return;
    setActiveAnalysisSetId(kind, refreshedConfig, selected.id);
    const rows = JSON.parse(JSON.stringify(selected.rows ?? []));
    try { storageSetItem(storageKey, JSON.stringify(rows)); } catch (_) {}
    if (table && typeof table.replaceData === 'function') await table.replaceData(rows);
    notifyAnalysisInputSetsChanged();
  }, [kind, storageKey, tableName]);

  const addSet = useCallback(async () => {
    const system = loadSystemConfigurations();
    const currentConfig = system.configurations.find((entry) => String(entry?.id) === String(system.activeConfigId));
    if (!currentConfig) return;
    normalizeLensSectionAnalysisInputs(currentConfig);
    const table = (window as any)[tableName];
    const rows = table && typeof table.getData === 'function' ? table.getData() : [];
    persistRowsToActiveAnalysisSet(kind, rows);
    const targetSets: AnalysisSet[] = kind === 'source' ? currentConfig.sourceSets! : currentConfig.fieldSets!;
    const id = `${kind}-set-${Date.now().toString(36)}`;
    const nextSet: AnalysisSet = {
      id,
      label: `${noun} ${targetSets.length + 1}`,
      rows: JSON.parse(JSON.stringify(rows))
    };
    targetSets.push(nextSet);
    currentConfig.metadata.modified = new Date().toISOString();
    setActiveAnalysisSetId(kind, currentConfig, id);
    saveSystemConfigurations(system);
    notifyAnalysisInputSetsChanged();
    refresh();
  }, [kind, noun, refresh, tableName]);

  const renameSet = useCallback(() => {
    const system = loadSystemConfigurations();
    const currentConfig = system.configurations.find((entry) => String(entry?.id) === String(system.activeConfigId));
    if (!currentConfig) return;
    normalizeLensSectionAnalysisInputs(currentConfig);
    const targetSets: AnalysisSet[] = kind === 'source' ? currentConfig.sourceSets! : currentConfig.fieldSets!;
    const target = targetSets.find((entry) => entry.id === getActiveAnalysisSetId(kind, currentConfig));
    if (!target) return;
    const nextLabel = window.prompt(`Rename ${noun.toLowerCase()}`, target.label)?.trim();
    if (!nextLabel) return;
    target.label = nextLabel;
    currentConfig.metadata.modified = new Date().toISOString();
    saveSystemConfigurations(system);
    notifyAnalysisInputSetsChanged();
    refresh();
  }, [kind, noun, refresh]);

  const deleteSet = useCallback(async () => {
    if (!config || activeSetId === defaultSetId) return;
    const target = sets.find((entry) => entry.id === activeSetId);
    if (!target || !window.confirm(`Delete “${target.label}”? Lens designs using it will return to the default set.`)) return;
    const system = loadSystemConfigurations();
    const currentConfig = system.configurations.find((entry) => String(entry?.id) === String(system.activeConfigId));
    if (!currentConfig) return;
    normalizeLensSectionAnalysisInputs(currentConfig);
    if (kind === 'source') currentConfig.sourceSets = currentConfig.sourceSets!.filter((entry) => entry.id !== activeSetId);
    else currentConfig.fieldSets = currentConfig.fieldSets!.filter((entry) => entry.id !== activeSetId);
    for (const binding of currentConfig.lensSectionInputs ?? []) {
      if (kind === 'source' && binding.sourceSetId === activeSetId) binding.sourceSetId = DEFAULT_SOURCE_SET_ID;
      if (kind === 'field' && binding.fieldSetId === activeSetId) binding.fieldSetId = DEFAULT_FIELD_SET_ID;
    }
    setActiveAnalysisSetId(kind, currentConfig, defaultSetId);
    currentConfig.metadata.modified = new Date().toISOString();
    saveSystemConfigurations(system);
    const defaultRows = JSON.parse(JSON.stringify(
      (kind === 'source' ? currentConfig.sourceSets : currentConfig.fieldSets)?.find((entry) => entry.id === defaultSetId)?.rows ?? []
    ));
    try { storageSetItem(storageKey, JSON.stringify(defaultRows)); } catch (_) {}
    const table = (window as any)[tableName];
    if (table && typeof table.replaceData === 'function') await table.replaceData(defaultRows);
    notifyAnalysisInputSetsChanged();
    refresh();
  }, [activeSetId, config, defaultSetId, kind, refresh, sets, storageKey, tableName]);

  return (
    <div className="analysis-set-toolbar" aria-label={uiText(noun)}>
      <label>
        <span>{uiText(noun)}</span>
        <select value={activeSetId} onChange={(event) => void applySet(event.target.value)}>
          {sets.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
        </select>
      </label>
      <button type="button" onClick={() => void addSet()}>{uiText("Duplicate")}</button>
      <details className="window-action-menu analysis-set-toolbar__menu">
        <summary aria-label={`More ${noun.toLowerCase()} actions`}>{uiText("More")}</summary>
        <div className="window-action-menu__panel" role="group">
          <button type="button" onClick={renameSet}>{uiText("Rename")}</button>
          <button type="button" className="is-danger" disabled={activeSetId === defaultSetId} onClick={() => void deleteSet()}>{uiText("Delete")}</button>
        </div>
      </details>
    </div>
  );
}

function AnalysisInputSheet({id}:{id:string}) {
  const [host,setHost]=useState<HTMLDivElement|null>(null);
  const subscribe=useCallback((listener:()=>void)=>subscribeInputSheet(host,listener),[host]);
  const sheet=useSyncExternalStore(subscribe,()=>readInputSheet(host));
  return <div ref={setHost} id={id} className="ide-table-container record-sheet">{sheet && <LensSheet key={sheet.dataRevision} {...sheet}/>}</div>;
}

export function SourceSection() {
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const current = getActiveConfigurationSnapshot()?.importedSourceSpectrum;
  return (
    <section className="source-section source-field-section ide-section-card" aria-label={uiText("Source spectrum")}>
      <AnalysisSetToolbar kind="source" />
      <div className="source-object-toolbar ide-toolbar window-commandbar" role="toolbar" aria-label={uiText("Source controls")}>
        <button id="add-source-btn" className="window-primary-action" type="button">{uiText("Add source")}</button>
        <button id="delete-source-btn" className="window-quiet-action" type="button">{uiText("Delete selected")}</button>
        <label>{uiText('Import spectrum (CSV / TSV)')} <input type="file" accept=".csv,.tsv,.txt" onChange={async event => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (!file) return;
          try {
            const table = parseSourceSpectrum(await file.text());
            const system = loadSystemConfigurations();
            const config = system.configurations.find(item => String(item.id) === String(system.activeConfigId));
            if (!config) throw new Error('No active optical configuration.');
            const { design } = readActiveCoherentDesign();
            const broadband = design.sources?.find(source => source.kind !== 'frequency-comb');
            if (broadband?.componentId) {
              const next = withSourceSpectrum(broadband, table);
              design.sources = design.sources?.map(source => source.componentId === broadband.componentId ? next : source);
              if (design.source.componentId === broadband.componentId) design.source = next;
              applyHybridDesignToConfiguration(config, design);
            }
            config.importedSourceSpectrum = table;
            delete config.meridionalScan;
            delete config.meridionalScanComparison;
            delete config.cameraScanStudy;
            saveSystemConfigurations(system);
            setError('');
            setStatus(`${table[0].wavelengthNm}–${table[table.length - 1].wavelengthNm} nm · ${table.length}`);
            window.dispatchEvent(new CustomEvent('coopt:system-configurations-updated'));
          } catch (cause) {
            setStatus('');
            setError(cause instanceof Error ? cause.message : String(cause));
          }
        }} /></label>
      </div>
      {error && <p role="alert">{error}</p>}
      {(status || current?.length) && <p role="status">{status || `${current![0].wavelengthNm}–${current![current!.length - 1].wavelengthNm} nm · ${current!.length}`}</p>}
      <AnalysisInputSheet id="table-source" />
    </section>
  );
}

export function FieldSection() {
  return (
    <section className="field-section object-section source-field-section ide-section-card" aria-label={uiText("Field")}>
      <AnalysisSetToolbar kind="field" />
      <div className="source-object-toolbar ide-toolbar window-commandbar" role="toolbar" aria-label={uiText("Field controls")}>
        <button id="add-object-btn" className="window-primary-action" type="button">{uiText("Add field")}</button>
        <div className="window-segmented-control" role="group" aria-label={uiText("Field coordinate type")}>
          <button id="object-angle-btn" type="button">{uiText("Angle")}</button>
          {/* <button id="object-height-circle-btn">Height Circle</button> */}
          <button id="object-height-rect-btn" type="button">{uiText("Object height")}</button>
          <button id="object-image-height-btn" type="button">{uiText("Image height")}</button>
        </div>
        <details className="window-action-menu">
          <summary aria-label={uiText("More field actions")}>{uiText("More")}</summary>
          <div className="window-action-menu__panel" role="group" aria-label={uiText("Field actions")} onClick={(event) => { const menu = event.currentTarget.closest('details'); if (menu) menu.open = false; }}>
            <button id="delete-object-btn" className="is-danger" type="button">{uiText("Delete selected")}</button>
          </div>
        </details>
      </div>
      <AnalysisInputSheet id="table-object" />
    </section>
  );
}

export default function SourceObjectSection() {
  return (
    <section className="source-object-container" aria-label={uiText("Source and Field")}>
      <SourceSection />
      <FieldSection />
    </section>
  );
}
