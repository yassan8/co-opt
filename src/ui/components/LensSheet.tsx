import { numericAbbe, numericIndex } from '../../../data/lens-medium';
import { displaySurfaceNumber } from '../../../data/optical-subsystems';
import { useEffect, useId, useRef, useState } from 'react';
import { uiText } from '../../shared/ui-language';
import { displayEditorNumber, useEditorDecimalPlaces } from '../../shared/editor-number-display';
import { canAutoRadius, canControl, cellControl } from '../../../data/lens-cell-controls';
import { GlassEntryAlert, MissingLensGlass, validateLensMaterial } from './LensGlassEntry';
import { LensCellProperties, toggleAutoRadius, toggleLensVariable, type CellAddress } from './LensCellProperties';

export type SheetCell = { value: string; activate?:()=>void; display?: string; hint?: string; clearable?: boolean; numeric?: boolean; coefficient?: boolean; different?: boolean; coordinates?: number[]; scopeLabel?: string; address?:CellAddress; readOnly?: boolean; choices?: string[]; choiceGroups?: SheetChoiceGroup[]; suggestions?: string[]; toggle?: 'checkbox'|'radio'; choiceLabel?: (value: string) => string; normalize?: (s: string) => string };
type SheetChoiceGroup = { label:string; values:string[] };
export function SheetOptions({choices,groups,label}:{
  choices:string[]; groups?:SheetChoiceGroup[]; label:(value:string)=>string;
}) {
  const option = (v:string) => <option key={v} value={v}>{label(v)}</option>;
  return <>{groups ? groups.map(group=>
    <optgroup key={group.label} label={group.label}>{group.values.map(option)}</optgroup>
  ) : choices.map(option)}</>;
}
type Point = { r: number; c: number };
export type SheetEdit = Point & { value: string };
export function numberValue(v:string, infinity=false, positive=false, nonzero=false) {
  if(infinity && /^(inf(?:inity)?|∞)$/i.test(v.trim())) return 'INF';
  if(!v.trim() || !Number.isFinite(Number(v)) || (positive && Number(v)<=0) || (nonzero && Number(v)===0))
    throw Error(uiText('Enter a valid value for this surface.'));
  return String(Number(v));
}
export type SheetProps = { caption: string; headings: string[]; headingHints?: Partial<Record<string,string>>; ids?: number[]; rowLabels?: string[]; rowHeading?: string; literalHeadings?:boolean; cells: SheetCell[][]; apply: (changes: SheetEdit[]) => void;
  onMoveRow?: (from:number,to:number)=>void;
  rowMovable?: (index:number)=>boolean;
  onSelectRows?: (first:number,last:number)=>void;
  rowSelection?: { indices: ReadonlySet<number>; change: (indices:Set<number>)=>void; hint:string };
  onValidityChange?: (valid:boolean)=>void;
  selectedRow: number; onSelectRow: (row: number) => void };

