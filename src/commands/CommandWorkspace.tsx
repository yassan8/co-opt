import { higherTermsKey, polynomialFamily } from '../../optical/asphere-polynomial';
import { displayEditorNumber, useEditorDecimalPlaces } from '../shared/editor-number-display';
import { formatOptimizeConsoleHeader, formatOptimizeConsoleRow, type OptimizeConsoleRow } from '../app/optimize-console-format';
import { operandNamesJa } from '../shared/operand-names-ja';
import JsonCommandResult, { useJsonCommand } from './JsonCommandPanel';
import { sanitizeRequirementCurrent } from '../../data/table-system-requirements.ts';
import { displaySurfaceNumber } from '../../data/optical-subsystems';
import { commandMessage } from '../shared/command-message-language';
import { uiText, getUiLanguage } from '../shared/ui-language';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { OptimizationRequest } from './optimization-command';
import { readPupilSampling, writePupilSampling } from './pupil-sampling.ts';
import {
  COMMANDS, COMPATIBILITY_NOTES, outputNumber, renderOutput, type OutputPart, CommandError, parseCommands, getCommandCompletions, surfaceInput,
  coordinateTransformSummary, planCommands, singletExample, surfaceLabel, type CommandSession, type CommandSpec,
} from './command-engine.ts';
import {
  browserCommandServices, setMeasurementMirrorOffset, commitCommandPlan, readCommandDocument, runCommandUndo,
} from './browser-command-host.ts';
import { refreshCommandSnapshot as refresh, useCommandSnapshot } from './command-surface-model.ts';
import { commitCellControl, commitLensFlip, commitLensValue, currentLensTarget, firstLensTarget, selectLensTarget, useLensTarget } from '../app/configuration-lens-session';
import { cellControl } from '../../data/lens-cell-controls';
import { getActiveConfiguration } from '../../data/table-configuration';
import { asphereFamily, lensFieldByName, lensFields, lensValue, lensValueState, parseLensValue, resolveLensTarget, supportsLensField, surfaceIdentity, type LensField } from '../../data/configuration-lens-values';
import { opticalSubsystems, prescriptionValue, subsystemSurfaces } from '../../data/optical-subsystems';
import './CommandWorkspace.css';

const HISTORY_KEY = 'coopt.commands.history.v1';
export const FOCUS_SYSTEM_CONSOLE_EVENT = 'coopt:focus-system-console';
export interface SystemConsoleMessage { id: number; text: string; optimization?: OptimizeConsoleRow | 'header' }
type TranscriptLine = { text: string; tone: 'command' | 'result' | 'error' | 'notice'; parts?: OutputPart[]; optimization?: OptimizeConsoleRow | 'header'; diagnostic?: boolean };
function numericLine(...parts: OutputPart[]): TranscriptLine {
  return {tone:'result', text:renderOutput(parts), parts};
}

function displayLine(line: TranscriptLine, digits: number|null) {
  if (line.tone === 'command') return line.text;
  if (digits === null || line.tone !== 'result') return commandMessage(line.text);
  if (line.parts) return commandMessage(renderOutput(line.parts,(raw,coef)=>displayEditorNumber(raw,digits,coef)));
  if (line.optimization) {
    if (line.optimization === 'header') return formatOptimizeConsoleHeader(digits);
    return formatOptimizeConsoleRow(line.optimization,digits,raw=>displayEditorNumber(raw,digits,true));
  }
  const text = commandMessage(line.text);
  // Legacy optical diagnostics are preformatted. Leave indices, timestamps and IDs alone.
  if (!line.diagnostic && !/^OPT · /.test(text)) return text;
  return text.replace(/(?<![\w.:])[-+]?\d+(?:\.\d+(?:[eE][+-]?\d+)?|[eE][+-]?\d+)(?![\d.:])/g,
    value=>displayEditorNumber(value,digits,true));
}
type HistoryEntry = { command: string; time: number };
type Tab = 'console' | 'reference' | 'history';
function stored<T>(key: string, fallback: T): T { try { return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback; } catch { return fallback; } }
const catalogExample = '{ "op": "catalog" }';
function CommandReferenceEntry({command, onInsert}: {command: CommandSpec; onInsert: (text: string) => void}) {
  return <div className="command-reference__entry">
    <div className="command-reference__forms" role="group" aria-label={command.name}>
      {command.usage.split(' / ').map(form =>
        <button type="button" key={form} onClick={() => onInsert(form)}><code>{form}</code></button>
      )}
    </div>
    <div className="command-reference__caption">
      <span>{uiText(command.description)}</span><small>{uiText(command.compatibility)}</small>
    </div>
  </div>;
}

