import { app, BrowserWindow, dialog, ipcMain, Menu, shell, session } from 'electron';
import { fork, spawn } from 'child_process';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { existsSync } from 'fs';
import { createPrintReport } from './printReport.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const isDev = process.env.NODE_ENV !== 'production';
let serverProcess = null;
let mainWindow = null;

// Every child that becomes the API server goes through here, the fork fallback
// included. Both are started with stdio 'pipe': a child whose pipes nobody reads
// blocks as soon as its log output fills the OS pipe buffer, and a child with no
// 'error' listener turns a failed kill into an uncaught exception in main.
export function wireServerProcess(child, { log = console.log, logError = console.error, onExit = () => {} } = {}) {
  child.stdout?.on('data', (data) => log(`[Server] ${data}`));
  child.stderr?.on('data', (data) => logError(`[Server Error] ${data}`));
  child.on('error', (err) => logError(`[Server Error] ${err.message}`));
  child.on('exit', (code) => {
    log(`Server exited with code ${code}`);
    onExit(child, code);
  });
  return child;
}

// Run the API under SYSTEM Node, not Electron's bundled Node. The native module
// `better-sqlite3` is compiled against the system Node ABI; `fork()` would run it
// under Electron's (different) ABI and fail with ERR_DLOPEN_FAILED / NODE_MODULE_VERSION.
// Falls back to fork() only if system node can't be spawned.
//
// onChange(child | null) reports the process that is currently the server. A
// failed spawn may still emit 'exit' after the fork has replaced it, so only the
// current child's exit clears the handle — otherwise the live fork is forgotten
// and never killed on quit.
export function launchServerProcess(serverPath, {
  spawnFn = spawn,
  forkFn = fork,
  onChange = () => {},
  log = console.log,
  logError = console.error,
} = {}) {
  const options = { env: { ...process.env, PORT: '3042' }, stdio: 'pipe' };
  let current = null;
  const adopt = (child) => {
    current = child;
    onChange(child);
    return wireServerProcess(child, {
      log,
      logError,
      onExit: (exited) => {
        if (exited !== current) return;
        current = null;
        onChange(null);
      },
    });
  };
  const startFork = () => adopt(forkFn(serverPath, [], options));

  let child;
  try {
    child = spawnFn('node', [serverPath], options);
  } catch {
    return startFork();
  }
  // 'error' also fires when a running child cannot be killed. Only a child that
  // never started (no pid) means system node is missing; falling back for any
  // other error would launch a second server while the first still holds the port.
  child.on('error', () => {
    if (child.pid !== undefined || current !== child) return;
    logError('[Server] system node not found; falling back to Electron fork (native modules may fail).');
    startFork();
  });
  return adopt(child);
}

function startServer() {
  const serverPath = join(__dirname, '..', 'server', 'index.js');
  if (!existsSync(serverPath)) {
    console.error('Server not found at', serverPath);
    return;
  }
  launchServerProcess(serverPath, {
    onChange: (child) => { serverProcess = child; },
  });
}

// Security hardening applied to every renderer:
//  • Content-Security-Policy (production only; dev needs Vite HMR's inline/eval/ws).
//  • Block navigation to any origin other than the app's own.
//  • Route window.open / target=_blank to the OS browser instead of new Electron windows.
const APP_ORIGINS = ['http://localhost:5173', 'file://'];
function applySecurityHardening() {
  if (!isDev) {
    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': [
            "default-src 'self';",
            // The hash is the script sandbox's relay (FRAME_SCRIPT in
            // src/utils/scriptRuntime.js): its srcdoc frame inherits this
            // policy, so without it every script run times out. A test keeps
            // the hash in step with the script.
            // wasm-unsafe-eval lets that same frame compile Python; it does
            // not allow JavaScript eval.
            "script-src 'self' 'wasm-unsafe-eval' 'sha256-iSVV1FaFmlO38fLI7Cgn/EJhJIh0y1L2DB0r5T7RIU0=';",
            "worker-src blob:;",
            // React/animejs set inline styles; allow inline CSS only.
            "style-src 'self' 'unsafe-inline';",
            "img-src 'self' data: blob:;",
            "font-src 'self' data:;",
            // Same-origin API; loopback helper server.
            "connect-src 'self' http://localhost:3042 http://127.0.0.1:3042;",
            "object-src 'none';",
            "base-uri 'self';",
            "frame-ancestors 'none';",
          ].join(' '),
        },
      });
    });
  }

  app.on('web-contents-created', (_e, contents) => {
    contents.on('will-navigate', (event, url) => {
      if (!APP_ORIGINS.some((o) => url.startsWith(o))) {
        event.preventDefault();
        shell.openExternal(url);
      }
    });
    contents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//.test(url)) shell.openExternal(url);
      return { action: 'deny' };
    });
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1024,
    minHeight: 700,
    title: 'BBF Database Workbench',
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
    icon: join(__dirname, '..', 'public', 'favicon.svg'),
    backgroundColor: '#0d1117',
    show: false,
  });

  const menuTemplate = [
    {
      label: 'File',
      submenu: [
        { label: 'New Schema', accelerator: 'CmdOrCtrl+N', click: () => mainWindow?.webContents.send('menu-new') },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Help',
      submenu: [
        {
          label: 'About BBF Database Workbench',
          click: () => {
            dialog.showMessageBox(mainWindow, {
              type: 'info',
              title: 'About',
              message: 'PLC Schema Editor v2.0.0',
              detail: 'A professional schema design and visualization tool.\nSupports PostgreSQL, MySQL, SQL Server, SQLite.\n\nBuilt with React + Electron.',
            });
          },
        },
      ],
    },
  ];

  const menu = Menu.buildFromTemplate(menuTemplate);
  Menu.setApplicationMenu(menu);

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
  });

  if (isDev) {
    mainWindow.loadURL('http://localhost:5173');
  } else {
    const distPath = join(__dirname, '..', 'dist', 'index.html');
    mainWindow.loadFile(distPath);
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// The report dialog logs which printer each print went to: names and the
// default flag. Electron 42's PrinterInfo no longer carries isDefault, so it is
// passed through only where the runtime still provides it — a guessed default
// would put the wrong printer in the log.
const printReport = createPrintReport({ createWindow: (o) => new BrowserWindow(o) });
ipcMain.handle('printers:list', async (event) => {
  const list = await event.sender.getPrintersAsync();
  return list.map((p) => ({ name: p.name, displayName: p.displayName || p.name, isDefault: p.isDefault === true }));
});

ipcMain.handle('printers:print', (event, job) => printReport(event.sender, job));

app.whenReady().then(() => {
  applySecurityHardening();
  startServer();
  createWindow();
});

app.on('window-all-closed', () => {
  if (serverProcess) {
    serverProcess.kill();
    serverProcess = null;
  }
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (mainWindow === null) createWindow();
});

app.on('before-quit', () => {
  if (serverProcess) {
    serverProcess.kill();
    serverProcess = null;
  }
});
