const { app, BrowserWindow, dialog, ipcMain, shell, nativeImage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { InvoiceDatabase } = require('./database');
const { parseRevenueWorkbook } = require('./revenue-import');
const { parseNfe } = require('./invoice-parser');
const { parseDdaHtml } = require('./dda-parser');
const { extractPaymentDocumentFromPdf } = require('./payment-pdf-parser');
const { scanRepository: scanRepositoryFiles } = require('./repository');
const { findCompanyDomain, downloadIconCandidates } = require('./logo-finder');

let database;
let mainWindow;
let repositoryScanInProgress = false;
let repositoryTimer;
const pendingPaymentPdfUploads = new Map();
const attachmentsDirectory = () => path.join(app.getPath('userData'), 'anexos');
const paymentPdfDirectory = () => path.join(attachmentsDirectory(), 'pagamentos');
const defaultRepositoryDirectory = () => path.join(app.getPath('downloads'), 'NF-e Repositorio');
const hasSingleInstance = app.requestSingleInstanceLock();

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: '#f5f7fb',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  mainWindow.loadFile(path.join(__dirname, 'index.html'));
}

async function importXmlFile(filePath) {
  const xml = fs.readFileSync(filePath, 'utf8');
  const invoice = parseNfe(xml);
  const target = path.join(attachmentsDirectory(), `${invoice.accessKey}.xml`);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(filePath, target);
  invoice.xmlPath = target;
  const accessKey = database.saveInvoice(invoice, { replaceImportedDetails: true });
  return { accessKey, invoiceNumber: invoice.invoiceNumber };
}

async function scanRepository() {
  if (repositoryScanInProgress || !database) return database ? database.getRepositoryStatus() : null;
  const repositoryPath = database.getRepositoryPath();
  if (!repositoryPath || !fs.existsSync(repositoryPath)) {
    fs.mkdirSync(repositoryPath || defaultRepositoryDirectory(), { recursive: true });
    if (!repositoryPath) database.setSetting('repository_path', defaultRepositoryDirectory());
  }
  repositoryScanInProgress = true;
  try {
    return await scanRepositoryFiles({
      database,
      repositoryPath: database.getRepositoryPath(),
      attachmentsDirectory: attachmentsDirectory(),
      importXmlFile
    });
  } finally {
    repositoryScanInProgress = false;
  }
}

function savePdfPayment(payment, content, pdfSha256) {
  fs.mkdirSync(paymentPdfDirectory(), { recursive: true });
  const destination = path.join(paymentPdfDirectory(), `${pdfSha256}.pdf`);
  let copied = false;
  try {
    fs.writeFileSync(destination, content, { flag: 'wx' });
    copied = true;
    return database.addPdfPayment(payment, destination, pdfSha256, payment.layoutSignature);
  } catch (error) {
    if (copied && fs.existsSync(destination)) fs.unlinkSync(destination);
    throw error;
  }
}

