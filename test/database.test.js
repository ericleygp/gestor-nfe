const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { InvoiceDatabase } = require('../src/database');
const { key, xml } = require('../test-support/nfe-sample');
const { parseNfe } = require('../src/invoice-parser');

// Simula o histórico: pagamentos de NF-e que já existiam antes da regra "só o DDA alimenta a aba".
function markInvoicePaymentsAsHistory(database) {
  database.db.run('UPDATE invoice_payments SET in_payments_tab = 1');
}

test('stores cumulatively by access key and preserves manually maintained details on XML re-import', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gestor-nfe-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const database = await InvoiceDatabase.open(path.join(directory, 'notas.sqlite'));

  const imported = parseNfe(xml);
  database.saveInvoice(imported, { replaceImportedDetails: true });
  database.saveInvoice({
    accessKey: key,
    sourceType: 'manual',
    issuerName: 'Emitente ajustado manualmente',
    payments: [{ paymentMethod: 'Boleto', amountCents: 5000, dueDate: '2026-11-08', paidDate: '2026-11-07' }]
  }, { replaceImportedDetails: true, replaceManualDetails: true });
  database.saveInvoice(parseNfe(xml.replace('Empresa Emitente', 'Emitente original do XML')), { replaceImportedDetails: true });

  const invoices = database.listInvoices();
  assert.equal(invoices.length, 1);
  assert.equal(invoices[0].issuerName, 'Emitente ajustado manualmente');
  assert.equal(invoices[0].items.length, 1);
  assert.equal(invoices[0].payments.some(payment => payment.paid_date === '2026-11-07'), true);
  assert.equal(invoices[0].payments.some(payment => payment.payment_method === '15'), false);
  assert.equal(database.getSummary().invoice_count, 1);
  const attachmentDirectory = path.join(directory, 'anexos');
  fs.mkdirSync(attachmentDirectory);
  const pdfPath = path.join(attachmentDirectory, 'sample.pdf');
  fs.writeFileSync(pdfPath, 'sample pdf bytes');
  database.addAttachment(key, pdfPath, 'sample.pdf');
  const backupPath = path.join(directory, 'backup');
  database.exportBackup(backupPath);
  assert.equal(fs.existsSync(path.join(backupPath, 'notas.sqlite')), true);
  assert.equal(fs.readFileSync(path.join(backupPath, 'anexos', 'sample.pdf'), 'utf8'), 'sample pdf bytes');
  database.close();
});

test('rejects malformed access keys and removes obsolete settings', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gestor-nfe-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, 'notas.sqlite');
  const database = await InvoiceDatabase.open(filePath);
  assert.throws(() => database.saveInvoice({ accessKey: '123' }), /44 dígitos/);
  database.setSetting('old_secret_setting', 'obsolete-value');
  database.setSetting('repository_path', path.join(directory, 'repositorio'));
  database.removeObsoleteSettings();
  database.close();

  const reopened = await InvoiceDatabase.open(filePath);
  assert.equal(reopened.getSetting('old_secret_setting'), undefined);
  assert.equal(reopened.getRepositoryPath(), path.join(directory, 'repositorio'));
  reopened.close();
});

test('lists payments by due date with paid and pending dates intact', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gestor-nfe-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const database = await InvoiceDatabase.open(path.join(directory, 'notas.sqlite'));
  database.saveInvoice({
    accessKey: key,
    sourceType: 'xml',
    issuerName: 'Emitente de teste',
    invoiceNumber: '123',
    payments: [
      { paymentMethod: 'Boleto', amountCents: 3000, dueDate: '2026-12-01' },
      { paymentMethod: 'PIX', amountCents: 1000, dueDate: '2026-10-15', paidDate: '2026-10-14' },
      { paymentMethod: 'Outro', amountCents: 500 }
    ]
  }, { replaceImportedDetails: true, replaceManualDetails: true });

  markInvoicePaymentsAsHistory(database);
  const payments = database.listPayments();
  assert.deepEqual(payments.map(payment => payment.due_date), ['2026-10-15', '2026-12-01', '']);
  assert.equal(payments[0].paid_date, '2026-10-14');
  assert.equal(payments[1].paid_date, '');
  assert.equal(payments[0].issuer_name, 'Emitente de teste');
  database.close();
});

