const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const initSqlJs = require('sql.js');

const PDF_PAYMENT_ID_OFFSET = 1000000000;

const schema = `
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS invoices (
    access_key TEXT PRIMARY KEY,
    issuer_name TEXT NOT NULL DEFAULT '',
    issuer_tax_id TEXT NOT NULL DEFAULT '',
    recipient_name TEXT NOT NULL DEFAULT '',
    invoice_number TEXT NOT NULL DEFAULT '',
    issue_date TEXT NOT NULL DEFAULT '',
    total_cents INTEGER NOT NULL DEFAULT 0,
    source_type TEXT NOT NULL DEFAULT 'manual',
    xml_path TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS invoice_items (
    access_key TEXT NOT NULL REFERENCES invoices(access_key) ON DELETE CASCADE,
    item_number INTEGER NOT NULL,
    product_code TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    quantity REAL NOT NULL DEFAULT 0,
    unit TEXT NOT NULL DEFAULT '',
    total_cents INTEGER NOT NULL DEFAULT 0,
    source_type TEXT NOT NULL DEFAULT 'xml',
    PRIMARY KEY (access_key, item_number)
  );
  CREATE TABLE IF NOT EXISTS manual_invoice_fields (
    access_key TEXT NOT NULL REFERENCES invoices(access_key) ON DELETE CASCADE,
    field_name TEXT NOT NULL,
    PRIMARY KEY (access_key, field_name)
  );
  CREATE TABLE IF NOT EXISTS invoice_payments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    access_key TEXT NOT NULL REFERENCES invoices(access_key) ON DELETE CASCADE,
    payment_method TEXT NOT NULL DEFAULT '',
    amount_cents INTEGER NOT NULL DEFAULT 0,
    installment_number TEXT NOT NULL DEFAULT '',
    due_date TEXT NOT NULL DEFAULT '',
    paid_date TEXT NOT NULL DEFAULT '',
    source_type TEXT NOT NULL DEFAULT 'xml',
    is_deleted INTEGER NOT NULL DEFAULT 0,
    is_printed INTEGER NOT NULL DEFAULT 0,
    pay_today INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS invoice_attachments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    access_key TEXT NOT NULL REFERENCES invoices(access_key) ON DELETE CASCADE,
    file_path TEXT NOT NULL,
    original_name TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS app_settings (
    setting_key TEXT PRIMARY KEY,
    setting_value TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS repository_imports (
    file_path TEXT PRIMARY KEY,
    file_size INTEGER NOT NULL,
    modified_at TEXT NOT NULL,
    status TEXT NOT NULL,
    message TEXT NOT NULL DEFAULT '',
    imported_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS dda_payments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source_hash TEXT NOT NULL,
    source_file TEXT NOT NULL,
    row_number INTEGER NOT NULL,
    business_key TEXT NOT NULL,
    payor_name TEXT NOT NULL DEFAULT '',
    payor_tax_id TEXT NOT NULL DEFAULT '',
    document_number TEXT NOT NULL DEFAULT '',
    beneficiary_name TEXT NOT NULL DEFAULT '',
    beneficiary_tax_id TEXT NOT NULL DEFAULT '',
    bank_name TEXT NOT NULL DEFAULT '',
    due_date TEXT NOT NULL DEFAULT '',
    limit_date TEXT NOT NULL DEFAULT '',
    amount_cents INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT '',
    paid_date TEXT NOT NULL DEFAULT '',
    reconciliation_status TEXT NOT NULL DEFAULT 'added',
    matched_access_key TEXT NOT NULL DEFAULT '',
    matched_payment_id INTEGER,
    is_printed INTEGER NOT NULL DEFAULT 0,
    pay_today INTEGER NOT NULL DEFAULT 0,
    imported_at TEXT NOT NULL,
    UNIQUE (source_hash, row_number)
  );
  CREATE TABLE IF NOT EXISTS pdf_payments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_name TEXT NOT NULL,
    document_number TEXT NOT NULL DEFAULT '',
    payment_method TEXT NOT NULL DEFAULT 'Boleto',
    amount_cents INTEGER NOT NULL,
    due_date TEXT NOT NULL DEFAULT '',
    paid_date TEXT NOT NULL DEFAULT '',
    pdf_path TEXT NOT NULL,
    pdf_sha256 TEXT NOT NULL UNIQUE,
    is_deleted INTEGER NOT NULL DEFAULT 0,
    is_printed INTEGER NOT NULL DEFAULT 0,
    pay_today INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS revenue_daily (
    day TEXT PRIMARY KEY,
    cash_cents INTEGER,
    card_cents INTEGER
  );
  CREATE TABLE IF NOT EXISTS revenue_monthly (
    month TEXT PRIMARY KEY,
    cash_cents INTEGER,
    card_cents INTEGER,
    boleto_cents INTEGER,
    other_cents INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_dda_due_date ON dda_payments(due_date);
  CREATE INDEX IF NOT EXISTS idx_dda_business_key ON dda_payments(business_key);
  CREATE INDEX IF NOT EXISTS idx_pdf_payments_due_date ON pdf_payments(due_date);
  CREATE INDEX IF NOT EXISTS idx_invoices_issue_date ON invoices(issue_date);
  CREATE INDEX IF NOT EXISTS idx_invoice_payments_due_date ON invoice_payments(due_date);
`;

function toInvoiceRow(row) {
  return {
    accessKey: row.access_key,
    issuerName: row.issuer_name,
    issuerTaxId: row.issuer_tax_id,
    recipientName: row.recipient_name,
    invoiceNumber: row.invoice_number,
    issueDate: row.issue_date,
    totalCents: row.total_cents,
    sourceType: row.source_type,
    xmlPath: row.xml_path,
    items: [],
    payments: [],
    attachments: []
  };
}

function queryAll(db, sql, params = []) {
  const result = db.exec(sql, params);
  if (!result.length) return [];
  return result[0].values.map(values =>
    Object.fromEntries(result[0].columns.map((column, index) => [column, values[index]]))
  );
}

function run(db, sql, params = []) {
  db.run(sql, params);
}

class InvoiceDatabase {
  static async open(filePath) {
    const SQL = await initSqlJs({
      locateFile: filename => {
        const unpacked = path.join(process.resourcesPath || '', 'app.asar.unpacked', 'node_modules', 'sql.js', 'dist', filename);
        return process.resourcesPath && fs.existsSync(unpacked)
          ? unpacked
          : require.resolve(`sql.js/dist/${filename}`);
      }
    });
    const db = new InvoiceDatabase(filePath, SQL);
    db.load();
    db.migrate();
    return db;
  }

  constructor(filePath, SQL) {
    this.filePath = filePath;
    this.SQL = SQL;
    this.db = null;
  }

  load() {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    this.db = fs.existsSync(this.filePath)
      ? new this.SQL.Database(fs.readFileSync(this.filePath))
      : new this.SQL.Database();
  }

