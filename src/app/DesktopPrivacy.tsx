import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { getUsageHost } from '../shared/usage-channel';
import { useUiLanguage } from '../shared/ui-language';
import './desktop-privacy.css';

const copy = {
  ja:{
    title:'利用状況を共有しますか？',
    description:'co-optの改善のため、利用状況をGoogle Analyticsで集計します。共有しなくてもすべての機能を利用できます。',
    data:'起動、OSの種類、アプリの版、開いた機能、解析・最適化手法、計算方式、所要時間の区分、完了・停止・エラーの別を共有します。',
    never:'設計データ、ファイル名、入力値、計算結果、エラー本文は送りません。',
    details:'送信先と識別子',
    network:'同意するとGitHub Pagesから計測専用ページを読み込みます。Googleはランダムな識別子、端末・ブラウザー情報などを利用します。通信先にはIPアドレスが伝わります。',
    change:'［設定］→［プライバシー］でいつでも停止できます。',
    revoke:'オフにすると送信を停止し、端末に保存した計測用IDを削除します。すでに送った記録は削除されません。',
    no:'共有しない',yes:'同意して共有',label:'Google Analyticsで利用状況を共有する',
    failed:'設定を保存できなかったため、今回は送信しません。再起動前にもう一度設定してください。',
    privacy:'プライバシー',
  },
  en:{
    title:'Share usage statistics?',
    description:'Help improve co-opt by sharing usage statistics with Google Analytics. All features are available either way.',
    data:'Shared categories include launches, OS family, app version, tools opened, analysis and optimization methods, computing engine, duration range and completion, cancellation or failure.',
    never:'Designs, file names, inputs, results and error messages are never sent.',
    details:'Destinations and identifiers',
    network:'With your consent, co-opt loads an isolated measurement page from GitHub Pages. Google uses a random ID and device and browser information. Network providers receive your IP address.',
    change:'You can stop sharing at any time in Settings → Privacy.',
    revoke:'Turning this off stops collection and removes the local analytics ID. It does not erase previous submissions.',
    no:'Don’t share',yes:'Agree and share',label:'Share usage statistics with Google Analytics',
    failed:'Could not save this choice. Sharing is off for this session. Please retry before restarting.',
    privacy:'Privacy',
  }
};
function PrivacyControls({settings}:{settings:boolean}){
  const host=getUsageHost()!;
  const state=useSyncExternalStore(host.listen,host.state);
  const t=copy[useUiLanguage()];
  const modal=useRef<HTMLDialogElement>(null);
  const [dismissed,setDismissed]=useState(false);
  const decline=()=>state.failed?setDismissed(true):host.decide(false);
  const show=!settings && (state.choice==='ask' || (state.failed && !dismissed));
  useEffect(()=>{
    const node=modal.current;
    if(!node || !show) return;
    node.showModal();
    node.querySelector('button')?.focus();
    return ()=>node.close();
  },[show]);
  const notice=<>
    <p>{t.description}</p>
    <p>{t.data}</p>
    <p><strong>{t.never}</strong></p>
    {settings ? <p>{t.network}</p> : <details><summary>{t.details}</summary><p>{t.network}</p></details>}
    <p>{settings?t.revoke:t.change}</p>
    {state.failed && <p role="alert">{t.failed}</p>}
  </>;
  if(settings) return <section className="desktop-privacy">
    <div className="settings-section-title is-first">{t.privacy}</div>
    <label className="settings-toggle-row">
      <input type="checkbox" checked={state.choice==='granted'} disabled={state.busy || state.choice==='unavailable'}
        onChange={e=>host.decide(e.target.checked)} />{t.label}
    </label>
    {notice}
  </section>;
  if(!show) return null;
  return <dialog ref={modal} className="desktop-privacy" aria-labelledby="usage-heading" onCancel={event=>{
    event.preventDefault();decline();
  }}>
    <h2 id="usage-heading">{t.title}</h2>
    {notice}
    <div className="privacy-actions">
      <button type="button" disabled={state.busy} onClick={decline}>{t.no}</button>
      <button type="button" disabled={state.busy} onClick={()=>host.decide(true)}>{t.yes}</button>
    </div>
  </dialog>;
}
export function DesktopPrivacy({settings=false}:{settings?:boolean}) {
  return getUsageHost()?<PrivacyControls settings={settings}/>:null;
}