test('allows manually marking a payment paid and returning it to pending', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gestor-nfe-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const database = await InvoiceDatabase.open(path.join(directory, 'notas.sqlite'));
  database.saveInvoice({
    accessKey: key,
    sourceType: 'manual',
    issuerName: 'Emitente de teste',
    payments: [{ paymentMethod: 'Boleto', amountCents: 1200, dueDate: '2026-12-01' }]
  }, { replaceImportedDetails: true, replaceManualDetails: true });
  markInvoicePaymentsAsHistory(database);
  const payment = database.listPayments()[0];

  const paidDate = database.setPaymentPaid(payment.id, true);
  assert.match(paidDate, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(database.listPayments()[0].paid_date, paidDate);
  assert.equal(database.setPaymentPaid(payment.id, false), '');
  assert.equal(database.listPayments()[0].paid_date, '');
  assert.throws(() => database.setPaymentPaid(payment.id, 'true'), /precisa ser pago ou pendente/i);
  assert.throws(() => database.setPaymentPaid(-1, true), /Pagamento DDA não encontrado/i);
  database.close();
});

test('does not count payments without a due date as overdue', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gestor-nfe-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const database = await InvoiceDatabase.open(path.join(directory, 'notas.sqlite'));
  database.saveInvoice({
    accessKey: key,
    sourceType: 'manual',
    issuerName: 'Emitente de teste',
    payments: [{ paymentMethod: 'Outros', amountCents: 13908, dueDate: '' }]
  }, { replaceImportedDetails: true, replaceManualDetails: true });

  const analytics = database.getDashboardAnalytics();
  assert.equal(analytics.overdue.count, 0);
  assert.equal(analytics.overdue.totalCents, 0);
  database.close();
});

test('reconciles DDA rows with invoices, updates strong matches and exposes missing titles', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gestor-nfe-dda-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const database = await InvoiceDatabase.open(path.join(directory, 'notas.sqlite'));
  database.saveInvoice(parseNfe(xml), { replaceImportedDetails: true });
  const invoiceKey = '35261012345678000199550010000012341000000010';
  database.saveInvoice({
    accessKey: invoiceKey,
    sourceType: 'manual',
    issuerName: 'Furnapack Teste',
    issuerTaxId: '12345678000199',
    invoiceNumber: '1234',
    payments: [{ paymentMethod: 'Boleto/duplicata', amountCents: 113000, installmentNumber: '003', dueDate: '2026-10-16' }]
  }, { replaceImportedDetails: true, replaceManualDetails: true });
  const ddaItems = [
    {
      beneficiaryTaxId: '12345678000199', documentNumber: '1',
      dueDate: '2026-11-08', amountCents: 5000
    },
    {
      beneficiaryTaxId: '12345678000999', documentNumber: '00001234003',
      dueDate: '2026-10-17', amountCents: 113000
    },
    {
      beneficiaryTaxId: '11111111000199', documentNumber: 'DDA-55',
      dueDate: '2026-10-20', amountCents: 7500,
      beneficiaryName: 'Fornecedor novo', bankName: 'Banco Teste'
    },
    {
      beneficiaryTaxId: '12345678000999', documentNumber: '1234F',
      dueDate: '2026-10-21', amountCents: 200000,
      beneficiaryName: 'Furnapack Teste'
    }
  ].map(item => ({
    payorName: 'R W Comercial Ltda',
    payorTaxId: '83271700000148',
    limitDate: '',
    status: 'A PAGAR',
    bankName: '',
    beneficiaryName: 'Emitente de teste',
    ...item
  }));
  const sourceHash = 'a'.repeat(64);
  const result = database.importDdaPayments(ddaItems, 'relatorio.html', sourceHash);
  assert.deepEqual(result, { matched: 1, updated: 1, added: 1, review: 1, duplicate: 0 });
  assert.equal(database.listInvoices(invoiceKey)[0].payments[0].due_date, '2026-10-17');
  assert.equal(database.listInvoices(invoiceKey)[0].payments[0].amount_cents, 113000);
  const visibleDdaRows = database.listPayments().filter(payment => payment.origin === 'dda');
  assert.equal(visibleDdaRows.length, 2);
  const addedDdaPayment = visibleDdaRows.find(payment => payment.reconciliation_status === 'added');
  assert.equal(addedDdaPayment.invoice_number, 'DDA-55');
  const paidDate = database.setPaymentPaid(addedDdaPayment.id, true);
  assert.match(paidDate, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(database.listPayments().find(payment => payment.id === addedDdaPayment.id).paid_date, paidDate);

  const repeated = database.importDdaPayments(ddaItems, 'relatorio.html', sourceHash);
  assert.deepEqual(repeated, { matched: 0, updated: 0, added: 0, review: 0, duplicate: 4 });
  database.close();
});

