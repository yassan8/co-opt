import { uiText } from '../../shared/ui-language';
export default function ConfigurationSection() {
  return (
    <section className="configuration-section ide-section-card" aria-label={uiText("Configuration")}>
      <div className="configuration-controls ide-toolbar window-commandbar" role="toolbar" aria-label={uiText("Configuration controls")}>
        <button id="add-config-btn" className="window-primary-action" type="button">{uiText("Add configuration")}</button>
        <details className="window-action-menu">
          <summary aria-label={uiText("More configuration actions")}>{uiText("More")}</summary>
          <div className="window-action-menu__panel" role="group" aria-label={uiText("Configuration actions")} onClick={(event) => { const menu = event.currentTarget.closest('details'); if (menu) menu.open = false; }}>
            <button id="duplicate-config-btn" type="button">{uiText("Duplicate")}</button>
            <button id="rename-config-btn" type="button">{uiText("Rename")}</button>
            <button id="delete-config-btn" className="is-danger" type="button">{uiText("Delete")}</button>
          </div>
        </details>
      </div>
      <div id="config-order-list" className="config-order-list" aria-label={uiText("Configuration order")}></div>
      <div id="config-info" className="config-info"></div>
      <div className="configuration-note">
        {uiText("Source/Field sets belong to this configuration. Requirements are shared.")}
      </div>
    </section>
  );
}
