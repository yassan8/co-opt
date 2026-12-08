import { coefficientOrder } from '../../../optical/asphere-polynomial';
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { uiText } from '../../shared/ui-language';
import { LensSheet, numberValue } from './LensSheet';

export type AsphereMode = 'none' | 'even' | 'odd' | 'qcon';
export type AsphereValues = { mode: AsphereMode; conic: number; coefficients: number[] };
export const coefficientName = (mode: AsphereMode, index: number) =>
  mode === 'qcon' ? 'Qcon ' + (index + 1) : 'A' + coefficientOrder(mode === 'odd' ? 'odd' : 'even', index+1);

type Props = {
  fieldScopes?: {conic?:string; coefficients:(string|undefined)[]};
  surface: string; originalType: string; initial: AsphereValues; allowQcon: boolean;
  apply: (values: AsphereValues) => void; close: () => void;
};

export function AsphereEditor({ surface, originalType, initial, allowQcon, apply, close, fieldScopes }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const [mode, setMode] = useState<AsphereMode>(initial.mode === 'none' ? 'even' : initial.mode);
  const [values,setValues]=useState(()=>[initial.conic,...initial.coefficients]);
  const history=useRef<{undo:number[][];redo:number[][]}>({undo:[],redo:[]});
  const [selected,setSelected]=useState(0);
  const [valid,setValid]=useState(true);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  const submit = () => {
    if (!valid) return;
    apply(mode==='none' ? {...initial,mode} : {mode,conic:values[0],coefficients:values.slice(1)});
    close();
  };
  const undoCellEdit=(event: KeyboardEvent<HTMLDialogElement>)=>{
    if (!(event.ctrlKey||event.metaKey) || event.altKey || event.target instanceof HTMLInputElement) return;
    const key=event.key.toLowerCase();
    if (key!=='z' && key!=='y') return;
    event.preventDefault();event.stopPropagation();
    const redo=key==='y'||event.shiftKey;
    const previous=(redo?history.current.redo:history.current.undo).pop();
    if (previous) {
      (redo?history.current.undo:history.current.redo).push(values);
      setValues(previous);setValid(true);
    }
  };
  return <dialog ref={dialog} className="asphere-editor" aria-labelledby={title}
    onKeyDown={undoCellEdit}
    onCancel={event => { event.preventDefault(); close(); }}>
      <h3 id={title}>{surface} · {uiText('Aspheric coefficients')}</h3>
      <label>{uiText('Surface type')} <select value={mode} onChange={e => {setMode(e.target.value as AsphereMode);setValid(true);history.current={undo:[],redo:[]};}}>
        <option value="none">{originalType}</option>
        <option value="even">{uiText('Aspheric even')}</option>
        <option value="odd">{uiText('Aspheric odd')}</option>
        {allowQcon && <option value="qcon">{uiText('Qcon')}</option>}
      </select></label>
      {mode !== 'none' && <>
        <LensSheet key={mode} caption={uiText('Aspheric coefficients')} rowHeading="Parameter" headings={['Value']}
          rowLabels={[uiText('Conic')+' K',...initial.coefficients.map((_,i)=>coefficientName(mode,i))]}
          cells={values.map((v,i)=>[{value:String(v),normalize:numberValue,
            scopeLabel:mode===initial.mode ? (i===0?fieldScopes?.conic:fieldScopes?.coefficients[i-1]) : undefined}])}
          selectedRow={selected} onSelectRow={setSelected} onValidityChange={setValid}
          apply={edits=>{
            const next=[...values];
            for(const {r,value} of edits) next[r]=Number(value);
            history.current.undo.push(values);history.current.redo=[];
            setValues(next);
          }}/>
        <p>{uiText('The connected broadband scan stops on aspheric surfaces.')}</p>
      </>}
      <footer><button type="button" onClick={close}>{uiText('Cancel')}</button>
        <button type="button" onClick={submit} disabled={!valid}>{uiText('Apply changes')}</button></footer>
  </dialog>;
}
