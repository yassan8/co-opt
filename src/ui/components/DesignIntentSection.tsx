import { uiText } from '../../shared/ui-language';
import { useEffect, useId, useState } from 'react';
import { DESIGN_CONNECTION_SELECTED_EVENT } from '../../app/nonsequential-render-overlay.ts';
import { OpticalSubsystemEditor } from './OpticalSubsystemEditor';
import { EditorTabs } from './EditorTabs';

interface DesignIntentProps { openExtended?: () => void; manageConfigurations?:()=>void }
const intentTabs = [
  ['lens', 'Lens data editor'],
  ['connections', 'Subsystem connections'],
] as const;
export const OPEN_LENS_WORKSPACE = 'coopt:open-lens-workspace';
export default function DesignIntentSection({ openExtended, manageConfigurations }: DesignIntentProps = {}) {
  const [active, setActive] = useState<typeof intentTabs[number][0]>('lens');
  const id = useId();
  const showLens = () => {
    setActive('lens');
    requestAnimationFrame(() => document.getElementById(id+'-tab-lens')?.focus({preventScroll:true}));
  };
  useEffect(() => {
    const openLens = () => setActive('lens');
    const openConnections = () => setActive('connections');
    window.addEventListener(OPEN_LENS_WORKSPACE, openLens);
    window.addEventListener(DESIGN_CONNECTION_SELECTED_EVENT, openConnections);
    return () => {
      window.removeEventListener(OPEN_LENS_WORKSPACE, openLens);
      window.removeEventListener(DESIGN_CONNECTION_SELECTED_EVENT, openConnections);
    };
  }, []);
  return (
    <section className="optical-system-section ide-section-card" id="design-intent-container" data-workspace={active} aria-label={uiText("Design Intent")}>
      <div className="design-editor-tools"><EditorTabs<typeof active> id={id} label="Design Intent" tabs={intentTabs} active={active} select={setActive}/>
        {manageConfigurations && <button type="button" onClick={manageConfigurations}>{uiText('Configuration comparison')}</button>}
      </div>
      <OpticalSubsystemEditor active={active} panelId={id} openLens={showLens} openExtended={openExtended} openTab={setActive} />
      <div id="table-optical-system" className="di-derived-surface-host" aria-hidden="true" />
    </section>
  );
}