  migrate() {
    this.db.run(schema);
    const columnsToAdd = [
      ['invoice_payments', 'is_deleted', 'INTEGER NOT NULL DEFAULT 0'],
      ['invoice_payments', 'is_printed', 'INTEGER NOT NULL DEFAULT 0'],
      ['invoice_payments', 'pay_today', 'INTEGER NOT NULL DEFAULT 0'],
      ['invoice_payments', 'in_payments_tab', 'INTEGER NOT NULL DEFAULT 0'],
      ['dda_payments', 'is_printed', 'INTEGER NOT NULL DEFAULT 0'],
      ['dda_payments', 'pay_today', 'INTEGER NOT NULL DEFAULT 0'],
      ['pdf_payments', 'is_printed', 'INTEGER NOT NULL DEFAULT 0'],
      ['pdf_payments', 'pay_today', 'INTEGER NOT NULL DEFAULT 0'],
      ['revenue_monthly', 'extra_cents', 'INTEGER']
    ];
    for (const [table, column, definition] of columnsToAdd) {
      const columns = queryAll(this.db, `PRAGMA table_info(${table})`);
      if (!columns.some(existing => existing.name === column)) {
        this.db.run(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
        // Histórico: tudo o que já existia continua aparecendo na aba "Boletos e pagamentos".
        if (table === 'invoice_payments' && column === 'in_payments_tab') {
          this.db.run('UPDATE invoice_payments SET in_payments_tab = 1');
        }
      }
    }
    this.save();
  }

  save() {
    const temporary = `${this.filePath}.tmp`;
    fs.writeFileSync(temporary, Buffer.from(this.db.export()));
    fs.renameSync(temporary, this.filePath);
  }

  listInvoices(search = '') {
    const pattern = `%${search.trim()}%`;
    const rows = queryAll(this.db, `
      SELECT * FROM invoices
      WHERE ? = '%%' OR access_key LIKE ? OR issuer_name LIKE ?
        OR recipient_name LIKE ? OR invoice_number LIKE ?
      ORDER BY issue_date DESC, updated_at DESC
    `, [pattern, pattern, pattern, pattern, pattern]);
    return rows.map(row => {
      const invoice = toInvoiceRow(row);
      invoice.items = queryAll(this.db,
        'SELECT item_number, product_code, description, quantity, unit, total_cents FROM invoice_items WHERE access_key = ? ORDER BY item_number',
        [row.access_key]);
      invoice.payments = queryAll(this.db,
        'SELECT id, payment_method, amount_cents, installment_number, due_date, paid_date, in_payments_tab FROM invoice_payments WHERE access_key = ? AND is_deleted = 0 ORDER BY due_date',
        [row.access_key]);
      invoice.attachments = queryAll(this.db,
        'SELECT id, file_path, original_name FROM invoice_attachments WHERE access_key = ?',
        [row.access_key]);
      return invoice;
    });
  }

  listPayments() {
    return queryAll(this.db, `
      SELECT * FROM (
        SELECT payment.id, payment.access_key, invoice.issuer_name, invoice.invoice_number,
          payment.payment_method, payment.amount_cents, payment.installment_number,
          payment.due_date, payment.paid_date, payment.is_printed, payment.pay_today, 'invoice' AS origin, '' AS bank_name,
          '' AS limit_date, '' AS reconciliation_status, '' AS document_number,
          '' AS pdf_path
        FROM invoice_payments AS payment
        JOIN invoices AS invoice ON invoice.access_key = payment.access_key
        WHERE payment.is_deleted = 0 AND payment.in_payments_tab = 1
        UNION ALL
        SELECT -id AS id, matched_access_key AS access_key, beneficiary_name AS issuer_name,
          document_number AS invoice_number, 'Boleto DDA' AS payment_method,
          amount_cents, '' AS installment_number, due_date, paid_date, is_printed, pay_today, 'dda' AS origin,
          bank_name, limit_date, reconciliation_status, document_number, '' AS pdf_path
        FROM dda_payments
        WHERE reconciliation_status IN ('added', 'review')
        UNION ALL
        SELECT -(id + ?) AS id, '' AS access_key, company_name AS issuer_name,
          document_number AS invoice_number, payment_method, amount_cents, '' AS installment_number,
          due_date, paid_date, is_printed, pay_today, CASE WHEN pdf_path = '' THEN 'expense' ELSE 'pdf' END AS origin, '' AS bank_name, '' AS limit_date,
          'added' AS reconciliation_status, document_number, pdf_path
        FROM pdf_payments WHERE is_deleted = 0
      )
      ORDER BY CASE WHEN due_date = '' THEN 1 ELSE 0 END,
        due_date, issuer_name COLLATE NOCASE, installment_number
    `, [PDF_PAYMENT_ID_OFFSET]);
  }

  importDdaPayments(items, sourceFile, sourceHash) {
    if (!Array.isArray(items) || !items.length) throw new Error('O relatório DDA não contém lançamentos.');
    if (!/^[a-f0-9]{64}$/i.test(String(sourceHash || ''))) throw new Error('Identificador do relatório DDA inválido.');
    const counts = { matched: 0, updated: 0, added: 0, review: 0, duplicate: 0 };
    const now = new Date().toISOString();
    const invoices = this.listInvoices();
    this.db.run('BEGIN TRANSACTION');
    try {
      for (const [index, item] of items.entries()) {
        const businessKey = crypto.createHash('sha256').update([
          item.beneficiaryTaxId, String(item.documentNumber || '').replace(/\W/g, '').toUpperCase(),
          item.dueDate, Number(item.amountCents)
        ].join('|')).digest('hex');
        const duplicateReportRow = queryAll(this.db,
          'SELECT id FROM dda_payments WHERE source_hash = ? AND row_number = ?',
          [sourceHash, index + 1])[0];
        if (duplicateReportRow) {
          counts.duplicate++;
          continue;
        }

        const businessDuplicate = queryAll(this.db,
          'SELECT id FROM dda_payments WHERE business_key = ? LIMIT 1', [businessKey])[0];
        let reconciliation = businessDuplicate ? 'duplicate' : 'added';
        let matchedAccessKey = '';
        let matchedPaymentId = null;
        const supplierRoot = String(item.beneficiaryTaxId || '').replace(/\D/g, '').slice(0, 8);
        const candidates = invoices.filter(invoice =>
          supplierRoot && invoice.issuerTaxId.replace(/\D/g, '').slice(0, 8) === supplierRoot);
        const exactMatches = candidates.flatMap(invoice =>
          invoice.payments.filter(payment =>
            payment.due_date === item.dueDate &&
            Number(payment.amount_cents) === Number(item.amountCents))
            .map(payment => ({ invoice, payment })));

        if (!businessDuplicate && exactMatches.length === 1) {
          reconciliation = 'matched';
          matchedAccessKey = exactMatches[0].invoice.accessKey;
          matchedPaymentId = exactMatches[0].payment.id;
          run(this.db, 'UPDATE invoice_payments SET in_payments_tab = 1 WHERE id = ?', [matchedPaymentId]);
        } else if (!businessDuplicate && exactMatches.length > 1) {
          reconciliation = 'review';
        } else if (!businessDuplicate) {
          const normalizedDocument = String(item.documentNumber || '').replace(/\D/g, '');
          const documentCandidates = candidates.filter(invoice => {
            const invoiceNumber = String(invoice.invoiceNumber || '').replace(/\D/g, '');
            return invoiceNumber.length >= 4 && normalizedDocument.includes(invoiceNumber);
          });
          if (documentCandidates.length === 1) {
            const invoice = documentCandidates[0];
            const invoiceNumber = String(invoice.invoiceNumber || '').replace(/\D/g, '');
            const suffix = normalizedDocument.slice(normalizedDocument.indexOf(invoiceNumber) + invoiceNumber.length);
            const installment = suffix.match(/^\d{3}/)?.[0] || '';
            const installmentMatches = installment
              ? invoice.payments.filter(payment => payment.installment_number === installment)
              : [];
            const dueMatches = invoice.payments.filter(payment => payment.due_date === item.dueDate);
            const candidatePayment = installmentMatches.length === 1
              ? installmentMatches[0]
              : dueMatches.length === 1 ? dueMatches[0] : null;
            if (candidatePayment && !candidatePayment.paid_date &&
                Math.abs(Number(candidatePayment.amount_cents) - Number(item.amountCents)) <= 100) {
              run(this.db, `UPDATE invoice_payments
                SET due_date = ?, amount_cents = ?, source_type = 'manual', in_payments_tab = 1 WHERE id = ?`,
              [item.dueDate, Number(item.amountCents), candidatePayment.id]);
              reconciliation = 'updated';
              matchedAccessKey = invoice.accessKey;
              matchedPaymentId = candidatePayment.id;
            } else {
              reconciliation = 'review';
              matchedAccessKey = invoice.accessKey;
            }
          } else if (documentCandidates.length > 1) {
            reconciliation = 'review';
          }
        }

        run(this.db, `INSERT INTO dda_payments (
          source_hash, source_file, row_number, business_key, payor_name, payor_tax_id,
          document_number, beneficiary_name, beneficiary_tax_id, bank_name, due_date,
          limit_date, amount_cents, status, reconciliation_status, matched_access_key,
          matched_payment_id, imported_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [sourceHash, sourceFile, index + 1, businessKey, item.payorName, item.payorTaxId,
          item.documentNumber, item.beneficiaryName, item.beneficiaryTaxId, item.bankName,
          item.dueDate, item.limitDate, Number(item.amountCents), item.status, reconciliation,
          matchedAccessKey, matchedPaymentId, now]);
        counts[reconciliation]++;
      }
      this.db.run('COMMIT');
      this.save();
      return counts;
    } catch (error) {
      this.db.run('ROLLBACK');
      throw error;
    }
  }

  setPaymentPaid(paymentId, paid) {
    if (typeof paid !== 'boolean') throw new Error('O status do pagamento precisa ser pago ou pendente.');
    const id = Number(paymentId);
    if (!Number.isSafeInteger(id) || id === 0) throw new Error('Identificador de pagamento inválido.');
    if (id < 0) {
      if (id <= -PDF_PAYMENT_ID_OFFSET) {
        const pdfId = -id - PDF_PAYMENT_ID_OFFSET;
        const payment = queryAll(this.db,
          'SELECT id FROM pdf_payments WHERE id = ? AND is_deleted = 0', [pdfId])[0];
        if (!payment) throw new Error('Boleto em PDF não encontrado ou excluído.');
        const today = new Date();
        const paidDate = paid
          ? `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
          : '';
        run(this.db, 'UPDATE pdf_payments SET paid_date = ?, pay_today = 0 WHERE id = ?', [paidDate, pdfId]);
        this.save();
        return paidDate;
      }
      const ddaId = -id;
      const payment = queryAll(this.db,
        "SELECT id FROM dda_payments WHERE id = ? AND reconciliation_status IN ('added', 'review')", [ddaId])[0];
      if (!payment) throw new Error('Pagamento DDA não encontrado.');
      const today = new Date();
      const paidDate = paid
        ? `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
        : '';
      run(this.db, 'UPDATE dda_payments SET paid_date = ?, pay_today = 0 WHERE id = ?', [paidDate, ddaId]);
      this.save();
      return paidDate;
    }
    const payment = queryAll(this.db, 'SELECT id FROM invoice_payments WHERE id = ? AND is_deleted = 0', [id])[0];
    if (!payment) throw new Error('Pagamento não encontrado.');
    const today = new Date();
    const paidDate = paid
      ? `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
      : '';
    run(this.db, 'UPDATE invoice_payments SET paid_date = ?, pay_today = 0 WHERE id = ?', [paidDate, id]);
    this.save();
    return paidDate;
  }

  setPaymentPrinted(paymentId, printed) {
    if (typeof printed !== 'boolean') throw new Error('A confirmação de impressão precisa ser marcada ou desmarcada.');
    const id = Number(paymentId);
    if (!Number.isSafeInteger(id) || id === 0) throw new Error('Identificador de pagamento inválido.');
    let table;
    let rowId;
    if (id <= -PDF_PAYMENT_ID_OFFSET) {
      table = 'pdf_payments';
      rowId = -id - PDF_PAYMENT_ID_OFFSET;
      const payment = queryAll(this.db,
        'SELECT payment_method FROM pdf_payments WHERE id = ? AND is_deleted = 0', [rowId])[0];
      if (!payment) throw new Error('Documento PDF não encontrado ou excluído.');
    } else if (id < 0) {
      table = 'dda_payments';
      rowId = -id;
      const payment = queryAll(this.db,
        "SELECT id FROM dda_payments WHERE id = ? AND reconciliation_status IN ('added', 'review')", [rowId])[0];
      if (!payment) throw new Error('Boleto DDA não encontrado ou aguardando conciliação.');
    } else {
      table = 'invoice_payments';
      rowId = id;
      const payment = queryAll(this.db,
        'SELECT payment_method FROM invoice_payments WHERE id = ? AND is_deleted = 0', [rowId])[0];
      if (!payment) throw new Error('Pagamento não encontrado ou excluído.');
      const method = String(payment.payment_method || '').toLocaleLowerCase('pt-BR');
      if (!['14', '15'].includes(method) && !/(boleto|duplicata)/i.test(method)) {
        throw new Error('A confirmação de impressão está disponível somente para boletos e duplicatas.');
      }
    }
    run(this.db, `UPDATE ${table} SET is_printed = ? WHERE id = ?`, [printed ? 1 : 0, rowId]);
    this.save();
    return printed;
  }

  setPaymentPayToday(paymentId, selected) {
    if (typeof selected !== 'boolean') throw new Error('A seleção para pagar hoje precisa ser marcada ou desmarcada.');
    const id = Number(paymentId);
    if (!Number.isSafeInteger(id) || id === 0) throw new Error('Identificador de pagamento inválido.');
    let table;
    let rowId;
    let payment;
    if (id <= -PDF_PAYMENT_ID_OFFSET) {
      table = 'pdf_payments';
      rowId = -id - PDF_PAYMENT_ID_OFFSET;
      payment = queryAll(this.db,
        'SELECT payment_method, paid_date FROM pdf_payments WHERE id = ? AND is_deleted = 0', [rowId])[0];
    } else if (id < 0) {
      table = 'dda_payments';
      rowId = -id;
      payment = queryAll(this.db,
        "SELECT paid_date FROM dda_payments WHERE id = ? AND reconciliation_status IN ('added', 'review')", [rowId])[0];
    } else {
      table = 'invoice_payments';
      rowId = id;
      payment = queryAll(this.db,
        'SELECT payment_method, paid_date FROM invoice_payments WHERE id = ? AND is_deleted = 0', [rowId])[0];
    }
    if (!payment) throw new Error('Boleto não encontrado ou excluído.');
    const method = String(payment.payment_method || '').toLocaleLowerCase('pt-BR');
    const isBoleto = table === 'dda_payments' || table === 'pdf_payments' || ['14', '15'].includes(method) ||
      /(boleto|duplicata)/i.test(method);
    if (!isBoleto) throw new Error('A seleção para pagar hoje está disponível somente para boletos e duplicatas.');
    if (selected && payment.paid_date) throw new Error('Um boleto já pago não pode ser selecionado para pagar hoje.');
    run(this.db, `UPDATE ${table} SET pay_today = ? WHERE id = ?`, [selected ? 1 : 0, rowId]);
    this.save();
    return selected;
  }

  setInvoiceBoletosInTab(accessKey, inTab) {
    if (typeof inTab !== 'boolean') throw new Error('Informe se os boletos devem entrar ou sair da aba.');
    const rows = queryAll(this.db,
      'SELECT id, payment_method FROM invoice_payments WHERE access_key = ? AND is_deleted = 0', [String(accessKey || '')]);
    const ids = rows.filter(row => {
      const method = String(row.payment_method || '').toLocaleLowerCase('pt-BR');
      return ['14', '15'].includes(method) || /(boleto|duplicata)/i.test(method);
    }).map(row => row.id);
    if (!ids.length) throw new Error('Esta nota não tem boleto ou duplicata.');
    ids.forEach(id => run(this.db, 'UPDATE invoice_payments SET in_payments_tab = ? WHERE id = ?', [inTab ? 1 : 0, id]));
    this.save();
    return ids.length;
  }

  deletePayment(paymentId) {
    const id = Number(paymentId);
    if (!Number.isSafeInteger(id) || id === 0) throw new Error('Identificador de pagamento inválido.');
    if (id < 0) {
      if (id <= -PDF_PAYMENT_ID_OFFSET) {
        const pdfId = -id - PDF_PAYMENT_ID_OFFSET;
        const payment = queryAll(this.db,
          'SELECT id FROM pdf_payments WHERE id = ? AND is_deleted = 0', [pdfId])[0];
        if (!payment) throw new Error('Boleto em PDF não encontrado ou já excluído.');
        run(this.db, 'UPDATE pdf_payments SET is_deleted = 1 WHERE id = ?', [pdfId]);
        this.save();
        return;
      }
      const ddaId = -id;
      const payment = queryAll(this.db,
        "SELECT id FROM dda_payments WHERE id = ? AND reconciliation_status IN ('added', 'review')",
        [ddaId])[0];
      if (!payment) throw new Error('Boleto DDA não encontrado ou já excluído.');
      run(this.db,
        "UPDATE dda_payments SET reconciliation_status = 'excluded' WHERE id = ?",
        [ddaId]);
      this.save();
      return;
    }

    const payment = queryAll(this.db,
      'SELECT id, payment_method FROM invoice_payments WHERE id = ? AND is_deleted = 0', [id])[0];
    if (!payment) throw new Error('Boleto não encontrado ou já excluído.');
    const method = String(payment.payment_method || '').toLocaleLowerCase('pt-BR');
    if (!['14', '15'].includes(method) && !/(boleto|duplicata)/i.test(method)) {
      throw new Error('A exclusão está disponível somente para boletos e duplicatas.');
    }
    run(this.db, 'UPDATE invoice_payments SET is_deleted = 1 WHERE id = ?', [id]);
    this.save();
  }

  addExpense(expense) {
    const description = String((expense && expense.description) || '').trim();
    const note = String((expense && expense.note) || '').trim();
    const amountCents = Number(expense && expense.amountCents);
    const dueDate = String((expense && expense.dueDate) || '');
    const paidDate = String((expense && expense.paidDate) || '');
    if (!description) throw new Error('Informe a descrição da despesa.');
    if (!Number.isSafeInteger(amountCents) || amountCents <= 0) throw new Error('Informe um valor maior que zero.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) throw new Error('Informe a data de vencimento.');
    if (paidDate && !/^\d{4}-\d{2}-\d{2}$/.test(paidDate)) throw new Error('Data de pagamento inválida.');
    run(this.db, `INSERT INTO pdf_payments (
      company_name, document_number, payment_method, amount_cents, due_date, paid_date,
      pdf_path, pdf_sha256, created_at
    ) VALUES (?, ?, 'Despesa', ?, ?, ?, '', ?, ?)`,
    [description, note, amountCents, dueDate, paidDate, `manual-${crypto.randomUUID()}`, new Date().toISOString()]);
    const id = this.db.exec('SELECT last_insert_rowid() AS id')[0].values[0][0];
    this.save();
    return -(id + PDF_PAYMENT_ID_OFFSET);
  }

  addPdfPayment(payment, pdfPath, pdfSha256, learnedLayoutSignature = '') {
    const companyName = String(payment.companyName || '').trim();
    const documentNumber = String(payment.documentNumber || '').trim();
    const paymentMethod = String(payment.paymentMethod || 'Boleto').trim();
    const amountCents = Number(payment.amountCents);
    const dueDate = String(payment.dueDate || '');
    if (!companyName) throw new Error('Informe o nome da empresa/beneficiário.');
    if (!Number.isSafeInteger(amountCents) || amountCents <= 0) throw new Error('Informe um valor maior que zero.');
    if (dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) throw new Error('Data de vencimento inválida.');
    if (!paymentMethod) throw new Error('Informe a forma de pagamento.');
    if (!pdfPath || !/^[a-f0-9]{64}$/i.test(String(pdfSha256 || ''))) {
      throw new Error('O arquivo PDF do documento de pagamento não é válido.');
    }
    if (learnedLayoutSignature && !/^[a-f0-9]{64}$/i.test(String(learnedLayoutSignature))) {
      throw new Error('Formato de documento inválido.');
    }
    const duplicate = queryAll(this.db, 'SELECT id FROM pdf_payments WHERE pdf_sha256 = ?', [pdfSha256])[0];
    if (duplicate) throw new Error('Este arquivo PDF já foi incluído na lista.');
    this.db.run('BEGIN TRANSACTION');
    let id;
    let committed = false;
    try {
      run(this.db, `INSERT INTO pdf_payments (
        company_name, document_number, payment_method, amount_cents, due_date,
        pdf_path, pdf_sha256, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [companyName, documentNumber, paymentMethod, amountCents, dueDate, pdfPath, pdfSha256, new Date().toISOString()]);
      id = this.db.exec('SELECT last_insert_rowid() AS id')[0].values[0][0];
      if (learnedLayoutSignature) {
        const stored = this.getSetting('learned_payment_pdf_layouts');
        const layouts = stored ? JSON.parse(stored) : [];
        if (!Array.isArray(layouts) || layouts.some(layout => typeof layout !== 'string')) {
          throw new Error('A lista local de formatos de PDF aprendidos está inválida.');
        }
        if (!layouts.includes(learnedLayoutSignature)) layouts.push(learnedLayoutSignature);
        run(this.db, `INSERT INTO app_settings (setting_key, setting_value) VALUES (?, ?)
          ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value`,
        ['learned_payment_pdf_layouts', JSON.stringify(layouts.slice(-200))]);
      }
      this.db.run('COMMIT');
      committed = true;
    } catch (error) {
      if (!committed) this.db.run('ROLLBACK');
      throw error;
    }
    this.save();
    return id;
  }

  hasPdfPaymentHash(pdfSha256) {
    return Boolean(queryAll(this.db,
      'SELECT id FROM pdf_payments WHERE pdf_sha256 = ?', [pdfSha256])[0]);
  }

  getPdfPaymentPath(paymentId) {
    const id = Number(paymentId);
    if (!Number.isSafeInteger(id) || id > -PDF_PAYMENT_ID_OFFSET) {
      throw new Error('Identificador de boleto em PDF inválido.');
    }
    const pdfId = -id - PDF_PAYMENT_ID_OFFSET;
    const payment = queryAll(this.db,
      'SELECT pdf_path FROM pdf_payments WHERE id = ? AND is_deleted = 0', [pdfId])[0];
    if (!payment) throw new Error('Arquivo PDF do boleto não encontrado.');
    return payment.pdf_path;
  }

  saveInvoice(invoice, { replaceImportedDetails = false, replaceManualDetails = false } = {}) {
    const now = new Date().toISOString();
    const accessKey = String(invoice.accessKey || '').replace(/^NFe/i, '').trim();
    if (!/^\d{44}$/.test(accessKey)) {
      throw new Error('A chave de acesso deve conter exatamente 44 dígitos.');
    }
    const existing = queryAll(this.db, 'SELECT * FROM invoices WHERE access_key = ?', [accessKey])[0];
    const sourceType = invoice.sourceType || (existing && existing.source_type) || 'manual';
    const manualFields = new Set(queryAll(this.db,
      'SELECT field_name FROM manual_invoice_fields WHERE access_key = ?', [accessKey]).map(row => row.field_name));
    const merge = (incoming, previous) => incoming === undefined || incoming === null || incoming === ''
      ? (previous ?? '')
      : incoming;
    const mergeField = (name, incoming, previous) => sourceType !== 'manual' && manualFields.has(name)
      ? (previous ?? '')
      : merge(incoming, previous);
    const merged = {
      issuerName: mergeField('issuerName', invoice.issuerName, existing && existing.issuer_name),
      issuerTaxId: mergeField('issuerTaxId', invoice.issuerTaxId, existing && existing.issuer_tax_id),
      recipientName: mergeField('recipientName', invoice.recipientName, existing && existing.recipient_name),
      invoiceNumber: mergeField('invoiceNumber', invoice.invoiceNumber, existing && existing.invoice_number),
      issueDate: mergeField('issueDate', invoice.issueDate, existing && existing.issue_date),
      totalCents: sourceType !== 'manual' && manualFields.has('totalCents')
        ? ((existing && existing.total_cents) || 0)
        : (invoice.totalCents === undefined
          ? ((existing && existing.total_cents) || 0)
          : Number(invoice.totalCents || 0)),
      xmlPath: merge(invoice.xmlPath, existing && existing.xml_path)
    };

    this.db.run('BEGIN TRANSACTION');
    try {
      run(this.db, `
        INSERT INTO invoices (access_key, issuer_name, issuer_tax_id, recipient_name, invoice_number, issue_date, total_cents, source_type, xml_path, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(access_key) DO UPDATE SET
          issuer_name = excluded.issuer_name, issuer_tax_id = excluded.issuer_tax_id,
          recipient_name = excluded.recipient_name, invoice_number = excluded.invoice_number,
          issue_date = excluded.issue_date, total_cents = excluded.total_cents,
          source_type = CASE WHEN invoices.source_type = 'manual' AND excluded.source_type != 'manual' THEN excluded.source_type ELSE invoices.source_type END,
          xml_path = excluded.xml_path, updated_at = excluded.updated_at
      `, [accessKey, merged.issuerName, merged.issuerTaxId, merged.recipientName, merged.invoiceNumber,
        merged.issueDate, merged.totalCents, sourceType, merged.xmlPath, now, now]);

      if (sourceType === 'manual') {
        for (const [name, incoming] of Object.entries({
          issuerName: invoice.issuerName,
          issuerTaxId: invoice.issuerTaxId,
          recipientName: invoice.recipientName,
          invoiceNumber: invoice.invoiceNumber,
          issueDate: invoice.issueDate,
          totalCents: invoice.totalCents
        })) {
          if (incoming !== undefined && incoming !== null && incoming !== '') {
            run(this.db, 'INSERT OR IGNORE INTO manual_invoice_fields (access_key, field_name) VALUES (?, ?)', [accessKey, name]);
          }
        }
      }

      if (replaceImportedDetails && invoice.items) {
        run(this.db, replaceManualDetails
          ? 'DELETE FROM invoice_items WHERE access_key = ?'
          : "DELETE FROM invoice_items WHERE access_key = ? AND source_type != 'manual'", [accessKey]);
        for (const [index, item] of invoice.items.entries()) {
          const conflictAction = replaceManualDetails ? 'REPLACE' : 'IGNORE';
          run(this.db, `INSERT OR ${conflictAction} INTO invoice_items (access_key, item_number, product_code, description, quantity, unit, total_cents, source_type)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [accessKey, Number(item.item_number || item.itemNumber || index + 1),
            item.product_code || item.productCode || '', item.description || '',
            Number(item.quantity || 0), item.unit || '',
            Number(item.total_cents ?? item.totalCents ?? 0),
            invoice.sourceType === 'manual' ? 'manual' : 'xml']);
        }
      } else if (invoice.items && invoice.items.length) {
        for (const [index, item] of invoice.items.entries()) {
          run(this.db, `INSERT OR IGNORE INTO invoice_items (access_key, item_number, product_code, description, quantity, unit, total_cents, source_type)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [accessKey, Number(item.item_number || item.itemNumber || index + 1),
            item.product_code || item.productCode || '', item.description || '',
            Number(item.quantity || 0), item.unit || '',
            Number(item.total_cents ?? item.totalCents ?? 0),
            invoice.sourceType === 'manual' ? 'manual' : 'xml']);
        }
      }
      if (invoice.payments && (replaceImportedDetails || !existing)) {
        const printedByPayment = new Map();
        const payTodayByPayment = new Map();
        const inTabByPayment = new Map();
        let allPreviousInTab = false;
        if (replaceImportedDetails) {
          const previousPayments = queryAll(this.db, `SELECT payment_method, amount_cents, installment_number,
            due_date, is_printed, pay_today, in_payments_tab FROM invoice_payments WHERE access_key = ? AND is_deleted = 0`, [accessKey]);
          allPreviousInTab = previousPayments.length > 0 &&
            previousPayments.every(payment => Number(payment.in_payments_tab) === 1);
          for (const payment of previousPayments) {
            const identity = JSON.stringify([
              payment.payment_method, Number(payment.amount_cents),
              payment.installment_number, payment.due_date
            ]);
            const printedValues = printedByPayment.get(identity) || [];
            printedValues.push(Number(payment.is_printed));
            printedByPayment.set(identity, printedValues);
            const selectedValues = payTodayByPayment.get(identity) || [];
            selectedValues.push(Number(payment.pay_today));
            payTodayByPayment.set(identity, selectedValues);
            const inTabValues = inTabByPayment.get(identity) || [];
            inTabValues.push(Number(payment.in_payments_tab));
            inTabByPayment.set(identity, inTabValues);
          }
        }
        if (replaceImportedDetails) run(this.db, replaceManualDetails
          ? 'DELETE FROM invoice_payments WHERE access_key = ?'
          : "DELETE FROM invoice_payments WHERE access_key = ? AND source_type != 'manual' AND is_deleted = 0", [accessKey]);
        for (const payment of invoice.payments) {
          const paymentMethod = payment.payment_method || payment.paymentMethod || '';
          const amountCents = Number(payment.amount_cents ?? payment.amountCents ?? 0);
          const installmentNumber = payment.installment_number || payment.installmentNumber || '';
          const dueDate = payment.due_date || payment.dueDate || '';
          const excluded = queryAll(this.db, `SELECT id FROM invoice_payments
            WHERE access_key = ? AND is_deleted = 1 AND payment_method = ?
              AND amount_cents = ? AND installment_number = ? AND due_date = ? LIMIT 1`,
          [accessKey, paymentMethod, amountCents, installmentNumber, dueDate])[0];
          if (excluded) continue;
          const identity = JSON.stringify([paymentMethod, amountCents, installmentNumber, dueDate]);
          const printedValues = printedByPayment.get(identity) || [];
          const isPrinted = Number(payment.is_printed ?? payment.isPrinted ?? printedValues.shift() ?? 0) ? 1 : 0;
          const selectedValues = payTodayByPayment.get(identity) || [];
          const payToday = Number(payment.pay_today ?? payment.payToday ?? selectedValues.shift() ?? 0) ? 1 : 0;
          // Parcela já exibida continua exibida; nota antiga editada por inteiro mantém o histórico.
          const inTabValues = inTabByPayment.get(identity) || [];
          const inPaymentsTab = Number(payment.in_payments_tab ?? payment.inPaymentsTab ??
            inTabValues.shift() ?? (allPreviousInTab ? 1 : 0)) ? 1 : 0;
          run(this.db, `INSERT INTO invoice_payments (access_key, payment_method, amount_cents, installment_number, due_date, paid_date, source_type, is_printed, pay_today, in_payments_tab)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [accessKey, paymentMethod, amountCents, installmentNumber, dueDate,
            payment.paid_date || payment.paidDate || '',
            invoice.sourceType === 'manual' ? 'manual' : 'xml', isPrinted, payToday, inPaymentsTab]);
        }
      }
      this.db.run('COMMIT');
      this.save();
      return accessKey;
    } catch (error) {
      this.db.run('ROLLBACK');
      throw error;
    }
  }

  addAttachment(accessKey, filePath, originalName) {
    run(this.db, `INSERT INTO invoice_attachments (access_key, file_path, original_name, created_at)
      VALUES (?, ?, ?, ?)`, [accessKey, filePath, originalName, new Date().toISOString()]);
    this.save();
  }

  listSuppliers() {
    const suppliers = queryAll(this.db, `
      SELECT issuer_name, issuer_tax_id, COUNT(*) AS invoice_count,
        SUM(total_cents) AS total_cents, MAX(issue_date) AS last_date
      FROM invoices WHERE issuer_name != ''
      GROUP BY issuer_tax_id, issuer_name
    `).map(row => ({
      issuerName: row.issuer_name, issuerTaxId: row.issuer_tax_id,
      invoiceCount: Number(row.invoice_count), totalCents: Number(row.total_cents), lastDate: row.last_date || ''
    }));
    const logos = {};
    queryAll(this.db, "SELECT setting_key, setting_value FROM app_settings WHERE setting_key LIKE 'supplier_logo:%'")
      .forEach(row => { logos[row.setting_key.slice('supplier_logo:'.length)] = row.setting_value; });
    return { suppliers, logos };
  }

  setSupplierLogo(key, dataUrl) {
    const supplierKey = String(key || '');
    if (!/^[A-Z0-9 ]{1,200}$/.test(supplierKey)) throw new Error('Fornecedor inválido.');
    if (!dataUrl) {
      run(this.db, 'DELETE FROM app_settings WHERE setting_key = ?', [`supplier_logo:${supplierKey}`]);
      this.save();
      return;
    }
    const value = String(dataUrl);
    if (!value.startsWith('data:image/png;base64,') || value.length > 600000) throw new Error('Imagem de logo inválida ou muito grande.');
    this.setSetting(`supplier_logo:${supplierKey}`, value);
  }

  getRevenue() {
    return {
      daily: queryAll(this.db, 'SELECT day, cash_cents, card_cents FROM revenue_daily ORDER BY day'),
      monthly: queryAll(this.db, 'SELECT * FROM revenue_monthly ORDER BY month'),
      // Mesmo critério do gráfico "Valores pagos por mês": mês do vencimento (sem vencimento: emissão da nota).
      // Despesa avulsa (sem PDF) entra em "Outros".
      payments: queryAll(this.db, `
        SELECT month,
          SUM(CASE WHEN expense = 0 THEN amount_cents ELSE 0 END) AS boleto_cents,
          SUM(CASE WHEN expense = 1 THEN amount_cents ELSE 0 END) AS expense_cents
        FROM (
          SELECT substr(CASE WHEN length(payment.due_date) = 0 THEN invoice.issue_date ELSE payment.due_date END, 1, 7) AS month,
            payment.amount_cents, 0 AS expense
          FROM invoice_payments AS payment JOIN invoices AS invoice ON invoice.access_key = payment.access_key
          WHERE payment.is_deleted = 0 AND payment.in_payments_tab = 1 AND payment.paid_date != ''
          UNION ALL
          SELECT substr(due_date, 1, 7), amount_cents, 0 FROM dda_payments
          WHERE reconciliation_status IN ('added', 'review') AND paid_date != ''
          UNION ALL
          SELECT substr(due_date, 1, 7), amount_cents, CASE WHEN pdf_path = '' THEN 1 ELSE 0 END FROM pdf_payments
          WHERE is_deleted = 0 AND paid_date != ''
        )
        GROUP BY month
      `)
    };
  }

  checkRevenueValue(value) {
    if (value !== null && !(Number.isSafeInteger(value) && value >= 0)) throw new Error('Valor inválido.');
  }

  setRevenueDay(day, cashCents, cardCents) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(day))) throw new Error('Data inválida.');
    this.checkRevenueValue(cashCents);
    this.checkRevenueValue(cardCents);
    if (cashCents === null && cardCents === null) run(this.db, 'DELETE FROM revenue_daily WHERE day = ?', [day]);
    else run(this.db, 'INSERT OR REPLACE INTO revenue_daily (day, cash_cents, card_cents) VALUES (?, ?, ?)', [day, cashCents, cardCents]);
    this.save();
  }