export interface SystemConsoleProps {
  onOptimize: (request: OptimizationRequest) => Promise<string>;
  onAnalysis: (value: string) => void;
  onLegacyCommand: (value: string) => void | Promise<void>;
  diagnosticLines: SystemConsoleMessage[];
  onClearDiagnostics: () => void;
  onRequestOpen: () => void;
}
export default function SystemConsole({ onOptimize, onAnalysis, onLegacyCommand, diagnosticLines, onClearDiagnostics, onRequestOpen }: SystemConsoleProps) {
  const [session, setSession] = useState<CommandSession>({ surface: 1, radiusMode: true });
  const sessionRef = useRef(session);
  const digits = useEditorDecimalPlaces();
  const snapshot = useCommandSnapshot();
  const lensTarget = useLensTarget();
  const config = getActiveConfiguration();
  const targetGroup = opticalSubsystems(config).find(group=>group.id===lensTarget?.groupId);
  const targetRow = resolveLensTarget(config,lensTarget);
  const routeFace = targetGroup?.source==='route' && lensTarget?.surfaceId.startsWith('route:')
    ? subsystemSurfaces(config,targetGroup).find(surface=>'route:'+surface.id===lensTarget.surfaceId) : undefined;
  const targetSurface = targetRow ? displaySurfaceNumber(targetRow.group,targetRow.index) : routeFace?.id;
  const [input, setInput] = useState(() => new URLSearchParams(location.search).has('commands') ? catalogExample : '');
  const json = useJsonCommand();
  const [showJson, setShowJson] = useState(false);
  const firstCharacter = input.trimStart()[0];
  const jsonInput = firstCharacter === '{' || firstCharacter === '[';
  const [transcript, setTranscript] = useState<TranscriptLine[]>([]);
  const [history, setHistory] = useState<HistoryEntry[]>(() => {
    const value = stored<HistoryEntry[]>(HISTORY_KEY, []);
    return Array.isArray(value) ? value.filter(entry => typeof entry?.command === 'string').map(entry => ({ command: entry.command, time: entry.time })).slice(0, 100) : [];
  });
  const [tab, setTab] = useState<Tab>('console');
  const [filter, setFilter] = useState('');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [completionIndex, setCompletionIndex] = useState(-1);
  const [completionHidden, setCompletionHidden] = useState(false);
  const [allCompletions, setAllCompletions] = useState(false);
  const [notice, setNotice] = useState('');
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const autoScroll = useRef(true);
  const diagnosticCursor = useRef(0);
  const historyPosition = useRef(-1);
  const historyDraft = useRef('');
  const scriptInputRef = useRef<HTMLInputElement>(null);
  const latestProps = useRef({ onOptimize, onAnalysis, onLegacyCommand, onRequestOpen }); latestProps.current = { onOptimize, onAnalysis, onLegacyCommand, onRequestOpen };
  const append = (lines: TranscriptLine[]) => setTranscript(previous => [...previous, ...lines].slice(-1600));
  const focus = () => { requestAnimationFrame(() => inputRef.current?.focus()); };
  const setDraft = (value: string) => { setTab('console'); setInput(value); setCompletionHidden(true); setCompletionIndex(-1); historyPosition.current = -1; focus(); };
  const clear = () => { setTranscript([]); onClearDiagnostics(); diagnosticCursor.current = 0; };
  useEffect(() => {
    const focusInput = () => { setTab('console'); focus(); };
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (!event.isComposing && (event.ctrlKey || event.metaKey) && event.code === 'Backquote') { event.preventDefault(); latestProps.current.onRequestOpen(); }
    };
    window.addEventListener(FOCUS_SYSTEM_CONSOLE_EVENT, focusInput);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener(FOCUS_SYSTEM_CONSOLE_EVENT, focusInput);
      window.removeEventListener('keydown', onKey);
    };
  }, []);
  useEffect(() => { sessionRef.current = session; }, [session]);
  useEffect(() => {
    const last = snapshot.surfaceCount - 1;
    if (last >= 0 && sessionRef.current.surface > last) {
      const next = { ...sessionRef.current, surface: last };
      sessionRef.current = next;
      setSession(next);
    }
  }, [snapshot.configId, snapshot.surfaceCount]);
  useEffect(() => { try { localStorage.setItem(HISTORY_KEY, JSON.stringify(history)); } catch { /* Storage unavailable. */ } }, [history]);
  useEffect(() => {
    const added = diagnosticLines.filter(message => message.id > diagnosticCursor.current);
    if (!added.length) return;
    diagnosticCursor.current = added[added.length - 1].id;
    append(added.map(({ text, optimization }) => ({ tone: /failed|error|失敗/i.test(text) ? 'error' : 'result', text, optimization, diagnostic:true })));
  }, [diagnosticLines]);
  useEffect(() => {
    if (autoScroll.current && logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [transcript, tab]);
  const remember = (raw: string) => {
    const command = raw.trim();
    setHistory(old => [{ command, time: Date.now() }, ...old.filter(entry => entry.command !== command)].slice(0, 100));
  };
  const appendToConsole = append;
  const execute = async (raw = input, output?: TranscriptLine[]) => {
    const nested = output && json.running.current;
    const append = (lines: TranscriptLine[]) => {
      if (output) output.push(...lines.map(({tone,text})=>({tone,text})));
      if (!nested) appendToConsole(lines);
    };
    if (!raw.trim() || busyRef.current) return;
    busyRef.current = true; setBusy(true); if (!output) setTab('console'); setCompletionHidden(true); setNotice('');
    autoScroll.current = true;
    append([{ tone: 'command', text: `› ${raw.trim()}` }]);
    if (!nested) remember(raw);
    let designCommitted = false;
    let analysisOpened = false;
    try {
      window.__cooptFlushPendingRowsToBlocks?.();
      const parsed = parseCommands(raw);
      let parts = parsed.length===1 ? parsed[0].tokens : [];
      if (parts[0]?.toUpperCase()==='LDE') {
        const active = getActiveConfiguration();
        let selected = currentLensTarget();
        const surfaceTarget = (field: string) => {
          const group=opticalSubsystems(active).find(item=>item.id===(selected?.groupId ?? 'sequential'));
          if (!group || !/^S?\d+$/i.test(field)) throw Error('Select the optical subsystem in LDE, then use LDE SURFACE S<number>.');
          const id=Number(field.replace(/^S/i,''));
          const candidates=group.source==='rows'
            ? group.rows.filter((row,i)=>displaySurfaceNumber(group,i)===id).map(surfaceIdentity)
            : subsystemSurfaces(active,group).filter(surface=>surface.id===id).map(surface=>'route:'+surface.id);
          if (candidates.length!==1) throw Error('The surface number is absent or ambiguous in this configuration.');
          return {groupId:group.id,surfaceId:candidates[0]};
        };
        if (/^S(?:\d+|O|I|L)(?:\.\.|$)/i.test(parts[1] ?? '')) {
          if (!['SHOW','V','S','FIX','COMMON','OVERRIDE','RESET'].includes((parts[2] ?? '').toUpperCase())) throw Error('HELP LDE');
          selected = surfaceTarget(parts[1]);
          parts = [parts[0], ...parts.slice(2)];
        }
        const [,action='',field='',value='',...extra]=parts;
        const operation = action.toUpperCase();
        const connectedFit=operation==='OPTIMIZE' && parts.length===3 && field.toUpperCase()==='CONNECTED';
        if(operation==='OPTIMIZE' && (parts.length===2 || connectedFit)) {
          const target=currentLensTarget();
          if(!target) throw Error('LDE で光学系を選択してください。');
          const { optimizeLensSubsystem,optimizeConnectedLenses }=await import('../../optimization/lens-subsystem-optimizer');
          append([{tone:'result',text:connectedFit?await optimizeConnectedLenses(target.groupId):await optimizeLensSubsystem(target.groupId)}]);
          if (!output) setInput('');
          refresh();
          return;
        }
        if (operation==='SHOW' && parts.length===2) {
          const row=resolveLensTarget(active,selected);
          const group=opticalSubsystems(active).find(item=>item.id===selected?.groupId);
          const route=group?.source==='route' && active.interferometerPrescription?.design.routes.find(item=>item.setting===group.setting);
          const surface=route ? route.surfaces.find(item=>'route:'+item.id===selected?.surfaceId) : undefined;
          if(!row && !surface) throw Error(uiText('Unused in this configuration'));
          const name=group && uiText(group.name);
          const number=row ? displaySurfaceNumber(row.group,row.index) : surface?.id;
          const lines: TranscriptLine[]=[{tone:'result' as const,text:`${active.name} · ${name} · S${number}`}];
          if(row) for(const key of lensFields.filter(key=>supportsLensField(row.row,key))) {
            const state=lensValueState(row.row,key);
            const family=asphereFamily(row.row);
            const ordinal=key.startsWith('coef')?Number(key.slice(4))-1:-1;
            const fieldName=key==='coef0' ? 'A2' : ordinal>=0 ? family==='qcon'?'Qcon '+(ordinal+1):'A'+(2*ordinal+(family==='odd'?3:4))
              : key==='conic'?'K':key.toUpperCase();
            const scope=uiText(state ? state.override===undefined?'Common value':'Configuration override' : 'Original value');
            const mark=cellControl(row.row,key);
            const pickup=mark?.mode==='S' && mark.kind!=='focus' ? mark : undefined;
            const source=pickup && row.group.rows.find(item=>surfaceIdentity(item)===pickup.sourceId);
            const detail: OutputPart[] = pickup && source
              ? [' · S ← S'+displaySurfaceNumber(row.group,row.group.rows.indexOf(source))+' × ',outputNumber(pickup.scale),' + ',outputNumber(pickup.offset)]
              : [mark?.mode==='S' && mark.kind==='focus' ? ' · S FOCUS' : mark ? ' · '+mark.mode : ''];
            const v=lensValue(row.row,key);
            const value=['material','order','diffractionOrder'].includes(key) ? String(v)
              : outputNumber(v,0,key==='conic'||key.startsWith('coef')||key.startsWith('A'));
            lines.push(numericLine(fieldName+' = ',value,' · '+scope,...detail));
          }
          const family = row && polynomialFamily(row.row);
          if (row && family) {
            for (const [order,value] of Object.entries(row.row[higherTermsKey(family)] ?? {})) lines.push(numericLine('A'+order+' = ',outputNumber(value,0,true)));
          } else if(surface) {
            for(const [key,label] of [['CUY','RADIUS Y'],['CUX','RADIUS X'],['THR','REFERENCE DISTANCE'],['GLA','MATERIAL']] as const) {
              const value=prescriptionValue(surface,key);
              lines.push(numericLine(label+' = ',key==='GLA' ? String(value) : outputNumber(value),' · '+uiText('Imported optical path')));
            }
            const shape=surface.asphere;
            if(shape && shape.mode!=='none') {
              lines.push(numericLine('K = ',outputNumber(shape.conic,0,true)));
              shape.coefficients.forEach((value,i)=>lines.push(numericLine('A'+(2*i+(shape.mode==='even'?4:3))+' = ',outputNumber(value,0,true))));
            }
          }
          append(lines);
          if (!output) setInput('');
          return;
        } else if (operation==='SYSTEM' && parts.length>=3) {
          const name=parts.slice(2).join(' ');
          const matches=opticalSubsystems(active).filter(g=>g.id===name || g.name===name || uiText(g.name)===name);
          if(matches.length!==1) throw Error('光学系の名前またはIDを確認してください。');
          selectLensTarget(firstLensTarget(active,matches[0].id));
        } else if (operation==='CLEAR' && parts.length===2) selectLensTarget(null);
        else if (operation==='SURFACE' && parts.length===3) {
          selectLensTarget(surfaceTarget(field));
        } else {
          const resolved=resolveLensTarget(active,selected);
          const family=resolved && asphereFamily(resolved.row);
          const power=/^A(\d+)$/i.exec(field);
          const index=power && (family==='even'||family==='odd') ? (Number(power[1])-(family==='even'?4:3))/2+1 : 0;
          const qcon=family==='qcon' && /^Q(?:CON)?(10|[1-9])$/i.exec(field);
          const key=lensFieldByName(field) ?? (qcon?`coef${qcon[1]}` as LensField:power&&Number.isInteger(index)&&index>=(family==='even'?0:1)&&index<=10?`coef${index}` as LensField:undefined);
          if(['V','S','FIX'].includes(operation)) {
            const target=selected;
            if(!target || !resolved || !key) throw Error('LDE で対応する面と数値項目を選択してください。');
            if(operation==='S' && value.toUpperCase()==='FOCUS' && parts.length===4){
              commitCellControl(active.id,target,key,{mode:'S',kind:'focus'});
            }else if(operation==='S'){
              if(!/^S\d+$/i.test(value) || parts.length>6) throw Error('LDE S <field> S<number> [scale [offset]]');
              const sources=resolved.group.rows.filter((row,i)=>String(displaySurfaceNumber(resolved.group,i))===String(Number(value.slice(1))));
              if(sources.length!==1) throw Error('参照面の番号を確認してください。');
              commitCellControl(active.id,target,key,{mode:'S',sourceId:surfaceIdentity(sources[0]),scale:Number(extra[0]??1),offset:Number(extra[1]??0)});
            }else{
              if(parts.length!==3) throw Error('LDE V|FIX <field>');
              commitCellControl(active.id,target,key,operation==='V'?{mode:'V'}:undefined);
            }
          }else{
            const scope=operation==='COMMON'?'common':operation==='OVERRIDE'?'override':operation==='RESET'?'reset':undefined;
            if (!scope || !key || extra.length || parts.length!==(scope==='reset'?3:4)) throw Error('HELP LDE');
            commitLensValue(active.id,key,scope,scope==='reset'?undefined:parseLensValue(key,value),selected);
          }
        }
        append([{tone:'result',text:uiText('LDE operation applied')}]);
        if (!output) setInput('');
        refresh();
        return;
      }
      const current = readCommandDocument();
      if (parts[0]?.toUpperCase()==='OFFSET') {
        if (currentLensTarget()) throw Error('Use LDE CLEAR before editing the main prescription.');
        const match = /^OFFSET\s+M1\s+([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)$/i.exec(parts.join(' '));
        if (!match) throw Error('入力例：OFFSET M1 0.1 （µm）');
        await setMeasurementMirrorOffset(current.configId, Number(match[1]));
        append([{tone:'result',text:'測定鏡の変位を反映しました。'}]);
        if (!output) setInput('');
        refresh();
        return;
      }
      const numericLines = new Map<number,OutputPart[]>();
      const plan = planCommands(parsed, current.document, sessionRef.current, {
        ...browserCommandServices, text:commandMessage,
        onNumericLine:(index,parts)=>numericLines.set(index,parts),
      });
      if (currentLensTarget() && currentLensTarget()?.groupId !== 'sequential' && plan.changed) throw Error('Use an LDE command for the selected subsystem surface, or LDE CLEAR to edit the main prescription.');
      await commitCommandPlan(plan, current.configId);
      designCommitted = plan.changed;
      sessionRef.current = plan.session; setSession(plan.session);
      if(currentLensTarget() && plan.messages.length) append([{text:uiText('Main prescription output'),tone:'notice'}]);
      append(plan.messages.map((text,index) => ({ text, tone:'result', parts:numericLines.get(index) })));
      for (const action of plan.actions) {
        if (action.kind === 'optimize') {
          const text = await latestProps.current.onOptimize(action.request);
          append([{ tone: 'result', text }]);
          analysisOpened = action.request.action === 'run';
        } else if (action.kind === 'flip') {
          commitLensFlip(current.configId,currentLensTarget()?.groupId,action.first,action.last);
          append([{tone:'result',text:uiText('Flip lens') + ' · S' + action.first + '–S' + action.last}]);
        } else if (action.kind === 'pupilSampling') {
          if (action.value !== undefined) writePupilSampling(action.value);
          append([{ tone: 'result', text: `OPTION PUPIL = ${readPupilSampling() ?? 'AUTO'}` }]);
        } else if (action.kind === 'evaluate') {
          if (!window.meritFunctionEditor) window.__cooptInitMeritFunctionEditor?.();
          const editor = window.meritFunctionEditor;
          if (!editor) throw new Error(uiText('The operand evaluator is unavailable.'));
          const result = await editor.calculateOperandValueAsync({
            operand: action.operand, configId: getActiveConfiguration().id, ...action.parameters,
          });
          const { current, ok } = sanitizeRequirementCurrent(result);
          const label=(getUiLanguage()==='ja' ? operandNamesJa[action.operand]+' · ' : '') + action.operand + ' = ';
          append([ok ? numericLine(label,outputNumber(current)) : {tone:'error',text:label+current}]);
        } else if (action.kind === 'clear') clear();
        else if (action.kind === 'undo' || action.kind === 'redo') {
          const changed = await runCommandUndo(action.kind === 'redo');
          append([{ tone: 'notice', text: changed ? (action.kind === 'undo' ? '変更を取り消しました。' : '変更をやり直しました。') : '対象の変更がありません。' }]);
        } else if (action.kind === 'legacy') await latestProps.current.onLegacyCommand(action.value!);
        else { latestProps.current.onAnalysis(action.value!); analysisOpened = true; append([{ tone: 'notice', text: `${uiText("Analysis")}: ${action.value}` }]); }
      }
      if (plan.changed) append([{ tone: 'notice', text: getUiLanguage() === 'ja' ? `✓ ${plan.commands.length}コマンドを反映 · UNDO で一括取り消し` : `✓ Applied ${plan.commands.length} commands · UNDO reverses the group` }]);
      if (!output) { setInput(old => old === raw ? '' : old); historyPosition.current = -1; }
      refresh();
    } catch (error) {
      const at = error instanceof CommandError ? (getUiLanguage() === 'ja' ? `${error.line}行目: ` : `Line ${error.line}: `) : '';
      const message = error instanceof Error ? error.message : String(error);
      append([{ tone: 'error', text: `${at}${commandMessage(message)}` }, { tone: 'notice', text: designCommitted ? '設計変更は反映済みです。解析画面の状態を確認してください。' : '入力を確認してください。この入力による設計変更は反映していません。' }]);
      if (!output && error instanceof CommandError && inputRef.current) {
        const offset = raw.split('\n').slice(0, error.line - 1).reduce((sum, line) => sum + line.length + 1, 0);
        requestAnimationFrame(() => inputRef.current?.setSelectionRange(offset, offset + (raw.split('\n')[error.line - 1]?.length || 0)));
      }
    } finally { busyRef.current = false; setBusy(false); if (!analysisOpened && !output) requestAnimationFrame(() => inputRef.current?.focus()); }
  };
  useEffect(() => {
    const host = window as Window & { __cooptConsoleCommand?: (text: string) => Promise<TranscriptLine[]> };
    host.__cooptConsoleCommand = async text => {
      if (busyRef.current) throw new Error('Console busy');
      const output: TranscriptLine[] = [];
      await execute(text, output);
      return output;
    };
    return () => { delete host.__cooptConsoleCommand; };
  });
  const submit = () => {
    if (!input.trim() || busyRef.current || json.running.current) return;
    setTab('console');
    setShowJson(jsonInput);
    if (jsonInput) {
      remember(input);
      historyPosition.current = -1;
      void json.submit(input);
    } else {
      void execute();
    }
  };
  const inputLines = input.split(/[;\n]/);
  const activeLine = inputLines[inputLines.length - 1] ?? '';
  const scopedInput = surfaceInput(activeLine);
  const commandInput = scopedInput?.command ?? activeLine;
  const completions = jsonInput || completionHidden ? [] : allCompletions && !activeLine.trim() ? COMMANDS.slice(0, 9) : getCommandCompletions(activeLine);
  const completionName = (command: typeof COMMANDS[number]) =>
    [command.name, ...(command.aliases ?? [])].find(name => name.startsWith(commandInput.trim().toUpperCase())) ?? command.name;
  const activeSpec = useMemo(() => {
    const name = commandInput.trim().split(/\s+/)[0]?.toUpperCase();
    if (/^S(?:\d+|O|I)$/.test(name)) return COMMANDS.find(c => c.name === 'S');
    return COMMANDS.find(c => c.name === name || c.aliases?.includes(name));
  }, [commandInput]);
  const complete = (name: string) => {
    const boundary = Math.max(input.lastIndexOf('\n'), input.lastIndexOf(';')) + 1;
    setInput(input.slice(0, boundary) + (scopedInput ? scopedInput.selector+' ' : '') + name + ' '); setCompletionIndex(-1); setCompletionHidden(true); setAllCompletions(false); focus();
  };
  const recallHistory = (direction: number) => {
    const entries = history;
    if (historyPosition.current === -1) historyDraft.current = input;
    const position = Math.min(entries.length - 1, Math.max(-1, historyPosition.current + direction));
    historyPosition.current = position; setInput(position < 0 ? historyDraft.current : entries[position]?.command || input); setCompletionHidden(true);
  };
  const onEditorKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'l') { event.preventDefault(); if (!json.running.current) { clear(); setShowJson(false); } return; }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'r') { event.preventDefault(); setTab('history'); setFilter(''); return; }
    if (!jsonInput && event.ctrlKey && event.code === 'Space') { event.preventDefault(); setAllCompletions(true); setCompletionHidden(false); return; }
    if (event.key === 'Escape') { setCompletionHidden(true); setCompletionIndex(-1); return; }
    if (event.key === 'Tab' && completions.length) { event.preventDefault(); complete(completionName(completions[Math.max(0, completionIndex)])); return; }
    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && completions.length) {
      event.preventDefault(); setCompletionIndex(old => (old + (event.key === 'ArrowDown' ? 1 : completions.length - 1) + completions.length) % completions.length); return;
    }
    if (event.key === 'ArrowUp' && (!jsonInput || historyPosition.current >= 0) && !input.includes('\n')) { event.preventDefault(); recallHistory(1); return; }
    if (event.key === 'ArrowDown' && !input.includes('\n') && historyPosition.current >= 0) { event.preventDefault(); recallHistory(-1); return; }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      if (completionIndex >= 0 && completions[completionIndex]) complete(completionName(completions[completionIndex])); else submit();
    }
  };
  const filteredCommands = COMMANDS.filter(command => `${command.name} ${(command.aliases ?? []).join(' ')} ${command.usage} ${uiText(command.description)}`.toLowerCase().includes(filter.toLowerCase()));
  const filteredHistory = history.filter(entry => entry.command.toLowerCase().includes(filter.toLowerCase()));
  const lens = snapshot.document;
  const rows = lens.rows.slice(0, snapshot.surfaceCount);
  const selectedLabel = surfaceLabel(session.surface, rows.length);
  const selectedTransform = !!rows[session.surface] && !!coordinateTransformSummary(rows[session.surface]);
  const openScript = async (file?: File) => {
    if (!file) return;
    if (file.size > 512 * 1024) { setNotice('スクリプトは512 KB以下にしてください。'); return; }
    try { setDraft(await file.text()); setNotice(getUiLanguage() === 'ja' ? file.name + ' を読み込みました。内容を確認して実行してください。' : 'Loaded ' + file.name + '. Review the script before running it.'); }
    catch { setNotice('スクリプトを読み込めませんでした。'); }
  };
  const copyTranscript = async () => {
    try { await navigator.clipboard.writeText(transcript.map(line => line.parts ? renderOutput(line.parts,raw=>raw) : line.text).join('\n')); setNotice('ログをコピーしました'); } catch { setNotice('コピーできませんでした。ログを選択してコピーできます。'); }
  };
  const output = (
    <div className="command-console__transcript">
      {(notice || transcript.length > 0) && <div className="command-workspace__logTools"><span>{uiText(notice || 'SYSTEM OUTPUT')}</span><button onClick={() => void copyTranscript()}>{uiText("Copy")}</button><button onClick={clear} disabled={busy}>{uiText("Clear")}</button></div>}
      <div className="command-workspace__log" ref={logRef} role="log" aria-label={uiText("Command output")} aria-live="polite" aria-relevant="additions" onScroll={event => { const el = event.currentTarget; autoScroll.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; }}>
        {transcript.map((line, i) => <div key={i} className={`command-workspace__line is-${line.tone}`}>{displayLine(line,digits)}</div>)}
        {!transcript.length && <div className="command-workspace__empty">{uiText("Enter an optical command or a JSON request below.")}</div>}
      </div>
    </div>
  );
  return (
    <section className="command-workspace" aria-label={uiText("System Console")}>
      <header className="command-workspace__header">
        <div className="command-workspace__tabs" role="tablist" aria-label={uiText("Command workspace")}>
          {([['console', 'Command'], ['history', 'History'], ['reference', 'Reference']] as const).map(([value, label]) => <button key={value} role="tab" id={`command-tab-${value}`} aria-controls={`command-panel-${value}`} aria-selected={tab === value} onClick={() => { setTab(value); setFilter(''); }}>{uiText(label)}{value === 'history' && history.length ? <span className="command-workspace__count">{history.length}</span> : null}</button>)}
        </div>
      </header>
      <>
        {tab === 'console' && <div className="command-workspace__context"><span className={`command-workspace__status${busy || json.busy ? ' is-busy' : ''}`} /> <strong title={lens.title}>{lens.title}</strong>
          {lensTarget && <span role="status" aria-label={uiText('LDE target')}>{config?.name} · {targetGroup ? uiText(targetGroup.name) : lensTarget.groupId} · {targetSurface===undefined?uiText('Unused in this configuration'):'S'+targetSurface}</span>}
          <span>{uiText("surfaces")} {Math.max(0, snapshot.surfaceCount - 2)}</span><span className="command-workspace__contextSpacer" /><button disabled={busy || json.busy} onClick={() => scriptInputRef.current?.click()}>{uiText("Open script…")}</button><input ref={scriptInputRef} type="file" accept=".seq,.mac,.txt,text/plain" hidden aria-label={uiText("Select a command script")} onChange={event => { void openScript(event.target.files?.[0]); event.target.value = ''; }} /></div>}
        <div className="command-workspace__content" role="tabpanel" id={`command-panel-${tab}`} aria-labelledby={`command-tab-${tab}`}>
          {tab === 'console' && (showJson ? <JsonCommandResult job={json} /> : output)}

          {tab === 'reference' && <div className="command-reference"><div className="command-reference__heading"><input aria-label={uiText("Search commands")} placeholder={uiText("Search by command or purpose…")} value={filter} onChange={event => setFilter(event.target.value)} /><button onClick={() => setDraft('COMPAT')}>{uiText("Check compatibility")}</button></div>
            <div className="command-reference__examples"><button onClick={() => setDraft(singletExample())}>{uiText("Singlet example ↗")}</button><button onClick={() => setDraft(catalogExample)}>{uiText("JSON command list")}</button></div>
            <div className="command-reference__warning">{uiText("Specify wavelengths in nm or µm. Without units, values below 10 mean µm and values of 100 or more mean nm. Dimensions are in mm.")}</div>
            <div className="command-reference__list">{filteredCommands.map(command => <CommandReferenceEntry key={command.name} command={command} onInsert={setDraft}/>)}{!filteredCommands.length && <p>{uiText("No matching commands.")}</p>}</div>
            <details><summary>{uiText("Compatibility and limitations")}</summary>{COMPATIBILITY_NOTES.map(note => <p key={note}>{uiText(note)}</p>)}</details>
          </div>}
          {tab === 'history' && <div className="command-history"><div className="command-reference__heading"><input aria-label={uiText("Search history")} placeholder={uiText("Search command history…")} value={filter} onChange={event => setFilter(event.target.value)} /><span>{uiText("Select to edit again")}</span></div>{filteredHistory.map((entry, i) => <button key={`${entry.time}-${i}`} onClick={() => {
              setShowJson(json.busy || entry.command === json.lastRequest);
              setDraft(entry.command);
            }}><span>{new Date(entry.time).toLocaleTimeString(getUiLanguage(), { hour: '2-digit', minute: '2-digit' })}</span><code>{entry.command}</code><small>{uiText("Reuse ↗")}</small></button>)}{!filteredHistory.length && <div className="command-workspace__empty">{uiText("Executed commands appear here.")}</div>}</div>}
        </div>
        {tab === 'console' && <form className="command-editor" onSubmit={event => { event.preventDefault(); submit(); }}>
          {!!completions.length && <div className="command-completion" role="listbox" id="command-completions" aria-label={uiText("Command suggestions")}>{completions.map((command, i) => <button key={command.name} id={`command-completion-${i}`} type="button" role="option" aria-selected={completionIndex === i} className={completionIndex === i ? 'is-selected' : ''} onMouseDown={event => event.preventDefault()} onClick={() => complete(completionName(command))}><code>{completionName(command)}</code><span>{uiText(command.description)}</span><kbd>Tab</kbd></button>)}</div>}
          <label htmlFor="coopt-json-request" className="command-editor__prompt" title={`${uiText('Current surface')} S${session.surface}`}><span>›</span></label>
          <textarea ref={inputRef} id="coopt-json-request" aria-label={uiText("Optical command input")} aria-describedby="command-input-hint" aria-controls={completions.length ? 'command-completions' : undefined} aria-expanded={!!completions.length} aria-autocomplete="list" aria-activedescendant={completionIndex >= 0 && completions.length ? `command-completion-${completionIndex}` : undefined} rows={Math.min(5, Math.max(1, input.split('\n').length))} value={input} readOnly={busy || json.busy} placeholder={selectedTransform ? `${selectedLabel} SUR` : 'LIS  /  { "op": "catalog" }'} spellCheck={false} autoComplete="off" onChange={event => { setInput(event.target.value); setCompletionHidden(false); setCompletionIndex(-1); setAllCompletions(false); historyPosition.current = -1; }} onKeyDown={onEditorKeyDown} />
          <button type="submit" id="coopt-json-run" className="command-editor__run" disabled={busy || json.busy || !input.trim()}>{uiText(busy || json.busy ? 'Running' : 'Run')}<kbd>↵</kbd></button>
        </form>}
        {tab === 'console' && <footer className="command-workspace__footer" id="command-input-hint"><span>{uiText(activeSpec ? activeSpec.description : 'Enter 実行 · Shift+Enter 改行 · Tab 補完 · ↑↓ 履歴 · Ctrl+R 履歴検索')}</span><span>{rows.length ? selectedLabel : uiText('No surface')} · mm / deg</span></footer>}
      </>
    </section>
  );
}