test('excludes an incorrect DDA title without it returning on report re-import', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gestor-nfe-dda-delete-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const database = await InvoiceDatabase.open(path.join(directory, 'notas.sqlite'));
  const item = {
    payorName: 'R W Comercial',
    payorTaxId: '83271700000148',
    documentNumber: 'DDA-ERRADO-01',
    beneficiaryName: 'Fornecedor Teste',
    beneficiaryTaxId: '12345678000199',
    bankName: 'Banco Teste',
    dueDate: '2026-11-10',
    limitDate: '',
    amountCents: 8900,
    status: 'A PAGAR'
  };
  const sourceHash = 'b'.repeat(64);
  database.importDdaPayments([item], 'dda.html', sourceHash);
  const payment = database.listPayments().find(row => row.origin === 'dda');
  assert.ok(payment);

  database.deletePayment(payment.id);
  assert.equal(database.listPayments().some(row => row.id === payment.id), false);
  assert.throws(() => database.deletePayment(payment.id), /já excluído/i);
  assert.throws(() => database.deletePayment(0), /inválido/i);

  const repeatedReport = database.importDdaPayments([item], 'dda.html', 'c'.repeat(64));
  assert.equal(repeatedReport.duplicate, 1);
  assert.equal(database.listPayments().some(row => row.origin === 'dda'), false);
  database.close();
});

test('excludes an invoice boleto and keeps it excluded after XML re-import', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gestor-nfe-payment-delete-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const database = await InvoiceDatabase.open(path.join(directory, 'notas.sqlite'));
  const invoice = {
    accessKey: key,
    sourceType: 'xml',
    issuerName: 'ARMAZEM MATEUS S A',
    payments: [{
      paymentMethod: 'Boleto/duplicata',
      amountCents: 69967,
      installmentNumber: '001',
      dueDate: '2026-10-08'
    }]
  };
  database.saveInvoice(invoice, { replaceImportedDetails: true });
  markInvoicePaymentsAsHistory(database);
  const payment = database.listPayments().find(row => row.origin === 'invoice');
  assert.ok(payment);
  database.deletePayment(payment.id);
  assert.equal(database.listPayments().some(row => row.id === payment.id), false);
  assert.equal(database.listInvoices(key)[0].payments.length, 0);
  assert.equal(database.getDashboardAnalytics().byPayment.some(row => row.label === 'Boleto/duplicata'), false);
  assert.throws(() => database.deletePayment(payment.id), /não encontrado ou já excluído/i);

  database.saveInvoice(invoice, { replaceImportedDetails: true });
  assert.equal(database.listPayments().some(row => row.origin === 'invoice'), false);

  database.saveInvoice({
    ...invoice,
    payments: [{
      paymentMethod: 'PIX',
      amountCents: 1000,
      dueDate: '2026-10-08'
    }]
  }, { replaceImportedDetails: true });
  markInvoicePaymentsAsHistory(database);
  const pix = database.listPayments().find(row => row.origin === 'invoice');
  assert.ok(pix);
  assert.throws(() => database.deletePayment(pix.id), /somente para boletos/i);
  database.close();
});

test('adds a PDF boleto to the payment list with paid and delete controls', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gestor-nfe-pdf-payment-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const database = await InvoiceDatabase.open(path.join(directory, 'notas.sqlite'));
  const pdfPath = path.join(directory, 'boleto.pdf');
  const pdfSha256 = 'd'.repeat(64);
  const paymentId = database.addPdfPayment({
    companyName: 'Fornecedor PDF',
    documentNumber: 'BOL-2026-1',
    paymentMethod: 'Boleto',
    amountCents: 84590,
    dueDate: '2026-11-15'
  }, pdfPath, pdfSha256);
  const payment = database.listPayments().find(row => row.origin === 'pdf');
  assert.ok(payment);
  assert.equal(payment.id, -(1000000000 + paymentId));
  assert.equal(payment.issuer_name, 'Fornecedor PDF');
  assert.equal(payment.amount_cents, 84590);
  assert.equal(database.getPdfPaymentPath(payment.id), pdfPath);
  assert.throws(() => database.addPdfPayment({
    companyName: 'Fornecedor PDF',
    amountCents: 84590,
    dueDate: '2026-11-15'
  }, pdfPath, pdfSha256), /já foi incluído/i);

  const paidDate = database.setPaymentPaid(payment.id, true);
  assert.match(paidDate, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(database.listPayments().find(row => row.id === payment.id).paid_date, paidDate);
  database.deletePayment(payment.id);
  assert.equal(database.listPayments().some(row => row.id === payment.id), false);
  assert.throws(() => database.getPdfPaymentPath(payment.id), /não encontrado/i);
  database.close();
});

