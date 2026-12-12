import { useLayoutEffect } from 'react';
import { uiText } from '../shared/ui-language';
import type { OptimizationRequest } from '../commands/optimization-command';

type Handler = (request: OptimizationRequest) => string;
type OptimizerFrame = Window & { __cooptOptimizerCommand?: Handler };

// The same-origin optimization window owns the current settings, run lock and stop flag.
export function OptimizerCommandEndpoint({ handle }: { handle: Handler }) {
  useLayoutEffect(() => {
    const frame: OptimizerFrame = window;
    frame.__cooptOptimizerCommand = handle;
    return () => { delete frame.__cooptOptimizerCommand; };
  }, [handle]);
  return null;
}

export async function sendOptimizerCommand(request: OptimizationRequest, open: () => void) {
  const frame = () => document.querySelector<HTMLIFrameElement>('iframe[data-coopt-window="optimize"]');
  if (request.action === 'run') open();
  else if (!frame()) return uiText('Optimization is idle.');
  let replaced = false;
  const cancel = () => { replaced = true; };
  window.addEventListener('coopt:project-replaced', cancel);
  try {
    const deadline = performance.now() + 20000;
    let target: HTMLIFrameElement | null = null;
    while (!replaced && performance.now() < deadline) {
      target ??= frame();
      if (target && !target.isConnected) break;
      const child = target?.contentWindow as OptimizerFrame | null;
      if (child?.__cooptOptimizerCommand && (request.action !== 'run' || child.getWASMSystem?.()?.isWASMReady)) {
        return child.__cooptOptimizerCommand(request);
      }
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    throw new Error(uiText('The optimizer is unavailable or the project changed. Run OPT again.'));
  } finally {
    window.removeEventListener('coopt:project-replaced', cancel);
  }
}