function registerHandlers() {
  ipcMain.handle('invoices:list', (_event, search) => database.listInvoices(String(search || '')));
  ipcMain.handle('payments:list', () => database.listPayments());
  ipcMain.handle('payments:set-paid', (_event, paymentId, paid) => database.setPaymentPaid(paymentId, paid));
  ipcMain.handle('payments:set-printed', (_event, paymentId, printed) => database.setPaymentPrinted(paymentId, printed));
  ipcMain.handle('payments:set-pay-today', (_event, paymentId, selected) => database.setPaymentPayToday(paymentId, selected));
  ipcMain.handle('invoices:set-boletos-in-tab', (_event, accessKey, inTab) => database.setInvoiceBoletosInTab(accessKey, inTab));
  ipcMain.handle('payments:add-expense', (_event, expense) => database.addExpense(expense));
  ipcMain.handle('revenue:get', () => database.getRevenue());
  ipcMain.handle('revenue:set-day', (_event, day, cash, card) => database.setRevenueDay(day, cash, card));
  ipcMain.handle('revenue:set-other', (_event, month, other) => database.setRevenueOther(month, other));
  ipcMain.handle('revenue:import', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Importar faturamento da planilha',
      properties: ['openFile'],
      filters: [{ name: 'Planilha do Excel', extensions: ['xlsx'] }]
    });
    if (result.canceled || !result.filePaths[0]) return null;
    return database.importRevenue(parseRevenueWorkbook(fs.readFileSync(result.filePaths[0])));
  });
  ipcMain.handle('suppliers:list', () => database.listSuppliers());
  ipcMain.handle('suppliers:choose-logo', async (_event, key) => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Escolher o logo do fornecedor',
      properties: ['openFile'],
      filters: [{ name: 'Imagens', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp'] }]
    });
    if (result.canceled || !result.filePaths[0]) return false;
    const image = nativeImage.createFromPath(result.filePaths[0]);
    if (image.isEmpty()) throw new Error('Não foi possível abrir essa imagem.');
    const size = image.getSize();
    const resized = size.width > 192 ? image.resize({ width: 192, quality: 'best' }) : image;
    database.setSupplierLogo(String(key || ''), resized.toDataURL());
    return true;
  });
  ipcMain.handle('suppliers:fetch-logos', async (_event, items) => {
    const { net } = require('electron');
    const fetchFn = (url, options) => net.fetch(url, options);
    const result = { found: 0, noSite: 0, noIcon: 0 };
    for (const item of Array.isArray(items) ? items.slice(0, 300) : []) {
      try {
        const domain = await findCompanyDomain(fetchFn, item.taxId);
        if (!domain) { result.noSite += 1; continue; }
        let saved = false;
        for (const candidate of await downloadIconCandidates(fetchFn, domain)) {
          const image = nativeImage.createFromBuffer(candidate.buffer);
          if (image.isEmpty() || image.getSize().width < 32) continue;
          const size = image.getSize();
          const resized = size.width > 192 ? image.resize({ width: 192, quality: 'best' }) : image;
          database.setSupplierLogo(String(item.key || ''), resized.toDataURL());
          saved = true;
          break;
        }
        if (saved) result.found += 1; else result.noIcon += 1;
      } catch (error) { result.noIcon += 1; }
    }
    return result;
  });
  ipcMain.handle('suppliers:clear-logo', (_event, key) => database.setSupplierLogo(String(key || ''), ''));
  ipcMain.handle('payments:delete', (_event, paymentId) => database.deletePayment(paymentId));
  ipcMain.handle('payments:add-pdf', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Enviar boleto ou guia de arrecadação PDF',
      properties: ['openFile'],
      filters: [{ name: 'Documento PDF', extensions: ['pdf'] }]
    });
    if (result.canceled || !result.filePaths[0]) return null;
    const sourcePath = result.filePaths[0];
    const content = fs.readFileSync(sourcePath);
    const extracted = await extractPaymentDocumentFromPdf(content);
    const pdfSha256 = crypto.createHash('sha256').update(content).digest('hex');
    if (database.hasPdfPaymentHash(pdfSha256)) throw new Error('Este arquivo PDF já foi incluído na lista.');
    const requiresReview = !database.hasLearnedPaymentPdfLayout(extracted.layoutSignature) ||
      extracted.confidence < 0.85;
    if (requiresReview) {
      const uploadToken = crypto.randomUUID();
      const pending = {
        content,
        extracted,
        pdfSha256
      };
      pending.timeout = setTimeout(() => pendingPaymentPdfUploads.delete(uploadToken), 10 * 60 * 1000);
      pending.timeout.unref();
      pendingPaymentPdfUploads.set(uploadToken, pending);
      return { ...extracted, requiresReview: true, uploadToken };
    }
    const id = savePdfPayment(extracted, content, pdfSha256);
    return { ...extracted, id, requiresReview: false };
  });
  ipcMain.handle('payments:confirm-pdf', (_event, uploadToken, corrections) => {
    const pending = pendingPaymentPdfUploads.get(String(uploadToken || ''));
    if (!pending) throw new Error('A revisão deste documento expirou. Envie o PDF novamente.');
    const payment = {
      ...pending.extracted,
      companyName: String(corrections?.companyName || '').trim(),
      documentNumber: String(corrections?.documentNumber || '').trim(),
      dueDate: String(corrections?.dueDate || ''),
      amountCents: Number(corrections?.amountCents)
    };
    const id = savePdfPayment(payment, pending.content, pending.pdfSha256);
    clearTimeout(pending.timeout);
    pendingPaymentPdfUploads.delete(String(uploadToken));
    return { ...payment, paymentMethod: pending.extracted.paymentMethod, id };
  });
  ipcMain.handle('payments:cancel-pdf-review', (_event, uploadToken) => {
    const token = String(uploadToken || '');
    const pending = pendingPaymentPdfUploads.get(token);
    if (pending) clearTimeout(pending.timeout);
    pendingPaymentPdfUploads.delete(token);
  });
  ipcMain.handle('payments:open-pdf', async (_event, paymentId) => {
    const target = path.resolve(database.getPdfPaymentPath(paymentId));
    const base = path.resolve(paymentPdfDirectory()) + path.sep;
    if (!target.toLocaleLowerCase('en-US').startsWith(base.toLocaleLowerCase('en-US')) || !fs.existsSync(target)) {
      throw new Error('Arquivo PDF do boleto não encontrado na pasta local.');
    }
    const error = await shell.openPath(target);
    if (error) throw new Error(error);
  });
  ipcMain.handle('payments:import-dda', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Importar relatório de boletos DDA do Bradesco',
      properties: ['openFile'],
      filters: [{ name: 'Relatório DDA', extensions: ['html', 'htm'] }]
    });
    if (result.canceled || !result.filePaths[0]) return null;
    const sourceFile = result.filePaths[0];
    const content = fs.readFileSync(sourceFile, 'utf8');
    const items = parseDdaHtml(content);
    const sourceHash = crypto.createHash('sha256').update(content, 'utf8').digest('hex');
    return { sourceFile, counts: database.importDdaPayments(items, sourceFile, sourceHash) };
  });
  ipcMain.handle('invoices:summary', () => database.getSummary());
  ipcMain.handle('dashboard:analytics', () => database.getDashboardAnalytics());
  ipcMain.handle('repository:status', () => database.getRepositoryStatus());
  ipcMain.handle('repository:scan', () => scanRepository());
  ipcMain.handle('repository:choose', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Escolher pasta de repositório das NF-e',
      properties: ['openDirectory', 'createDirectory']
    });
    if (result.canceled || !result.filePaths[0]) return null;
    database.setSetting('repository_path', result.filePaths[0]);
    await scanRepository();
    return database.getRepositoryStatus();
  });
  ipcMain.handle('repository:open', async () => {
    const target = database.getRepositoryPath();
    if (!target || !fs.existsSync(target)) throw new Error('Configure primeiro a pasta de repositório.');
    const error = await shell.openPath(target);
    if (error) throw new Error(error);
  });
  ipcMain.handle('invoices:import', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Importar XML de NF-e',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'XML NF-e', extensions: ['xml'] }]
    });
    if (result.canceled) return { imported: 0, canceled: true };
    let imported = 0;
    const errors = [];
    for (const sourcePath of result.filePaths) {
      try {
        await importXmlFile(sourcePath);
        imported++;
      } catch (error) {
        errors.push(`${path.basename(sourcePath)}: ${error.message}`);
      }
    }
    return { imported, errors };
  });
  ipcMain.handle('invoices:save', (_event, invoice) => {
    const accessKey = database.saveInvoice(invoice, {
      replaceImportedDetails: true,
      replaceManualDetails: invoice.sourceType === 'manual'
    });
    return { accessKey };
  });
  ipcMain.handle('attachments:add', async (_event, accessKey) => {
    if (!/^\d{44}$/.test(String(accessKey || ''))) throw new Error('Chave de acesso inválida.');
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Selecionar DANFE/PDF',
      properties: ['openFile'],
      filters: [{ name: 'Documento PDF', extensions: ['pdf'] }]
    });
    if (result.canceled) return null;
    const source = result.filePaths[0];
    const destination = path.join(attachmentsDirectory(), `${accessKey}-${Date.now()}${path.extname(source)}`);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.copyFileSync(source, destination);
    database.addAttachment(accessKey, destination, path.basename(source));
    return destination;
  });
  ipcMain.handle('attachments:open', async (_event, filePath) => {
    const resolved = path.resolve(String(filePath || ''));
    const base = path.resolve(attachmentsDirectory()) + path.sep;
    if (!resolved.startsWith(base) || !fs.existsSync(resolved)) throw new Error('Anexo não encontrado na pasta local do aplicativo.');
    const error = await shell.openPath(resolved);
    if (error) throw new Error(error);
  });
  ipcMain.handle('backup:export', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Exportar backup da base cumulativa',
      properties: ['openDirectory', 'createDirectory']
    });
    if (result.canceled || !result.filePaths[0]) return false;
    const destination = path.join(result.filePaths[0], `gestor-nfe-backup-${new Date().toISOString().replace(/[:.]/g, '-')}`);
    database.exportBackup(destination);
    return true;
  });
}