test('remembers confirmed PDF layout fingerprints locally without storing document text', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gestor-nfe-pdf-layout-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, 'notas.sqlite');
  const signature = 'a'.repeat(64);
  let database = await InvoiceDatabase.open(filePath);
  assert.equal(database.hasLearnedPaymentPdfLayout(signature), false);
  database.addPdfPayment({
    companyName: 'Empresa de Teste',
    paymentMethod: 'Guia',
    amountCents: 1000,
    dueDate: '2026-10-20',
    layoutSignature: signature
  }, path.join(directory, 'guia.pdf'), 'b'.repeat(64), signature);
  assert.equal(database.hasLearnedPaymentPdfLayout(signature), true);
  database.close();

  database = await InvoiceDatabase.open(filePath);
  assert.equal(database.hasLearnedPaymentPdfLayout(signature), true);
  const setting = database.getSetting('learned_payment_pdf_layouts');
  assert.equal(setting.includes('R W COMERCIAL'), false);
  assert.throws(() => database.hasLearnedPaymentPdfLayout('invalid'), /formato de documento inválido/i);
  database.close();
});

test('tracks whether boleto payments are printed and preserves the flag across restart', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gestor-nfe-printed-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, 'notas.sqlite');
  let database = await InvoiceDatabase.open(filePath);
  database.saveInvoice({
    accessKey: key,
    sourceType: 'manual',
    issuerName: 'Fornecedor de teste',
    payments: [
      { paymentMethod: 'Boleto/duplicata', amountCents: 12300, dueDate: '2026-10-20' },
      { paymentMethod: 'PIX', amountCents: 2000, dueDate: '2026-10-21' }
    ]
  }, { replaceImportedDetails: true });
  markInvoicePaymentsAsHistory(database);
  const invoiceBoleto = database.listPayments().find(payment => payment.origin === 'invoice' && /boleto/i.test(payment.payment_method));
  const invoicePix = database.listPayments().find(payment => payment.origin === 'invoice' && payment.payment_method === 'PIX');
  assert.equal(invoiceBoleto.is_printed, 0);
  assert.equal(database.setPaymentPrinted(invoiceBoleto.id, true), true);
  assert.throws(() => database.setPaymentPrinted(invoicePix.id, true), /somente para boletos/i);
  database.saveInvoice({
    accessKey: key,
    sourceType: 'xml',
    issuerName: 'Fornecedor de teste',
    payments: [
      { paymentMethod: 'Boleto/duplicata', amountCents: 12300, dueDate: '2026-10-20' },
      { paymentMethod: 'PIX', amountCents: 2000, dueDate: '2026-10-21' }
    ]
  }, { replaceImportedDetails: true });
  const reimportedInvoiceBoleto = database.listPayments().find(payment => payment.origin === 'invoice' && /boleto/i.test(payment.payment_method));
  assert.equal(reimportedInvoiceBoleto.is_printed, 1);

  const ddaItem = {
    payorName: 'R W Comercial',
    payorTaxId: '83271700000148',
    documentNumber: 'DDA-PRINT-01',
    beneficiaryName: 'Fornecedor DDA',
    beneficiaryTaxId: '12345678000199',
    bankName: 'Banco Teste',
    dueDate: '2026-10-22',
    limitDate: '',
    amountCents: 4500,
    status: 'A PAGAR'
  };
  database.importDdaPayments([ddaItem], 'dda.html', 'e'.repeat(64));
  const ddaBoleto = database.listPayments().find(payment => payment.origin === 'dda');
  assert.equal(ddaBoleto.is_printed, 0);
  assert.equal(database.setPaymentPrinted(ddaBoleto.id, true), true);

  const pdfId = database.addPdfPayment({
    companyName: 'Fornecedor PDF',
    paymentMethod: 'Boleto',
    amountCents: 5000,
    dueDate: '2026-10-23'
  }, path.join(directory, 'boleto.pdf'), 'f'.repeat(64));
  const pdfBoleto = database.listPayments().find(payment => payment.origin === 'pdf');
  assert.equal(pdfBoleto.is_printed, 0);
  assert.equal(database.setPaymentPrinted(pdfBoleto.id, true), true);
  const darfId = database.addPdfPayment({
    companyName: 'Empresa de teste',
    paymentMethod: 'DARF',
    amountCents: 5000,
    dueDate: '2026-10-23'
  }, path.join(directory, 'darf.pdf'), '1'.repeat(64));
  assert.equal(database.setPaymentPrinted(-(1000000000 + darfId), true), true);
  database.close();

  database = await InvoiceDatabase.open(filePath);
  assert.equal(database.listPayments().find(payment => payment.origin === 'invoice' && /boleto/i.test(payment.payment_method)).is_printed, 1);
  assert.equal(database.listPayments().find(payment => payment.id === ddaBoleto.id).is_printed, 1);
  assert.equal(database.listPayments().find(payment => payment.origin === 'pdf' && /boleto/i.test(payment.payment_method)).is_printed, 1);
  assert.equal(database.setPaymentPrinted(-(1000000000 + pdfId), false), false);
  assert.equal(database.listPayments().find(payment => payment.origin === 'pdf' && /boleto/i.test(payment.payment_method)).is_printed, 0);
  database.close();
});

