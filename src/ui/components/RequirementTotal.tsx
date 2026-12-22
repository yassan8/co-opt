import { useEffect, useState } from 'react';
import { loadSystemConfigurations } from '../../../data/table-configuration';
import { formatRequirementScore, requirementInputs, requirementTableScore } from '../../../optimization/requirement-score';
import { useLensOptimizationRunning, useVisibleRequirements } from '../../app/optimizer-lens-preview';
import { uiText } from '../../shared/ui-language';

type Row = Record<string, any>;

// Opening the table is optional. Use its live results when available, otherwise
// share the pre-run evaluation with Optimize. Never write to the saved design.
export function RequirementTotal() {
  const [rows, setRows] = useState<Row[]>([]);
  const [progress, setProgress] = useState('');
  const running = useLensOptimizationRunning();
  const {preview, visibleRows} = useVisibleRequirements(rows);

  useEffect(() => {
    if (running) { setProgress(''); return; } // previews use the rows from the start of the run
    const host = window as any;
    let latest: {input:string} | undefined;
    let timer: number | undefined;
    let closed = false;
    const tableChanged = () => {
      const editor = host.systemRequirementsEditor;
      if (!editor) return false;
      window.clearTimeout(timer);
      latest = undefined;
      setRows([...editor.getData()]);
      return true;
    };
    const onProgress = (event: Event) => setProgress((event as CustomEvent<string>).detail);
    const reset = () => {
      window.clearTimeout(timer);
      setProgress('');
      latest = undefined;
      setRows([]);
    };
    const refresh = (event?: Event) => {
      if (tableChanged()) return;
      const project = loadSystemConfigurations();
      const next = project.systemRequirements ?? [];
      const input = requirementInputs(project, next);
      if (latest?.input === input && event?.type !== 'coopt:project-replaced') return;
      const request = {input};
      latest = request;
      window.clearTimeout(timer);
      const {reqCount,score} = requirementTableScore(next);
      // A completed run already evaluated the committed prescription. A file
      // load strips derived values, so it cannot display another design's score.
      setRows(next);
      if (!reqCount || Number.isFinite(score)) return;
      timer = window.setTimeout(async () => {
        if (closed || latest !== request || tableChanged() || !host.__cooptDisplayRequirements) return;
        try {
          const result = await host.__cooptDisplayRequirements(next, input);
          if (!closed && latest === request && !host.systemRequirementsEditor) setRows(result);
        } catch (error) {
          if (!closed && latest === request) console.warn('[Requirements] Unable to evaluate the current design',error);
        }
      }, 300);
    };

    const inputs = ['coopt:project-replaced','coopt:system-configurations-updated','coopt:configuration-changed'];
    const outputs = ['coopt:requirements-data-changed','coopt:requirements-updated'];
    window.addEventListener('coopt:project-replacing',reset);
    window.addEventListener('coopt:requirements-progress',onProgress);
    inputs.forEach(name=>window.addEventListener(name,refresh));
    outputs.forEach(name=>window.addEventListener(name,tableChanged));
    refresh();
    return () => {
      closed = true;
      window.clearTimeout(timer);
      window.removeEventListener('coopt:project-replacing',reset);
      window.removeEventListener('coopt:requirements-progress',onProgress);
      inputs.forEach(name=>window.removeEventListener(name,refresh));
      outputs.forEach(name=>window.removeEventListener(name,tableChanged));
    };
  }, [running]);

  const {score} = requirementTableScore(visibleRows);
  const pending = !running && !!progress && !Number.isFinite(score);
  return <output className="win-statusbar-pane requirements-total" data-preview={!!preview}
    aria-busy={pending} title={Number.isFinite(score) ? String(score) : undefined}>
    {uiText('Total score')} <strong>{pending ? uiText('Calculating…') + ' ' + progress : formatRequirementScore(score)}</strong>
  </output>;
}