  setRevenueOther(month, otherCents) {
    if (!/^\d{4}-\d{2}$/.test(String(month))) throw new Error('Mês inválido.');
    this.checkRevenueValue(otherCents);
    // A partir de dez/2026 o valor digitado fica separado do que veio da planilha.
    const column = month >= '2026-12' ? 'extra_cents' : 'other_cents';
    run(this.db, `INSERT INTO revenue_monthly (month, ${column}) VALUES (?, ?)
      ON CONFLICT(month) DO UPDATE SET ${column} = excluded.${column}`, [month, otherCents]);
    this.save();
  }

  // Só preenche o que está vazio: o que foi digitado no app nunca é sobrescrito.
  importRevenue({ daily, monthly }) {
    const before = queryAll(this.db, 'SELECT COUNT(*) AS total FROM revenue_daily')[0].total;
    for (const row of daily) {
      run(this.db, 'INSERT OR IGNORE INTO revenue_daily (day, cash_cents, card_cents) VALUES (?, ?, ?)',
        [row.day, row.cash_cents, row.card_cents]);
    }
    for (const row of monthly) {
      run(this.db, `INSERT INTO revenue_monthly (month, cash_cents, card_cents, boleto_cents, other_cents)
        VALUES (?, ?, ?, ?, ?) ON CONFLICT(month) DO UPDATE SET
          cash_cents = COALESCE(cash_cents, excluded.cash_cents),
          card_cents = COALESCE(card_cents, excluded.card_cents),
          boleto_cents = COALESCE(boleto_cents, excluded.boleto_cents),
          other_cents = COALESCE(other_cents, excluded.other_cents)`,
        [row.month, row.cash_cents, row.card_cents, row.boleto_cents, row.other_cents]);
    }
    this.save();
    return { days: queryAll(this.db, 'SELECT COUNT(*) AS total FROM revenue_daily')[0].total - before, months: monthly.length };
  }