app.whenReady().then(async () => {
  if (!hasSingleInstance) return;
  database = await InvoiceDatabase.open(path.join(app.getPath('userData'), 'notas.sqlite'));
  database.removeObsoleteSettings();
  const storedRepositoryPath = database.getRepositoryPath();
  const previousDefaultPath = path.join(app.getPath('userData'), 'repositorio');
  if (!storedRepositoryPath || path.resolve(storedRepositoryPath) === path.resolve(previousDefaultPath)) {
    database.setSetting('repository_path', defaultRepositoryDirectory());
  }
  if (!database.getRepositoryPath()) {
    fs.mkdirSync(defaultRepositoryDirectory(), { recursive: true });
    database.setSetting('repository_path', defaultRepositoryDirectory());
  }
  fs.mkdirSync(database.getRepositoryPath(), { recursive: true });
  repositoryTimer = setInterval(() => {
    scanRepository().then(status => {
      if (mainWindow && status) mainWindow.webContents.send('repository:status', status);
    }).catch(error => console.error(`Falha ao verificar a pasta de repositório: ${error.message}`));
  }, 10000);
  scanRepository().catch(error => console.error(`Falha na importação inicial do repositório: ${error.message}`));
  registerHandlers();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
app.on('before-quit', () => {
  if (repositoryTimer) clearInterval(repositoryTimer);
  for (const pending of pendingPaymentPdfUploads.values()) clearTimeout(pending.timeout);
  pendingPaymentPdfUploads.clear();
  if (database) database.close();
});
