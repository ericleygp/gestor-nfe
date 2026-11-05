const crypto = require('node:crypto');

function normalizedText(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .trim();
}

function dateToIso(value) {
  const match = value.match(/^(\d{2})[./-](\d{2})[./-](\d{4})$/);
  if (!match) return '';
  const [, day, month, year] = match;
  const date = new Date(Number(year), Number(month) - 1, Number(day));
  if (date.getFullYear() !== Number(year) || date.getMonth() !== Number(month) - 1 ||
      date.getDate() !== Number(day)) return '';
  return `${year}-${month}-${day}`;
}

function amountToCents(value) {
  const normalized = value.includes(',')
    ? value.replace(/\./g, '').replace(',', '.')
    : value;
  const amount = Number(normalized);
  return Number.isFinite(amount) && amount > 0 ? Math.round(amount * 100) : 0;
}

function findAmountAfterLabel(text, labels, searchLength = 500) {
  for (const label of labels) {
    const match = label.exec(text);
    if (!match) continue;
    const followingText = text.slice(match.index + match[0].length, match.index + match[0].length + searchLength);
    const amountMatch = followingText.match(/(?:R\$\s*)?((?:\d{1,3}(?:\.\d{3})+|\d+)[,.]\d{2})/i);
    if (!amountMatch) continue;
    const amountCents = amountToCents(amountMatch[1]);
    if (amountCents) return amountCents;
  }
  return 0;
}

function parseBoletoText(value) {
  const text = normalizedText(value);
  const beneficiaryMatches = [...text.matchAll(/\b(?:beneficiario|cedente|favorecido)\b\s*:?\s*/gi)]
    .filter(match => !/\bagencia\s*\/\s*codigo\s*$/i.test(text.slice(Math.max(0, match.index - 40), match.index)));
  const beneficiaryBoundaries = /\b(?:beneficiario|local de pagamento|agencia(?:\/codigo)?(?: do beneficiario)?|codigo do beneficiario|vencimento|data de vencimento|especie\/moeda|quant\.?\/moeda|data doc\.?|data do documento|numero doc\.?|numero do documento|especie doc\.?|aceite|data processamento|nosso numero|valor documento|uso do banco|instrucoes|pagador|sacador\/avalista|ficha de compensacao|recibo do pagador)\b/i;
  const beneficiaryCandidates = beneficiaryMatches.map(match => {
    const start = match.index + match[0].length;
    const remainingText = text.slice(start);
    const boundary = beneficiaryBoundaries.exec(remainingText);
    return (boundary ? remainingText.slice(0, boundary.index) : remainingText.slice(0, 400))
      .split(/\b(?:cnpj|cpf)\b|\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}/i)[0]
      .replace(/^[\s:|.-]+|[\s:|.-]+$/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  });
  const companyName = beneficiaryCandidates
    .filter(candidate => candidate.length > 0 &&
      !/^(?:\d|qualquer|instrucoes|pagavel|apos|codigo|nao informado)\b/i.test(candidate))
    .sort((left, right) => right.length - left.length)[0] || '';

  const dueDateMatch = text.match(/\b(?:vencimento|data de vencimento)\b[^\d]{0,80}(\d{2}[./-]\d{2}[./-]\d{4})/i);
  const dueDate = dueDateMatch ? dateToIso(dueDateMatch[1]) : '';

  const amountLabels = [
    /\bvalor\s+(?:a\s+pagar|cobrado|total\s+cobrado)\b/i,
    /\bvalor\s+(?:do\s+)?(?:documento|boleto|titulo|nominal|original)\b/i,
    /\bvalor\s+total\b/i
  ];
  const amountCents = findAmountAfterLabel(text, amountLabels);

  const documentMatch = text.match(/\b(?:numero\s+(?:do\s+)?(?:documento|doc\.?)|seu\s+numero)\s*:?\s*([A-Z0-9][A-Z0-9./-]{1,39})/i);
  let documentNumber = '';
  if (documentMatch) {
    const documentNumberOffset = documentMatch.index + documentMatch[0].length - documentMatch[1].length;
    const documentNumberCandidates = text.slice(documentNumberOffset, documentNumberOffset + 500)
      .match(/[A-Z0-9][A-Z0-9./-]{1,39}/gi) || [];
    documentNumber = documentNumberCandidates.find(candidate =>
      !/^(?:especie|aceite|data|nosso|valor|uso|carteira|r\$|quant|doc|processamento|numero)$/i.test(candidate.replace(/[.,;:]+$/, '')) &&
      !/^\d{2}[./-]\d{2}[./-]\d{4}$/.test(candidate)
    ) || '';
    documentNumber = documentNumber.replace(/[.,;:]+$/, '');
  }

  const missing = [];
  if (!companyName) missing.push('beneficiário');
  if (!dueDate) missing.push('vencimento');
  if (!amountCents) missing.push('valor do boleto');
  if (missing.length) {
    throw new Error(`Não foi possível identificar ${missing.join(', ')} no PDF. Envie um boleto PDF com texto selecionável.`);
  }
  return addLayoutMetadata({
    companyName: companyName.slice(0, 200),
    documentNumber,
    paymentMethod: 'Boleto',
    dueDate,
    amountCents
  }, text);
}