test('selects pending boletos for today, preserves selections, and excludes them when paid', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gestor-nfe-pay-today-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, 'notas.sqlite');
  let database = await InvoiceDatabase.open(filePath);
  database.saveInvoice({
    accessKey: key,
    sourceType: 'xml',
    issuerName: 'Fornecedor de teste',
    payments: [
      { paymentMethod: 'Boleto/duplicata', amountCents: 12300, dueDate: '2026-10-20' },
      { paymentMethod: 'PIX', amountCents: 2000, dueDate: '2026-10-21' }
    ]
  }, { replaceImportedDetails: true });
  markInvoicePaymentsAsHistory(database);
  const invoiceBoleto = database.listPayments().find(payment => payment.origin === 'invoice' && /boleto/i.test(payment.payment_method));
  const invoicePix = database.listPayments().find(payment => payment.origin === 'invoice' && payment.payment_method === 'PIX');
  assert.equal(database.setPaymentPayToday(invoiceBoleto.id, true), true);
  assert.equal(database.listPayments().find(payment => payment.id === invoiceBoleto.id).pay_today, 1);
  assert.throws(() => database.setPaymentPayToday(invoicePix.id, true), /somente para boletos/i);
  database.saveInvoice({
    accessKey: key,
    sourceType: 'xml',
    issuerName: 'Fornecedor de teste',
    payments: [
      { paymentMethod: 'Boleto/duplicata', amountCents: 12300, dueDate: '2026-10-20' },
      { paymentMethod: 'PIX', amountCents: 2000, dueDate: '2026-10-21' }
    ]
  }, { replaceImportedDetails: true });
  const reimportedInvoiceBoleto = database.listPayments().find(payment => payment.origin === 'invoice' && /boleto/i.test(payment.payment_method));
  assert.equal(reimportedInvoiceBoleto.pay_today, 1);

  const ddaItem = {
    payorName: 'R W Comercial',
    payorTaxId: '83271700000148',
    documentNumber: 'DDA-TODAY-01',
    beneficiaryName: 'Fornecedor DDA',
    beneficiaryTaxId: '12345678000199',
    bankName: 'Banco Teste',
    dueDate: '2026-10-22',
    limitDate: '',
    amountCents: 4500,
    status: 'A PAGAR'
  };
  database.importDdaPayments([ddaItem], 'dda.html', '9'.repeat(64));
  const dda = database.listPayments().find(payment => payment.origin === 'dda');
  assert.equal(database.setPaymentPayToday(dda.id, true), true);
  const pdfId = database.addPdfPayment({
    companyName: 'Fornecedor PDF',
    paymentMethod: 'Boleto',
    amountCents: 5000,
    dueDate: '2026-10-23'
  }, path.join(directory, 'boleto.pdf'), '8'.repeat(64));
  const pdf = database.listPayments().find(payment => payment.origin === 'pdf');
  assert.equal(database.setPaymentPayToday(pdf.id, true), true);
  const totalSelected = database.listPayments()
    .filter(payment => payment.pay_today && !payment.paid_date)
    .reduce((sum, payment) => sum + payment.amount_cents, 0);
  assert.equal(totalSelected, 21800);
  assert.equal(database.setPaymentPaid(reimportedInvoiceBoleto.id, true).length > 0, true);
  assert.equal(database.listPayments().find(payment => payment.id === reimportedInvoiceBoleto.id).pay_today, 0);
  assert.throws(() => database.setPaymentPayToday(reimportedInvoiceBoleto.id, true), /boleto já pago/i);
  database.close();

  database = await InvoiceDatabase.open(filePath);
  assert.equal(database.listPayments().find(payment => payment.origin === 'dda').pay_today, 1);
  assert.equal(database.listPayments().find(payment => payment.origin === 'pdf').pay_today, 1);
  assert.equal(database.setPaymentPayToday(-(1000000000 + pdfId), false), false);
  database.close();
});

