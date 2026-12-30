import { uiText } from '../../shared/ui-language';
import { useEffect, useState, useRef } from 'react';
import { refreshConfigurationList, createWorkspaceConfiguration, renameWorkspaceConfiguration } from '../../../ui/configuration-handlers';
import { openLensConfiguration } from '../../app/configuration-lens-session';
import { ConfigurationLensValues } from './ConfigurationLensValues';
import { NavigatorLabel } from './NavigatorLabel';
import { getConfigurationList, loadSystemConfigurations } from '../../../data/table-configuration';
function useConfigurationProject() {
  const [project,setProject]=useState(loadSystemConfigurations);
  useEffect(()=>{
    const refresh=()=>setProject(loadSystemConfigurations());
    const events=['coopt:system-configurations-updated','coopt:project-replaced','storage'];
    events.forEach(event=>window.addEventListener(event,refresh));
    return ()=>events.forEach(event=>window.removeEventListener(event,refresh));
  },[]);
  return project;
}

export function ActiveConfigurationPicker(){
  const project=useConfigurationProject();
  const [error,setError]=useState('');
  return <div className="workspace-config-picker"><label>
    <NavigatorLabel icon="layers" label="Active configuration" />
    <select aria-label={uiText('Active configuration')} value={project.activeConfigId} onChange={e=>{setError('');void openLensConfiguration(e.target.value).catch(e=>setError(String(e)));}}>
    {project.configurations.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
    {error && <span role="alert">{error}</span>}</div>;
}

export default function ConfigurationSection({compare=false}: {compare?:boolean} = {}) {
  const project=useConfigurationProject();
  const [name, setName] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [renameId, setRenameId] = useState<string | null>(null);
  const pending = useRef(false);
  useEffect(() => {
    const close = () => setName(null);
    window.addEventListener('coopt:project-replaced', close);
    return () => window.removeEventListener('coopt:project-replaced', close);
  }, []);
  function beginRename(id: string | undefined) {
    const config = project.configurations.find(item => String(item.id) === id);
    if (!config) return;
    setError('');
    setRenameId(String(config.id));
    setName(config.name);
  }
  useEffect(refreshConfigurationList,[project]);
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!name?.trim() || pending.current) return;
    pending.current = true;
    try {
      if (renameId === null) await createWorkspaceConfiguration(name.trim());
      else renameWorkspaceConfiguration(renameId, name.trim());
      setName(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      pending.current = false;
    }
  }
  return (
    <section className="configuration-section ide-section-card" aria-label={uiText("Configuration")}>
      <div className="configuration-controls ide-toolbar window-commandbar" role="toolbar" aria-label={uiText("Configuration controls")}>
        <button id="add-config-btn" onClick={event => {
          event.stopPropagation();
          setError('');
          setRenameId(null);
          setName(uiText("Config") + " " + (getConfigurationList().length + 1));
        }} className="window-primary-action" type="button">{uiText("Add configuration")}</button>
        <button id="rename-config-btn" type="button" onClick={() => beginRename(String(project.activeConfigId))}>{uiText("Rename")}</button>
        <details className="window-action-menu">
          <summary aria-label={uiText("More configuration actions")}>{uiText("More")}</summary>
          <div className="window-action-menu__panel" role="group" aria-label={uiText("Configuration actions")} onClick={(event) => { const menu = event.currentTarget.closest('details'); if (menu) menu.open = false; }}>
            <button id="duplicate-config-btn" type="button">{uiText("Duplicate")}</button>
            <button id="delete-config-btn" className="is-danger" type="button">{uiText("Delete")}</button>
          </div>
        </details>
      </div>
      {name !== null && <form key={renameId ?? "add"} className="config-create-form" onSubmit={submit} onKeyDown={event => { if (event.key === 'Escape') setName(null); }}>
        <label>{uiText("Configuration name")} <input autoFocus value={name} onFocus={event => event.currentTarget.select()} onChange={event => setName(event.target.value)} required /></label>
        <button type="submit" disabled={!name.trim()}>{uiText(renameId === null ? "Create" : "Rename")}</button>
        <button type="button" onClick={() => setName(null)}>{uiText("Cancel")}</button>
        {error && <span role="alert">{error}</span>}
      </form>}
      <div id="config-order-list" className="config-order-list" aria-label={uiText("Configuration order")}
        onDoubleClick={e => beginRename((e.target as HTMLElement).closest<HTMLElement>('[data-config-id]')?.dataset.configId)}
        onKeyDown={e => {
          if (e.key !== 'F2') return;
          e.preventDefault();
          beginRename((e.target as HTMLElement).closest<HTMLElement>('[data-config-id]')?.dataset.configId);
        }}></div>
      <div id="config-info" className="config-info"></div>
      {compare && <ConfigurationLensValues project={project}/>}
    </section>
  );
}