function parseDarfText(value) {
  const text = normalizedText(value);
  if (!/\b(?:documento\s+de\s+arrecadacao\s+de\s+receitas\s+federais|DARF)\b/i.test(text)) {
    throw new Error('O PDF não foi reconhecido como um DARF.');
  }

  const taxIdMatch = text.match(/\b\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}\b/);
  const companyText = taxIdMatch
    ? text.slice(taxIdMatch.index + taxIdMatch[0].length)
        .split(/\b(?:periodo de apuracao|data de vencimento|numero do documento|pagar\s+este\s+documento|observacoes|valor total do documento|composicao do documento)\b/i)[0]
    : '';
  const companyName = companyText
    .split('\n')
    .map(line => line.replace(/^[\s:|.-]+|[\s:|.-]+$/g, '').trim())
    .find(line => line && !/^(?:cnpj|cpf|razao social)$/i.test(line) && !/^\d/.test(line)) || '';

  const payUntilMatch = text.match(/\b(?:pagar\s+este\s+documento\s+ate|pague\s+ate|pagar\s+ate)\b[^\d]{0,40}(\d{2}[./-]\d{2}[./-]\d{4})/i);
  const dueDateMatch = payUntilMatch ||
    text.match(/\bdata de vencimento\b[^\d]{0,40}(\d{2}[./-]\d{2}[./-]\d{4})/i);
  const dueDate = dueDateMatch ? dateToIso(dueDateMatch[1]) : '';

  const documentMatch = text.match(/\bnumero do documento\b\s*:?\s*([\d.]+-\d+)/i);
  const documentNumber = documentMatch ? documentMatch[1] : '';
  const amountCents = findAmountAfterLabel(text, [
    /\bvalor total do documento\b/i,
    /\bvalor do documento\b/i
  ], 120);

  const missing = [];
  if (!companyName) missing.push('empresa/contribuinte');
  if (!dueDate) missing.push('vencimento');
  if (!amountCents) missing.push('valor do DARF');
  if (missing.length) {
    throw new Error(`Não foi possível identificar ${missing.join(', ')} no PDF do DARF. Envie um documento com texto selecionável.`);
  }
  return addLayoutMetadata({
    companyName: companyName.slice(0, 200),
    documentNumber,
    paymentMethod: 'DARF',
    dueDate,
    amountCents
  }, text);
}

function parseFlexiblePaymentText(value, methodOverride = '') {
  const text = normalizedText(value);
  const taxIdMatch = text.match(/\b(?:\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}|\d{3}\.\d{3}\.\d{3}-\d{2})\b/);
  let companyName = '';
  if (taxIdMatch) {
    const afterTaxId = text.slice(taxIdMatch.index + taxIdMatch[0].length);
    companyName = afterTaxId
      .split(/\b(?:periodo|apuracao|vencimento|pagamento|documento|observacoes|valor|composicao|codigo|principal|razao social)\b/i)[0]
      .split('\n')
      .map(line => line.replace(/^[\s:|.-]+|[\s:|.-]+$/g, '').trim())
      .find(line => isCompanyCandidate(line)) ||
      afterTaxId.split('\n').map(line => line.trim()).find(isCompanyCandidate) ||
      '';
  }
  if (!companyName) {
    const companyMatch = text.match(/\b(?:razao social|contribuinte|pagador|sacado|empresa)\b\s*:?\s*([^\n]{3,200})/i);
    companyName = companyMatch
      ? companyMatch[1].split(/\b(?:cnpj|cpf|vencimento|periodo|documento|valor)\b/i)[0].trim()
      : '';
  }
  if (!isCompanyCandidate(companyName)) companyName = '';

  const dueDateMatch = text.match(/\b(?:pagar(?:\s+este\s+documento)?\s+ate|pague\s+ate|data\s+(?:de\s+)?vencimento|vencimento|data\s+limite|prazo\s+para\s+pagamento|data\s+de\s+pagamento)\b[^\d]{0,60}(\d{2}[./-]\d{2}[./-]\d{4})/i);
  const fallbackDates = [...text.matchAll(/\b\d{2}[./-]\d{2}[./-]\d{4}\b/g)]
    .map(match => dateToIso(match[0]))
    .filter(Boolean);
  const dueDate = (dueDateMatch && dateToIso(dueDateMatch[1])) || fallbackDates.at(-1) || '';
  const amountCents = findAmountAfterLabel(text, [
    /\bvalor\s+total\s+(?:do\s+)?documento\b/i,
    /\bvalor\s+(?:total\s+)?(?:a\s+pagar|principal|consolidado|do\s+documento|da\s+guia)\b/i,
    /\btotal\s+(?:a\s+pagar|do\s+documento|da\s+guia)\b/i,
    /\bvalor\s+total\b/i
  ], 180);
  const fallbackAmounts = [...text.matchAll(/(?:R\$\s*)?((?:\d{1,3}(?:\.\d{3})+|\d+)[,.]\d{2})/gi)]
    .map(match => amountToCents(match[1]))
    .filter(Boolean);
  const resolvedAmountCents = amountCents || fallbackAmounts.at(-1) || 0;
  const documentMatch = text.match(/\b(?:numero\s+(?:do\s+)?documento|numero\s+da\s+guia|identificador)\b\s*:?\s*([A-Z0-9][A-Z0-9./-]{3,39})/i);
  const documentNumber = documentMatch ? documentMatch[1].replace(/[.,;:]+$/, '') : '';
  const label = text.match(/\b(?:guia|arrecadacao|tributo|contribuicao|taxa)\b/i);

  return addLayoutMetadata({
    companyName: companyName.slice(0, 200),
    documentNumber,
    paymentMethod: methodOverride || (label ? 'Guia' : 'Documento'),
    dueDate,
    amountCents: resolvedAmountCents
  }, text);
}

