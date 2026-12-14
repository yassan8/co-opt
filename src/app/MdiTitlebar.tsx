import type { PointerEventHandler } from 'react';
import { uiText } from '../shared/ui-language';

interface MdiTitlebarProps {
  title: string;
  focused: boolean;
  collapsed: boolean;
  maximized: boolean;
  contentId: string;
  onDragStart: PointerEventHandler<HTMLDivElement>;
  onToggleCollapse: () => void;
  onToggleMaximize: () => void;
  onClose?: () => void;
}

interface WindowActionProps {
  label: string;
  path: string;
  onClick: () => void;
  expanded?: boolean;
  controls?: string;
}

function WindowAction({ label, path, onClick, expanded, controls }: WindowActionProps) {
  const name = uiText(label);
  return (
    <button type="button" className="win-mdi-btn" aria-label={name} title={name}
      aria-expanded={expanded} aria-controls={controls} onClick={onClick}>
      <svg aria-hidden="true" focusable="false" width="16" height="16" viewBox="0 0 16 16"
        fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
        <path d={path} />
      </svg>
    </button>
  );
}

export function WindowCloseAction({onClick}:{onClick:()=>void}) {
  return <WindowAction label="Close" path="M3.5 3.5l9 9 M12.5 3.5l-9 9" onClick={onClick} />;
}

export function MdiTitlebar(props: MdiTitlebarProps) {
  return (
    <div className={`win-mdi-titlebar${props.focused ? ' is-focused' : ''}`} onPointerDown={props.onDragStart}>
      <span className="win-mdi-title" title={props.title}>{props.title}</span>
      <div className="win-mdi-controls" onPointerDown={event => event.stopPropagation()}>
        <WindowAction label={props.collapsed ? 'Expand window' : 'Collapse window'}
          path={props.collapsed ? 'M3 5.5 8 10.5 13 5.5' : 'M3 10.5 8 5.5 13 10.5'}
          expanded={!props.collapsed} controls={props.contentId} onClick={props.onToggleCollapse} />
        <WindowAction label={props.maximized ? 'Restore window size' : 'Maximize window'}
          path={props.maximized ? 'M13 3 9 7 M9 3v4h4 M3 13l4-4 M3 9h4v4' : 'M9 7l4-4 M9 3h4v4 M7 9l-4 4 M3 9v4h4'}
          onClick={props.onToggleMaximize} />
        {props.onClose && <WindowCloseAction onClick={props.onClose} />}
      </div>
    </div>
  );
}