  getSetting(key) {
    const row = queryAll(this.db, 'SELECT setting_value FROM app_settings WHERE setting_key = ?', [key])[0];
    return row && row.setting_value;
  }

  setSetting(key, value) {
    run(this.db, `INSERT INTO app_settings (setting_key, setting_value) VALUES (?, ?)
      ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value`, [key, String(value)]);
    this.save();
  }

  hasLearnedPaymentPdfLayout(signature) {
    const signatureValue = String(signature || '');
    if (!/^[a-f0-9]{64}$/i.test(signatureValue)) throw new Error('Formato de documento inválido.');
    const stored = this.getSetting('learned_payment_pdf_layouts');
    if (!stored) return false;
    let layouts;
    try {
      layouts = JSON.parse(stored);
    } catch (error) {
      throw new Error(`Não foi possível ler os formatos de PDF aprendidos: ${error.message}`);
    }
    if (!Array.isArray(layouts) || layouts.some(layout => typeof layout !== 'string')) {
      throw new Error('A lista local de formatos de PDF aprendidos está inválida.');
    }
    return layouts.includes(signatureValue);
  }

  learnPaymentPdfLayout(signature) {
    const signatureValue = String(signature || '');
    if (!/^[a-f0-9]{64}$/i.test(signatureValue)) throw new Error('Formato de documento inválido.');
    const stored = this.getSetting('learned_payment_pdf_layouts');
    let layouts = [];
    if (stored) {
      try {
        layouts = JSON.parse(stored);
      } catch (error) {
        throw new Error(`Não foi possível ler os formatos de PDF aprendidos: ${error.message}`);
      }
      if (!Array.isArray(layouts) || layouts.some(layout => typeof layout !== 'string')) {
        throw new Error('A lista local de formatos de PDF aprendidos está inválida.');
      }
    }
    if (!layouts.includes(signatureValue)) layouts.push(signatureValue);
    this.setSetting('learned_payment_pdf_layouts', JSON.stringify(layouts.slice(-200)));
  }

