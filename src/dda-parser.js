function decodeHtml(value) {
  return value
    .replace(/<br\s*\/?\s*>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_match, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([\da-f]+);/gi, (_match, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/\s+/g, ' ')
    .trim();
}

function dateIso(value) {
  const match = value.match(/\b(\d{2})\/(\d{2})\/(\d{4})\b/);
  if (!match) throw new Error(`Data inválida no relatório DDA: ${value}`);
  return `${match[3]}-${match[2]}-${match[1]}`;
}

function parseMoney(value) {
  const normalized = value.replace(/[R$\s.]/g, '').replace(',', '.');
  const amount = Number(normalized);
  if (!Number.isFinite(amount) || amount < 0) throw new Error(`Valor inválido no relatório DDA: ${value}`);
  return Math.round(amount * 100);
}

function normalizeTaxId(value) {
  const digits = value.replace(/\D/g, '');
  return digits.length === 15 && digits.startsWith('0') ? digits.slice(1) : digits;
}

function parseDdaHtml(html) {
  const rows = [...String(html).matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)];
  const payments = [];
  for (const row of rows) {
    const cells = [...row[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)]
      .map(cell => decodeHtml(cell[1]))
      .filter(Boolean);
    if (cells.length !== 4 || !/^R\$\s*/.test(cells[3])) continue;

    const dates = [...cells[0].matchAll(/\b\d{2}\/\d{2}\/\d{4}\b/g)].map(match => dateIso(match[0]));
    if (dates.length < 1) throw new Error('Lançamento DDA sem data de vencimento.');
    const payorMatch = cells[1].match(/(\d{2,3}\.\d{3}\.\d{3}\/\d{4}-\d{2})\s*(.*)$/);
    const beneficiaryMatch = cells[2].match(/(\d{2,3}\.\d{3}\.\d{3}\/\d{4}-\d{2})\s*(.*)$/);
    if (!payorMatch || !beneficiaryMatch) {
      throw new Error('Não foi possível identificar pagador ou beneficiário em um lançamento DDA.');
    }
    const bankMatch = beneficiaryMatch[2].match(/\b\d{3}\s*-\s*(.+)$/);
    payments.push({
      dueDate: dates[0],
      limitDate: dates[1] || '',
      payorName: cells[1].slice(0, payorMatch.index).trim(),
      payorTaxId: normalizeTaxId(payorMatch[1]),
      documentNumber: payorMatch[2].trim(),
      beneficiaryName: cells[2].slice(0, beneficiaryMatch.index).trim(),
      beneficiaryTaxId: normalizeTaxId(beneficiaryMatch[1]),
      bankName: bankMatch ? bankMatch[1].trim() : '',
      amountCents: parseMoney(cells[3]),
      status: /\bA PAGAR\b/i.test(cells[0]) ? 'A PAGAR' : 'Não informado'
    });
  }
  if (!payments.length) throw new Error('Nenhum lançamento DDA reconhecido no arquivo HTML.');
  return payments;
}

module.exports = { parseDdaHtml };
