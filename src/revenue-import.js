// Lê as abas "Faturamento ..." de um .xlsx local, sem bibliotecas novas (um .xlsx é um ZIP de XMLs).
const zlib = require('node:zlib');
const { XMLParser } = require('fast-xml-parser');

function unzip(buffer) {
  const end = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0) throw new Error('O arquivo não é uma planilha .xlsx válida.');
  const files = new Map();
  let offset = buffer.readUInt32LE(end + 16);
  for (let index = 0; index < buffer.readUInt16LE(end + 10); index++) {
    const method = buffer.readUInt16LE(offset + 10);
    const size = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const local = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLength);
    files.set(name, () => {
      const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
      const data = buffer.subarray(start, start + size);
      return (method === 8 ? zlib.inflateRawSync(data) : data).toString('utf8');
    });
    offset += 46 + nameLength + buffer.readUInt16LE(offset + 30) + buffer.readUInt16LE(offset + 32);
  }
  return files;
}

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '', parseTagValue: false, parseAttributeValue: false, trimValues: false });
const list = value => (value === undefined || value === '' ? [] : [].concat(value));
const text = node => {
  if (node === undefined) return '';
  if (typeof node !== 'object') return String(node);
  if (node.r) return list(node.r).map(part => text(part.t)).join('');
  return node.t !== undefined ? text(node.t) : String(node['#text'] ?? '');
};

function readSheets(buffer) {
  const files = unzip(buffer);
  const xml = name => (files.has(name) ? parser.parse(files.get(name)()) : null);
  const shared = list(xml('xl/sharedStrings.xml')?.sst?.si).map(text);
  const targets = new Map(list(xml('xl/_rels/workbook.xml.rels')?.Relationships?.Relationship)
    .map(item => [item.Id, item.Target.startsWith('/') ? item.Target.slice(1) : `xl/${item.Target}`]));
  return list(xml('xl/workbook.xml')?.workbook?.sheets?.sheet)
    .filter(sheet => /^faturamento/i.test(sheet.name.trim()))
    .map(sheet => {
      const rows = new Map();
      for (const row of list(xml(targets.get(sheet['r:id']))?.worksheet?.sheetData?.row)) {
        const cells = {};
        for (const cell of list(row.c)) {
          let value = cell.t === 'inlineStr' ? text(cell.is) : text(cell.v);
          if (cell.t === 's') value = shared[Number(value)] || '';
          cells[cell.r.replace(/\d+$/, '')] = value;
        }
        rows.set(Number(row.r), cells);
      }
      return { name: sheet.name, rows };
    });
}

const columnName = number => (number > 26 ? columnName(Math.floor((number - 1) / 26)) : '') + String.fromCharCode(65 + (number - 1) % 26);
const cents = value => {
  const number = Number(value);
  return value !== '' && value !== undefined && Number.isFinite(number) && number !== 0 ? Math.round(number * 100) : null;
};
const fromSerial = serial => new Date(Date.UTC(1899, 11, 30) + Number(serial) * 86400000);
const pad = number => String(number).padStart(2, '0');

function parseRevenueWorkbook(buffer) {
  const sheets = readSheets(buffer);
  if (!sheets.length) throw new Error('Nenhuma aba de faturamento encontrada na planilha.');
  // A aba com o diário mais recente tem o quadro anual mais atualizado: é lida por último.
  const latest = sheet => Math.max(0, ...[...sheet.rows.values()].map(cells => Number(cells.C) || 0).filter(value => value > 40000 && value < 60000));
  sheets.sort((a, b) => latest(a) - latest(b));
  const daily = new Map();
  const monthly = new Map();
  for (const { rows } of sheets) {
    for (const [number, cells] of rows) {
      const year = Number(cells.B);
      if (!(year >= 2000 && year <= 2100)) continue;
      const below = new Map();
      for (let offset = 1; offset <= 13; offset++) {
        const row = rows.get(number + offset);
        if (row && /^\d{4}$/.test(String(row.B).trim())) break;
        if (row && !below.has(String(row.B).trim())) below.set(String(row.B).trim(), row);
      }
      const cash = below.get('Espécie') || {};
      const card = below.get('Máquina') || {};
      if (String(cells.C).trim() === 'Janeiro') {
        for (let month = 1; month <= 12; month++) {
          const column = columnName(month + 2);
          const key = `${year}-${pad(month)}`;
          const values = { cash_cents: cents(cash[column]), card_cents: cents(card[column]),
            boleto_cents: cents(below.get('Boleto')?.[column]), other_cents: cents(below.get('Outros')?.[column]) };
          const previous = monthly.get(key) || { month: key };
          for (const [field, value] of Object.entries(values)) previous[field] = value ?? previous[field] ?? null;
          if (Object.keys(values).some(field => previous[field] !== null)) monthly.set(key, previous);
        }
      } else if (Number(cells.C) > 40000) {
        for (let index = 3; index <= 33; index++) {
          const column = columnName(index);
          if (!Number(cells[column])) continue;
          const date = fromSerial(cells[column]);
          const day = `${year}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
          const row = { day, cash_cents: cents(cash[column]), card_cents: cents(card[column]) };
          if (row.cash_cents !== null || row.card_cents !== null) daily.set(day, row);
        }
      }
    }
  }
  return { daily: [...daily.values()], monthly: [...monthly.values()] };
}

module.exports = { parseRevenueWorkbook };
