const test = require('node:test');
const assert = require('node:assert/strict');
const { analyze } = require('../src/supplier-analysis');

const supplier = { key: 'ACME LTDA', taxId: '12345678000190' };
const invoices = [
  { accessKey: 'A', issuerName: 'Acme Ltda', issuerTaxId: '12345678000190', invoiceNumber: '1', issueDate: '2026-09-10', totalCents: 10000,
    items: [{ description: 'Caneta azul', quantity: 10, unit: 'UN', total_cents: 5000 }, { description: 'Papel A4', quantity: 2, unit: 'CX', total_cents: 5000 }],
    payments: [{ amount_cents: 10000, due_date: '2026-09-30', paid_date: '2026-10-05' }] },
  { accessKey: 'B', issuerName: 'ACME LTDA', issuerTaxId: '12345678000190', invoiceNumber: '2', issueDate: '2026-11-10', totalCents: 12000,
    items: [{ description: 'Caneta Azul', quantity: 10, unit: 'UN', total_cents: 7000 }, { description: 'Papel A4', quantity: 2, unit: 'CX', total_cents: 5000 }],
    payments: [{ amount_cents: 12000, due_date: '2026-11-20', paid_date: '' }] },
  { accessKey: 'C', issuerName: 'Outro', issuerTaxId: '999', invoiceNumber: '3', issueDate: '2026-11-11', totalCents: 8000, items: [], payments: [] }
];

test('analyze agrega notas, produtos e pagamentos do fornecedor', () => {
  const result = analyze(invoices, supplier, '2026-12-03');
  assert.equal(result.invoiceCount, 2);
  assert.equal(result.totalCents, 22000);
  assert.equal(result.avgTicketCents, 11000);
  assert.equal(result.avgIntervalDays, 61);
  assert.equal(Math.round(result.shareOfTotal), 73);
  assert.equal(result.products.byValue[0].name, 'Caneta Azul');
  assert.equal(result.products.byValue[0].quantity, 20);
  assert.equal(Math.round(result.products.byValue[0].variationPct), 40);
  assert.equal(result.priceAlerts.length, 1);
  assert.equal(result.payments.lateCount, 1);
  assert.equal(result.payments.avgLateDays, 5);
  assert.equal(result.payments.overdueCount, 1);
  assert.equal(result.invoices[0].status, 'pending');
  assert.equal(result.monthly.length, 12);
  assert.equal(result.monthly[11].month, '2026-12');
});
