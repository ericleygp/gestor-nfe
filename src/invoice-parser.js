const { XMLParser } = require('fast-xml-parser');

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  removeNSPrefix: true,
  parseTagValue: false,
  trimValues: true
});

function first(value) {
  return Array.isArray(value) ? value[0] : value;
}

function cents(value) {
  const number = Number(value || 0);
  if (!Number.isFinite(number)) return 0;
  return Math.round(number * 100);
}

function parseNfe(xml) {
  const parsed = parser.parse(xml);
  const proc = first(parsed.nfeProc) || first(parsed.NFeProc);
  const nfe = first(parsed.NFe) || (proc && first(proc.NFe));
  const info = nfe && first(nfe.infNFe);
  if (!info) throw new Error('O arquivo XML não contém uma NF-e reconhecida.');

  const id = info['@_Id'] || '';
  const accessKey = String(id).replace(/^NFe/i, '');
  if (!/^\d{44}$/.test(accessKey)) throw new Error('O XML não contém uma chave de acesso NF-e válida de 44 dígitos.');
  const issuer = first(info.emit) || {};
  const recipient = first(info.dest) || {};
  const totals = first(info.total) || {};
  const icmsTotals = first(totals.ICMSTot) || {};
  const details = info.det ? (Array.isArray(info.det) ? info.det : [info.det]) : [];
  const items = details.map((detail, index) => {
    const product = first(detail.prod) || {};
    return {
      itemNumber: Number(detail['@_nItem'] || index + 1),
      productCode: String(product.cProd || ''),
      description: String(product.xProd || ''),
      quantity: Number(product.qCom || 0),
      unit: String(product.uCom || ''),
      totalCents: cents(product.vProd)
    };
  });
  const payments = [];
  const paymentInfo = first(info.pag);
  const paymentDetails = paymentInfo && paymentInfo.detPag
    ? (Array.isArray(paymentInfo.detPag) ? paymentInfo.detPag : [paymentInfo.detPag])
    : [];
  const billing = first(info.cobr);
  const duplicates = billing && billing.dup
    ? (Array.isArray(billing.dup) ? billing.dup : [billing.dup])
    : [];
  const paymentDetailsTotal = paymentDetails.reduce((total, payment) => total + cents(payment.vPag), 0);
  const duplicateTotal = duplicates.reduce((total, duplicate) => total + cents(duplicate.vDup), 0);
  const paymentDetailsAreInstallmentSummary = duplicates.length > 0 && paymentDetailsTotal === duplicateTotal;
  for (const payment of paymentDetailsAreInstallmentSummary ? [] : paymentDetails) {
    const paymentMethod = String(payment.tPag || '');
    if (paymentMethod === '14' && duplicates.length) continue;
    payments.push({
      paymentMethod,
      amountCents: cents(payment.vPag)
    });
  }
  for (const duplicate of duplicates) {
    payments.push({
      paymentMethod: 'Boleto/duplicata',
      amountCents: cents(duplicate.vDup),
      installmentNumber: String(duplicate.nDup || ''),
      dueDate: String(duplicate.dVenc || ''),
      paidDate: ''
    });
  }
  const issueDate = String(info.ide && (info.ide.dhEmi || info.ide.dEmi) || '').slice(0, 10);
  return {
    accessKey,
    issuerName: String(issuer.xNome || issuer.xFant || ''),
    issuerTaxId: String(issuer.CNPJ || issuer.CPF || ''),
    recipientName: String(recipient.xNome || ''),
    invoiceNumber: String(info.ide && info.ide.nNF || ''),
    issueDate,
    totalCents: cents(icmsTotals.vNF),
    sourceType: 'xml',
    items,
    payments,
    xml
  };
}

module.exports = { parseNfe };
