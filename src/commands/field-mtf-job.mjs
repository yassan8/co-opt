export function runFieldMtf(model, conditions, timeoutMs) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./field-mtf.worker.mjs', import.meta.url), {type: 'module'});
    const finish = (callback, value) => {
      clearTimeout(timer);
      worker.terminate();
      callback(value);
    };
    const timer = setTimeout(() => finish(reject, new Error('Field MTF timed out')), timeoutMs);
    worker.onmessage = ({data}) => data.ok ? finish(resolve, data.data) : finish(reject, new Error(data.error));
    worker.onerror = event => finish(reject, new Error(event.message));
    worker.onmessageerror = () => finish(reject, new Error('Unreadable field MTF response'));
    try { worker.postMessage({model, conditions}); } catch (error) { finish(reject, error); }
  });
}