  removeSettings(keys) {
    this.db.run('BEGIN TRANSACTION');
    try {
      for (const key of keys) run(this.db, 'DELETE FROM app_settings WHERE setting_key = ?', [key]);
      this.db.run('COMMIT');
      this.save();
    } catch (error) {
      this.db.run('ROLLBACK');
      throw error;
    }
  }

  removeObsoleteSettings() {
    run(this.db, "DELETE FROM app_settings WHERE setting_key != 'repository_path'");
    this.save();
  }

  getRepositoryPath() {
    return this.getSetting('repository_path') || '';
  }

  markRepositoryFile(filePath, fileSize, modifiedAt, status, message = '') {
    const existing = queryAll(this.db, `SELECT status, message FROM repository_imports
      WHERE file_path = ? AND file_size = ? AND modified_at = ?`, [filePath, fileSize, modifiedAt])[0];
    if (existing && existing.status === status && existing.message === String(message).slice(0, 2000)) return;
    run(this.db, `INSERT INTO repository_imports (file_path, file_size, modified_at, status, message, imported_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(file_path) DO UPDATE SET file_size = excluded.file_size,
        modified_at = excluded.modified_at, status = excluded.status,
        message = excluded.message, imported_at = excluded.imported_at`,
    [filePath, fileSize, modifiedAt, status, String(message).slice(0, 2000), new Date().toISOString()]);
    this.save();
  }

