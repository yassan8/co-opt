import { useEffect, useState } from 'react';
import { loadSystemConfigurations } from '../../data/table-configuration';
import { useLabel } from '../ui/components/SurfaceControls';
import { InterferogramPanel } from './InterferogramPanel';
import { subscribeActiveCoherentDesign } from '../../data/coherent-config-store';
import { isOtherTabProjectEvent } from '../../utils/local-storage-gateway';
import { uiText } from '../shared/ui-language';
import { ExecutionPanel } from './ExecutionPanel';
import { PlaneSignalPanel } from './PlaneSignalPanel';
import './CoherentSignalPage.css';

export function CoherentSignalPage() {
  const t=useLabel();
  const [mode,setMode]=useState('plane');
  const [system,setSystem]=useState(loadSystemConfigurations);
  const config=system.configurations.find(c=>String(c.id)===String(system.activeConfigId))??system.configurations[0];
  useEffect(() => {
    const refresh = () => setSystem(loadSystemConfigurations());
    const onStorage = (event: StorageEvent) => {
      if (!isOtherTabProjectEvent(event) && (event.key == null || event.key === 'systemConfigurations' ||
          event.key.startsWith('coopt.analysisInput.'))) refresh();
    };
    const unsubscribe = subscribeActiveCoherentDesign(refresh);
    window.addEventListener('storage', onStorage);
    window.addEventListener('coopt:system-configurations-updated', refresh);
    return () => {
      unsubscribe();
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('coopt:system-configurations-updated', refresh);
    };
  }, []);
  return <div className="analysis-window-page coherent-signal-page" data-analysis-kind="coherent-interferometer">
    <header className="scan-bar scan-view">
      <select aria-label={t('解析方式','Analysis mode')} value={mode} onChange={e=>setMode(e.target.value)}>
        <option value="plane">{uiText('Plane wave synthesis')}</option>
        <option value="single">{t('単一波面','Single wavefront')}</option>
        <option value="two">{t('2光路（構成）','Two paths (configurations)')}</option>
      </select><span>{config?.name}</span>
    </header>
    <ExecutionPanel />
    {mode==='plane' ? <PlaneSignalPanel key={String(config?.id ?? '')} config={config} /> :
      config && <InterferogramPanel key={mode+'-'+config.id} config={config} configs={system.configurations} two={mode==='two'}/>}
  </div>;
}
export default CoherentSignalPage;
