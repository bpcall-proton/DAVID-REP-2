const { app, BrowserWindow, ipcMain, session, shell, Menu } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const configFile = () => path.join(app.getPath('userData'), 'config.json');
const readServer = () => {
  try {
    return JSON.parse(fs.readFileSync(configFile(), 'utf8')).server || '';
  } catch {
    return '';
  }
};
const writeServer = (server) => fs.writeFileSync(configFile(), JSON.stringify({ server }));

let win;

function openSetup() {
  win.loadFile(path.join(__dirname, 'setup.html'), { query: { server: readServer() } });
}

function openServer(server) {
  win.loadURL(server).catch(() => openSetup());
}

function createWindow() {
  win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 380,
    backgroundColor: '#05070f',
    title: 'David',
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, sandbox: true, preload: path.join(__dirname, 'preload.cjs') },
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
  const server = readServer();
  server ? openServer(server) : openSetup();
}

app.whenReady().then(() => {
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(['media', 'audioCapture', 'notifications', 'clipboard-sanitized-write'].includes(permission)));
  ipcMain.handle('david:set-server', (_e, server) => {
    writeServer(server);
    openServer(server);
  });
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: 'David',
        submenu: [{ label: 'Cambia server…', click: openSetup }, { role: 'reload', label: 'Ricarica' }, { type: 'separator' }, { role: 'quit', label: 'Esci' }],
      },
      { role: 'editMenu', label: 'Modifica' },
    ]),
  );
  createWindow();
});

app.on('window-all-closed', () => app.quit());
