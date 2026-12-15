// "Scarica l'app": Windows (.exe) and Android (.apk) from the GitHub release of this repository,
// or install the web app from the browser (PWA). The repository is derived from the address the
// site is served from (https://OWNER.github.io/REPO/), so no setting is needed after publishing.

const WIN_ASSET = 'Passeggiata3D-Setup.exe';
const AND_ASSET = 'Passeggiata3D.apk';

const $ = (id) => document.getElementById(id);

function repoFromLocation() {
  try {
    const q = new URLSearchParams(location.search).get('repo'); // ?repo=owner/name for tests
    if (q && /^[\w.-]+\/[\w.-]+$/.test(q)) return q.split('/');
  } catch { /* ignore */ }
  if (location.hostname.endsWith('.github.io')) {
    const owner = location.hostname.split('.')[0];
    const repo = location.pathname.split('/').filter(Boolean)[0];
    if (owner && repo) return [owner, repo];
  }
  return null;
}

export function isInstalledApp() {
  if (import.meta.env?.VITE_INSTALLED) return true; // build made for the Windows/Android installers
  const ua = navigator.userAgent, loc = location;
  const markers = /Passeggiata3D(Desktop|Android)|Electron\//i.test(ua);   // set by the desktop and Android wrappers
  const androidWebView = /Android/i.test(ua) && /; wv\)/.test(ua);         // any Android WebView (never a normal browser)
  const wrapperHost = (loc.hostname === '127.0.0.1' && loc.port === '47831') || (loc.protocol === 'https:' && loc.hostname === 'localhost' && !loc.port);
  const pwa = (() => { try { return matchMedia('(display-mode: standalone)').matches || matchMedia('(display-mode: fullscreen)').matches || matchMedia('(display-mode: window-controls-overlay)').matches; } catch { return false; } })();
  return !!(window.Capacitor?.isNativePlatform?.() || window.Capacitor?.getPlatform?.() === 'android' || markers || androidWebView || wrapperHost || pwa || navigator.standalone || /[?&]app=1\b/.test(loc.search));
}

const fmtMB = (b) => `${(b / 1048576).toFixed(b > 1e8 ? 0 : 1)} MB`;

export function initDownload() {
  const btn = $('btnDownload'), modal = $('dl');
  if (isInstalledApp()) return; // already the app: nothing to download
  btn.hidden = false;

  let deferred = null;
  addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferred = e; refreshPwa(); });
  addEventListener('appinstalled', () => { deferred = null; btn.hidden = true; modal.hidden = true; });

  const ua = navigator.userAgent;
  const isAndroid = /Android/i.test(ua);
  const isIOS = /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isWin = /Windows/i.test(ua);
  const recommended = isAndroid ? 'And' : isWin ? 'Win' : 'Pwa';
  for (const k of ['Win', 'And', 'Pwa']) $(`dl${k}Tag`).hidden = k !== recommended;

  const repo = repoFromLocation();
  const base = repo ? `https://github.com/${repo[0]}/${repo[1]}/releases/latest/download/` : null;
  const winA = $('dlWin'), andA = $('dlAnd');
  const setLink = (a, asset) => {
    if (base) { a.href = base + asset; a.removeAttribute('aria-disabled'); }
    else { a.removeAttribute('href'); a.setAttribute('aria-disabled', 'true'); }
  };
  setLink(winA, WIN_ASSET); setLink(andA, AND_ASSET);

  function refreshPwa() {
    const info = $('dlPwaInfo');
    if (deferred) info.textContent = 'Un tocco e l’app compare tra le tue applicazioni';
    else if (isIOS) info.textContent = 'In Safari: Condividi, poi “Aggiungi a Home”';
    else info.textContent = 'Dal menu del browser: “Installa app” / “Aggiungi a Home”';
  }
  refreshPwa();

  $('dlPwa').addEventListener('click', async () => {
    if (deferred) {
      deferred.prompt();
      try { await deferred.userChoice; } catch { /* ignore */ }
      deferred = null;
    } else {
      $('dlNote').textContent = isIOS
        ? 'Su iPhone e iPad: apri questa pagina in Safari, tocca il pulsante Condividi e scegli “Aggiungi alla schermata Home”.'
        : 'Apri il menu del browser (⋮ o ⋯) e scegli “Installa app” oppure “Aggiungi alla schermata Home”.';
    }
  });

  let loaded = false;
  async function loadRelease() {
    if (loaded) return; loaded = true;
    const note = $('dlNote');
    if (!repo) {
      note.textContent = 'I pacchetti Windows e Android sono disponibili quando il sito è pubblicato su GitHub Pages.';
      return;
    }
    try {
      const r = await fetch(`https://api.github.com/repos/${repo[0]}/${repo[1]}/releases/latest`, { headers: { Accept: 'application/vnd.github+json' } });
      if (r.status === 404) {
        note.textContent = 'Le app Windows e Android non sono ancora pronte: compaiono qui dopo la prima compilazione su GitHub (scheda Actions). Nel frattempo puoi installare dal browser.';
        for (const a of [winA, andA]) a.setAttribute('aria-disabled', 'true');
        return;
      }
      if (!r.ok) return;
      const rel = await r.json();
      const find = (name) => rel.assets?.find((a) => a.name === name);
      const w = find(WIN_ASSET), a = find(AND_ASSET);
      const ver = rel.tag_name ? ` · ${rel.tag_name}` : '';
      if (w) { winA.href = w.browser_download_url; $('dlWinInfo').textContent = `Installer .exe · ${fmtMB(w.size)}${ver}`; }
      else { winA.setAttribute('aria-disabled', 'true'); $('dlWinInfo').textContent = 'Non ancora disponibile'; }
      if (a) { andA.href = a.browser_download_url; $('dlAndInfo').textContent = `File .apk · ${fmtMB(a.size)}${ver}`; }
      else { andA.setAttribute('aria-disabled', 'true'); $('dlAndInfo').textContent = 'Non ancora disponibile'; }
      if (a) note.textContent = 'Android: dopo il download apri il file .apk e consenti l’installazione da questa fonte quando richiesto.';
    } catch { /* offline or rate limited: links still work */ }
  }

  const open = () => { modal.hidden = false; loadRelease(); };
  btn.addEventListener('click', open);
  $('dlClose').addEventListener('click', () => { modal.hidden = true; });
  modal.addEventListener('click', (e) => { if (e.target === modal) modal.hidden = true; });
  addEventListener('keydown', (e) => { if (e.key === 'Escape') modal.hidden = true; });
  window.__openDownload = open;
}
