// Served by Pages, never bundled as a remote script in the workspace.
// This page has no application API and cannot read the embedder's DOM.
import { validIdentity, validPacket, usageLabels } from '../src/shared/usage-schema';

const ga = 'G-JCN7K04XZY';
const hosts = ['http://tauri.localhost','https://tauri.localhost','tauri://localhost','null'];
const fixedUrl = 'https://yassan8.github.io/co-opt/desktop/';
type TagWindow = Window & {dataLayer?: IArguments[]; [key:string]:unknown};
const w = window as unknown as TagWindow;
function tag(..._args:unknown[]) { w.dataLayer!.push(arguments); }

function open(event:MessageEvent) {
  if (parent===window || event.source!==parent || !hosts.includes(event.origin) ||
      event.ports.length!==1 || !validIdentity(event.data)) return;
  window.removeEventListener('message', open);
  const channel = event.ports[0];
  const {os,version,clientId} = event.data;
  let stopped = false;
  const script = document.createElement('script');
  function stop() {
    if (stopped) return;
    stopped = true;
    w['ga-disable-'+ga] = true;
    script.remove();
    if (w.dataLayer) w.dataLayer.length = 0;
    channel.postMessage('closed');
    channel.close();
  }
  channel.onmessage = ({data}) => {
    if (data==='stop') return stop();
    if (stopped || !validPacket(data)) return;
    const params = usageLabels(data);
    if(params.coopt_outcome==='opened') tag('event','desktop_tool_open',{coopt_feature:params.coopt_feature});
    else tag('event',params.coopt_feature==='optimize' ? 'desktop_optimize' : 'desktop_analysis',params);
  };
  window.addEventListener('pagehide',stop,{once:true});
  // No persistent third-party cookies. Use only the consent-specific id.
  // A WebView that disallows cookie storage gets cookieless counts.
  let cookies = false;
  const attributes = ';SameSite=None;Secure;Partitioned;Path=/co-opt/usage/';
  try {
    document.cookie = 'coopt_probe=1'+attributes;
    cookies = document.cookie.split(';').some(t=>t.trim()==='coopt_probe=1');
    document.cookie = 'coopt_probe=; Max-Age=0'+attributes;
  } catch { /* optional */ }
  w.dataLayer = [];
  tag('consent','default',{ad_storage:'denied',ad_user_data:'denied',
    ad_personalization:'denied',analytics_storage:cookies?'granted':'denied'});
  tag('js',new Date());
  tag('config',ga,{
    page_title:'co-opt Desktop',page_location:fixedUrl,page_referrer:'',send_page_view:false,
    allow_google_signals:false,allow_ad_personalization_signals:false,
    ...(cookies ? {client_id:clientId} : {}),
    cookie_flags:'SameSite=None;Secure;Partitioned',cookie_expires:0,
    cookie_path:'/co-opt/usage/',cookie_prefix:'coopt'+crypto.getRandomValues(new Uint32Array(1))[0],
    coopt_platform:'desktop',coopt_os:os,coopt_version:version,
  });
  tag('event','desktop_start',{coopt_platform:'desktop',coopt_os:os,coopt_version:version});
  script.async=true;
  script.referrerPolicy='no-referrer';
  script.src='https://www.googletagmanager.com/gtag/js?id='+ga;
  script.onload=()=>{ if(!stopped) channel.postMessage('ready'); };
  script.onerror=stop;
  document.head.appendChild(script);
}
if (location.origin==='https://yassan8.github.io' && location.pathname==='/co-opt/usage/v1.html'
    && !location.search && !location.hash) window.addEventListener('message',open);
