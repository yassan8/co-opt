import { uiText } from '../../shared/ui-language';
import { useState, useRef } from 'react';
import { createWorkspaceConfiguration } from '../../../ui/configuration-handlers';
import { getConfigurationList } from '../../../data/table-configuration';
export default function ConfigurationSection() {
  const [name, setName] = useState<string | null>(null);
  const [error, setError] = useState('');
  const pending = useRef(false);
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!name?.trim() || pending.current) return;
    pending.current = true;
    try {
      await createWorkspaceConfiguration(name.trim());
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
          setName(uiText("Config") + " " + (getConfigurationList().length + 1));
        }} className="window-primary-action" type="button">{uiText("Add configuration")}</button>
        <details className="window-action-menu">
          <summary aria-label={uiText("More configuration actions")}>{uiText("More")}</summary>
          <div className="window-action-menu__panel" role="group" aria-label={uiText("Configuration actions")} onClick={(event) => { const menu = event.currentTarget.closest('details'); if (menu) menu.open = false; }}>
            <button id="duplicate-config-btn" type="button">{uiText("Duplicate")}</button>
            <button id="rename-config-btn" type="button">{uiText("Rename")}</button>
            <button id="delete-config-btn" className="is-danger" type="button">{uiText("Delete")}</button>
          </div>
        </details>
      </div>
      {name !== null && <form className="config-create-form" onSubmit={submit} onKeyDown={event => { if (event.key === 'Escape') setName(null); }}>
        <label>{uiText("Configuration name")} <input autoFocus value={name} onFocus={event => event.currentTarget.select()} onChange={event => setName(event.target.value)} required /></label>
        <button type="submit" disabled={!name.trim()}>{uiText("Create")}</button>
        <button type="button" onClick={() => setName(null)}>{uiText("Cancel")}</button>
        {error && <span role="alert">{error}</span>}
      </form>}
      <div id="config-order-list" className="config-order-list" aria-label={uiText("Configuration order")}></div>
      <div id="config-info" className="config-info"></div>
      <div className="configuration-note">
        {uiText("Use configurations to compare design states, such as Wide and Tele. Add copies the current design and selects the new state. Requirements are shared.")}
      </div>
    </section>
  );
}
