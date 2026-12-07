import { useRef, useState } from 'react';
import { uiText } from '../shared/ui-language';
import { run } from './web-api.mjs';

const catalogExample = '{ "op": "catalog" }';
type MtfProgress = { completed:number; total:number };

export default function JsonCommandPanel() {
  const [request, setRequest] = useState(catalogExample);
  const [result, setResult] = useState('');
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [progress, setProgress] = useState<MtfProgress | null>(null);
  const [outcome, setOutcome] = useState('');
  const controller = useRef<AbortController | null>(null);

  async function submit() {
    if (controller.current) return;
    const active = new AbortController();
    controller.current = active;
    setBusy(true); setCopied(false); setResult(''); setOutcome('');
    try {
      const response = await run(JSON.parse(request), {signal: active.signal, onMtfProgress:setProgress});
      setResult(JSON.stringify(response));
      setOutcome(response.ok ? 'Completed' : 'Failed');
    } catch (error) {
      setResult(JSON.stringify({version:1,ok:false,error:String(error instanceof Error ? error.message : error)}));
      setOutcome('Failed');
    } finally {
      if (active.signal.aborted) setOutcome('Cancelled');
      controller.current = null; setBusy(false); setProgress(null);
    }
  }
  function download() {
    const url = URL.createObjectURL(new Blob([result],{type:'application/json'}));
    const link = document.createElement('a');
    link.href=url; link.download='co-opt-result.json'; link.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  async function copy() {
    try { await navigator.clipboard.writeText(result); setCopied(true); }
    catch { const el=document.querySelector<HTMLTextAreaElement>('#coopt-json-result'); el?.focus(); el?.select(); }
  }

  return <div className="command-json">
    <div className="command-json__tools">
      <label htmlFor="coopt-json-request">{uiText('JSON request')}</label>
      <button type="button" disabled={busy} onClick={()=>setRequest(catalogExample)}>{uiText('Command list')}</button>
    </div>
    <textarea id="coopt-json-request" spellCheck={false} value={request} readOnly={busy} onChange={e=>setRequest(e.target.value)} />
    <div className="command-json__tools">
      <button type="button" className="command-json__run" id="coopt-json-run" disabled={busy || !request.trim()} onClick={submit}>{uiText(busy?'Running…':'Run JSON')}</button>
      {progress && <button type="button" id="coopt-json-cancel" onClick={()=>controller.current?.abort()}>{uiText('Cancel')}</button>}
      <span role="status">{!busy ? uiText(outcome) : progress?.total
        ? `MTF · ${uiText('Field points')} ${progress.completed} / ${progress.total}`
        : uiText(progress ? 'Loading…' : 'Running…')}</span>
      {progress && progress.total > 0 && <progress aria-label={uiText('Field points')} value={progress.completed} max={progress.total}/>}
    </div>
    <div className="command-json__tools">
      <label htmlFor="coopt-json-result">{uiText('JSON result')}</label>
      <button type="button" disabled={!result} onClick={copy}>{uiText(copied?'Copied':'Copy')}</button>
      <button type="button" disabled={!result} onClick={download}>{uiText('Save JSON')}</button>
    </div>
    <textarea id="coopt-json-result" readOnly spellCheck={false} wrap="soft" value={result}/>
  </div>;
}