function isCompanyCandidate(value) {
  const line = String(value || '').trim();
  return line.length >= 3 && !/^\d/.test(line) &&
    !/^(?:cnpj|cpf|razao social|documento|periodo|vencimento|data|valor|codigo|observacoes|composicao|principal|total|guia|receitas federais)\b/i.test(line);
}

function addLayoutMetadata(payment, text) {
  const structuralLabels = /\b(?:periodo de apuracao|data de vencimento|numero do documento|numero da guia|data limite|codigo de barras|linha digitavel|razao social|valor total|total a pagar|pagar|pague|beneficiario|cedente|favorecido|pagador|sacado|contribuinte|vencimento|documento|guia|cnpj|cpf|valor|total|instrucoes|composicao|principal|juros|multa)\b/gi;
  const labels = [];
  for (const line of text.split('\n')) {
    for (const match of line.matchAll(structuralLabels)) {
      if (labels[labels.length - 1] !== match[0].toLocaleLowerCase('pt-BR')) {
        labels.push(match[0].toLocaleLowerCase('pt-BR'));
      }
    }
  }
  const layoutSignature = crypto.createHash('sha256')
    .update(`${payment.paymentMethod}|${labels.join('|')}`)
    .digest('hex');
  const explicitFields = [
    payment.companyName && /\b(?:beneficiario|cedente|favorecido|razao social|contribuinte|pagador|sacado|cnpj|cpf)\b/i.test(text),
    payment.dueDate && /\b(?:vencimento|pagar|pague|data limite|prazo para pagamento)\b/i.test(text),
    payment.amountCents && /\b(?:valor|total)\b/i.test(text)
  ].filter(Boolean).length;
  return {
    ...payment,
    confidence: explicitFields / 3,
    layoutSignature
  };
}

function parsePaymentDocumentText(value) {
  const text = normalizedText(value);
  if (/\b(?:documento\s+de\s+arrecadacao\s+de\s+receitas\s+federais|DARF)\b/i.test(text)) {
    try {
      return parseDarfText(text);
    } catch (error) {
      if (!error.message.startsWith('Não foi possível identificar')) throw error;
      return parseFlexiblePaymentText(text, 'DARF');
    }
  }
  if (/\b(?:beneficiario|cedente|favorecido|linha digitavel|codigo de barras|boleto|nosso numero)\b/i.test(text)) {
    try {
      return parseBoletoText(text);
    } catch (error) {
      if (!error.message.startsWith('Não foi possível identificar')) throw error;
      return parseFlexiblePaymentText(text, 'Boleto');
    }
  }
  return parseFlexiblePaymentText(text);
}

async function extractPaymentDocumentFromPdf(pdfBuffer) {
  if (!Buffer.isBuffer(pdfBuffer) || !pdfBuffer.subarray(0, 1024).includes(Buffer.from('%PDF-'))) {
    throw new Error('O arquivo selecionado não parece ser um PDF válido.');
  }
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const loadingTask = getDocument({
    data: new Uint8Array(pdfBuffer),
    isEvalSupported: false,
    useSystemFonts: true
  });
  try {
    const document = await loadingTask.promise;
    const textParts = [];
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber++) {
      const page = await document.getPage(pageNumber);
      const content = await page.getTextContent();
      textParts.push(content.items
        .filter(item => typeof item.str === 'string')
        .map(item => item.str)
        .filter(Boolean)
        .join('\n'));
      page.cleanup();
    }
    if (!textParts.some(part => part.trim())) {
      throw new Error('O PDF não contém texto selecionável. PDFs escaneados como imagem precisam de OCR local.');
    }
    return parsePaymentDocumentText(textParts.join('\n'));
  } catch (error) {
    if (error.message.startsWith('Não foi possível identificar') ||
        error.message.startsWith('O PDF não foi reconhecido') ||
        error.message.startsWith('O PDF não contém texto selecionável')) throw error;
    throw new Error(`Não foi possível ler o documento PDF: ${error.message}`);
  } finally {
    await loadingTask.destroy();
  }
}

module.exports = {
  extractPaymentDocumentFromPdf,
  parseBoletoText,
  parseDarfText,
  parseFlexiblePaymentText,
  parsePaymentDocumentText
};
