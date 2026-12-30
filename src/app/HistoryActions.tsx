import { useSyncExternalStore } from 'react';
import type { UndoHistory } from '../../core/undo-history';
import { uiText } from '../shared/ui-language';

type Props = {
  icons?: boolean;
  onUndo: () => void;
  onRedo: () => void;
};

export function HistoryActions({ icons, onUndo, onRedo }: Props) {
  const history: UndoHistory = window.undoHistory;
  const canUndo = useSyncExternalStore(history.subscribe, () => history.canUndo() && !history.isExecuting);
  const canRedo = useSyncExternalStore(history.subscribe, () => history.canRedo() && !history.isExecuting);
  return <HistoryButtons {...{icons,onUndo,onRedo,canUndo,canRedo}}/>;
}

// Stateless presentation also used for a document-local undo stack in co-light.
export function HistoryButtons({icons,onUndo,onRedo,canUndo,canRedo}:Props&{canUndo:boolean;canRedo:boolean}){
  const button = (undo: boolean) => {
    const name = uiText(undo ? 'Undo' : 'Redo');
    const shortcut = uiText(undo ? 'Undo (Ctrl+Z / Cmd+Z)' : 'Redo (Ctrl+Y / Cmd+Shift+Z)');
    return <button type="button" className={icons ? 'app-shell__historyButton' : 'app-shell__menuAction'}
      title={shortcut} aria-label={name} aria-keyshortcuts={undo ? 'Control+Z Meta+Z' : 'Control+Y Meta+Shift+Z'}
      disabled={undo ? !canUndo : !canRedo} onClick={undo ? onUndo : onRedo}>
      {icons ? <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" aria-hidden="true" focusable="false">
        <path d="M9 4 3 10l6 6M3 10h10a8 8 0 0 1 8 8v1" transform={undo ? undefined : 'translate(24 0) scale(-1 1)'} />
      </svg> : name}
    </button>;
  };
  return <>{button(true)}{button(false)}</>;
}
