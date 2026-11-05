const test = require('node:test');
const assert = require('node:assert/strict');
const {
  extractPaymentDocumentFromPdf,
  parseBoletoText,
  parseDarfText,
  parseFlexiblePaymentText,
  parsePaymentDocumentText
} = require('../src/payment-pdf-parser');

function paymentFields(payment) {
  return {
    companyName: payment.companyName,
    documentNumber: payment.documentNumber,
    paymentMethod: payment.paymentMethod,
    dueDate: payment.dueDate,
    amountCents: payment.amountCents
  };
}

function createTextPdf(lines) {
  const escapePdfText = value => value.replace(/[\\()]/g, character => `\\${character}`);
  const textCommands = ['BT', '/F1 12 Tf', '50 750 Td'];
  for (const [index, line] of lines.entries()) {
    if (index) textCommands.push('0 -20 Td');
    textCommands.push(`(${escapePdfText(line)}) Tj`);
  }
  textCommands.push('ET');
  const stream = textCommands.join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const [index, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xrefOffset = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
  return Buffer.from(pdf, 'binary');
}

test('extracts beneficiary, document number, due date and amount from boleto text', () => {
  const result = parseBoletoText([
    'Beneficiário:',
    'Fornecedor Teste LTDA CNPJ: 12.345.678/0001-90',
    'Número do documento: FAT-2026/15',
    'Vencimento: 25/11/2026',
    'Valor do documento: R$ 1.234,56'
  ].join('\n'));
  assert.deepEqual(paymentFields(result), {
    companyName: 'Fornecedor Teste LTDA',
    documentNumber: 'FAT-2026/15',
    paymentMethod: 'Boleto',
    dueDate: '2026-11-25',
    amountCents: 123456
  });
  assert.equal(result.confidence, 1);
  assert.match(result.layoutSignature, /^[a-f0-9]{64}$/);
});

test('extracts boleto fields directly from an uploaded text PDF', async () => {
  const pdf = createTextPdf([
    'Beneficiario: Fornecedor Teste LTDA CNPJ 12.345.678/0001-90',
    'Numero do documento: FAT-2026/15',
    'Vencimento: 25/11/2026',
    'Valor do documento: R$ 1.234,56'
  ]);
  const result = await extractPaymentDocumentFromPdf(pdf);
  assert.deepEqual(paymentFields(result), {
    companyName: 'Fornecedor Teste LTDA',
    documentNumber: 'FAT-2026/15',
    paymentMethod: 'Boleto',
    dueDate: '2026-11-25',
    amountCents: 123456
  });
});

test('extracts company, due date, DARF number and amount from a federal tax guide', () => {
  const result = parseDarfText([
    'Documento de Arrecadação',
    'de Receitas Federais',
    '83.271.700/0001-48',
    'R W COMERCIAL LTDA',
    'Período de Apuração',
    'Data de Vencimento',
    'Número do Documento',
    '07.16.26266.0652350-5',
    'Pagar este documento até',
    '20/10/2026',
    'Valor Total do Documento',
    '228,39',
    'CNPJ',
    'Razão Social',
    'setembro/2026'
  ].join('\n'));
  assert.deepEqual(paymentFields(result), {
    companyName: 'R W COMERCIAL LTDA',
    documentNumber: '07.16.26266.0652350-5',
    paymentMethod: 'DARF',
    dueDate: '2026-10-20',
    amountCents: 22839
  });
});

test('classifies a DARF even when its title and amount are split across PDF text lines', () => {
  const result = parseDarfText([
    'Documento de Arrecadação',
    'de Receitas Federais',
    '12.345.678/0001-90',
    'Empresa Exemplo LTDA',
    'Período de Apuração',
    'Data de Vencimento',
    'Número do Documento',
    '07.16.26266.0652350-5',
    'Pagar este documento até',
    '20/10/2026',
    'Valor Total do Documento',
    '228.39'
  ].join('\n'));
  assert.equal(result.paymentMethod, 'DARF');
  assert.equal(result.amountCents, 22839);
});

test('learned layout fingerprints ignore company and payment values but retain field labels', () => {
  const first = parseDarfText([
    'Documento de Arrecadação de Receitas Federais',
    '11.111.111/0001-11',
    'Empresa Alfa Ltda',
    'Período de Apuração',
    'Data de Vencimento',
    'Número do Documento',
    'Pagar este documento até 20/10/2026',
    'Valor Total do Documento 228,39'
  ].join('\n'));
  const sameLayout = parseDarfText([
    'Documento de Arrecadação de Receitas Federais',
    '22.222.222/0001-22',
    'Empresa Beta Ltda',
    'Período de Apuração',
    'Data de Vencimento',
    'Número do Documento',
    'Pagar este documento até 20/11/2026',
    'Valor Total do Documento 999,99'
  ].join('\n'));
  const differentLayout = parseDarfText([
    'Documento de Arrecadação de Receitas Federais',
    '33.333.333/0001-33',
    'Empresa Gama Ltda',
    'Período de Apuração',
    'Data de Vencimento',
    'Número do Documento',
    'Pague até 30/11/2026',
    'Valor Total do Documento 321,00'
  ].join('\n'));
  assert.equal(first.layoutSignature, sameLayout.layoutSignature);
  assert.notEqual(first.layoutSignature, differentLayout.layoutSignature);
});

test('adapts to a different local payment-guide layout without a document-specific parser', () => {
  const result = parseFlexiblePaymentText([
    'Guia de recolhimento',
    'CNPJ: 45.321.123/0001-67',
    'Empresa Exemplo de Serviços Ltda',
    'Identificador: GUIA-2026/09',
    'Pague até 30/10/2026',
    'Total a pagar: R$ 987,65'
  ].join('\n'));
  assert.deepEqual(paymentFields(result), {
    companyName: 'Empresa Exemplo de Servicos Ltda',
    documentNumber: 'GUIA-2026/09',
    paymentMethod: 'Guia',
    dueDate: '2026-10-30',
    amountCents: 98765
  });
  assert.equal(result.confidence, 1);
  assert.match(result.layoutSignature, /^[a-f0-9]{64}$/);
});

test('returns uncertain fields for review instead of rejecting an unfamiliar payment document', () => {
  const result = parsePaymentDocumentText([
    'Comprovante de recolhimento',
    '99.888.777/0001-66',
    'Empresa Nova Ltda',
    'Quitação válida até 20/10/2026',
    'Importe total 100,50'
  ].join('\n'));
  assert.equal(result.companyName, 'Empresa Nova Ltda');
  assert.equal(result.dueDate, '2026-10-20');
  assert.equal(result.amountCents, 10050);
  assert.equal(result.confidence < 0.85, true);
});

test('extracts the amount and full beneficiary from a bank boleto with split labels', () => {
  const result = parseBoletoText([
    'Beneficiário',
    'FORNECEDOR DE TELECOM',
    'Local de pagamento',
    'PAGÁVEL PREFERENCIALMENTE NO BANCO',
    'Vencimento',
    '13/10/2026',
    'Agência/Código Beneficiário',
    'Beneficiário',
    'Beneficiário',
    'FORNECEDOR DE TELECOM, INFRAESTRUTURA LTDA - 11.993.337/0001-63',
    'Agência/Código Beneficiário',
    'Espécie/Moeda',
    'Quant./Moeda',
    'Data Doc.',
    'Número Doc.',
    'Espécie Doc.',
    'Aceite',
    'Data Processamento',
    'Nosso Número',
    'R$',
    '12/02/2026',
    '909215',
    'DM',
    'N',
    '12/02/2026',
    '256035804',
    '(=) Valor Documento',
    'Uso do Banco',
    'Carteira',
    'Espécie/Moeda',
    'Quant./Moeda',
    '(X) Valor',
    '(=) Valor Documento',
    '179,90',
    'R$',
    '179,90',
    'Instruções de responsabilidade do beneficiário.',
    'Qualquer dúvida sobre este boleto contate o beneficiário.',
    '(-)Desconto/Abatimentos'
  ].join('\n'));
  assert.deepEqual(paymentFields(result), {
    companyName: 'FORNECEDOR DE TELECOM, INFRAESTRUTURA LTDA',
    documentNumber: '909215',
    paymentMethod: 'Boleto',
    dueDate: '2026-10-13',
    amountCents: 17990
  });
});

test('reports missing boleto fields and rejects files that are not PDFs', async () => {
  assert.throws(() => parseBoletoText('Documento sem campos de boleto.'), /beneficiário, vencimento, valor do boleto/i);
  await assert.rejects(() => extractPaymentDocumentFromPdf(Buffer.from('not a pdf')), /não parece ser um PDF válido/i);
});
