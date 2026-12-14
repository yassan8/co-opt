import { useEffect, useState } from 'react';
import { uiText } from '../shared/ui-language';

const key = 'coopt.ui.editorRowHeight';
const min = 20;
const max = 72;
const valid = (value: number) => Number.isInteger(value) && value >= min && value <= max;

function readHeight(): string {
  try {
    const value = Number(localStorage.getItem(key));
    return valid(value) ? String(value) : '';
  } catch {
    return '';
  }
}

function applyHeight(height: string) {
  const root = document.documentElement;
  root.toggleAttribute('data-editor-row-height', !!height);
  if (height) root.style.setProperty('--editor-row-height', height + 'px');
  else root.style.removeProperty('--editor-row-height');
}

// Each editor window owns its document. Storage events also reach open settings frames.
function subscribe(listener: (height: string) => void) {
  const onStorage = (event: StorageEvent) => {
    if (event.key === key || event.key === null) listener(readHeight());
  };
  window.addEventListener('storage', onStorage);
  return () => window.removeEventListener('storage', onStorage);
}

export function installEditorRowHeight() {
  applyHeight(readHeight());
  return subscribe(applyHeight);
}

export function EditorRowHeightField() {
  const [draft, setDraft] = useState(readHeight);
  useEffect(() => subscribe(setDraft), []);
  const save = (value: string) => {
    setDraft(value);
    if (value && !valid(Number(value))) return;
    const height = value ? String(Number(value)) : '';
    try {
      if (height) localStorage.setItem(key, height);
      else localStorage.removeItem(key);
    } catch { /* Keep the local display usable when storage is blocked. */ }
    applyHeight(height);
  };
  return <>
    <label className="settings-field-row">
      <span>{uiText('Row height (px)')}</span>
      <input type="number" min={min} max={max} step="1" value={draft}
        aria-describedby="editor-row-height-help" placeholder={uiText('Auto (default)')}
        onChange={event => save(event.currentTarget.value)}
        onBlur={() => setDraft(readHeight())}
        onKeyDown={event => {
          if (event.key === 'Enter' && event.currentTarget.reportValidity()) event.currentTarget.blur();
        }} />
    </label>
    <div className="settings-section-help" id="editor-row-height-help">
      {min}–{max} px. {uiText('Leave blank for automatic height. Rows expand to fit multiple lines.')}
    </div>
  </>;
}
