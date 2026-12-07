import { captureValue } from './workflow-capture.mjs';
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

export async function until(query, label, timeout) {
  const deadline = performance.now() + timeout;
  do {
    const value = query();
    if (value) return value;
    await delay(60);
  } while (performance.now() < deadline);
  throw new Error('Timed out waiting for ' + label);
}

function named(el) {
  const labels = Array.from(el.labels ?? [], label => label.innerText).join(' ').trim();
  return el.getAttribute('aria-label') || el.title || labels || el.innerText?.trim() || el.placeholder || el.id;
}

function elements(doc, selector) {
  if (typeof selector === 'string') return [...doc.querySelectorAll(selector)];
  if (typeof selector?.css === 'string') return [...doc.querySelectorAll(selector.css)];
  if (typeof selector?.label !== 'string') throw new Error('Expected a CSS selector or {label, index?}');
  return [...doc.querySelectorAll('button,input,select,textarea,a,summary,[role="button"],[role="tab"],[contenteditable]')]
    .filter(el => named(el) === selector.label);
}

export function locate(doc, selector) {
  const all = elements(doc, selector);
  if (Number.isSafeInteger(selector?.index) && selector.index >= 0) return all[selector.index];
  if (all.length > 1) throw new Error('Control is ambiguous: ' + JSON.stringify(selector) + ' (' + all.length + ' matches)');
  return all[0];
}

export function controls(doc) {
  return [...doc.querySelectorAll('button,input,select,textarea,a,summary,[role="button"],[role="tab"],[contenteditable]')]
    .map(el => ({ tag: el.tagName.toLowerCase(), name: named(el), id: el.id || undefined, type: el.type,
      value: el.type === 'password' ? undefined : el.value, checked: el.type === 'checkbox' ? el.checked : undefined,
      options: el.options && [...el.options].map(o => ({value:o.value, label:o.text})),
      disabled: !!el.disabled, visible: !!el.getClientRects().length }));
}

export function setControl(el, value) {
  if (el.disabled || el.readOnly) throw new Error('Control is disabled or read-only: ' + named(el));
  const win = el.ownerDocument.defaultView;
  if (el.type === 'checkbox' || el.type === 'radio') {
    if (typeof value !== 'boolean') throw new Error('Expected boolean');
    if (el.checked !== value) el.click();
  } else if (el.isContentEditable) {
    el.textContent = String(value);
    el.dispatchEvent(new win.Event('input', {bubbles:true}));
  } else {
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')?.set;
    if (!setter) throw new Error('Control has no editable value: ' + named(el));
    setter.call(el, String(value));
    if (el.tagName === 'SELECT' && el.selectedIndex < 0) throw new Error('Unknown select value: ' + value);
    el.dispatchEvent(new win.Event('input', {bubbles:true}));
    el.dispatchEvent(new win.Event('change', {bubbles:true}));
  }
  el.blur();
}

export function snapshot(doc, includeImages = false) {
  const plots = [...doc.querySelectorAll('.js-plotly-plot')].map(el => ({
    id: el.id, data: JSON.parse(JSON.stringify(el.data ?? [], (_key, v) =>
      ArrayBuffer.isView(v) ? Array.from(v) : v)),
  }));
  const tables = [...doc.querySelectorAll('table')].map(table => [...table.rows].map(row =>
    [...row.cells].map(cell => cell.innerText.trim())));
  const images = includeImages ? [...doc.querySelectorAll('canvas')].filter(c=>c.width && c.height)
    .map(c => ({width:c.width,height:c.height,png:c.toDataURL('image/png')})) : undefined;
  return {text: doc.body.innerText, tables, plots, images};
}

export async function renderFrame(frame, query, timeout) {
  const url = new URL('index.html', location.href);
  url.search = new URLSearchParams({...query, coopt_command_view:'1'}).toString();
  await new Promise((resolve,reject) => {
    const timer = setTimeout(() => reject(new Error('View load timed out')), timeout);
    frame.onload = () => {clearTimeout(timer);resolve();};
    frame.src = url.href;
  });
  await until(() => frame.contentDocument?.querySelector('#react-root')?.childElementCount, 'view', timeout);
  return frame.contentDocument;
}

export async function runView(doc, button, timeout) {
  const control = await until(() => {const el=locate(doc,button);return el && !el.disabled && el;}, 'enabled run action', timeout);
  const responses=[];
  const win=doc.defaultView;
  win.__cooptAnalysisReceive = (command,value) => {
    const result = captureValue(value);
    responses.push({command,result});
  };
  try {
    let pending;
    win.__cooptAnalysisTrack = operation => { pending=operation; };
    control.click();
    if (pending) {
      let timer;
      try {
        await Promise.race([pending,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('Calculation timed out')),timeout);})]);
      } finally { clearTimeout(timer); }
    }
    await delay(80);
    if (!pending) await until(() => !control.disabled || doc.querySelector('.analysis-window-error'), 'calculation completion', timeout);
    const error = doc.querySelector('.analysis-window-error,[role="alert"]')?.innerText.trim();
    if (error) throw new Error(error);
    return {...snapshot(doc),responses};
  } finally { delete win.__cooptAnalysisReceive; delete win.__cooptAnalysisTrack; }
}
