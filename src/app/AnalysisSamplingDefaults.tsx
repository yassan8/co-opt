import { useEffect, useState } from 'react';
import { ANALYSIS_PUPIL_SAMPLING_OPTIONS, PUPIL_SAMPLING_KEY, readPupilSampling, writePupilSampling } from '../commands/pupil-sampling';
import { maxSharedFieldSamples } from '../shared/field-sampling';
import { uiText } from '../shared/ui-language';

const settings = {
  pupil: { key: PUPIL_SAMPLING_KEY, min: 32 },
  rays: { key: 'coopt.analysis.rayCount', min: 9 },
  fields: { key: 'coopt.analysis.fieldSamples', min: 3, max: maxSharedFieldSamples },
  grid: { key: 'coopt.analysis.fieldGrid', min: 10, max: 50 },
};
type Sampling = keyof typeof settings;
export const fieldGridOptions = [10,15,20,25,30,35,40,45,50];
export const fanGridOptions = [33,65,129,257,513];

function valid(kind: Sampling, value: number) {
  const rule = settings[kind];
  return Number.isSafeInteger(value) && value >= rule.min
    && (!('max' in rule) || value <= rule.max)
    && (kind !== 'grid' || fieldGridOptions.includes(value));
}
function read(kind: Sampling) {
  if (kind === 'pupil') return readPupilSampling();
  try {
    const n = Number(localStorage.getItem(settings[kind].key));
    return valid(kind,n) ? n : null;
  } catch { return null; }
}
function save(kind: Sampling, value: string) {
  if (kind === 'pupil') return writePupilSampling(value || 'AUTO');
  const {key} = settings[kind];
  if (!value) localStorage.removeItem(key);
  else if (valid(kind,Number(value))) localStorage.setItem(key, String(Number(value)));
  else return;
  window.dispatchEvent(new Event(key));
}

// Only the setting is shared. Changes in an analysis window are local to that window.
export function useSamplingDefault<T extends number | string | null>(kind: Sampling, fallback: T, map?: (n: number) => T) {
  const readValue = () => {
    const n = read(kind);
    return n === null ? fallback : map ? map(n) : n as T;
  };
  const [value,setValue] = useState<T>(readValue);
  useEffect(() => {
    const key = settings[kind].key;
    const refresh = () => setValue(readValue());
    const storage = (e: StorageEvent) => { if (e.key === key || e.key === null) refresh(); };
    window.addEventListener('storage', storage);
    window.addEventListener(key, refresh);
    return () => {
      window.removeEventListener('storage', storage);
      window.removeEventListener(key, refresh);
    };
  }, [kind, fallback, map]);
  return [value, setValue] as const;
}

export function useRayCount(fallback: number) {
  return useSamplingDefault<number>('rays', fallback);
}

function GridDefault({kind,label,options}:{kind:'pupil'|'grid';label:string;options:readonly number[]}) {
  const [value] = useSamplingDefault<string>(kind,'',String);
  return <label className="settings-field-row">
    <span>{uiText(label)}</span>
    <select data-sampling={kind} value={value} onChange={event=>save(kind,event.target.value)}>
      <option value="">{uiText('Analysis default')}</option>
      {options.map(n=><option key={n} value={n}>{n} × {n}</option>)}
    </select>
  </label>;
}

function CountDefault({kind,label}:{kind:'rays'|'fields';label:string}) {
  const [value,setValue] = useSamplingDefault<string>(kind,'',String);
  const {min} = settings[kind];
  return <label className="settings-field-row">
    <span>{uiText(label)}</span>
    <input type="number" data-sampling={kind} min={min} max={kind==='fields'?settings.fields.max:undefined}
      step={1} value={value} placeholder={uiText('Analysis default')}
      onChange={e=>{setValue(e.target.value);save(kind,e.target.value);}}
      onBlur={()=>setValue(String(read(kind) ?? ''))}/>
  </label>;
}

export function AnalysisSamplingDefaults() {
  const [pupil] = useSamplingDefault<number>('pupil',0);
  return <section className="analysis-sampling-settings">
    <div className="settings-section-title">{uiText('Analysis sampling')}</div>
    <GridDefault kind="pupil" label="Pupil sampling" options={ANALYSIS_PUPIL_SAMPLING_OPTIONS}/>
    <CountDefault kind="rays" label="Rays (9 or more)"/>
    <CountDefault kind="fields" label="Field samples (3–51)"/>
    <GridDefault kind="grid" label="Distortion grid" options={fieldGridOptions}/>
    <div className="settings-section-help">{uiText('These are defaults for the next analysis. You can override them in each window. Clearing a number restores its default.')}</div>
    <div className="settings-note">{uiText('OPD fan includes the centre point (up to 513).')} {pupil ? Math.min(513,pupil+1) : 129} × {pupil ? Math.min(513,pupil+1) : 129}</div>
  </section>;
}
