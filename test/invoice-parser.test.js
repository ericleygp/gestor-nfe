const test = require('node:test');
const assert = require('node:assert/strict');
const { parseNfe } = require('../src/invoice-parser');
const { key, xml } = require('../test-support/nfe-sample');

test('extracts invoice identity, company, products and payment dates from NF-e XML', () => {
  const invoice = parseNfe(xml);
  assert.equal(invoice.accessKey, key);
  assert.equal(invoice.issuerName, 'Empresa Emitente');
  assert.equal(invoice.recipientName, 'Empresa Destinatária');
  assert.equal(invoice.invoiceNumber, '1');
  assert.equal(invoice.issueDate, '2026-10-08');
  assert.equal(invoice.totalCents, 5000);
  assert.equal(invoice.items[0].description, 'Produto de teste');
  assert.equal(invoice.items[0].quantity, 2);
  assert.equal(invoice.payments.length, 1);
  assert.equal(invoice.payments[0].paymentMethod, 'Boleto/duplicata');
  assert.equal(invoice.payments[0].dueDate, '2026-11-08');
  assert.equal(invoice.payments[0].paidDate, '');
});

test('rejects XML without a valid 44 digit access key', () => {
  assert.throws(() => parseNfe('<NFe><infNFe Id="bad"/></NFe>'), /chave de acesso/i);
});

test('uses installment dates instead of duplicating the aggregate duplicata payment', () => {
  const invoice = parseNfe(xml.replace('<tPag>15</tPag>', '<tPag>14</tPag>'));
  assert.equal(invoice.payments.length, 1);
  assert.equal(invoice.payments[0].paymentMethod, 'Boleto/duplicata');
  assert.equal(invoice.payments[0].amountCents, 5000);
  assert.equal(invoice.payments[0].dueDate, '2026-11-08');
});