  isRepositoryFileProcessed(filePath, fileSize, modifiedAt) {
    const row = queryAll(this.db,
      "SELECT status FROM repository_imports WHERE file_path = ? AND file_size = ? AND modified_at = ?",
      [filePath, fileSize, modifiedAt])[0];
    return Boolean(row && ['importado', 'erro', 'ignorado'].includes(row.status));
  }

  getRepositoryStatus() {
    const rows = queryAll(this.db, `SELECT status, COUNT(*) AS count FROM repository_imports GROUP BY status`);
    const counts = Object.fromEntries(rows.map(row => [row.status, Number(row.count)]));
    const errors = queryAll(this.db, `SELECT file_path, message, imported_at FROM repository_imports
      WHERE status = 'erro' ORDER BY imported_at DESC LIMIT 5`);
    return {
      path: this.getRepositoryPath(),
      imported: counts.importado || 0,
      errors: counts.erro || 0,
      waiting: counts.aguardando || 0,
      skipped: counts.ignorado || 0,
      recentErrors: errors
    };
  }

  getSummary() {
    return queryAll(this.db, `SELECT COUNT(*) AS invoice_count, COALESCE(SUM(total_cents), 0) AS total_cents,
      COUNT(DISTINCT issuer_tax_id) AS issuer_count FROM invoices`)[0];
  }

