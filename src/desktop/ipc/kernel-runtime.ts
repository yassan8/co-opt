// Only the installed WebView, its workers, and the local Tauri development
// context can load host bindings. A browser preview of the Desktop bundle
// still uses the web implementation.
export function desktopKernels() {
  if (typeof location==='undefined') return false;
  if (location.hostname==='tauri.localhost' || (location.protocol==='tauri:' && location.hostname==='localhost')) return true;
  return location.origin==='http://127.0.0.1:5176' &&
    typeof (globalThis as any).__TAURI_INTERNALS__?.invoke==='function';
}

let successfulHostCalls=0;
export function noteHostCall() { ++successfulHostCalls; }
export function lastKernelEngine() {
  return successfulHostCalls>0 ? 'native-rust' : 'rust-wasm';
}
export function kernelBackend(suffix='') {
  return (successfulHostCalls>0 ? 'native-rust' : 'web-rust-wasm')+suffix;
}
