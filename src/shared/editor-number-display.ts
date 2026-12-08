import { useSyncExternalStore } from 'react';

const preferenceKey = 'coopt.ui.editorDecimalPlaces';
export const decimalPlaces = Array.from({length:16}, (_,i)=>i);
let sessionValue: number | null | undefined;

function read(): number | null {
  try {
    const raw=localStorage.getItem(preferenceKey);
    if (raw !== null && decimalPlaces.some(n=>String(n)===raw)) return Number(raw);
  } catch { return sessionValue??null; }
  return null;
}

export function setEditorDecimalPlaces(value: number | null) {
  if (value !== null && !decimalPlaces.includes(value)) return;
  sessionValue=value;
  try {
    if (value===null) localStorage.removeItem(preferenceKey);
    else localStorage.setItem(preferenceKey,String(value));
  } catch { /* The current window can still use the preference. */ }
  window.dispatchEvent(new Event(preferenceKey));
}

function subscribe(listener:()=>void) {
  const onStorage=(event: StorageEvent)=>{
    if (event.key!==null && event.key!==preferenceKey) return;
    sessionValue=undefined;
    listener();
  };
  window.addEventListener(preferenceKey,listener);
  window.addEventListener('storage',onStorage);
  return ()=>{
    window.removeEventListener(preferenceKey,listener);
    window.removeEventListener('storage',onStorage);
  };
}

export function useEditorDecimalPlaces() {
  return useSyncExternalStore(subscribe,read);
}

const formats = decimalPlaces.map(digits=>new Intl.NumberFormat('en-US',{
  useGrouping:false, minimumFractionDigits:digits, maximumFractionDigits:digits,
}));

export function displayEditorNumber(raw: string, digits: number | null, coefficient = false) {
  if (digits===null || !raw.trim()) return raw;
  const value=Number(raw);
  if (!Number.isFinite(value)) return raw;
  const formatted = formats[digits].format(value);
  return coefficient && value !== 0 && Number(formatted) === 0 ? value.toExponential(digits) : formatted;
}
