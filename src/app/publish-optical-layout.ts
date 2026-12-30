import { storageSetItem } from '../../utils/local-storage-gateway.ts';
import { getOrCreateCooptWindowSyncSenderId } from '../../core/window-facade';
import type { Configuration, SystemConfiguration } from '../../data/table-configuration';
import { faceType } from '../analysis/surface-presets.mjs';

// Disabling live numerical updates must not leave a deleted or replaced
// surface in an open drawing, including when undo restores the old topology.
export function layoutFacesChanged(previous: Configuration['opticalSystem'] = [], next: Configuration['opticalSystem'] = []) {
  return previous.length !== next.length || next.some((row, i) => {
    const old=previous[i];
    return !old || (row.configurationSurfaceId ?? row.id) !== (old.configurationSurfaceId ?? old.id)
      || faceType(row) !== faceType(old)
      || JSON.stringify((row as any).physical?.diffraction)!==JSON.stringify((old as any).physical?.diffraction);
  });
}

// Keep the open layout and the snapshot replayed when a layout opens on the same design.
export function publishOpticalLayout(
  systemConfig: SystemConfiguration,
  rows: Configuration['opticalSystem'],
  objectRows: Configuration['object'],
  frames: NodeListOf<HTMLIFrameElement>,
) {
  const payload = { ts: crypto.randomUUID(), senderId: getOrCreateCooptWindowSyncSenderId(), rows, objectRows, systemConfig };
  try { storageSetItem('coopt.renderSyncRequest', JSON.stringify(payload)); } catch { /* Open views can still receive a large project directly. */ }
  const message = { action: 'request-redraw', ...payload };
  for (const frame of frames) frame.contentWindow?.postMessage(message, window.location.origin);
  const popup = window.popup3DWindow;
  if (popup && !popup.closed) popup.postMessage(message, window.location.origin);
}
