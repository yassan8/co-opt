import { storageSetItem } from '../../utils/local-storage-gateway.ts';
import { getOrCreateCooptWindowSyncSenderId } from '../../core/window-facade';
import type { Configuration, SystemConfiguration } from '../../data/table-configuration';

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
