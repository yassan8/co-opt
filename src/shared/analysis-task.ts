/**
 * Give input, cancellation and pending UI work another event-loop turn.
 * An off-screen WKWebView may stop painting and clamp individual timers to
 * one second. A posted task is independent of the next paint and avoids
 * that delay when a fan has hundreds of field/wavelength samples.
 */
export function postUiTask(done: () => void): void {
  try {
    const {port1, port2} = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      port2.close();
      done();
    };
    port2.postMessage(null);
  } catch {
    setTimeout(done, 0);
  }
}

export function yieldAnalysis(): Promise<void> {
  return new Promise<void>(postUiTask);
}
