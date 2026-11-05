const test = require('node:test');
const assert = require('node:assert/strict');
const { parseDdaHtml } = require('../src/dda-parser');

test('extracts DDA title fields and Brazilian dates and amounts from HTML', () => {
  const html = `<table><tr>
    <td>08/10/2026<br>03/11/2026 A PAGAR</td>
    <td>R W COMERCIAL LTDA 083.271.700/0001-48 000026227001</td>
    <td>KNAUF ISOPOR LTDA. 001.685.556/0001-21 001 - BCO DO BRASIL S.A.</td>
    <td>R$ 1.427,26</td>
  </tr></table>`;
  assert.deepEqual(parseDdaHtml(html), [{
    dueDate: '2026-10-08',
    limitDate: '2026-11-03',
    payorName: 'R W COMERCIAL LTDA',
    payorTaxId: '83271700000148',
    documentNumber: '000026227001',
    beneficiaryName: 'KNAUF ISOPOR LTDA.',
    beneficiaryTaxId: '01685556000121',
    bankName: 'BCO DO BRASIL S.A.',
    amountCents: 142726,
    status: 'A PAGAR'
  }]);
});

test('rejects HTML without recognized DDA payable rows', () => {
  assert.throws(() => parseDdaHtml('<html><body>Sem boletos</body></html>'), /Nenhum lançamento DDA reconhecido/i);
});
