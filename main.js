const { app, BrowserWindow, shell } = require('electron');
const path = require('path');
const { startServer } = require('./backend/server.js');

let mainWindow;

async function createWindow() {
  // Start the Express backend
  const { port } = await startServer();

  // Create the browser window.
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
    },
    title: 'Cloude File Manager',
    icon: path.join(__dirname, 'frontend', 'public', 'vite.svg'), // You can change this to a real icon
  });

  // Bypass Google OAuth block completely with a clean Chrome User-Agent
  app.userAgentFallback = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
  mainWindow.webContents.userAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

  // Load the app via the local Express server
  mainWindow.loadURL(`http://localhost:${port}`);

  // Handle external links (like Google Auth) properly if needed, but standard redirect inside the window is preferred.
  // We MUST open Google OAuth in an external browser because Google completely blocks embedded webviews (Electron)
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    // Open all links, including OAuth, in the default OS browser
    shell.openExternal(url);
    return { action: 'deny' };
  });

  // Intercept navigation requests to catch the initial redirect to Google Auth from our express server
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (url.includes('accounts.google.com') || url.includes('oauth')) {
      event.preventDefault();
      shell.openExternal(url);
    }
  });

  // Emitted when the window is closed.
  mainWindow.on('closed', function () {
    mainWindow = null;
  });
}

// This method will be called when Electron has finished initialization
app.whenReady().then(() => {
  const { session } = require('electron');
  // Spoof User-Agent for all requests to bypass Google's secure browser check
  session.defaultSession.webRequest.onBeforeSendHeaders((details, callback) => {
    details.requestHeaders['User-Agent'] = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
    callback({ cancel: false, requestHeaders: details.requestHeaders });
  });

  createWindow();

  app.on('activate', function () {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

// Quit when all windows are closed, except on macOS.
app.on('window-all-closed', function () {
  if (process.platform !== 'darwin') app.quit();
});
