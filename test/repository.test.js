const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { InvoiceDatabase } = require('../src/database');
const { scanRepository } = require('../src/repository');
const { key, xml } = require('../test-support/nfe-sample');
const { parseNfe } = require('../src/invoice-parser');

async function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gestor-nfe-repository-'));
  const repositoryPath = path.join(root, 'repositorio');
  const attachmentsDirectory = path.join(root, 'app-data', 'anexos');
  fs.mkdirSync(repositoryPath);
  const database = await InvoiceDatabase.open(path.join(root, 'app-data', 'notas.sqlite'));
  database.setSetting('repository_path', repositoryPath);
  const importXmlFile = filePath => {
    const invoice = parseNfe(fs.readFileSync(filePath, 'utf8'));
    const storedXmlPath = path.join(attachmentsDirectory, `${invoice.accessKey}.xml`);
    fs.mkdirSync(path.dirname(storedXmlPath), { recursive: true });
    fs.copyFileSync(filePath, storedXmlPath);
    invoice.xmlPath = storedXmlPath;
    database.saveInvoice(invoice, { replaceImportedDetails: true });
  };
  t.after(() => {
    database.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { root, repositoryPath, attachmentsDirectory, database, importXmlFile };
}

test('automatically imports XMLs once and links matching PDF files from the repository folder', async t => {
  const context = await setup(t);
  const xmlPath = path.join(context.repositoryPath, `${key}.xml`);
  fs.writeFileSync(xmlPath, xml);

  const first = await scanRepository(context);
  assert.equal(first.imported, 1);
  assert.equal(context.database.listInvoices().length, 1);
  const analytics = context.database.getDashboardAnalytics();
  assert.equal(analytics.byIssuer[0].label, 'Empresa Emitente');
  assert.equal(analytics.topProducts.length, 1);

  const pdfPath = path.join(context.repositoryPath, `DANFE-${key}.pdf`);
  fs.writeFileSync(pdfPath, '%PDF test fixture');
  const second = await scanRepository(context);
  assert.equal(second.imported, 2);
  assert.equal(context.database.listInvoices()[0].attachments.length, 1);
  await scanRepository(context);
  assert.equal(context.database.listInvoices()[0].attachments.length, 1);
});

test('reports invalid XML once and ignores incomplete Chrome downloads', async t => {
  const context = await setup(t);
  fs.writeFileSync(path.join(context.repositoryPath, 'invalid.xml'), '<not-an-nfe/>');
  fs.writeFileSync(path.join(context.repositoryPath, 'pending.xml.crdownload'), '<not-finished/>');

  const first = await scanRepository(context);
  assert.equal(first.errors, 1);
  assert.match(first.recentErrors[0].message, /NF-e reconhecida/i);
  await scanRepository(context);
  assert.equal(context.database.getRepositoryStatus().errors, 1);
  assert.equal(context.database.listInvoices().length, 0);
});

test('keeps a PDF pending until its NF-e XML arrives in the repository', async t => {
  const context = await setup(t);
  const pdfPath = path.join(context.repositoryPath, `${key}.pdf`);
  fs.writeFileSync(pdfPath, '%PDF test fixture');
  const waiting = await scanRepository(context);
  assert.equal(waiting.waiting, 1);
  assert.equal(waiting.imported, 0);

  fs.writeFileSync(path.join(context.repositoryPath, `${key}.xml`), xml);
  const imported = await scanRepository(context);
  assert.equal(imported.imported, 2);
  assert.equal(imported.waiting, 0);
  assert.equal(context.database.listInvoices()[0].attachments.length, 1);
});
