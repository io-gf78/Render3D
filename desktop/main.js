// Windows app: a window around the same web app. The files in ./app (a copy of the built site) are served
// from a tiny local server on a fixed port, so that the browser storage (recent projects) is kept between
// launches and WebAssembly is served with the right type.
const { app, BrowserWindow, shell } = require('electron');
app.userAgentFallback = app.userAgentFallback + ' Passeggiata3DDesktop';
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, 'app');
const PORT = 47831;
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.wasm': 'application/wasm', '.map': 'application/json',
};

function handler(req, res) {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p.endsWith('/')) p += 'index.html';
  const file = path.normalize(path.join(ROOT, p));
  if (!file.startsWith(ROOT)) { res.writeHead(403); res.end(); return; }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream' });
    res.end(data);
  });
}

function startServer() {
  return new Promise((resolve) => {
    const srv = http.createServer(handler);
    srv.once('error', () => { // port busy: any free port (recents will not carry over, but the app works)
      const alt = http.createServer(handler);
      alt.listen(0, '127.0.0.1', () => resolve(alt.address().port));
    });
    srv.listen(PORT, '127.0.0.1', () => resolve(PORT));
  });
}

async function createWindow() {
  const port = await startServer();
  const win = new BrowserWindow({
    width: 1280, height: 800, minWidth: 720, minHeight: 520,
    backgroundColor: '#11151b', autoHideMenuBar: true, title: 'Passeggiata 3D',
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  win.setMenuBarVisibility(false);
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  win.loadURL(`http://127.0.0.1:${port}/index.html`);
}

app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());
