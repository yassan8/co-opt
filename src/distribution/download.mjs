import { assetsFor, platforms } from './assets.mjs';
import { latestApi, checksumsFile, parseRelease } from './release.mjs';

const $ = selector => document.querySelector(selector);
const url = new URL(location.href);
const lang = ['ja','en'].includes(url.searchParams.get('lang'))
  ? url.searchParams.get('lang') : navigator.language.startsWith('ja') ? 'ja' : 'en';
const ja = lang === 'ja';
const text = ja ? {
  waiting: '配布版は準備中です。現在はWeb版とソースコードをご利用ください。',
  unavailable: '配布版を確認できません。再試行するか、GitHubで公開状況をご確認ください。',
  open: 'Web版で設計する', source: 'ソースから試す', windows: 'Windows x64 用インストーラー', mac: 'Apple Silicon 用アプリ',
  download: 'ダウンロード', notes: 'リリースノート', status: '最新版', build: 'Windows版には発行元の証明書署名がなく、Mac版はAppleの公証を受けていません。',
  winTrust: 'Windows版に発行元の証明書署名はありません。PowerShellでファイルのSHA-256を計算し、配布ページの値と照合してください。',
  macTrust: 'Mac版はApple Silicon専用です。Appleによる公証はありません。ターミナルでSHA-256を確認してください。OSが実行を制限する場合はWeb版をご利用ください。',
} : {
  web: 'Open web app', title: 'Downloads', intro: 'Design lenses on your computer or automate analysis of saved designs. The desktop app and CLI require no AI subscription.',
  os: 'Operating system', loading: 'Checking releases…', retry: 'Retry',
  desktop: 'Desktop app', design: 'Edit lenses, trace rays and evaluate wavefront aberrations and MTF in the app.',
  tools: 'CLI & MCP server', batch: 'Calculate wavefront RMS and MTF from saved designs. Export JSON or CSV, or connect Codex to the local MCP server.',
  runtime: 'One ZIP with the Node.js runtime included', history: 'All releases on GitHub ↗', checksums: 'SHA-256 checksums',
  start: 'Before you start', cost: 'Do I need an AI subscription?',
  costBody: 'You can use the web app, desktop app and CLI without an AI subscription. The MCP server runs locally. Check your AI client’s fees and what design information you share with it.',
  trust: 'How do I verify a download?', firstRun: 'How do I start using the CLI or MCP?',
  firstBody: 'Extract the ZIP, open the included folder and inspect the sample design. Configure your MCP client with the folder it may read.',
  instructions: 'CLI examples and MCP settings ↗', manual: 'User manual', license: 'Build and licensing',
  waiting: 'The first release is in preparation. The web app and source code are available now.',
  unavailable: 'Could not verify the current release. Retry or check GitHub for updates.',
  open: 'Open web app', source: 'Run from source', windows: 'Windows x64 installer', mac: 'Apple Silicon app',
  download: 'Download', notes: 'Release notes', status: 'Latest release', build: 'The Windows package is unsigned. The Mac app has an ad hoc signature and is not notarized.',
  winTrust: 'The Windows release has no publisher certificate. Use PowerShell to calculate the file’s SHA-256 and compare it with the value on this page.',
  macTrust: 'The Mac build requires Apple Silicon and is not notarized by Apple. Verify SHA-256 in Terminal. If macOS blocks the app, use the web app.',
};
document.documentElement.lang = lang;
for (const el of document.querySelectorAll('[data-text]')) {
  if (text[el.dataset.text]) el.textContent = text[el.dataset.text];
}
document.title = $('h1').textContent + ' · co-opt';
$('#language').href = '?lang=' + (ja ? 'en' : 'ja');
$('#language').lang = ja ? 'en' : 'ja';
$('#language').textContent = ja ? 'English' : '日本語';
$('#manual').href = '../manual/' + lang + '/index.html';
$('#terms').href = '../manual/' + lang + '/source-code.html';
$('#patent').href = 'https://patents.google.com/patent/WO2023090050A1/' + lang;
const os = () => $('input[name=os]:checked').value;
const requested = url.searchParams.get('os');
const preferred = platforms.includes(requested) ? requested
  : /mac/i.test(navigator.platform) ? 'macos-arm64' : 'windows-x64';
$('input[value="' + preferred + '"]').checked = true;

let release;
let state = 'loading';
function render() {
  const windows = os() === 'windows-x64';
  const ext = windows ? 'EXE' : 'ZIP';
  const names = release && assetsFor(release.version, os());
  $('#language').search = '?lang=' + (ja ? 'en' : 'ja') + '&os=' + os();
  $('#installer').textContent = (windows ? text.windows : text.mac) + ' · ' + ext;
  $('#trust').textContent = windows ? text.winTrust : text.macTrust;
  const filename = names?.desktop ?? (windows ? 'co-opt-*.exe' : 'co-opt-desktop-*.zip');
  $('#hash-example').textContent = (windows ? 'Get-FileHash -Algorithm SHA256 .\\' : 'shasum -a 256 ./') + filename;
  $('#example').textContent = (windows ? '.\\co-opt.cmd' : './co-opt') + ' inspect --model examples/model.json';
  $('#version').textContent = release ? text.status + '  ' + release.tag : '';
  $('.notice').dataset.state = state;
  $('#status').textContent = release ? text.build : text[state] ?? '配布状況を確認しています…';
  $('#retry').hidden = state !== 'unavailable';
  $('#checksums').hidden = !release;
  if (release) {
    $('#checksums').href = release.files.get(checksumsFile).url;
    $('#history').href = release.href;
    $('#history').textContent = text.notes + ' ↗';
  }
  for (const product of ['desktop', 'tools']) {
    const section = $('#' + product);
    const action = section.querySelector('.action');
    const hash = section.querySelector('.hash');
    const link = document.createElement('a');
    action.replaceChildren();
    hash.hidden = !release;
    hash.open = false;
    if (release) {
      const asset = release.files.get(names[product]);
      link.href = asset.url;
      link.className = 'download';
      link.textContent = '↓  ' + text.download;
      link.setAttribute('aria-label', section.querySelector('h2').textContent + ' ' + os() + ' ' + text.download);
      const size = document.createElement('small');
      size.textContent = (product === 'desktop' ? ext : 'ZIP') + '  ·  ' + (asset.bytes / 1048576).toFixed(1) + ' MiB';
      action.append(link, size);
      hash.querySelector('code').textContent = asset.name + '\n' + asset.digest;
    } else if (state !== 'loading') {
      link.href = product === 'desktop' ? '../' : $('#usage').href;
      link.textContent = (product === 'desktop' ? text.open : text.source) + ' ↗';
      action.append(link);
    }
  }
}

async function check() {
  state = 'loading';
  render();
  try {
    const response = await fetch(latestApi, {
      cache: 'no-store', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(10000),
    });
    if (response.status === 404) state = 'waiting';
    else {
      if (!response.ok) throw new Error('Release lookup failed');
      release = parseRelease(await response.json());
      state = 'available';
    }
  } catch {
    state = 'unavailable';
  }
  render();
}
$('fieldset').addEventListener('change', render);
$('#retry').addEventListener('click', check);
check();
