import { useState } from 'react';
import { uiText } from '../shared/ui-language';
import { run } from './web-api.mjs';

const catalogExample = '{ "op": "catalog" }';
const mtfExample = '{ "op": "mtf", "example": "z28-400" }';

export default function JsonCommandPanel() {
  const [request, setRequest] = useState(catalogExample);
  const [result, setResult] = useState('');
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  async function submit() {
    setBusy(true); setCopied(false); setResult('');
    try {
      const response = await run(JSON.parse(request));
      setResult(JSON.stringify(response));
    } catch (error) {
      setResult(JSON.stringify({version:1,ok:false,error:String(error instanceof Error ? error.message : error)}));
    } finally { setBusy(false); }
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
      <button type="button" disabled={busy} onClick={()=>setRequest(mtfExample)}>Z 28–400 mm MTF</button>
    </div>
    <textarea id="coopt-json-request" spellCheck={false} value={request} readOnly={busy} onChange={e=>setRequest(e.target.value)} />
    <div className="command-json__tools">
      <button type="button" className="command-json__run" id="coopt-json-run" disabled={busy || !request.trim()} onClick={submit}>{uiText(busy?'Running…':'Run JSON')}</button>
      <span role="status">{busy ? uiText('Calculating…') : ''}</span>
    </div>
    <div className="command-json__tools">
      <label htmlFor="coopt-json-result">{uiText('JSON result')}</label>
      <button type="button" disabled={!result} onClick={copy}>{uiText(copied?'Copied':'Copy')}</button>
      <button type="button" disabled={!result} onClick={download}>{uiText('Save JSON')}</button>
    </div>
    <textarea id="coopt-json-result" readOnly spellCheck={false} value={result}/>
  </div>;
}
