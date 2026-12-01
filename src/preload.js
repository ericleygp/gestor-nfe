const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('gestorNfe', {
  listInvoices: search => ipcRenderer.invoke('invoices:list', search),
  listPayments: () => ipcRenderer.invoke('payments:list'),
  setPaymentPaid: (paymentId, paid) => ipcRenderer.invoke('payments:set-paid', paymentId, paid),
  setPaymentPrinted: (paymentId, printed) => ipcRenderer.invoke('payments:set-printed', paymentId, printed),
  setPaymentPayToday: (paymentId, selected) => ipcRenderer.invoke('payments:set-pay-today', paymentId, selected),
  deletePayment: paymentId => ipcRenderer.invoke('payments:delete', paymentId),
  addPdfPayment: () => ipcRenderer.invoke('payments:add-pdf'),
  addExpense: expense => ipcRenderer.invoke('payments:add-expense', expense),
  confirmPdfPayment: (uploadToken, corrections) => ipcRenderer.invoke('payments:confirm-pdf', uploadToken, corrections),
  cancelPdfPaymentReview: uploadToken => ipcRenderer.invoke('payments:cancel-pdf-review', uploadToken),
  openPaymentPdf: paymentId => ipcRenderer.invoke('payments:open-pdf', paymentId),
  importDdaPayments: () => ipcRenderer.invoke('payments:import-dda'),
  getSummary: () => ipcRenderer.invoke('invoices:summary'),
  getDashboardAnalytics: () => ipcRenderer.invoke('dashboard:analytics'),
  importFiles: () => ipcRenderer.invoke('invoices:import'),
  saveInvoice: invoice => ipcRenderer.invoke('invoices:save', invoice),
  addAttachment: accessKey => ipcRenderer.invoke('attachments:add', accessKey),
  openAttachment: filePath => ipcRenderer.invoke('attachments:open', filePath),
  exportBackup: () => ipcRenderer.invoke('backup:export'),
  getRepositoryStatus: () => ipcRenderer.invoke('repository:status'),
  scanRepository: () => ipcRenderer.invoke('repository:scan'),
  chooseRepository: () => ipcRenderer.invoke('repository:choose'),
  openRepository: () => ipcRenderer.invoke('repository:open'),
  onRepositoryStatus: callback => ipcRenderer.on('repository:status', (_event, status) => callback(status))
});
