import { storageGetItem } from '../../utils/local-storage-gateway.ts';
import { catalogIssues } from '../../data/glass-issues';
import { useState, useEffect, useRef, useMemo } from 'react';
import { useUiLanguage } from '../shared/ui-language';
import {
  glassKey,
  formulaLabels,
  normalized,
  validateGlass,
  type Glass,
  type Formula,
} from '../../data/glass-model';
import {
  builtins,
  catalogUrl,
  catalogWarning,
  glassChange,
  personalGlasses,
  savePersonal,
  serializePersonal,
  parsePersonal,
  glassRevision,
  glassReference,
  nearbyGlasses,
  catalogMaterialName,
} from '../../data/glass';
import { fileLimit, markDuplicates, type Preview } from '../../data/glass-import';
import { DispersionEquation } from './DispersionEquation';
import './glass-editor.css';

export function openGlass() {
  window.dispatchEvent(new Event('coopt:open-glass'));
}
function useText() {
  const language = useUiLanguage();
  return (ja: string, en: string) => (language === 'ja' ? ja : en);
}
function signedDelta(delta:number, digits:number) {
  const magnitude = Math.abs(delta).toFixed(digits);
  return (Number(magnitude)===0 ? '' : delta>0 ? '+' : '−') + magnitude;
}
const formatWave = (x: number) => String(Number(x.toPrecision(10)));
function draft(g?: Glass) {
  return {
    manufacturer: g?.manufacturer ?? 'User',
    name: g?.name ?? '',
    formula: g?.formula ?? 'ND',
    min: String(g?.min ?? ''),
    max: String(g?.max ?? ''),
    nd: String(g?.nd ?? ''),
    vd: String(g?.vd ?? ''),
    coefficients: g?.coefficients.join(' ') ?? '',
  };
}
function parseCoefficients(text: string) {
  return text.trim() ? text.trim().split(/[,\s;]+/).map(Number) : [];
}
function readDraft(d: ReturnType<typeof draft>) {
  return validateGlass({
    ...d,
    min: +d.min,
    max: +d.max,
    nd: d.nd ? +d.nd : undefined,
    vd: d.vd ? +d.vd : undefined,
    coefficients: parseCoefficients(d.coefficients),
  });
}
export function GlassEditor({ close, issues, version, onPick, source, onAssign }: {
  source?: {material:string; abbe?:number; label?:string};
  onAssign?: (name:string, anchor:DOMRect)=>void;
  close: () => void; issues: string[]; version: number; onPick?: (name: string) => void;
}) {
  const t = useText();
  const picker = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState('');
  const [maker, setMaker] = useState('');
  const [mine, setMine] = useState(false);
  const [selected, select] = useState<string>('');
  const [edit, setEdit] = useState<ReturnType<typeof draft>>();
  const [original, setOriginal] = useState('');
  const [notice, setNotice] = useState('');
  const [preview, setPreview] = useState<Preview[]>();
  const [importing, setImporting] = useState(false);
  const [importMaker, setImportMaker] = useState('User');
  const [mapping, setMapping] = useState('');
  const [sheet, setSheet] = useState(1);
  const [page, setPage] = useState(0);
  const [previewPage, setPreviewPage] = useState(0);
  const [since, setSince] = useState(version);
  const worker = useRef<Worker | null>(null);
  useEffect(() => {
    return () => {
      worker.current?.terminate();
    };
  }, []);
  const personal = useMemo(personalGlasses, [version]);
  const all = useMemo(() => [...personal, ...builtins], [personal]);
  const [near, setNear] = useState(true);
  const [localReference, setLocalReference] = useState('');
  const reference = useMemo(()=>glassReference(localReference || source?.material || '',source?.abbe),
    [localReference,source?.material,source?.abbe,version]);
  const pick = onPick ?? (reference && !localReference ? onAssign : undefined);
  const ranked = near && !!reference;
  const ordered = useMemo(()=>ranked ? nearbyGlasses(reference) : all,[ranked,reference,all]);
  useEffect(()=>{
    setPage(0);
    select('');
    setNear(true);
    setLocalReference('');
  },[source?.label,source?.material,source?.abbe]);
  const found = useMemo(
    () =>
      ordered.filter(
        (g) =>
          (!mine || g.personal) &&
          (!maker || g.manufacturer === maker) &&
          glassKey(g).includes(normalized(filter)),
      ),
    [ordered, maker, mine, filter],
  );
  const visiblePage = Math.min(page, Math.max(0, Math.ceil(found.length / 100) - 1));
  const items = found.slice(visiblePage * 100, visiblePage * 100 + 100);
  const target = items.find((g) => glassKey(g) === selected) ?? items[0];
  const marked = useMemo(() => markDuplicates(preview ?? [], all), [preview, all]);
  const valid = marked.flatMap((r) => (r.glass ? [r.glass] : []));
  function start(d: ReturnType<typeof draft>, key = '') {
    setEdit(d);
    setOriginal(key);
    setSince(version);
    setNotice('');
    setImporting(false);
  }
  function cancel() {
    setEdit(undefined);
    setPreview(undefined);
    setImporting(false);
    setNotice('');
  }
  function change(entries: Glass[], focus?: Glass) {
    if (edit && since !== glassRevision())
      throw Error(t('データが変わりました。開き直してください。', 'Catalog changed. Reopen the record.'));
    savePersonal(entries);
    cancel();
    setMaker('');
    setMine(true);
    setNear(false);
    setFilter('');
    setPage(focus ? Math.floor(entries.indexOf(focus) / 100) : 0);
    select(focus ? glassKey(focus) : '');
    setNotice(t('端末に保存しました。解析を再実行してください。', 'Saved locally. Rerun your analysis.'));
  }
  function guard(fn: () => void) {
    try {
      fn();
    } catch (e) {
      setNotice(String(e));
    }
  }
  function backup() {
    const a = document.createElement('a');
    const url = URL.createObjectURL(new Blob([serializePersonal()], { type: 'application/json' }));
    a.href = url;
    a.download = 'co-opt-personal-glass.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }
  async function inspect(file: File) {
    setPreview(undefined);
    setNotice('');
    setBusy(true);
    setPreviewPage(0);
    try {
      if (file.size > fileLimit) throw Error('Max 5 MiB');
      if (/\.json$/i.test(file.name)) {
        setPreview(parsePersonal(await file.text()).map((glass, i) => ({ row: i + 1, name: glass.name, glass })));
      } else {
        const buffer = await file.arrayBuffer();
        const w = new Worker(new URL('./glass-import.worker.ts', import.meta.url), { type: 'module' });
        worker.current = w;
        setPreview(
          await new Promise<Preview[]>((resolve, reject) => {
            const timer = setTimeout(() => reject(Error(t('処理時間超過', 'Timed out'))), 15000);
            w.onmessage = (e) => {
              clearTimeout(timer);
              e.data.error ? reject(Error(e.data.error)) : resolve(e.data.rows);
            };
            w.onerror = (e) => {
              clearTimeout(timer);
              reject(Error(e.message || 'Worker error'));
            };
            w.postMessage({ name: file.name, buffer, options: { maker: importMaker, mapping, sheet } }, [buffer]);
          }),
        );
      }
    } catch (e) {
      setNotice(String(e));
    } finally {
      worker.current?.terminate();
      worker.current = null;
      setBusy(false);
    }
  }
  function pages(n: number, i: number, set: (p: number) => void) {
    return (
      <div className="gc-bar">
        <button disabled={!i} onClick={() => set(i - 1)} aria-label={t('前頁', 'Previous')}>
          ‹
        </button>
        <span>
          {n ? i * 100 + 1 : 0}–{Math.min(n, i * 100 + 100)} / {n}
        </span>
        <button disabled={n <= i * 100 + 100} onClick={() => set(i + 1)} aria-label={t('次頁', 'Next')}>
          ›
        </button>
      </div>
    );
  }
  const add = t('追加', 'Add'),
    back = t('戻る', 'Back'),
    copy = t('複製して編集', 'Duplicate'),
    glass = t('硝種名', 'Name'),
    manufacturer = t('メーカー', 'Manufacturer');
  const fields = { manufacturer, name: glass, min: 'λ min (µm)', max: 'λ max (µm)', nd: 'nd', vd: 'Vd' };
  return (
    <section
      role={onPick ? 'region' : 'dialog'}
      aria-label={t('ガラスエディタ', 'Glass editor')}
      className="glass-catalog"
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.nativeEvent.isComposing || e.defaultPrevented) return;
        e.preventDefault();
        e.stopPropagation();
        close();
      }}
    >
      <div className="gc-content">
        {catalogWarning() && <p role="alert">{catalogWarning()}</p>}
        {issues.length > 0 && (
          <details>
            <summary>
              {t('要確認の材料', 'Material issues')} ({issues.length})
            </summary>
            {issues.map((r) => (
              <div key={r}>{r}</div>
            ))}
          </details>
        )}
        {notice && <p role="status">{notice}</p>}
        {importing ? (
          <>
            <div className="gc-bar">
              <button onClick={cancel} disabled={busy}>
                {back}
              </button>
              <b>{t('取込・復元', 'Import / restore')}</b>
            </div>
            <p>
              {t(
                'AGF・AFG、Excel（値のみ）、専用バックアップJSON。5 MiBまで。既存の同一メーカー・同一名は変更しません。',
                'AGF, AFG, Excel (values only) or backup JSON. Max 5 MiB. Existing manufacturer/name pairs are skipped.',
              )}
            </p>
            <details>
              <summary>{t('Excelの見出しと入力例', 'Excel headers and example')}</summary>
              <pre>
                Name | Manufacturer | nd | Vd | Min (µm) | Max (µm){'\n'}Demo | Lab | 1.55 | 60 | 0.4 | 0.8
              </pre>
              {t(
                'nmは見出しに明記。分散式は Formula にAGF番号、CD に空白区切りの係数。',
                'Mark nm in headers. Use the AGF number in Formula and space-separated coefficients in CD.',
              )}
            </details>
            <fieldset disabled={busy || !!preview}>
              <label>
                {t('メーカー欄がない場合', 'Default maker')}
                <input value={importMaker} onChange={(e) => setImportMaker(e.target.value)} />
              </label>
              <label>
                {t('シート番号', 'Sheet number')}
                <input type="number" min={1} max={32} value={sheet} onChange={(e) => setSheet(+e.target.value)} />
              </label>
              <label className="gc-wide">
                {t(
                  '独自の列名を順に指定（任意、未指定は空欄）',
                  'Custom headers in this order (optional, leave gaps empty)',
                )}
                <input
                  value={mapping}
                  placeholder="Name,Manufacturer,nd,Vd,Min,Max,Formula,CD"
                  onChange={(e) => setMapping(e.target.value)}
                />
              </label>
            </fieldset>
            <input
              hidden
              ref={picker}
              type="file"
              accept=".agf,.afg,.xlsx,.xls,.json"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void inspect(file);
                e.target.value = '';
              }}
            />
            {!preview ? (
              <button className="gc-primary" onClick={() => picker.current?.click()} disabled={busy}>
                {busy ? '…' : t('ファイルを選んで確認', 'Select file to preview')}
              </button>
            ) : (
              <>
                <div className="gc-bar">
                  <button onClick={() => setPreview(undefined)}>{t('やり直す', 'Reset')}</button>
                  <button
                    className="gc-primary"
                    disabled={!valid.length}
                    onClick={() => guard(() => change([...personal, ...valid], valid[0]))}
                  >
                    {t('有効分を追加', 'Add valid')} ({valid.length})
                  </button>
                  <span>
                    {t('除外', 'Skipped')} {marked.length - valid.length}
                  </span>
                  {pages(marked.length, previewPage, setPreviewPage)}
                </div>
                <div className="gc-scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>#</th>
                        <th>{glass}</th>
                        <th>{manufacturer}</th>
                        <th>nd / Vd</th>
                        <th>µm</th>
                        <th>{t('式・判定', 'Formula / result')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {marked.slice(previewPage * 100, previewPage * 100 + 100).map((r) => (
                        <tr key={r.row}>
                          <td>{r.row}</td>
                          <td>{r.name.slice(0, 70)}</td>
                          {r.glass ? (
                            <>
                              <td>{r.glass.manufacturer}</td>
                              <td>
                                {r.glass.nd.toFixed(6)} / {r.glass.vd.toFixed(2)}
                              </td>
                              <td>
                                {formatWave(r.glass.min)}–{formatWave(r.glass.max)}
                              </td>
                              <td>{r.glass.formula}</td>
                            </>
                          ) : (
                            <td colSpan={4} className="gc-error">
                              {r.error}
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </>
        ) : edit ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              guard(() => {
                const g = readDraft(edit);
                change(original ? personal.map((x) => (glassKey(x) === original ? g : x)) : [...personal, g], g);
              });
            }}
          >
            <div className="gc-bar">
              <button type="button" onClick={cancel}>
                {back}
              </button>
              <strong>{original ? t('個人データの編集', 'Edit personal glass') : add}</strong>
            </div>
            <fieldset>
              {Object.entries(fields).map(([key, label]) => (
                <label key={key}>
                  {label}
                  <input
                    value={edit[key as keyof typeof edit]}
                    disabled={!!original && ['name', 'manufacturer'].includes(key)}
                    onChange={(e) => setEdit({ ...edit, [key]: e.target.value })}
                  />
                </label>
              ))}
              <label className="gc-wide">
                {t('分散式の種類', 'Dispersion model')}
                <select
                  value={edit.formula}
                  onChange={(e) => setEdit({ ...edit, formula: e.target.value as Formula, coefficients: '' })}
                >
                  {Object.entries(formulaLabels).map(([f, label]) => (
                    <option value={f} key={f}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <div className="gc-wide gc-dispersion">
                <DispersionEquation glass={{
                  formula: edit.formula, coefficients: parseCoefficients(edit.coefficients), nd: +edit.nd, vd: +edit.vd,
                }} />
              </div>
              {edit.formula !== 'ND' && (
                <label className="gc-wide">
                  {t('係数（式の順、空白区切り）', 'Coefficients in formula order, space separated')}
                  <textarea
                    rows={3}
                    value={edit.coefficients}
                    onChange={(e) => setEdit({ ...edit, coefficients: e.target.value })}
                  />
                </label>
              )}
            </fieldset>
            <p>
              {edit.formula === 'ND'
                ? t('nd・Vdからの近似です。', 'Approximation from nd and Vd.')
                : t(
                    'F・d・C線を含むときはnd・Vdを空欄にすると係数から計算します。',
                    'Leave nd and Vd blank to derive them when the range covers F, d and C.',
                  )}
            </p>
            <button className="gc-primary" type="submit">
              {t('端末に保存', 'Save locally')}
            </button>
          </form>
        ) : (
          <>
            <div className="gc-bar">
              <input
                aria-label={t('検索', 'Search')}
                type="search"
                autoFocus
                placeholder={t('硝種・メーカーで検索', 'Search name or maker')}
                value={filter}
                onChange={(e) => {
                  setFilter(e.target.value);
                  setPage(0);
                  select('');
                }}
              />
              <select
                aria-label={manufacturer}
                value={maker}
                onChange={(e) => {
                  setMaker(e.target.value);
                  setPage(0);
                  select('');
                }}
              >
                <option value="">{t('全メーカー', 'All makers')}</option>
                {[...new Set(all.map((g) => g.manufacturer))].sort().map((m) => (
                  <option key={m}>{m}</option>
                ))}
              </select>
              <label>
                <input
                  type="checkbox"
                  checked={mine}
                  onChange={(e) => {
                    setMine(e.target.checked);
                    setPage(0);
                    select('');
                    setMaker('');
                  }}
                />{' '}
                {t('個人のみ', 'Personal only')} ({personal.length})
              </label>
              {pages(found.length, visiblePage, (i) => {
                setPage(i);
                select('');
              })}
            </div>
            {(reference || onPick) && <div className="gc-bar gc-pick">
              {reference ? <>
                <label className="gc-proximity" title={reference.vd===undefined
                  ? t('アッベ数未指定のため屈折率の差だけで並べます。','No Abbe number. Sorted by index difference only.')
                  : t('nd と νd の差をカタログ全体の各範囲で割り、和が小さい順に表示します。',
                      'Sort by the sum of absolute nd and νd differences scaled by their catalog ranges.')}>
                  <input type="checkbox" checked={near} onChange={e=>{setNear(e.target.checked);setPage(0);select('');}}/>
                  {reference.vd===undefined ? t('nd の近い順','Closest nd') : t('近い順','Closest first')}
                </label>
                <span className="gc-reference">
                  {source?.label && !localReference && <b>{source.label}　</b>}
                  {reference.glass && <b>{catalogMaterialName(reference.glass)}　</b>}
                  nd {reference.nd.toFixed(6)}　νd {reference.vd?.toFixed(2) ?? t('未指定','unspecified')}
                </span>
                {localReference && <button type="button" onClick={()=>{setLocalReference('');setPage(0);select('');}}>
                  {t('基準を解除','Clear reference')}
                </button>}
              </> : <span>{t('行をダブルクリックして値欄に入力', 'Double-click a row to fill the material field')}</span>}
              {pick && <button type="button" className="gc-primary" disabled={!target}
                onClick={e=>target && pick(catalogMaterialName(target),e.currentTarget.getBoundingClientRect())}>
                {onPick ? t('選択した硝材を使う','Use selected glass') : t(source.label+' の媒質に…','Use for '+source.label+'…')}
              </button>}
            </div>}
            <div className="gc-grid" data-near={ranked || undefined}>
              <div className="gc-scroll" key={[page,filter,maker,mine,ranked,reference?.nd,reference?.vd,reference?.glass?.name].join('/')}>
                <table>
                  <thead>
                    <tr>
                      <th>{glass}</th>
                      <th>{manufacturer}</th>
                      <th>nd</th>
                      <th>νd</th>
                      {ranked && <th>Δnd</th>}
                      {ranked && reference.vd!==undefined && <th>Δνd</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((g) => (
                      <tr key={glassKey(g)} aria-selected={target === g} onClick={() => select(glassKey(g))}
                        onDoubleClick={pick ? e => pick(catalogMaterialName(g),e.currentTarget.getBoundingClientRect()) : undefined}
                        onKeyDown={e=>{
                          if(pick && e.key==='Enter' && !e.nativeEvent.isComposing) {
                            e.preventDefault();
                            pick(catalogMaterialName(g),e.currentTarget.getBoundingClientRect());
                          }
                        }}>
                        <td>
                          <button>{g.name}</button>
                        </td>
                        <td>
                          {g.manufacturer}
                          {g.personal ? ' *' : ''}
                        </td>
                        <td>{g.nd.toFixed(6)}</td>
                        <td>{g.vd.toFixed(2)}</td>
                        {ranked && <td>{signedDelta(g.nd-reference.nd,6)}</td>}
                        {ranked && reference.vd!==undefined && <td>{signedDelta(g.vd-reference.vd,2)}</td>}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <aside>
                {target ? (
                  <>
                    <b>
                      {target.manufacturer}/{target.name}
                    </b>
                    <p>
                      {t('材料欄', 'Material')}　<code>{catalogMaterialName(target)}</code>
                    </p>
                    <p>
                      {formatWave(target.min)} – {formatWave(target.max)} µm　·　{formulaLabels[target.formula]}
                    </p>
                    {!onPick && (!reference || localReference) && <button type="button" onClick={()=>{
                      setLocalReference(catalogMaterialName(target));
                      setFilter('');setMaker('');setMine(false);setNear(true);setPage(0);select('');
                    }}>{t('この硝材に近い順','Find similar glasses')}</button>}
                    <DispersionEquation glass={target} />
                    {target.coefficients.length > 0 && (
                      <details>
                        <summary>{t('係数を一括コピー用に表示', 'Show coefficients for copying')}</summary>
                        <code>{target.coefficients.join(' ')}</code>
                      </details>
                    )}
                    {target.path ? (
                      <a
                        href={catalogUrl.replace('/tree/', '/blob/') + '/' + target.path}
                        target="_blank"
                        rel="noreferrer"
                      >
                        RefractiveIndex.INFO ↗
                      </a>
                    ) : (
                      <p>{t('個人データ', 'Personal glass')}</p>
                    )}
                    <div className="gc-bar">
                      <button
                        onClick={() =>
                          start({ ...draft(target), manufacturer: 'User', name: target.name + '-copy' })
                        }
                      >
                        {copy}
                      </button>
                      {target.personal && (
                        <>
                          <button onClick={() => start(draft(target), glassKey(target))}>
                            {t('編集', 'Edit')}
                          </button>
                          <button
                            className="gc-error"
                            onClick={() =>
                              guard(() => {
                                if (
                                  confirm(
                                    target.manufacturer +
                                      '/' +
                                      target.name +
                                      ' · ' +
                                      t(
                                        '削除すると使用中の設計は再計算できません。削除しますか？',
                                        'Designs using this material may stop working. Delete?',
                                      ),
                                  )
                                )
                                  change(personal.filter((g) => g !== target));
                              })
                            }
                          >
                            {t('削除', 'Delete')}
                          </button>
                        </>
                      )}
                    </div>
                  </>
                ) : (
                  t('該当なし', 'No results')
                )}
              </aside>
              <div className="gc-bar">
                <button className="gc-primary" onClick={() => start(draft())}>
                  {add}
                </button>
                <button
                  onClick={() => {
                    cancel();
                    setImporting(true);
                  }}
                >
                  {t('取込・復元', 'Import / restore')}
                </button>
                <button disabled={!personal.length} onClick={backup}>
                  {t('個人データを保存（JSON）', 'Back up personal data (JSON)')}
                </button>
              </div>
              <div className="gc-bar">
                <a
                  href={import.meta.env.BASE_URL + 'manual/' + t('ja', 'en') + '/source-code.html#glass-editor'}
                  target="_blank"
                  rel="noreferrer"
                >
                  {t('使い方・権利', 'Guide & rights')}
                </a>
                <small>
                  {t(
                    '個人データはこの端末・サイト内に保存。設計JSONには含まれません。',
                    'Personal records stay in this browser and origin. They are excluded from design JSON.',
                  )}
                </small>
              </div>
            </div>
          </>
        )}
      </div>
    </section>
  );
}
export function useGlassCatalog(open: boolean) {
  const t = useText();
  const [version, setVersion] = useState(glassRevision);
  const [issues, setIssues] = useState<string[]>([]);
  const [hidden, setHidden] = useState(false);
  const [rejected, setRejected] = useState<string[]>([]);
  const visible = rejected.length ? rejected : issues;
  useEffect(() => {
    let timer = 0;
    const refresh = () => {
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        try {
          const next = catalogIssues(
            JSON.parse(storageGetItem('systemConfigurations') || 'null'),
            JSON.parse(storageGetItem('sourceTableData') || '[]'),
          );
          if (catalogWarning()) next.push(catalogWarning());
          setIssues((prev) => (JSON.stringify(next) === JSON.stringify(prev) ? prev : next));
        } catch {
          /* During initial project loading there may be no tables yet. */
        }
      }, 80);
    };
    const check = (event: Event) => {
      const data = (event as CustomEvent<{ issues: string[]; rejected: boolean }>).detail;
      setRejected(data.rejected ? data.issues : []);
      if (!data.rejected) setIssues(data.issues);
    };
    window.addEventListener('coopt:glass-import-check', check);
    const update = () => {
      setRejected([]);
      setVersion(glassRevision());
      refresh();
    };
    const events = [
      'storage',
      'coopt:system-configurations-updated',
      'coopt:open-glass',
      'coopt:glass-check',
      'coopt:main-ready',
      'coopt:project-replaced',
    ];
    events.forEach((k) => window.addEventListener(k, refresh));
    window.addEventListener(glassChange, update);
    refresh();
    return () => {
      window.removeEventListener('coopt:glass-import-check', check);
      clearTimeout(timer);
      events.forEach((k) => window.removeEventListener(k, refresh));
      window.removeEventListener(glassChange, update);
    };
  }, []);
  useEffect(() => setHidden(false), [visible]);
  const warning = visible.length > 0 && !hidden && !open && (
    <div role="alert" className="gc-warning">
      <button onClick={openGlass}>
        {rejected.length ? t('未読込のファイル', 'File not loaded') : t('材料を確認', 'Check material')} (
        {visible.length})　{visible[0]}
      </button>
      <button
        onClick={() => {
          setRejected([]);
          setHidden(true);
        }}
        aria-label={t('閉じる', 'Dismiss')}
      >
        ×
      </button>
    </div>
  );
  return { warning, issues: visible, version };
}
