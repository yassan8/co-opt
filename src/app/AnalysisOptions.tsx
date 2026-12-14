import { type ReactNode, useEffect, useRef } from 'react';
import { uiText } from '../shared/ui-language';

type Props = { children: ReactNode; className?: string; panelClassName?: string };

/** Fields stay mounted, including during scripted runs. Anchor the popup to
 * the entire command bar so wrapped controls can still be clicked. */
export function AnalysisOptions({ children, className = '', panelClassName = '' }: Props) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const popup = ref.current!;
    const doc = popup.ownerDocument;
    const outside = (event: Event) => {
      if (popup.open && !event.composedPath().includes(popup)) popup.open = false;
    };
    doc.addEventListener('pointerdown', outside, true);
    doc.addEventListener('focusin', outside);
    return () => {
      doc.removeEventListener('pointerdown', outside, true);
      doc.removeEventListener('focusin', outside);
    };
  }, []);
  return <details className={('analysis-window-options ' + className).trim()} ref={ref}
    onKeyDown={event => {
      const popup = event.currentTarget;
      if (event.key !== 'Escape' || !popup.open || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      popup.open = false;
      popup.querySelector('summary')?.focus();
    }}>
    <summary>{uiText('Options')}</summary>
    <div className={('analysis-window-options__panel ' + panelClassName).trim()}>
      {children}
    </div>
  </details>;
}
