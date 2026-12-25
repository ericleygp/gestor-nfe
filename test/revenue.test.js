const test = require('node:test');
const assert = require('node:assert');
const rules = require('../src/revenue');
const { parseRevenueWorkbook } = require('../src/revenue-import');

// ZIP sem compressão, só com o necessário (valores fictícios).
function zip(files) {
  const locals = [], central = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content), file = Buffer.from(name);
    const local = Buffer.alloc(30), entry = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(file.length, 26);
    entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt32LE(data.length, 20); entry.writeUInt16LE(file.length, 28); entry.writeUInt32LE(offset, 42);
    locals.push(local, file, data); central.push(entry, file);
    offset += 30 + file.length + data.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 10); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...central, end]);
}

const row = (number, cells) => `<row r="${number}">${Object.entries(cells).map(([column, value]) => typeof value === 'number'
  ? `<c r="${column}${number}"><v>${value}</v></c>` : `<c r="${column}${number}" t="inlineStr"><is><t>${value}</t></is></c>`).join('')}</row>`;

test('parseRevenueWorkbook lê quadro anual e diário', () => {
  const sheet = [row(1, { B: 2025, C: 'Janeiro' }), row(2, { B: 'Espécie', C: 10 }), row(3, { B: 'Boleto', C: 4.5 }),
    row(10, { B: 2025, C: 46357 }), row(11, { B: 'Espécie', C: 2 }), row(12, { B: 'Máquina', C: 3 })].join('');
  const result = parseRevenueWorkbook(zip({
    'xl/workbook.xml': '<workbook><sheets><sheet name="Faturamento Teste" r:id="r1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml': `<worksheet><sheetData>${sheet}</sheetData></worksheet>`
  }));
  assert.deepStrictEqual(result.monthly, [{ month: '2025-01', cash_cents: 1000, card_cents: null, boleto_cents: 450, other_cents: null }]);
  assert.deepStrictEqual(result.daily, [{ day: '2025-12-01', cash_cents: 200, card_cents: 300 }]);
});

test('resumo mensal soma o diário e usa pagamentos do app quando não há importado', () => {
  const data = {
    daily: [{ day: '2027-01-02', cash_cents: 100, card_cents: 200 }, { day: '2027-01-04', cash_cents: 50, card_cents: null }],
    monthly: [], payments: [{ month: '2027-01', boleto_cents: 70, expense_cents: 30 }]
  };
  const month = rules.monthSummary(data, 2027, 1);
  assert.deepStrictEqual([month.revenue, month.boleto, month.other, month.balance], [350, 100, 0, 250]);
  assert.deepStrictEqual(rules.cumulative(data, 2027, 1).slice(0, 4), [null, 300, null, 350]);
  assert.strictEqual(rules.delta(150, 100), 0.5);
  assert.strictEqual(rules.delta(150, 0), null);
});

test('mês em andamento compara vendas até o mesmo dia do ano anterior', () => {
  const data = {
    daily: [{ day: '2026-12-02', cash_cents: 300 }, { day: '2025-12-01', cash_cents: 100 }, { day: '2025-12-20', cash_cents: 900 }],
    monthly: [], payments: []
  };
  assert.strictEqual(rules.monthComparison(data, 2026, 12, new Date(2026, 11, 25)).previousSales, 100);
  assert.strictEqual(rules.monthComparison(data, 2026, 12, new Date(2027, 0, 5)).previousSales, 1000);
});

test('boleto vem do app a partir de dezembro de 2026', () => {
  const data = {
    daily: [],
    monthly: [{ month: '2026-11', boleto_cents: 500 }, { month: '2026-12', boleto_cents: 900 }],
    payments: [{ month: '2026-11', boleto_cents: 1 }, { month: '2026-12', boleto_cents: 70 }]
  };
  assert.strictEqual(rules.monthSummary(data, 2026, 11).boleto, 500);
  assert.strictEqual(rules.monthSummary(data, 2026, 12).boleto, 70);
});

test('boleto do faturamento usa o mês do vencimento, não o do pagamento', async () => {
  const { InvoiceDatabase } = require('../src/database');
  const folder = require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'fat-'));
  const database = await InvoiceDatabase.open(require('node:path').join(folder, 'notas.sqlite'));
  database.addExpense({ description: 'Teste', amountCents: 500, dueDate: '2026-12-30', paid: true, paidDate: '2027-01-02' });
  assert.deepStrictEqual(database.getRevenue().payments, [{ month: '2026-12', boleto_cents: 0, expense_cents: 500 }]);
  database.close();
});

test('a partir de dezembro de 2026 boletos incluem as despesas avulsas, sem repetir em outros', () => {
  const data = { daily: [], monthly: [{ month: '2026-12', boleto_cents: 1, other_cents: 900 }], payments: [{ month: '2026-12', boleto_cents: 500, expense_cents: 70 }] };
  const month = rules.monthSummary(data, 2026, 12);
  assert.deepStrictEqual([month.boleto, month.other, month.expense], [570, 0, 570]);
});

test('outros gastos digitados em dezembro somam sem usar o valor da planilha', async () => {
  const { InvoiceDatabase } = require('../src/database');
  const folder = require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'fat-'));
  const database = await InvoiceDatabase.open(require('node:path').join(folder, 'notas.sqlite'));
  database.importRevenue({ daily: [], monthly: [{ month: '2026-12', cash_cents: null, card_cents: null, boleto_cents: null, other_cents: 900 }] });
  assert.strictEqual(rules.monthSummary(database.getRevenue(), 2026, 12).other, 0);
  database.setRevenueOther('2026-12', 250);
  assert.strictEqual(rules.monthSummary(database.getRevenue(), 2026, 12).other, 250);
  database.close();
});