  getDashboardAnalytics() {
    // Boletos pagos por mês (data de pagamento), com as mesmas fontes da aba Boletos e pagamentos.
    const monthlyRows = queryAll(this.db, `
      SELECT month, SUM(amount_cents) AS total_cents, COUNT(*) AS payment_count
      FROM (
        SELECT substr(CASE WHEN length(payment.due_date) = 0 THEN invoice.issue_date ELSE payment.due_date END, 1, 7) AS month, payment.amount_cents FROM invoice_payments AS payment JOIN invoices AS invoice ON invoice.access_key = payment.access_key WHERE payment.is_deleted = 0 AND payment.in_payments_tab = 1 AND payment.paid_date != ''
        UNION ALL
        SELECT substr(due_date, 1, 7) AS month, amount_cents
        FROM dda_payments
        WHERE reconciliation_status IN ('added', 'review') AND paid_date != ''
        UNION ALL
        SELECT substr(due_date, 1, 7) AS month, amount_cents
        FROM pdf_payments
        WHERE is_deleted = 0 AND paid_date != ''
      )
      WHERE month >= strftime('%Y-%m', 'now', 'start of month', '-11 months')
      GROUP BY month
      ORDER BY month
    `);
    const monthly = new Map(monthlyRows.map(row => [row.month, row]));
    const months = [];
    const now = new Date();
    for (let offset = 11; offset >= 0; offset--) {
      const date = new Date(now.getFullYear(), now.getMonth() - offset, 1);
      const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
      const row = monthly.get(key);
      months.push({
        month: key,
        label: new Intl.DateTimeFormat('pt-BR', { month: 'short' }).format(date).replace('.', ''),
        totalCents: row ? Number(row.total_cents) : 0,
        paymentCount: row ? Number(row.payment_count) : 0
      });
    }
    const today = new Date().toISOString().slice(0, 10);
    const nextMonth = new Date();
    nextMonth.setDate(nextMonth.getDate() + 30);
    const due = queryAll(this.db, `
      SELECT COUNT(*) AS count, COALESCE(SUM(amount_cents), 0) AS total_cents
      FROM invoice_payments
      WHERE is_deleted = 0 AND due_date >= ? AND due_date <= ? AND paid_date = ''
    `, [today, nextMonth.toISOString().slice(0, 10)])[0];
    const ddaDue = queryAll(this.db, `
      SELECT COUNT(*) AS count, COALESCE(SUM(amount_cents), 0) AS total_cents
      FROM dda_payments
      WHERE reconciliation_status = 'added' AND paid_date = ''
        AND due_date >= ? AND due_date <= ?
    `, [today, nextMonth.toISOString().slice(0, 10)])[0];
    const pdfDue = queryAll(this.db, `
      SELECT COUNT(*) AS count, COALESCE(SUM(amount_cents), 0) AS total_cents
      FROM pdf_payments WHERE is_deleted = 0 AND paid_date = ''
        AND due_date >= ? AND due_date <= ?
    `, [today, nextMonth.toISOString().slice(0, 10)])[0];
    const overdue = queryAll(this.db, `
      SELECT COUNT(*) AS count, COALESCE(SUM(amount_cents), 0) AS total_cents
      FROM invoice_payments
      WHERE is_deleted = 0 AND due_date != '' AND due_date < ? AND paid_date = ''
    `, [today])[0];
    const ddaOverdue = queryAll(this.db, `
      SELECT COUNT(*) AS count, COALESCE(SUM(amount_cents), 0) AS total_cents
      FROM dda_payments
      WHERE reconciliation_status = 'added' AND paid_date = ''
        AND due_date != '' AND due_date < ?
    `, [today])[0];
    const pdfOverdue = queryAll(this.db, `
      SELECT COUNT(*) AS count, COALESCE(SUM(amount_cents), 0) AS total_cents
      FROM pdf_payments WHERE is_deleted = 0 AND paid_date = ''
        AND due_date != '' AND due_date < ?
    `, [today])[0];
    const byIssuer = queryAll(this.db, `
      SELECT issuer_name AS label, SUM(total_cents) AS total_cents, COUNT(*) AS invoice_count
      FROM invoices WHERE issuer_name != ''
      GROUP BY issuer_tax_id, issuer_name ORDER BY total_cents DESC LIMIT 5
    `).map(row => ({ label: row.label, totalCents: Number(row.total_cents), invoiceCount: Number(row.invoice_count) }));
    const byPayment = queryAll(this.db, `
      SELECT payment_method AS label, SUM(amount_cents) AS total_cents, COUNT(*) AS payment_count
      FROM invoice_payments WHERE is_deleted = 0
      GROUP BY payment_method ORDER BY total_cents DESC LIMIT 6
    `).map(row => ({ label: row.label, totalCents: Number(row.total_cents), paymentCount: Number(row.payment_count) }));
    const pdfByPayment = queryAll(this.db, `
      SELECT payment_method AS label, SUM(amount_cents) AS total_cents, COUNT(*) AS payment_count
      FROM pdf_payments WHERE is_deleted = 0
      GROUP BY payment_method
    `);
    for (const row of pdfByPayment) {
      const existing = byPayment.find(payment => payment.label === row.label);
      if (existing) {
        existing.totalCents += Number(row.total_cents);
        existing.paymentCount += Number(row.payment_count);
      } else {
        byPayment.push({
          label: row.label,
          totalCents: Number(row.total_cents),
          paymentCount: Number(row.payment_count)
        });
      }
    }
    byPayment.sort((first, second) => second.totalCents - first.totalCents);
    const topProducts = queryAll(this.db, `
      SELECT description AS label, SUM(invoice_items.total_cents) AS total_cents, SUM(invoice_items.quantity) AS quantity,
        COUNT(DISTINCT invoice_items.access_key) AS invoice_count
      FROM invoice_items JOIN invoices USING (access_key)
      WHERE description != ''
      GROUP BY description ORDER BY quantity DESC, total_cents DESC LIMIT 5
    `).map(row => ({ label: row.label, totalCents: Number(row.total_cents), quantity: Number(row.quantity), invoiceCount: Number(row.invoice_count) }));
    return {
      months,
      dueSoon: {
        count: Number(due.count) + Number(ddaDue.count),
        totalCents: Number(due.total_cents) + Number(ddaDue.total_cents) + Number(pdfDue.total_cents)
      },
      overdue: {
        count: Number(overdue.count) + Number(ddaOverdue.count),
        totalCents: Number(overdue.total_cents) + Number(ddaOverdue.total_cents) + Number(pdfOverdue.total_cents)
      },
      byIssuer,
      byPayment,
      topProducts
    };
  }

  exportBackup(destination) {
    this.save();
    fs.mkdirSync(destination);
    fs.copyFileSync(this.filePath, path.join(destination, 'notas.sqlite'));
    const attachments = path.join(path.dirname(this.filePath), 'anexos');
    if (fs.existsSync(attachments)) {
      fs.cpSync(attachments, path.join(destination, 'anexos'), { recursive: true, errorOnExist: true });
    }
    fs.writeFileSync(path.join(destination, 'LEIA-ME.txt'),
      'Backup do Gestor de NF-e. Contém a base SQLite e a pasta anexos. Para restaurar, feche o aplicativo e substitua notas.sqlite e anexos na pasta de dados do usuário.\n',
      'utf8');
  }

  close() {
    if (this.db) this.db.close();
  }
}

module.exports = { InvoiceDatabase };
