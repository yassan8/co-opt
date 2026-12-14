import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const esc = v=>String(v).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const fmt = v=>v==null?'—':typeof v==='number'?v===0?'0':Math.abs(v)<1e-4?v.toExponential(4):String(+v.toPrecision(9)):esc(v);

function page({summary:s,conditions:c,rows,wasmSha256:hash}) {
  const labels = ['モデル','評価量','条件','単位','co-opt','Optiland','OpTaliX','co-opt − Optiland','co-opt − OpTaliX','OpTaliX − Optiland','許容差','公開表','判定'];
  const cells = rows.map(r=>{
    const status = !r.pass?'fail':r.note?'info':r.checkPrint?'print':'ok';
    const text = !r.pass?'不合格':r.note?'2者合格 · '+r.note:r.optalix==null?'2者合格':'3者合格';
    return '<tr data-model="'+esc(r.id)+'" data-state="'+status+'" data-print="'+r.checkPrint+'">'+
      [r.id,r.metric,r.point,r.unit,r.coopt,r.optiland,r.optalix,r.delta,r.cooptMinusOt,r.otMinusOptiland,r.limit,r.printed,
        text+(r.checkPrint?' · 公開値差あり':'')].map(v=>'<td>'+fmt(v)+'</td>').join('')+'</tr>';
  }).join('');
  return `<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
  <title>co-opt ｜ 光学計算の照合</title>
  <style>
  *{box-sizing:border-box}body{margin:0;background:#f2f5f8;color:#162b3e;font:14px/1.6 system-ui,"Yu Gothic UI",sans-serif}
  main{margin:auto;max-width:1900px;padding:18px clamp(14px,3vw,58px)}header{background:#142d44;color:white;padding:22px clamp(14px,3vw,58px);border-top:4px solid #3ec2b5}
  h1{margin:4px 0 10px;font-size:clamp(20px,2.3vw,29px)}small{letter-spacing:.1em;color:#b9d9eb}b{font-weight:600}
  nav{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:14px 0}select,input{font:inherit;padding:5px;color:inherit;border:1px solid #a0afbd;border-radius:4px}
  section{background:white;max-height:65vh;overflow:auto;border:1px solid #cad6de}table{border-spacing:0;width:100%;font-size:13px;font-variant-numeric:tabular-nums}
  td,th{padding:6px 11px;white-space:nowrap;border-bottom:1px solid #dae1e8;text-align:right}td:nth-child(-n+4),th:nth-child(-n+4),td:last-child{text-align:left}
  th{position:sticky;top:0;background:#274a64;color:#fff}tr:nth-child(even){background:#f6f9fc}tr[data-state=fail]{background:#ffdfdb;color:#821517}
  th:last-child,td:last-child{position:sticky;right:0;box-shadow:-1px 0 #c9d8e2;max-width:210px;white-space:normal}
  th:last-child{z-index:3}td:last-child{color:#016b56;background:#f2faf7}tr[data-state=info] td:last-child{background:#eef4ff}
  tr[data-state=fail] td:last-child{background:#ffdfdb}tr[data-print=true] td:last-child{background:#fff5df}
  @media(max-width:880px){th:last-child,td:last-child{position:static}}tr[data-state=info] td:last-child{color:#305ea8}tr[data-print=true] td:last-child{color:#8f5001}tr[data-state=fail] td:last-child{color:inherit}
  p{margin:6px 0}code{overflow-wrap:anywhere}summary{cursor:pointer}a{color:#125b96}#count{margin-left:auto}
  </style><header><small>CO-OPT　/　08　光学計算の照合　　${s.profile.toUpperCase()}</small>
  <h1>${s.models}モデルの比較　${s.checks-s.failed} / ${s.checks} 項目合格</h1>
  co-opt Rust/WASM ＋ JS ・ Optiland ${esc(s.optiland)} ・ OpTaliX ${esc(s.optalix??'未実行')}　｜　3者照合 ${s.threeWay}　参考併記 ${s.informational}　不合格 ${s.failed}</header>
  <main><p>2者はco-optとOptiland、3者はOpTaliXを加えた全組み合わせ。許容差は表の単位での絶対値。参考併記のOpTaliX値は判定に含めていません。</p>
  <details><summary><b>評価条件と公開表の差（${s.printWarnings}件）</b></summary>
  <p>無限遠、像面固定、近軸入射瞳、同じ屈折率を指定。Lagrangeは開口と最大画角から導出。スポットは6リングの半径。最大視野の歪曲は指定像面の近軸像高基準です。</p>
  <p>波面は主光線の像点を中心とする参照球でピストンだけを除去。Hubbleは全幾何光線と透過部を併記。Fringe 37はピストンと傾きを含む透過部の係数。MTF 64はOptilandの既定、128は瞳点数を指定。FFT格子は256です。</p>
  <p><a href="${esc(c.source)}">公開表 #710</a> は表示桁の差を別集計。主波長の主光線を基準にしたスポットと比較します。Double Gaussの青色・軸外2条件は各色基準のRMSも参照してください。</p>
  <p>モデル名は公開テストのものです。co-optの35 mm Cooke Triplet Startとは異なります。</p>
  <code>WASM SHA-256　${esc(hash)}</code></details>
  <nav><label>モデル <select id="model"><option value="">すべて</option>${Object.keys(c.systems).map(id=>'<option>'+esc(id)+'</option>').join('')}</select></label>
  <label>表示 <select id="show"><option value="">すべて</option><option value="fail">不合格</option><option value="info">参考併記</option><option value="print">公開値との差</option></select></label>
  <input id="search" aria-label="評価量と条件を検索" placeholder="評価量や条件を検索"><output id="count" aria-live="polite"></output></nav>
  <section tabindex="0" aria-label="計算結果の比較表"><table><thead><tr>${labels.map(l=>'<th>'+esc(l)+'</th>').join('')}</tr></thead><tbody>${cells}</tbody></table></section>
  <p>横にスクロールするとペアごとの差と公開値を確認できます。CSVには全桁の数値、JSONにはレンズ処方、波長・視野、試験条件、ファイル識別子を記録しています。</p></main>
  <script>
  const el=id=>document.getElementById(id);
  function filter(){let n=0;const mode=el('show').value,model=el('model').value,query=el('search').value.toLowerCase();
  for (const r of document.querySelectorAll('tbody tr')) {
    r.hidden=!!((model&&r.dataset.model!==model)||(mode&&(mode==='print'?r.dataset.print!=='true':r.dataset.state!==mode))||!r.textContent.toLowerCase().includes(query));
    if(!r.hidden)n++;
  }el('count').textContent=n+' 件';}
  document.querySelector('nav').addEventListener('input',filter);filter();
  </script></html>`;
}

export function saveReport(result,dir) {
  mkdirSync(dir);
  const put = (file,body)=>writeFileSync(join(dir,file),body,{flag:'wx'});
  put('results.json',JSON.stringify(result,null,2)+'\n');
  const keys = Object.keys(result.rows[0]);
  const csv = v => v==null?'':typeof v==='number'?v:'"'+String(v).replaceAll('"','""')+'"';
  put('results.csv','\ufeff'+[keys.join(','),...result.rows.map(row=>keys.map(k=>csv(row[k])).join(','))].join('\r\n')+'\r\n');
  put('index.html',page(result));
}
