// A host that cannot post shared buffers returns the original Tauri packet.
// Both paths use the same decoder, including its FP64 length checks.
type BufferEvent = {
  additionalData?: { cooptPsf?: string };
  getBuffer: () => ArrayBuffer;
};
type WebView = {
  addEventListener: (name: string, fn: (event: BufferEvent) => void) => void;
  removeEventListener: (name: string, fn: (event: BufferEvent) => void) => void;
  releaseBuffer: (buffer: ArrayBuffer) => void;
};

export async function receivePsfPacket(
  send: (transfer: string | null) => Promise<ArrayBuffer>,
  host?: WebView,
  timeoutMs = 5000,
) {
  if (!host?.addEventListener || !host.removeEventListener || !host.releaseBuffer) {
    return { bytes: await send(null), transfer: 'ipc' };
  }

  // One transfer ID per request. An event can arrive before the command
  // resolves. Ignore other PSFs and the writable optics request slot.
  const id = Array.from(crypto.getRandomValues(new Uint8Array(16)),
    byte => byte.toString(16).padStart(2, '0')).join('');
  let accept!: (bytes: ArrayBuffer | Error) => void;
  const incoming = new Promise<ArrayBuffer | Error>(resolve => { accept = resolve; });
  const receive = (event: BufferEvent) => {
    if (event.additionalData?.cooptPsf !== id) return;
    try {
      const shared = event.getBuffer();
      try {
        if (shared.byteLength < 8 || shared.byteLength > 64 * 1024 * 1024) {
          throw new Error('Invalid PSF shared buffer length');
        }
        // Release the foreign, read-only view before mixing or rotating.
        // Pixel rows keep their own ArrayBuffer for as long as needed.
        accept(shared.slice(0));
      } finally {
        host.releaseBuffer(shared);
      }
    } catch (e) {
      accept(e instanceof Error ? e : new Error('Cannot read the shared PSF buffer'));
    }
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  host.addEventListener('sharedbufferreceived', receive);
  try {
    const reply = await send(id);
    if (reply.byteLength !== 4 || new DataView(reply).getUint32(0) !== 0x50534631) { // "PSF1"
      return { bytes: reply, transfer: 'ipc' };
    }
    timer = setTimeout(() => accept(new Error('Missing PSF shared buffer')), timeoutMs);
    const bytes = await incoming;
    if (bytes instanceof Error) throw bytes;
    return { bytes, transfer: 'webview2' };
  } finally {
    clearTimeout(timer);
    host.removeEventListener('sharedbufferreceived', receive);
  }
}
