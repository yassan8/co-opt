import { useEffect, useMemo, useRef, useState } from 'react';
import { displayEditorNumber, useEditorDecimalPlaces } from '../shared/editor-number-display';
import { uiText } from '../shared/ui-language';
import { run } from './web-api.mjs';

type MtfProgress = { completed: number; total: number };

export function useJsonCommand() {
  const [lastRequest, setLastRequest] = useState('');
  const [result, setResult] = useState('');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<MtfProgress | null>(null);
  const [outcome, setOutcome] = useState('');
  const running = useRef<AbortController | null>(null);

  async function submit(request: string) {
    if (running.current) return;
    const active = new AbortController();
    running.current = active;
    setLastRequest(request.trim());
    setBusy(true);
    setResult('');
    setProgress(null);
    setOutcome('');
    try {
      const response = await run(JSON.parse(request), { signal: active.signal, onMtfProgress: setProgress });
      setResult(JSON.stringify(response));
      setOutcome(response.ok ? 'Completed' : 'Failed');
    } catch (error) {
      setResult(JSON.stringify({ version: 1, ok: false, error: error instanceof Error ? error.message : String(error) }));
      setOutcome('Failed');
    } finally {
      if (active.signal.aborted) setOutcome('Cancelled');
      running.current = null;
      setBusy(false);
      setProgress(null);
    }
  }

  return { lastRequest, result, busy, progress, outcome, running, submit };
}

export default function JsonCommandResult({ job }: { job: ReturnType<typeof useJsonCommand> }) {
  const { result, progress, busy, outcome, running } = job;
  const field = useRef<HTMLTextAreaElement>(null);
  const digits = useEditorDecimalPlaces();
  // Match complete JSON strings first so IDs and labels containing numbers survive.
  // Keep integer counts and indices intact. Copy and download use the raw JSON.
  const shown = useMemo(()=>digits === null ? result : result.replace(
    /"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g,
    token=>token[0]==='"' || !/[.eE]/.test(token) ? token : displayEditorNumber(token,digits,true)
  ),[digits,result]);

  const [copied, setCopied] = useState(false);
  useEffect(() => setCopied(false), [result]);

  async function copy() {
    try { await navigator.clipboard.writeText(result); setCopied(true); }
    catch { field.current?.focus(); field.current?.select(); }
  }

  function download() {
    const url = URL.createObjectURL(new Blob([result], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'co-opt-result.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return <div className="command-json">
    <div className="command-json__tools">
      <label htmlFor="coopt-json-result">{uiText('JSON result')}</label>
      <span role="status">{!busy ? uiText(outcome) : progress?.total
        ? `MTF · ${uiText('Field points')} ${progress.completed} / ${progress.total}`
        : uiText(progress ? 'Loading…' : 'Running…')}</span>
      {progress && progress.total > 0 && <progress aria-label={uiText('Field points')} value={progress.completed} max={progress.total} />}
      {progress && <button type="button" id="coopt-json-cancel" onClick={() => running.current?.abort()}>{uiText('Cancel')}</button>}
      {result && <>
        <button type="button" onClick={copy}>{uiText(copied ? 'Copied' : 'Copy')}</button>
        <button type="button" onClick={download}>{uiText('Save JSON')}</button>
      </>}
    </div>
    <textarea ref={field} id="coopt-json-result" readOnly spellCheck={false} wrap="soft" value={shown} />
  </div>;
}