export function LensSheet({ caption, headings, headingHints, ids, rowLabels, rowHeading='Surface', literalHeadings=false, cells, apply, selectedRow, onSelectRow, onSelectRows, rowSelection, onValidityChange, onMoveRow, rowMovable }: SheetProps) {
  const headingText=(text:string)=>literalHeadings?text:uiText(text);
  const table = useRef<HTMLTableElement>(null);
  const listId = useId();
  const digits=useEditorDecimalPlaces();
  const [properties,setProperties]=useState<{point:Point;address:CellAddress;label:string;anchor:DOMRect}|null>(null);
  const [column,setColumn] = useState(0);
  const active = { r:selectedRow, c:Math.min(column,headings.length-1) };
  const [rangeStart,setAnchor] = useState(active);
  const lastSheetRow = useRef(selectedRow);
  const anchor = selectedRow === lastSheetRow.current ? rangeStart : active;
  const setActive = (point:Point) => { lastSheetRow.current=point.r; onSelectRow(point.r); setColumn(point.c); };
  const [draft,setDraft] = useState<string | null>(null), [error,setError] = useState<string|MissingLensGlass>('');
  const dragging = useRef(false);
  const draggedRow = useRef<number|null>(null);
  const [drop,setDrop] = useState<{row:number;after:boolean}|null>(null);
  function canMove(from:number,to:number) {
    return !!onMoveRow && to>=0 && to<cells.length && from!==to
      && (!rowMovable || cells.slice(Math.min(from,to),Math.max(from,to)+1).every((_,i)=>rowMovable(Math.min(from,to)+i)));
  }
  function moveRow(from:number,to:number) {
    if(!onMoveRow || !canMove(from,to)) return;
    onMoveRow(from,to);
    requestAnimationFrame(()=>table.current?.tBodies[0]?.rows[to]?.querySelector<HTMLButtonElement>('.sheet-row-grip')?.focus());
  }
  const clickAfterEdit = useRef(false);
  useEffect(()=>{
    const row=table.current?.tBodies[0]?.rows[selectedRow];
    const scroller=table.current?.parentElement;
    if(!row || !scroller) return;
    const revealRow=()=>{
      if(!scroller.clientHeight) return;
      const start=scroller.getBoundingClientRect().top+scroller.clientTop;
      const top=start+(table.current?.tHead?.offsetHeight??0);
      const bottom=start+scroller.clientHeight;
      const rect=row.getBoundingClientRect();
      if(rect.top<top) scroller.scrollTop+=rect.top-top;
      else if(rect.bottom>bottom) scroller.scrollTop+=rect.bottom-bottom;
    };
    revealRow();
    // Opening the detail panel or resizing the window changes the viewport
    // without changing the active row.
    const observer=new ResizeObserver(revealRow);
    observer.observe(scroller);
    return ()=>observer.disconnect();
  },[selectedRow,cells.length]);
  const pos = (p:Point) => ({r:Math.max(0,Math.min(cells.length-1,p.r)),c:Math.max(0,Math.min(headings.length-1,p.c))});
  function nextTab(r:number,c:number,step:number):Point|undefined {
    if(c+step>=0 && c+step<headings.length) return {r,c:c+step};
    if(r+step>=0 && r+step<cells.length) return {r:r+step,c:step>0?0:headings.length-1};
  }
  const focus = (p:Point) => table.current?.querySelector<HTMLElement>('[data-pos="'+p.r+','+p.c+'"]')?.focus();
  function select(p:Point,extend=false,focusCell=true,additive=false) {
    let next=pos(p);
    const first = extend && anchor.r >= 0 ? anchor.r : next.r;
    const lo=Math.min(first,next.r), hi=Math.max(first,next.r);
    if (rowSelection) {
      const indices=new Set<number>();
      if (additive) {
        for (const i of rowSelection.indices) indices.add(i);
        if (!indices.size && selectedRow>=0) indices.add(selectedRow);
      }
      if (additive && !extend && indices.has(next.r) && indices.size>1) {
        indices.delete(next.r);
        next={...next,r:[...indices].pop()!};
      } else {
        for (let i=lo; i<=hi; i++) indices.add(i);
      }
      rowSelection.change(indices);
    }
    setActive(next); if (!extend || anchor.r<0) setAnchor(next);
    onSelectRows?.(lo,hi);
    if(focusCell) focus(next);
  }
  function write(changes:SheetEdit[]) {
    try {
      const edits=changes.map(({r,c,value})=>{
        const cell=cells[r]?.[c];
        if (!cell || cell.readOnly && value !== cell.value) throw Error(uiText('Selection includes a read-only cell or exceeds the sheet.'));
        if(value===cell.value) return {r,c,value};
        let parsed=cell.address?.field==='material' ? validateLensMaterial(value) : cell.normalize ? cell.normalize(value) : value;
        if (cell.choices) {
          const choice=cell.choices.find(option=>option===parsed || (cell.choiceLabel?.(option) ?? uiText(option))===parsed);
          if (choice===undefined) throw Error(uiText('Choose a value from the list.'));
          parsed=choice;
        }
        return {r,c,value:parsed};
      }).filter(x=>cells[x.r][x.c].value!==x.value);
      if (edits.length) apply(edits);
      setError(''); onValidityChange?.(true); return true;
    } catch(e) { setError(e instanceof MissingLensGlass ? e : e instanceof Error ? e.message : String(e)); onValidityChange?.(false); return false; }
  }
  const editing = useRef(false);
  const draftRow=useRef(-1);
  useEffect(()=>{
    if(editing.current && selectedRow!==draftRow.current) {
      editing.current=false; setDraft(null); setError(''); onValidityChange?.(true);
    }
  },[selectedRow,onValidityChange]);
  function finish(p:Point,value:string,next?:Point) {
    if (!editing.current || !write([{...p,value}])) return;
    editing.current=false; setDraft(null); if(next) select(next);
  }
  function begin(p:Point,initial?:string) {
    if (cells[p.r][p.c].readOnly || cells[p.r][p.c].toggle) return;
    setActive(p); setAnchor(p); setError(''); draftRow.current=p.r; editing.current=true; setDraft(initial ?? cells[p.r][p.c].value);
  }
  const inRange=(r:number,c:number)=>(rowSelection && rowSelection.indices.size>1 ? rowSelection.indices.has(r) : r>=Math.min(active.r,anchor.r)&&r<=Math.max(active.r,anchor.r))
    &&c>=Math.min(active.c,anchor.c)&&c<=Math.max(active.c,anchor.c);
  return <div className="command-prescription subsystem-lens-scroll lens-sheet">
    <table role="grid" aria-multiselectable={rowSelection ? true : undefined} aria-label={caption} ref={table} onCopy={e=>{
      if(editing.current || (e.target as HTMLElement).closest('.sheet-row-grip')) return;
      const text=cells.map((row,r)=>row.filter((_,c)=>inRange(r,c)).map(v=>v.value)).filter(row=>row.length).map(row=>row.join('\t')).join('\n');
      e.clipboardData.setData('text/plain',text);e.preventDefault();
    }} onPaste={e=>{
      const text=e.clipboardData.getData('text/plain').replace(/\r\n?/g,'\n');
      if(editing.current && !/[\t\n]/.test(text)) return;
      e.preventDefault();
      const lines=text.replace(/\n$/,'').split('\n');
      const changes=lines.flatMap((line,i)=>line.split('\t').map((value,j)=>({r:active.r+i,c:active.c+j,value})));
      if(write(changes)){editing.current=false;setDraft(null);setAnchor(active);setActive(pos(changes[changes.length-1]));rowSelection?.change(new Set(changes.map(v=>v.r)));focus(pos(changes[changes.length-1]));}
    }}>
      <caption>{caption}</caption><thead><tr><th scope="col">{uiText(rowHeading)}</th>{headings.map(h=><th key={h} scope="col" title={headingHints?.[h] && uiText(headingHints[h])}>{headingText(h)}</th>)}</tr></thead>
      <tbody onMouseUp={()=>{dragging.current=false;}}>{cells.map((row,r)=><tr key={r} data-subsystem-surface={ids?.[r]} className={r===active.r?'is-selected':''}
        aria-selected={rowSelection ? rowSelection.indices.has(r) : undefined}
        data-drop={drop?.row===r ? (drop.after?'after':'before') : undefined}
        onDragOver={e=>{
          if(draggedRow.current===null) return;
          const rect=e.currentTarget.getBoundingClientRect();
          const after=e.clientY>=rect.top+rect.height/2;
          const insertion=r+Number(after);
          if(!canMove(draggedRow.current,insertion-Number(draggedRow.current<insertion))) {setDrop(null);return;}
          e.preventDefault();e.dataTransfer.dropEffect='move';
          setDrop({row:r,after});
        }}
        onDrop={e=>{
          const from=draggedRow.current;
          if(from===null) return;
          e.preventDefault();draggedRow.current=null;setDrop(null);
          const rect=e.currentTarget.getBoundingClientRect();
          const insertion=r+Number(e.clientY>=rect.top+rect.height/2);
          moveRow(from,insertion-Number(from<insertion));
        }}>
        <th scope="row" title={rowSelection?.hint} onClick={e=>select({r,c:0},e.shiftKey,true,e.ctrlKey||e.metaKey)}>{onMoveRow && (!rowMovable || rowMovable(r)) && <button type="button" className="sheet-row-grip"
          draggable={cells.length>1} title={uiText('Drag to reorder, or use the up and down arrow keys')}
          aria-label={uiText('Move row')+' '+(ids ? 'S'+ids[r] : r+1)} onFocus={()=>onSelectRow(r)} onMouseDown={e=>{if(e.shiftKey || (rowSelection && (e.ctrlKey||e.metaKey)))e.preventDefault();}}
          onClick={e=>{e.stopPropagation();select({r,c:0},e.shiftKey,false,e.ctrlKey||e.metaKey);}}
          onKeyDown={e=>{if(e.key==='ArrowUp'||e.key==='ArrowDown'){e.preventDefault();moveRow(r,r+(e.key==='ArrowUp'?-1:1));}}}
          onDragStart={e=>{draggedRow.current=r;e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('text/plain',String(r+1));}}
          onDragEnd={()=>{draggedRow.current=null;setDrop(null);}}>⠿</button>}{rowLabels?.[r]??'S'+ids?.[r]}</th>{row.map((cell,c)=>{
          const p={r,c}, selected=r===active.r&&c===active.c, edit=selected&&draft!==null&&draftRow.current===r;
          const label=(rowLabels?.[r]??'S'+ids?.[r])+' '+headingText(headings[c]);
          const address=cell.address;
          const rule=address && cellControl(address.row,address.field);
          const mode=rule?.mode;
          const canToggle=address && !cell.readOnly && !address.config.metadata?.locked && mode!=='S'
            && canControl(address.row,address.field);
          const canAuto=address && !address.config.metadata?.locked && mode!=='S' &&
            (mode==='A' || !cell.readOnly) && canAutoRadius(address.group,address.row,address.field);
          const issue=rule?.mode==='A' && rule.issue;
          const isIndex=address?.field==='material' && numericIndex(cell.value)!==undefined;
          const abbe=isIndex ? numericAbbe(address.row,cell.value) : undefined;
          const mediumHint=isIndex ? uiText('Refractive index nd')+' '+cell.value+' · '+uiText('Abbe number νd')+' '+(abbe??'—') : undefined;
          const original=abbe!==undefined ? cell.value+' / '+abbe : cell.display??cell.value;
          const displayed=cell.coordinates && digits!==null
            ? cell.coordinates.map(v=>displayEditorNumber(String(v),digits)).join(', ')
            : cell.numeric ? displayEditorNumber(original,digits,cell.coefficient) : original;
          const hint=address && !address.config.metadata?.locked
            ? uiText(cell.readOnly?'Cell properties':'Double-click for cell properties (Shift+F2); F2 to edit the value')
            : headings[c]==='Comment' && !edit ? cell.value : undefined;
          const raw=cell.coordinates ? cell.value : original;
          const openProperties=()=>{
            if(address && !address.config.metadata?.locked){
              setActive(p);
              const number=displaySurfaceNumber(address.group,address.group.rows.indexOf(address.row));
              const anchor=table.current!.querySelector<HTMLElement>('[data-pos="'+r+','+c+'"]')!.getBoundingClientRect();
              setProperties({point:p,address,anchor,label:'S'+number+' · '+(literalHeadings?rowLabels?.[r]?.replace(/^S\d+ · /,''):rowLabels?.[r]??uiText(headings[c]))+(literalHeadings?' · '+headings[c]:'')});
            }else begin(p);
          };
          const toggle = ()=>{if(!cell.readOnly) write([{r,c,value:cell.toggle==='radio'||cell.value!=='1'?'1':'0'}]);};
          return <td key={headings[c]} role="gridcell" tabIndex={selected||selectedRow<0&&r===0&&c===0?0:-1} data-pos={r+','+c} aria-label={label} data-control={mode} data-different={cell.different || undefined}
            onFocus={e=>{if(onMoveRow && selectedRow<0 && e.target===e.currentTarget) setActive(p);}}
            data-column={headings[c]} data-auto-issue={issue || undefined}
            aria-keyshortcuts={edit?undefined:canToggle?(canAuto?'V A':'V'):canAuto?'A':undefined}
            title={[displayed!==raw?raw:undefined,mediumHint,cell.hint,hint,issue,canAuto?uiText('A toggles automatic clear radius'):undefined,canToggle?uiText('V toggles the optimization variable'):undefined].filter(Boolean).join('\n')||undefined}
            aria-selected={inRange(r,c)} aria-readonly={!!cell.readOnly} aria-description={[mediumHint,cell.hint,cell.scopeLabel,issue,rule && uiText(rule.mode==='V'?'Optimization variable':rule.mode==='A'?'A · Auto radius':rule.kind==='focus'?'Paraxial focus solve':'Pickup solve')].filter(Boolean).join(' ') || undefined}
            data-value-scope={edit?undefined:cell.scopeLabel} className={selected?'is-active':''}
            onMouseDown={e=>{
              if(e.button!==0||edit)return;
              clickAfterEdit.current=editing.current;
              if(!editing.current){e.preventDefault();dragging.current=true;select(p,e.shiftKey,true,e.ctrlKey||e.metaKey);}
            }}
            onMouseEnter={e=>{if(dragging.current && e.buttons===1&&!editing.current)select(p,true);}}
            onClick={e=>{
              if(!edit&&!editing.current && (e.detail===0||clickAfterEdit.current))select(p,e.shiftKey,true,e.ctrlKey||e.metaKey);
              clickAfterEdit.current=false;
            }}
            onDoubleClick={cell.toggle||cell.activate?undefined:openProperties}
            onKeyDown={e=>{
              const delta=e.shiftKey?-1:1;
              if(!edit && e.shiftKey && e.key==='F2' && address){e.preventDefault();openProperties();return;}
              if(edit){
                if(e.key==='Escape'){e.preventDefault();e.stopPropagation();editing.current=false;setDraft(null);setError('');onValidityChange?.(true);focus(p);}
                if(e.key==='Tab'||e.key==='Enter'){e.preventDefault();finish(p,draft!,e.key==='Tab'?(nextTab(r,c,delta)??p):{r:r+delta,c});}
                return;
              }
              if(e.ctrlKey||e.metaKey||e.altKey||e.nativeEvent.isComposing||e.keyCode===229)return;
              if(address?.field==='semidia' && e.key.toLowerCase()==='a') {
                e.preventDefault();
                e.stopPropagation();
                if(e.repeat || editing.current || !canAuto) return;
                try {toggleAutoRadius(address);setError('');}
                catch(error) {setError(error instanceof Error ? error.message : String(error));}
                return;
              }
              if(address && e.key.toLowerCase()==='v' && (canToggle || address.field==='material')){
                e.preventDefault();
                e.stopPropagation();
                if(e.repeat || editing.current) return;
                if(!canToggle){
                  if(address.field==='material' && !cell.readOnly) setError(uiText('V requires a catalog glass on a transmitting lens surface.'));
                  return;
                }
                try {
                  toggleLensVariable(address);
                  setError('');
                } catch(error) {setError(error instanceof Error ? error.message : String(error));}
                return;
              }
              if(cell.activate && [' ','F2','Enter'].includes(e.key)){e.preventDefault();select(p);cell.activate();return;}
              if(cell.toggle && [' ','F2','Enter'].includes(e.key)){e.preventDefault();select(p);toggle();return;}
              if(e.key==='Delete' && cell.clearable && !cell.readOnly) {
                e.preventDefault();
                e.stopPropagation();
                const edits:SheetEdit[]=[];
                cells.forEach((row,i)=>row.forEach((item,j)=>{
                  if(item.clearable && !item.readOnly && inRange(i,j)) edits.push({r:i,c:j,value:''});
                }));
                write(edits);
                return;
              }
              if(e.key==='Tab') {
                const next=nextTab(r,c,delta);
                if(next){e.preventDefault();select(next);}return;
              }
              const moves:Record<string,Point>={ArrowLeft:{r,c:c-1},ArrowRight:{r,c:c+1},ArrowUp:{r:r-1,c},ArrowDown:{r:r+1,c},Home:{r,c:0},End:{r,c:headings.length-1}};
              if(e.key in moves){e.preventDefault();select(moves[e.key],e.shiftKey);}
              else if(e.key==='F2'||e.key==='Enter'){e.preventDefault();if(address && cell.readOnly) openProperties();else begin(p);}
              else if(e.key.length===1&&!cell.readOnly){e.preventDefault();begin(p,e.key);}
            }}>
            {cell.activate?<button type="button" className="sheet-lookup" tabIndex={-1} title={cell.hint}
              aria-label={cell.hint+' · '+label} onClick={e=>{e.stopPropagation();select(p);cell.activate?.();}}>{displayed}</button>:
            cell.toggle ? <input type={cell.toggle} name={cell.toggle==='radio'?listId+c:undefined} aria-label={label} tabIndex={-1} checked={cell.value==='1'} disabled={cell.readOnly}
              onMouseDown={e=>e.stopPropagation()} onClick={e=>e.stopPropagation()} onChange={()=>{select(p);toggle();}}/> : edit ? cell.choices ? <select autoFocus aria-label={label} value={draft!} onChange={e=>finish(p,e.target.value,p)}
              onBlur={e=>finish(p,e.target.value)}>
                  <SheetOptions choices={cell.choices} groups={cell.choiceGroups} label={cell.choiceLabel ?? uiText}/>
                </select>
              : <><input autoFocus aria-label={label} value={draft!} list={cell.suggestions?listId:undefined} onFocus={e=>{if(draft===cell.value)e.target.select();}}
                onChange={e=>{setDraft(e.target.value);if(error instanceof MissingLensGlass)setError('');}} onBlur={e=>finish(p,e.target.value)} />{cell.suggestions && <datalist id={listId}>
                  {cell.suggestions.map(value=><option key={value} value={value}>{cell.choiceLabel?.(value)}</option>)}</datalist>}</> : displayed}
          </td>;
        })}</tr>)}</tbody>
    </table>{error instanceof MissingLensGlass ? <GlassEntryAlert issue={error}
      choose={editing.current && cells[active.r]?.[active.c]?.address?.field==='material' ? name=>finish(active,name,active) : undefined}/>
      : error&&<p role="alert">{error}</p>}
    {properties && <LensCellProperties anchor={properties.anchor} address={properties.address} label={properties.label}
      close={()=>{setProperties(null);focus(properties.point);}}/>}
  </div>;
}
