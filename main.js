const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('path');
const fs = require('fs');

let mainWindow;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true
    }
  });

  mainWindow.loadFile('index.html');
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(createWindow);

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', () => {
  if (mainWindow === null) {
    createWindow();
  }
});

// 处理文件夹选择对话框
ipcMain.on('open-folder-dialog', (event) => {
  dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory']
  }).then(result => {
    if (!result.canceled) {
      event.sender.send('folder-dialog-result', result.filePaths[0]);
    }
  });
});

// 处理API服务器启动/停止
let apiServer = null;
ipcMain.on('start-api-server', (event, { apiUrl, exportFolder }) => {
  try {
    const express = require('express');
    const multer = require('multer');
    const upload = multer({ dest: path.join(exportFolder, 'uploads') });
    
    const server = express();
    server.use(express.json());
    
    server.post('/api/predict', upload.single('file'), (req, res) => {
      // 这里应该实现预测逻辑
      res.json({ success: true, message: '预测成功' });
    });
    
    const port = 3000;
    apiServer = server.listen(port, () => {
      console.log(`API服务器运行在 http://localhost:${port}`);
      event.sender.send('api-server-status', { running: true, url: `http://localhost:${port}` });
    });
  } catch (error) {
    console.error('启动API服务器失败:', error);
    event.sender.send('api-server-status', { running: false, error: error.message });
  }
});

ipcMain.on('stop-api-server', () => {
  if (apiServer) {
    apiServer.close();
    apiServer = null;
    console.log('API服务器已停止');
  }
});

// 检查最近的CSV文件
ipcMain.on('check-recent-csv', (event) => {
  const recentCsvPath = path.join(__dirname, 'temp', 'recent.csv');
  if (fs.existsSync(recentCsvPath)) {
    const csvData = fs.readFileSync(recentCsvPath, 'utf8');
    event.sender.send('recent-csv-data', csvData);
  }
});