function ddaItem(overrides = {}) {
  return {
    payorName: 'R W Comercial Ltda',
    payorTaxId: '83271700000148',
    documentNumber: 'DDA-NOVO-01',
    beneficiaryName: 'Furnapack Teste',
    beneficiaryTaxId: '12345678000199',
    bankName: 'Banco Teste',
    dueDate: '2026-10-16',
    limitDate: '',
    amountCents: 113000,
    status: 'A PAGAR',
    ...overrides
  };
}

test('keeps new NF-e payments out of the payments tab until a DDA title matches them', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gestor-nfe-dda-only-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const database = await InvoiceDatabase.open(path.join(directory, 'notas.sqlite'));
  const invoiceKey = '35261012345678000199550010000012341000000010';
  const invoice = {
    accessKey: invoiceKey,
    sourceType: 'xml',
    issuerName: 'Furnapack Teste',
    issuerTaxId: '12345678000199',
    invoiceNumber: '1234',
    payments: [
      { paymentMethod: 'Boleto/duplicata', amountCents: 113000, installmentNumber: '001', dueDate: '2026-10-16' },
      { paymentMethod: 'Boleto/duplicata', amountCents: 90000, installmentNumber: '002', dueDate: '2026-11-16' }
    ]
  };
  database.saveInvoice(invoice, { replaceImportedDetails: true });
  assert.equal(database.listPayments().some(row => row.origin === 'invoice'), false);
  assert.equal(database.listInvoices(invoiceKey)[0].payments.length, 2);

  const result = database.importDdaPayments([ddaItem()], 'dda.html', 'b'.repeat(64));
  assert.deepEqual(result, { matched: 1, updated: 0, added: 0, review: 0, duplicate: 0 });
  let visible = database.listPayments().filter(row => row.origin === 'invoice');
  assert.equal(visible.length, 1);
  assert.equal(visible[0].installment_number, '001');
  assert.match(database.setPaymentPaid(visible[0].id, true), /^\d{4}-\d{2}-\d{2}$/);

  database.saveInvoice({
    ...invoice,
    payments: [
      ...invoice.payments,
      { paymentMethod: 'Boleto/duplicata', amountCents: 50000, installmentNumber: '003', dueDate: '2026-12-16' }
    ]
  }, { replaceImportedDetails: true });
  visible = database.listPayments().filter(row => row.origin === 'invoice');
  assert.equal(visible.length, 1);
  assert.equal(visible[0].installment_number, '001');
  database.close();
});

test('keeps payments that existed before the DDA-only rule visible after migration', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gestor-nfe-migration-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, 'notas.sqlite');
  let database = await InvoiceDatabase.open(filePath);
  database.saveInvoice({
    accessKey: key,
    sourceType: 'manual',
    issuerName: 'Fornecedor antigo',
    payments: [{ paymentMethod: 'Boleto/duplicata', amountCents: 7000, dueDate: '2026-10-30' }]
  }, { replaceImportedDetails: true });
  assert.equal(database.listPayments().some(row => row.origin === 'invoice'), false);

  // Simula um banco criado antes desta versão: sem a coluna in_payments_tab.
  database.db.run('ALTER TABLE invoice_payments DROP COLUMN in_payments_tab');
  database.save();
  database.close();

  database = await InvoiceDatabase.open(filePath);
  assert.equal(database.listPayments().filter(row => row.origin === 'invoice').length, 1);

  database.saveInvoice({
    accessKey: '35261012345678000199550010000012341000000010',
    sourceType: 'xml',
    issuerName: 'Fornecedor novo',
    payments: [{ paymentMethod: 'Boleto/duplicata', amountCents: 9000, dueDate: '2026-11-30' }]
  }, { replaceImportedDetails: true });
  assert.equal(database.listPayments().filter(row => row.origin === 'invoice').length, 1);
  database.close();
});

test('keeps an old invoice visible after its payments are edited', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gestor-nfe-edit-history-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const database = await InvoiceDatabase.open(path.join(directory, 'notas.sqlite'));
  database.saveInvoice({
    accessKey: key,
    sourceType: 'manual',
    issuerName: 'Fornecedor antigo',
    payments: [{ paymentMethod: 'Boleto/duplicata', amountCents: 7000, dueDate: '2026-10-30' }]
  }, { replaceImportedDetails: true });
  markInvoicePaymentsAsHistory(database);

  database.saveInvoice({
    accessKey: key,
    sourceType: 'manual',
    issuerName: 'Fornecedor antigo',
    payments: [{ paymentMethod: 'Boleto/duplicata', amountCents: 7000, dueDate: '2026-11-05' }]
  }, { replaceImportedDetails: true, replaceManualDetails: true });
  const rows = database.listPayments().filter(row => row.origin === 'invoice');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].due_date, '2026-11-05');
  database.close();
});

test('lets the user add, pay, select for today and delete a standalone expense', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gestor-nfe-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const database = await InvoiceDatabase.open(path.join(directory, 'notas.sqlite'));

  assert.throws(() => database.addExpense({ description: '', amountCents: 100, dueDate: '2026-12-10' }), /descrição/i);
  assert.throws(() => database.addExpense({ description: 'Cartão', amountCents: 0, dueDate: '2026-12-10' }), /valor/i);
  assert.throws(() => database.addExpense({ description: 'Cartão', amountCents: 100, dueDate: '' }), /vencimento/i);

  const id = database.addExpense({ description: 'Cartão Stone', amountCents: 123456, dueDate: '2026-12-10', note: 'Fatura de dezembro' });
  const listed = database.listPayments().find(payment => payment.id === id);
  assert.equal(listed.origin, 'expense');
  assert.equal(listed.issuer_name, 'Cartão Stone');
  assert.equal(listed.amount_cents, 123456);
  assert.equal(listed.paid_date, '');

  assert.equal(database.setPaymentPayToday(id, true), true);
  assert.match(database.setPaymentPaid(id, true), /^\d{4}-\d{2}-\d{2}$/);
  const paid = database.listPayments().find(payment => payment.id === id);
  assert.equal(paid.pay_today, 0);
  assert.notEqual(paid.paid_date, '');

  const alreadyPaid = database.addExpense({ description: 'Energia', amountCents: 5000, dueDate: '2026-11-05', paidDate: '2026-11-04' });
  assert.equal(database.listPayments().find(payment => payment.id === alreadyPaid).paid_date, '2026-11-04');

  database.deletePayment(id);
  assert.equal(database.listPayments().some(payment => payment.id === id), false);
});

test('lists suppliers with their totals and stores, replaces and removes a local logo', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gestor-nfe-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const database = await InvoiceDatabase.open(path.join(directory, 'notas.sqlite'));
  database.saveInvoice(parseNfe(xml), { replaceImportedDetails: true });

  const { suppliers, logos } = database.listSuppliers();
  assert.equal(suppliers.length, 1);
  assert.equal(suppliers[0].invoiceCount, 1);
  assert.ok(suppliers[0].totalCents > 0);
  assert.deepEqual(logos, {});

  const png = 'data:image/png;base64,iVBORw0KGgo=';
  database.setSupplierLogo('EMPRESA EMITENTE', png);
  assert.equal(database.listSuppliers().logos['EMPRESA EMITENTE'], png);
  assert.throws(() => database.setSupplierLogo('EMPRESA EMITENTE', 'data:text/html;base64,AAAA'), /logo/i);
  assert.throws(() => database.setSupplierLogo('../x', png), /inválido/i);

  database.setSupplierLogo('EMPRESA EMITENTE', '');
  assert.deepEqual(database.listSuppliers().logos, {});
});
