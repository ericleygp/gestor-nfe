const $ = selector => document.querySelector(selector);
const invoiceDialog = $('#invoiceDialog');
let currentInvoice = null;
let invoices = [];
let payments = [];
let pendingPaymentReviewToken = '';

function money(cents) {
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format((Number(cents) || 0) / 100);
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[char]);
}

function datePt(value) {
  if (!value) return '—';
  const date = new Date(`${value.slice(0, 10)}T00:00:00`);
  return Number.isNaN(date.valueOf()) ? escapeHtml(value) : new Intl.DateTimeFormat('pt-BR').format(date);
}

function paymentLabel(value) {
  const methods = {
    '01': 'Dinheiro', '02': 'Cheque', '03': 'Cartão crédito', '04': 'Cartão débito',
    '05': 'Crédito loja', '10': 'Vale alimentação', '11': 'Vale refeição', '12': 'Vale presente',
    '13': 'Vale combustível', '14': 'Duplicata mercantil', '15': 'Boleto', '16': 'Depósito', '17': 'PIX',
    '18': 'Transferência', '19': 'Fidelidade', '90': 'Sem pagamento', '99': 'Outros'
  };
  return methods[value] || value || 'Pagamento';
}

function isBoletoPayment(payment) {
  const method = String(payment.payment_method || '').toLocaleLowerCase('pt-BR');
  return payment.origin === 'expense' || payment.origin === 'dda' || payment.origin === 'pdf' || ['14', '15'].includes(method) || /(boleto|duplicata)/i.test(method);
}

function isPrintableBoleto(payment) {
  const method = String(payment.payment_method || '').toLocaleLowerCase('pt-BR');
  return payment.origin === 'dda' || payment.origin === 'pdf' || ['14', '15'].includes(method) || /(boleto|duplicata)/i.test(method);
}

function toast(message, error = false) {
  const element = $('#toast');
  element.textContent = message;
  element.className = `toast show${error ? ' error' : ''}`;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => element.className = 'toast', 3800);
}

function renderInvoice(invoice) {
  const products = invoice.items.length
    ? invoice.items.slice(0, 3).map(item => `<div>${escapeHtml(item.description)} <span class="muted">(${Number(item.quantity || 0)} ${escapeHtml(item.unit || '')} · ${money(item.total_cents)})</span></div>`).join('')
    : '<span class="muted">Produtos não disponíveis</span>';
  const payments = invoice.payments.length
    ? invoice.payments.slice(0, 3).map(payment => {
      const dateText = payment.paid_date
        ? `Pago em ${datePt(payment.paid_date)}`
        : (payment.due_date ? `Vence ${datePt(payment.due_date)}` : 'Data não informada');
      return `<div>${escapeHtml(paymentLabel(payment.payment_method))} · ${money(payment.amount_cents)} <span class="${payment.paid_date ? 'paid' : 'unpaid'}">(${dateText})</span></div>`;
    }).join('')
    : '<span class="muted">Pagamento não informado</span>';
  const boletos = invoice.payments.filter(isBoletoPayment);
  const allInTab = boletos.length > 0 && boletos.every(payment => Number(payment.in_payments_tab) === 1);
  const tabButton = boletos.length
    ? `<div><button type="button" class="payment-toggle" data-invoice-tab="${escapeHtml(invoice.accessKey)}" data-in-tab="${allInTab ? '0' : '1'}" title="${allInTab ? 'Tirar os boletos desta nota da aba Boletos' : 'Mostrar os boletos desta nota na aba Boletos e pagamentos'}">${allInTab ? '✓ Na aba Boletos · remover' : '+ Colocar na aba Boletos'}</button></div>`
    : '';
  return `<tr data-key="${escapeHtml(invoice.accessKey)}">
    <td><div class="invoice-title">NF-e ${escapeHtml(invoice.invoiceNumber || '—')} · ${escapeHtml(invoice.issuerName || 'Emitente não informado')}</div>
      <div class="invoice-sub">${invoice.recipientName ? `Destinatário: ${escapeHtml(invoice.recipientName)}<br>` : ''}${escapeHtml(invoice.accessKey)}</div></td>
    <td>${datePt(invoice.issueDate)}</td><td class="product-lines">${products}</td>
    <td class="payment-lines">${payments}${invoice.payments.length > 3 ? `<div class="muted">+ ${invoice.payments.length - 3} parcela(s)</div>` : ''}${tabButton}</td>
    <td class="align-right amount">${money(invoice.totalCents)}</td></tr>`;
}

async function refresh() {
  invoices = await window.gestorNfe.listInvoices($('#searchInput').value);
  $('#invoiceRows').innerHTML = invoices.map(renderInvoice).join('');
  $('#emptyState').style.display = invoices.length ? 'none' : 'block';
  $('#invoiceRows').parentElement.style.display = invoices.length ? 'table' : 'none';
  const summary = await window.gestorNfe.getSummary();
  $('#invoiceCount').textContent = Number(summary.invoice_count).toLocaleString('pt-BR');
  $('#invoiceValue').textContent = money(summary.total_cents);
  const analytics = await window.gestorNfe.getDashboardAnalytics();
  $('#dueSoonValue').textContent = money(analytics.dueSoon.totalCents + analytics.overdue.totalCents);
  $('#dueSoonCount').textContent = `${analytics.overdue.count} atrasado(s) · ${analytics.dueSoon.count} vencem em até 30 dias`;
  renderDashboard(analytics);
  await refreshPayments();
}

async function refreshPayments() {
  payments = await window.gestorNfe.listPayments();
  populatePaymentMethodFilter();
  const statusFilter = $('#paymentStatusFilter').value;
  const methodFilter = $('#paymentMethodFilter').value;
  const search = $('#paymentSearch').value.trim().toLocaleLowerCase('pt-BR');
  const dueDateFrom = $('#paymentDueDateFrom').value;
  const dueDateTo = $('#paymentDueDateTo').value;
  const filteredPayments = payments.filter(payment => {
    const isPaid = Boolean(payment.paid_date);
    const hasDueDate = Boolean(payment.due_date);
    const needsReview = payment.origin === 'dda' && payment.reconciliation_status === 'review';
    const matchesStatus = statusFilter === 'all' ||
      (statusFilter === 'paid' && isPaid) ||
      (statusFilter === 'pending' && !isPaid && hasDueDate) ||
      (statusFilter === 'undated' && !isPaid && !hasDueDate);
    const matchesMethod = methodFilter === 'all' || payment.payment_method === methodFilter;
    const matchesDueDate = (!dueDateFrom && !dueDateTo) ||
      (hasDueDate && (!dueDateFrom || payment.due_date >= dueDateFrom) &&
        (!dueDateTo || payment.due_date <= dueDateTo));
    const searchText = `${payment.issuer_name} ${payment.invoice_number} ${payment.access_key} ${payment.payment_method}`.toLocaleLowerCase('pt-BR');
    return matchesStatus && matchesMethod && matchesDueDate && (!search || searchText.includes(search));
  });
  const paid = payments.filter(payment => payment.paid_date);
  const pending = payments.filter(payment => !payment.paid_date && payment.due_date &&
    !(payment.origin === 'dda' && payment.reconciliation_status === 'review'));
  const undated = payments.filter(payment => !payment.paid_date && !payment.due_date);
  $('#pendingPaymentsTotal').textContent = money(pending.reduce((total, item) => total + item.amount_cents, 0));
  $('#pendingPaymentsCount').textContent = `${pending.length} pagamento(s)`;
  $('#paidPaymentsTotal').textContent = money(paid.reduce((total, item) => total + item.amount_cents, 0));
  $('#paidPaymentsCount').textContent = `${paid.length} pagamento(s)`;
  $('#undatedPaymentsTotal').textContent = money(undated.reduce((total, item) => total + item.amount_cents, 0));
  $('#undatedPaymentsCount').textContent = `${undated.length} sem vencimento no XML`;
  const payToday = payments.filter(payment => payment.pay_today && !payment.paid_date);
  $('#payTodayTotal').textContent = money(payToday.reduce((total, item) => total + item.amount_cents, 0));
  $('#payTodayCount').textContent = `${payToday.length} boleto(s) selecionado(s) · todos os resultados`;
  $('#paymentRows').innerHTML = filteredPayments.map(renderPayment).join('');
  $('#paymentsEmptyState').style.display = filteredPayments.length ? 'none' : 'block';
  $('#paymentRows').closest('table').style.display = filteredPayments.length ? 'table' : 'none';
}

function populatePaymentMethodFilter() {
  const select = $('#paymentMethodFilter');
  const selectedMethod = select.value;
  const methods = [...new Set(payments.map(payment => payment.payment_method).filter(Boolean))]
    .sort((first, second) => paymentLabel(first).localeCompare(paymentLabel(second), 'pt-BR'));
  select.innerHTML = '<option value="all">Todas as formas</option>' +
    methods.map(method => `<option value="${escapeHtml(method)}">${escapeHtml(paymentLabel(method))}</option>`).join('');
  select.value = methods.includes(selectedMethod) ? selectedMethod : 'all';
}

function renderPayment(payment) {
  const isPaid = Boolean(payment.paid_date);
  const hasDueDate = Boolean(payment.due_date);
  const needsReview = payment.origin === 'dda' && payment.reconciliation_status === 'review';
  const invoiceTitle = (payment.origin === 'pdf' || payment.origin === 'expense')
    ? payment.issuer_name
    : `NF-e ${payment.invoice_number || '—'} · ${payment.issuer_name || 'Emitente não informado'}`;
  const installment = payment.installment_number ? ` · Parcela ${payment.installment_number}` : '';
  const status = isPaid ? 'Pago' : (needsReview ? 'Revisar conciliação' :
    (hasDueDate ? 'Pendente' : 'Vencimento não informado'));
  const statusClass = isPaid ? 'paid' : (needsReview ? 'undated' : (hasDueDate ? 'pending' : 'undated'));
  const action = `<button class="payment-toggle ${isPaid ? 'undo' : ''}" type="button" data-payment-id="${payment.id}" data-paid="${isPaid}" aria-label="${isPaid ? 'Desfazer pagamento' : 'Marcar pagamento como pago'}">${isPaid ? 'Desfazer' : 'Marcar pago'}</button>`;
  const deleteAction = isBoletoPayment(payment)
    ? `<button class="payment-delete" type="button" data-delete-payment-id="${payment.id}" aria-label="Excluir documento de pagamento">Excluir</button>`
    : '';
  const printedFlag = isPrintableBoleto(payment)
    ? `<label class="printed-flag"><input type="checkbox" data-printed-payment-id="${payment.id}" ${payment.is_printed ? 'checked' : ''} aria-label="${payment.is_printed ? 'Boleto impresso' : 'Boleto ainda não impresso'}"><span>${payment.is_printed ? 'Sim' : 'Não'}</span></label>`
    : '<span class="muted">—</span>';
  const canSelectForToday = isPrintableBoleto(payment) || payment.origin === 'expense';
  const payTodayFlag = canSelectForToday
    ? `<label class="printed-flag"><input type="checkbox" data-pay-today-payment-id="${payment.id}" ${payment.pay_today && !isPaid ? 'checked' : ''} ${isPaid ? 'disabled' : ''} aria-label="${payment.pay_today && !isPaid ? 'Remover da seleção para pagar hoje' : 'Selecionar para pagar hoje'}"><span>${payment.pay_today && !isPaid ? 'Sim' : 'Não'}</span></label>`
    : '<span class="muted">—</span>';
  const secondary = payment.origin === 'expense'
    ? (payment.document_number ? escapeHtml(payment.document_number) : 'Despesa avulsa')
    : payment.origin === 'pdf'
    ? `${payment.document_number ? `Doc. ${escapeHtml(payment.document_number)} · ` : ''}PDF anexado`
    : payment.origin === 'dda'
    ? `${payment.document_number ? `Doc. ${escapeHtml(payment.document_number)}` : 'Conta DDA'}${payment.bank_name ? ` · ${escapeHtml(payment.bank_name)}` : ''}${payment.limit_date ? ` · Limite ${datePt(payment.limit_date)}` : ''}`
    : escapeHtml(payment.access_key);
  const openPdfAction = payment.origin === 'pdf'
    ? `<button class="payment-open-pdf" type="button" data-open-payment-pdf="${payment.id}">Abrir PDF</button>`
    : '';
  return `<tr class="payment-row" data-payment-key="${escapeHtml(payment.access_key)}">
    <td class="payment-date">${hasDueDate ? datePt(payment.due_date) : 'Não informado'}</td>
    <td><div class="invoice-title">${escapeHtml(payment.origin === 'dda' ? payment.issuer_name : invoiceTitle)}</div><div class="invoice-sub">${secondary}</div></td>
    <td>${escapeHtml(paymentLabel(payment.payment_method))}${escapeHtml(installment)}</td>
    <td>${payTodayFlag}</td>
    <td>${printedFlag}</td>
    <td class="align-right amount">${money(payment.amount_cents)}</td>
    <td>${isPaid ? datePt(payment.paid_date) : '—'}</td>
    <td><span class="payment-status ${statusClass}">${status}</span></td>
    <td><div class="payment-actions">${openPdfAction}${action}${deleteAction}</div></td>
  </tr>`;
}

let monthlyZoom = 12;
let lastAnalytics = null;
let monthlyOffset = 0;

function renderDashboard(analytics) {
  lastAnalytics = analytics;
  $('#monthlyZoomLabel').textContent = `${Math.min(monthlyZoom, analytics.months.length)} meses · roda do mouse = zoom · duplo clique = tudo`;
  const totalMonths = analytics.months.length;
  const zoomSize = Math.min(monthlyZoom, totalMonths);
  const maxOffset = Math.max(0, totalMonths - zoomSize);
  monthlyOffset = Math.min(monthlyOffset, maxOffset);
  const endIndex = totalMonths - monthlyOffset;
  const visibleMonths = analytics.months.slice(endIndex - zoomSize, endIndex);
  const scroll = $('#monthlyScroll');
  scroll.max = maxOffset;
  scroll.value = maxOffset - monthlyOffset;
  scroll.disabled = maxOffset === 0;
  const maxMonth = Math.max(1, ...visibleMonths.map(item => item.totalCents));
  $('#monthlyChart').innerHTML = visibleMonths.map(item => `
    <div class="month-column" title="${escapeHtml(item.paymentCount)} pagamento(s)">
      <span class="month-value">${item.totalCents ? escapeHtml(money(item.totalCents)) : '—'}</span>
      <div class="month-track"><div class="month-bar" style="height:${Math.max(2, item.totalCents / maxMonth * 100)}%"></div></div>
      <span class="month-label">${escapeHtml(item.label)}</span>
    </div>`).join('');
  renderRankList('#issuerChart', analytics.byIssuer, item => money(item.totalCents),
    item => `${item.invoiceCount} NF-e`, item => item.totalCents);
  renderRankList('#paymentChart', analytics.byPayment, item => money(item.totalCents),
    item => paymentLabel(item.label), item => item.totalCents);
  renderRankList('#productChart', analytics.topProducts, item => `${item.quantity} un.`,
    item => money(item.totalCents), item => item.quantity);
}

function renderRankList(selector, items, valueLabel, detailLabel, metric) {
  const maximum = Math.max(1, ...items.map(metric));
  $(selector).innerHTML = items.length ? items.map(item => {
    const value = metric(item);
    return `<div class="rank-item">
      <div class="rank-copy"><strong title="${escapeHtml(item.label)}">${escapeHtml(item.label || 'Não informado')}</strong>
        <span>${escapeHtml(detailLabel(item))}</span></div>
      <span class="rank-value">${escapeHtml(valueLabel(item))}</span>
      <div class="rank-track"><div class="rank-bar" style="width:${Math.max(3, value / maximum * 100)}%"></div></div>
    </div>`;
  }).join('') : '<div class="chart-empty">Importe XMLs para ver esta análise.</div>';
}

function renderRepositoryStatus(status) {
  $('#repositoryPath').textContent = status.path || 'Pasta ainda não configurada';
  $('#repositoryResult').textContent = `${status.imported} importado(s) · ${status.waiting} aguardando NF-e · ${status.skipped} ignorado(s) · ${status.errors} erro(s). Verificação a cada 10 segundos.`;
  $('#repositoryErrors').textContent = status.recentErrors
    .map(error => `${error.file_path.split(/[\\/]/).pop()}: ${error.message}`)
    .join(' | ');
}

async function refreshRepositoryStatus() {
  renderRepositoryStatus(await window.gestorNfe.getRepositoryStatus());
}

function centsFromInput(value) {
  const normalized = String(value || '').trim().replace(/\./g, '').replace(',', '.');
  const number = Number(normalized);
  if (!Number.isFinite(number) || number < 0) throw new Error(`Valor monetário inválido: ${value}`);
  return Math.round(number * 100);
}

function linesFromText(text, kind) {
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  return lines.map(line => {
    const fields = line.split('|').map(field => field.trim());
    if (kind === 'item') {
      if (!fields[0]) throw new Error('Cada produto precisa de uma descrição.');
      return { description: fields[0], quantity: Number(fields[1] || 0), unit: fields[2] || '', totalCents: centsFromInput(fields[3] || '0') };
    }
    return {
      paymentMethod: fields[0] || 'Pagamento',
      amountCents: centsFromInput(fields[1] || '0'),
      dueDate: fields[2] || '',
      paidDate: fields[3] || ''
    };
  });
}

function populateForm(invoice) {
  currentInvoice = invoice;
  $('#dialogTitle').textContent = invoice ? `Editar NF-e ${invoice.invoiceNumber || ''}` : 'Nova nota fiscal';
  $('#invoiceKey').value = invoice?.accessKey || '';
  $('#invoiceIssuer').value = invoice?.issuerName || '';
  $('#invoiceTaxId').value = invoice?.issuerTaxId || '';
  $('#invoiceRecipient').value = invoice?.recipientName || '';
  $('#invoiceNumber').value = invoice?.invoiceNumber || '';
  $('#invoiceDate').value = invoice?.issueDate || '';
  $('#invoiceTotal').value = invoice ? (invoice.totalCents / 100).toFixed(2).replace('.', ',') : '';
  $('#invoiceItems').value = (invoice?.items || []).map(item =>
    `${item.description} | ${item.quantity} | ${item.unit} | ${(item.total_cents / 100).toFixed(2).replace('.', ',')}`).join('\n');
  $('#invoicePayments').value = (invoice?.payments || []).map(payment =>
    `${payment.payment_method} | ${(payment.amount_cents / 100).toFixed(2).replace('.', ',')} | ${payment.due_date || ''} | ${payment.paid_date || ''}`).join('\n');
  $('#attachmentStatus').textContent = invoice?.attachments?.length ? `${invoice.attachments.length} anexo(s) vinculado(s)` : '';
  $('#attachPdf').disabled = !invoice;
  $('#openPdf').disabled = !invoice?.attachments?.length;
  invoiceDialog.showModal();
}

let lastWheel = 0;
$('#monthlyChart').addEventListener('wheel', event => {
  event.preventDefault();
  const now = Date.now();
  if (now - lastWheel < 90) return;
  lastWheel = now;
  const next = Math.min(12, Math.max(3, monthlyZoom + (event.deltaY > 0 ? 1 : -1)));
  if (next === monthlyZoom || !lastAnalytics) return;
  monthlyZoom = next;
  renderDashboard(lastAnalytics);
}, { passive: false });

$('#monthlyScroll').addEventListener('input', event => {
  if (!lastAnalytics) return;
  monthlyOffset = Number(event.target.max) - Number(event.target.value);
  renderDashboard(lastAnalytics);
});

$('#monthlyChart').addEventListener('dblclick', () => {
  if ((monthlyZoom === 12 && monthlyOffset === 0) || !lastAnalytics) return;
  monthlyZoom = 12;
  monthlyOffset = 0;
  renderDashboard(lastAnalytics);
});

$('#newButton').addEventListener('click', () => populateForm(null));
$('#closeDialog').addEventListener('click', () => invoiceDialog.close());
$('#cancelDialog').addEventListener('click', () => invoiceDialog.close());
$('#invoiceRows').addEventListener('click', async event => {
  const tabButton = event.target.closest('[data-invoice-tab]');
  if (tabButton) {
    try {
      const add = tabButton.dataset.inTab === '1';
      const count = await window.gestorNfe.setInvoiceBoletosInTab(tabButton.dataset.invoiceTab, add);
      await refresh();
      toast(add ? `${count} boleto(s) colocado(s) na aba Boletos e pagamentos.` : `${count} boleto(s) retirado(s) da aba Boletos e pagamentos.`);
    } catch (error) {
      toast(error.message, true);
    }
    return;
  }
  const row = event.target.closest('tr[data-key]');
  if (row) populateForm(invoices.find(invoice => invoice.accessKey === row.dataset.key));
});
$('#paymentRows').addEventListener('click', event => {
  if (event.target.closest('label.printed-flag, input[data-printed-payment-id], input[data-pay-today-payment-id]')) {
    event.stopPropagation();
    return;
  }
  const openPdfButton = event.target.closest('button[data-open-payment-pdf]');
  if (openPdfButton) {
    event.stopPropagation();
    window.gestorNfe.openPaymentPdf(Number(openPdfButton.dataset.openPaymentPdf))
      .catch(error => toast(error.message, true));
    return;
  }
  const deleteButton = event.target.closest('button[data-delete-payment-id]');
  if (deleteButton) {
    event.stopPropagation();
    const paymentId = Number(deleteButton.dataset.deletePaymentId);
    const payment = payments.find(item => item.id === paymentId);
    if (!payment || !window.confirm(`Excluir o documento de pagamento (${payment.payment_method}) de ${payment.issuer_name} no valor de ${money(payment.amount_cents)}? Ele será removido da lista e não voltará a aparecer ao importar os mesmos dados.`)) return;
    deleteButton.disabled = true;
    window.gestorNfe.deletePayment(paymentId)
      .then(() => refreshPayments())
      .then(() => toast('Boleto excluído da lista.'))
      .catch(error => toast(error.message, true))
      .finally(() => { deleteButton.disabled = false; });
    return;
  }
  const toggle = event.target.closest('button[data-payment-id]');
  if (toggle) {
    event.stopPropagation();
    const paymentId = Number(toggle.dataset.paymentId);
    const paid = toggle.dataset.paid !== 'true';
    toggle.disabled = true;
    window.gestorNfe.setPaymentPaid(paymentId, paid)
      .then(() => refreshPayments())
      .then(() => toast(paid ? 'Pagamento marcado como pago com a data de hoje.' : 'Pagamento voltou para pendente.'))
      .catch(error => toast(error.message, true))
      .finally(() => { toggle.disabled = false; });
    return;
  }
  const row = event.target.closest('tr[data-payment-key]');
  if (!row || !row.dataset.paymentKey) return;
  window.gestorNfe.listInvoices(row.dataset.paymentKey)
    .then(matches => {
      const invoice = matches.find(item => item.accessKey === row.dataset.paymentKey);
      if (invoice) populateForm(invoice);
    })
    .catch(error => toast(error.message, true));
});
$('#paymentRows').addEventListener('change', event => {
  const payTodayCheckbox = event.target.closest('input[data-pay-today-payment-id]');
  if (payTodayCheckbox) {
    event.stopPropagation();
    const paymentId = Number(payTodayCheckbox.dataset.payTodayPaymentId);
    const selected = payTodayCheckbox.checked;
    payTodayCheckbox.disabled = true;
    window.gestorNfe.setPaymentPayToday(paymentId, selected)
      .then(() => refreshPayments())
      .then(() => toast(selected ? 'Boleto incluído na soma para pagar hoje.' : 'Boleto removido da soma para pagar hoje.'))
      .catch(error => {
        payTodayCheckbox.checked = !selected;
        toast(error.message, true);
      })
      .finally(() => { payTodayCheckbox.disabled = false; });
    return;
  }
  const printedCheckbox = event.target.closest('input[data-printed-payment-id]');
  if (!printedCheckbox) return;
  const paymentId = Number(printedCheckbox.dataset.printedPaymentId);
  const printed = printedCheckbox.checked;
  printedCheckbox.disabled = true;
  window.gestorNfe.setPaymentPrinted(paymentId, printed)
    .then(() => refreshPayments())
    .then(() => toast(printed ? 'Boleto marcado como impresso.' : 'Boleto marcado como não impresso.'))
    .catch(error => {
      printedCheckbox.checked = !printed;
      toast(error.message, true);
    })
    .finally(() => { printedCheckbox.disabled = false; });
});
$('#invoiceForm').addEventListener('submit', async event => {
  event.preventDefault();
  try {
    const accessKey = $('#invoiceKey').value.replace(/\s/g, '');
    if (!/^\d{44}$/.test(accessKey)) throw new Error('A chave de acesso precisa ter 44 dígitos.');
    const invoice = {
      accessKey,
      issuerName: $('#invoiceIssuer').value.trim(),
      issuerTaxId: $('#invoiceTaxId').value.replace(/\D/g, ''),
      recipientName: $('#invoiceRecipient').value.trim(),
      invoiceNumber: $('#invoiceNumber').value.trim(),
      issueDate: $('#invoiceDate').value,
      totalCents: $('#invoiceTotal').value.trim()
        ? centsFromInput($('#invoiceTotal').value)
        : (currentInvoice ? currentInvoice.totalCents : 0),
      sourceType: 'manual',
      items: linesFromText($('#invoiceItems').value, 'item'),
      payments: linesFromText($('#invoicePayments').value, 'payment')
    };
    await window.gestorNfe.saveInvoice(invoice);
    invoiceDialog.close();
    await refresh();
    toast('Nota fiscal salva na base cumulativa.');
  } catch (error) {
    toast(error.message, true);
  }
});

$('#attachPdf').addEventListener('click', async () => {
  try {
    const result = await window.gestorNfe.addAttachment(currentInvoice.accessKey);
    if (result) {
      $('#attachmentStatus').textContent = 'PDF anexado.';
      await refresh();
    }
  } catch (error) {
    toast(error.message, true);
  }
});
$('#openPdf').addEventListener('click', async () => {
  try {
    if (currentInvoice?.attachments?.[0]) {
      await window.gestorNfe.openAttachment(currentInvoice.attachments[0].file_path);
    }
  } catch (error) {
    toast(error.message, true);
  }
});

$('#importButton').addEventListener('click', importFiles);
$('#emptyImport').addEventListener('click', importFiles);
async function importFiles() {
  try {
    const result = await window.gestorNfe.importFiles();
    if (result.canceled) return;
    await refresh();
    const detail = result.errors?.length ? ` ${result.errors.join(' | ')}` : '';
    toast(`${result.imported} arquivo(s) XML importado(s).${detail}`, Boolean(result.errors?.length));
  } catch (error) {
    toast(error.message, true);
  }
}

$('#chooseRepository').addEventListener('click', async () => {
  try {
    const status = await window.gestorNfe.chooseRepository();
    if (status) {
      renderRepositoryStatus(status);
      await refresh();
      toast('Pasta de repositório definida; novos XMLs serão importados automaticamente.');
    }
  } catch (error) {
    toast(error.message, true);
  }
});
$('#openRepository').addEventListener('click', async () => {
  try {
    await window.gestorNfe.openRepository();
  } catch (error) {
    toast(error.message, true);
  }
});
$('#scanRepository').addEventListener('click', async () => {
  try {
    const status = await window.gestorNfe.scanRepository();
    renderRepositoryStatus(status);
    await refresh();
    toast('Verificação da pasta concluída.');
  } catch (error) {
    toast(error.message, true);
  }
});
window.gestorNfe.onRepositoryStatus(status => {
  renderRepositoryStatus(status);
  refresh().catch(error => toast(error.message, true));
});

$('#backupButton').addEventListener('click', async () => {
  try {
    if (await window.gestorNfe.exportBackup()) toast('Backup SQLite exportado. Guarde-o em local seguro.');
  } catch (error) {
    toast(error.message, true);
  }
});

$('#searchInput').addEventListener('input', () => {
  clearTimeout(refresh.searchTimer);
  refresh.searchTimer = setTimeout(() => refresh().catch(error => toast(error.message, true)), 180);
});

$('#navInvoices').addEventListener('click', () => {
  showSection('invoices');
});
$('#navPayments').addEventListener('click', () => {
  showSection('payments');
});
$('#navSuppliers').addEventListener('click', () => {
  showSection('suppliers');
});
$('#navDashboard').addEventListener('click', () => {
  showSection('invoices');
  $('#monthlyChart').closest('.analytics-grid').scrollIntoView({ behavior: 'smooth', block: 'start' });
});

let suppliersList = [];
let supplierLogos = {};

function supplierKey(name) {
  return String(name || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase()
    .replace(/[^A-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
}

function formatTaxId(value) {
  const digits = String(value || '').replace(/\D/g, '');
  if (digits.length === 14) return digits.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5');
  if (digits.length === 11) return digits.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4');
  return String(value || '');
}

function supplierAvatar(supplier) {
  const logo = supplierLogos[supplier.key];
  if (logo) return `<img src="${escapeHtml(logo)}" alt="Logo de ${escapeHtml(supplier.name)}">`;
  let hash = 0;
  for (const character of supplier.key) hash = (hash * 31 + character.charCodeAt(0)) % 360;
  const words = supplier.key.split(' ').filter(word => word.length > 1);
  const initials = (words.length > 1 ? words[0][0] + words[1][0] : (words[0] || '?').slice(0, 2)) || '?';
  return `<span class="supplier-initials" style="background:linear-gradient(135deg,hsl(${hash} 45% 46%),hsl(${(hash + 30) % 360} 50% 34%))">${escapeHtml(initials)}</span>`;
}

function renderSupplier(supplier) {
  const hasLogo = Boolean(supplierLogos[supplier.key]);
  const key = escapeHtml(supplier.key);
  return `<article class="supplier-card" data-supplier-key="${key}" title="Ver análise do fornecedor">
    <div class="supplier-head">
      <button type="button" class="supplier-logo" data-supplier-logo="${key}" title="Escolher logo">${supplierAvatar(supplier)}</button>
      <div class="supplier-id"><h3>${escapeHtml(supplier.name)}</h3><p>${supplier.taxId ? escapeHtml(formatTaxId(supplier.taxId)) : 'CNPJ não informado'}</p></div>
    </div>
    <dl class="supplier-stats">
      <div><dt>Notas</dt><dd>${supplier.invoiceCount}</dd></div>
      <div><dt>Total comprado</dt><dd>${money(supplier.totalCents)}</dd></div>
      <div><dt>A pagar</dt><dd class="${supplier.pendingCents ? 'supplier-pending' : ''}">${money(supplier.pendingCents)}</dd></div>
      <div><dt>Última compra</dt><dd>${supplier.lastDate ? datePt(supplier.lastDate) : '—'}</dd></div>
    </dl>
    <div class="supplier-actions">
      <button type="button" class="button secondary" data-supplier-logo="${key}">${hasLogo ? 'Trocar logo' : 'Escolher logo'}</button>
      ${hasLogo ? `<button type="button" class="button secondary" data-supplier-clear="${key}">Remover logo</button>` : ''}
    </div>
  </article>`;
}

function renderSuppliers() {
  const search = $('#supplierSearch').value.trim().toLocaleLowerCase('pt-BR');
  const digits = search.replace(/\D/g, '');
  const sort = $('#supplierSort').value;
  const list = suppliersList.filter(supplier => !search ||
    supplier.name.toLocaleLowerCase('pt-BR').includes(search) ||
    (digits && supplier.taxId.replace(/\D/g, '').includes(digits)));
  const sorters = {
    total: (a, b) => b.totalCents - a.totalCents,
    pending: (a, b) => b.pendingCents - a.pendingCents,
    recent: (a, b) => String(b.lastDate).localeCompare(String(a.lastDate)),
    name: (a, b) => a.name.localeCompare(b.name, 'pt-BR')
  };
  list.sort(sorters[sort] || sorters.total);
  $('#supplierGrid').innerHTML = list.map(renderSupplier).join('');
  $('#suppliersEmpty').style.display = list.length ? 'none' : 'block';
  $('#suppliersSummary').textContent = `${suppliersList.length} fornecedor(es). Clique em um card para ver a análise do fornecedor.`;
}

async function refreshSuppliers() {
  const [data, allPayments] = await Promise.all([window.gestorNfe.listSuppliers(), window.gestorNfe.listPayments()]);
  supplierLogos = data.logos || {};
  const byKey = new Map();
  const ensure = (name, taxId) => {
    const key = supplierKey(name);
    if (!key) return null;
    if (!byKey.has(key)) {
      byKey.set(key, { key, name, taxId: taxId || '', invoiceCount: 0, totalCents: 0, lastDate: '', pendingCents: 0 });
    }
    const entry = byKey.get(key);
    if (!entry.taxId && taxId) entry.taxId = taxId;
    return entry;
  };
  data.suppliers.forEach(row => {
    const entry = ensure(row.issuerName, row.issuerTaxId);
    if (!entry) return;
    entry.invoiceCount += row.invoiceCount;
    entry.totalCents += row.totalCents;
    if (row.lastDate > entry.lastDate) entry.lastDate = row.lastDate;
  });
  const findMatch = key => {
    if (byKey.has(key)) return byKey.get(key);
    if (key.length < 12) return null;
    for (const [candidate, entry] of byKey) {
      if (candidate.startsWith(key) || (candidate.length >= 12 && key.startsWith(candidate))) return entry;
    }
    return null;
  };
  allPayments.forEach(payment => {
    if (payment.paid_date) return;
    const key = supplierKey(payment.issuer_name);
    if (!key) return;
    const entry = findMatch(key) || ensure(payment.issuer_name, '');
    entry.pendingCents += payment.amount_cents;
  });
  suppliersList = [...byKey.values()];
  renderSuppliers();
}

$('#supplierSearch').addEventListener('input', renderSuppliers);
$('#fetchLogosButton').addEventListener('click', async () => {
  const button = $('#fetchLogosButton');
  const items = suppliersList.filter(item => !supplierLogos[item.key] && item.taxId).map(item => ({ key: item.key, taxId: item.taxId }));
  if (!items.length) { $('#suppliersSummary').textContent = 'Todos os fornecedores com CNPJ já têm logo.'; return; }
  button.disabled = true;
  const original = button.textContent;
  button.textContent = 'Buscando...';
  $('#suppliersSummary').textContent = `Buscando logos de ${items.length} fornecedor(es). Pode levar alguns minutos...`;
  try {
    const result = await window.gestorNfe.fetchSupplierLogos(items);
    await refreshSuppliers();
    $('#suppliersSummary').textContent = `Logos encontrados: ${result.found}. Sem site no cadastro: ${result.noSite}. Site sem ícone: ${result.noIcon}.`;
  } catch (error) {
    $('#suppliersSummary').textContent = 'Não foi possível buscar os logos agora.';
  } finally {
    button.disabled = false;
    button.textContent = original;
  }
});
$('#supplierSort').addEventListener('change', renderSuppliers);
$('#supplierGrid').addEventListener('click', async event => {
  const chooseButton = event.target.closest('[data-supplier-logo]');
  const clearButton = event.target.closest('[data-supplier-clear]');
  try {
    if (!chooseButton && !clearButton) {
      const card = event.target.closest('[data-supplier-key]');
      if (card) await openSupplierAnalysis(card.dataset.supplierKey);
      return;
    }
    if (chooseButton) {
      if (await window.gestorNfe.chooseSupplierLogo(chooseButton.dataset.supplierLogo)) await refreshSuppliers();
    } else if (clearButton) {
      await window.gestorNfe.clearSupplierLogo(clearButton.dataset.supplierClear);
      await refreshSuppliers();
    }
  } catch (error) {
    toast(error.message, true);
  }
});

let supplierDetailState = null;

function closeSupplierDetail() {
  supplierDetailState = null;
  $('#supplierDetail').classList.add('hidden');
  $('#supplierDetail').innerHTML = '';
  document.querySelector('.suppliers-panel').classList.remove('hidden');
}

function formatQuantity(value) {
  return new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 3 }).format(value);
}

function formatPercent(value) {
  return `${new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 }).format(value)}%`;
}

function plural(count, one, many) {
  return `${count} ${count === 1 ? one : many}`;
}

function renderSupplierDetail() {
  const { supplier, analysis, mode, showAll } = supplierDetailState;
  const payments = analysis.payments;
  const ranking = (mode === 'quantity' ? analysis.products.byQuantity : analysis.products.byValue);
  const rows = showAll ? ranking : ranking.slice(0, 15);
  const maxMonth = Math.max(1, ...analysis.monthly.map(month => month.totalCents));
  const statusLabel = { paid: ['Pago', 'badge-paid'], pending: ['Pendente', 'badge-pending'], partial: ['Parcial', 'badge-partial'], none: ['—', ''] };
  const kpi = (label, value, note) => `<div class="detail-kpi"><span>${label}</span><strong>${value}</strong><small>${note || '&nbsp;'}</small></div>`;

  const bars = analysis.monthly.map(month => {
    const height = Math.round((month.totalCents / maxMonth) * 100);
    const label = `${month.month.slice(5, 7)}/${month.month.slice(2, 4)}`;
    return `<div class="detail-bar ${month.totalCents ? '' : 'empty'}" title="${label}: ${money(month.totalCents)}"><i style="height:${height}%"></i><small>${label}</small></div>`;
  }).join('');

  const productRows = rows.map((product, index) => `<tr>
    <td>${index + 1}</td><td>${escapeHtml(product.name)}</td>
    <td class="align-right">${formatQuantity(product.quantity)} ${escapeHtml(product.unit)}</td>
    <td class="align-right">${money(product.totalCents)}</td>
    <td class="align-right">${product.purchases}</td>
    <td class="align-right">${money(product.avgUnitCents)}</td>
    <td class="align-right">${money(product.lastUnitCents)}</td>
    <td class="align-right">${product.variationPct === null ? '—' : `<span class="${product.variationPct > 0 ? 'price-up' : product.variationPct < 0 ? 'price-down' : ''}">${product.variationPct > 0 ? '+' : ''}${formatPercent(product.variationPct)}</span>`}</td>
  </tr>`).join('');

  const alerts = analysis.priceAlerts.length
    ? `<table class="detail-table"><thead><tr><th>PRODUTO</th><th class="align-right">1ª COMPRA</th><th class="align-right">ÚLTIMA</th><th class="align-right">VARIAÇÃO</th></tr></thead><tbody>${analysis.priceAlerts.map(product => `<tr><td>${escapeHtml(product.name)}</td><td class="align-right">${money(product.firstUnitCents)}</td><td class="align-right">${money(product.lastUnitCents)}</td><td class="align-right"><span class="${product.variationPct > 0 ? 'price-up' : 'price-down'}">${product.variationPct > 0 ? '+' : ''}${formatPercent(product.variationPct)}</span></td></tr>`).join('')}</tbody></table>`
    : '<p class="muted">Nenhum produto com variação de preço de 10% ou mais entre a primeira e a última compra.</p>';

  const invoiceRows = analysis.invoices.map(invoice => {
    const [label, css] = statusLabel[invoice.status];
    return `<tr class="invoice-link" data-open-invoice="${escapeHtml(invoice.accessKey)}"><td>${escapeHtml(invoice.number || '—')}</td><td>${datePt(invoice.date)}</td><td class="align-right">${invoice.itemCount}</td><td class="align-right">${money(invoice.totalCents)}</td><td><span class="${css}">${label}</span></td></tr>`;
  }).join('');

  $('#supplierDetail').innerHTML = `
    <div class="detail-top">
      <button type="button" class="button secondary" data-detail-back>← Fornecedores</button>
      <div class="supplier-logo">${supplierAvatar(supplier)}</div>
      <div class="supplier-id"><h3>${escapeHtml(supplier.name)}</h3><p>${supplier.taxId ? escapeHtml(formatTaxId(supplier.taxId)) : 'CNPJ não informado'}</p></div>
    </div>
    <div class="detail-kpis">
      ${kpi('Total comprado', money(analysis.totalCents), analysis.shareOfTotal === null ? '' : `${formatPercent(analysis.shareOfTotal)} das suas compras`)}
      ${kpi('Notas fiscais', analysis.invoiceCount, `Ticket médio ${money(analysis.avgTicketCents)}`)}
      ${kpi('A pagar', money(supplier.pendingCents), payments.overdueCount ? `${plural(payments.overdueCount, 'vencido', 'vencidos')}: ${money(payments.overdueCents)}` : 'Nada vencido nas NF-e')}
      ${kpi('Frequência', analysis.avgIntervalDays === null ? '—' : `a cada ${analysis.avgIntervalDays} dias`, `Última compra ${datePt(analysis.lastDate)}`)}
    </div>
    <div class="detail-row">
      <article class="detail-card"><h3>Compras por mês</h3><p class="muted">Últimos 12 meses, pela data de emissão.</p><div class="detail-bars">${bars}</div></article>
      <article class="detail-card"><h3>Prazo e pagamentos</h3><p class="muted">Calculado com as parcelas das NF-e.</p>
        <ul class="detail-list">
          <li>Prazo médio de pagamento: <b>${payments.avgTermDays === null ? '—' : `${payments.avgTermDays} dias`}</b></li>
          <li>Parcelas pagas: <b>${payments.paidCount}</b> (${money(payments.paidCents)})</li>
          <li>Pagas com atraso: <b>${payments.lateCount}</b>${payments.avgLateDays === null ? '' : ` (média de ${payments.avgLateDays} dias)`}</li>
          <li>Primeira compra: <b>${datePt(analysis.firstDate)}</b></li>
        </ul>
      </article>
    </div>
    <article class="detail-card">
      <h3>Ranking de produtos</h3>
      <p class="muted">${plural(analysis.products.count, 'produto', 'produtos')} diferentes.${analysis.top3Share === null ? '' : ` Os 3 primeiros por valor concentram ${formatPercent(analysis.top3Share)} das compras.`}</p>
      <div class="detail-tabs"><button type="button" data-rank-mode="value" class="${mode === 'value' ? 'active' : ''}">Por valor</button><button type="button" data-rank-mode="quantity" class="${mode === 'quantity' ? 'active' : ''}">Por quantidade</button></div>
      ${rows.length ? `<table class="detail-table"><thead><tr><th>#</th><th>PRODUTO</th><th class="align-right">QUANTIDADE</th><th class="align-right">TOTAL</th><th class="align-right">COMPRAS</th><th class="align-right">PREÇO MÉDIO</th><th class="align-right">ÚLTIMO PREÇO</th><th class="align-right">VARIAÇÃO</th></tr></thead><tbody>${productRows}</tbody></table>` : '<p class="muted">Nenhum item cadastrado nas notas deste fornecedor.</p>'}
      ${ranking.length > 15 ? `<button type="button" class="button secondary detail-more" data-rank-all>${showAll ? 'Mostrar só os 15 primeiros' : `Ver todos (${ranking.length})`}</button>` : ''}
    </article>
    <article class="detail-card"><h3>Variação de preço</h3><p class="muted">Produtos cujo preço unitário mudou 10% ou mais da primeira para a última compra (mesma unidade).</p>${alerts}</article>
    <article class="detail-card"><h3>Notas fiscais</h3><p class="muted">Clique em uma nota para abrir.</p>
      <table class="detail-table"><thead><tr><th>NÚMERO</th><th>EMISSÃO</th><th class="align-right">ITENS</th><th class="align-right">VALOR</th><th>PAGAMENTO</th></tr></thead><tbody>${invoiceRows}</tbody></table>
    </article>`;
}

async function openSupplierAnalysis(key) {
  const supplier = suppliersList.find(item => item.key === key);
  if (!supplier) return;
  const allInvoices = await window.gestorNfe.listInvoices('');
  supplierDetailState = { supplier, allInvoices, analysis: SupplierAnalysis.analyze(allInvoices, supplier, todayIso()), mode: 'value', showAll: false };
  document.querySelector('.suppliers-panel').classList.add('hidden');
  $('#supplierDetail').classList.remove('hidden');
  renderSupplierDetail();
  window.scrollTo(0, 0);
}

$('#supplierDetail').addEventListener('click', event => {
  if (!supplierDetailState) return;
  const mode = event.target.closest('[data-rank-mode]');
  const invoiceRow = event.target.closest('[data-open-invoice]');
  if (event.target.closest('[data-detail-back]')) closeSupplierDetail();
  else if (mode) { supplierDetailState.mode = mode.dataset.rankMode; renderSupplierDetail(); }
  else if (event.target.closest('[data-rank-all]')) { supplierDetailState.showAll = !supplierDetailState.showAll; renderSupplierDetail(); }
  else if (invoiceRow) {
    const invoice = supplierDetailState.allInvoices.find(item => item.accessKey === invoiceRow.dataset.openInvoice);
    if (invoice) populateForm(invoice);
  }
});

function showSection(section) {
  const titles = { invoices: 'Notas fiscais', payments: 'Boletos e pagamentos', suppliers: 'Fornecedores', revenue: 'Faturamento' };
  $('#invoiceSection').classList.toggle('hidden', section !== 'invoices');
  $('#paymentsSection').classList.toggle('hidden', section !== 'payments');
  $('#suppliersSection').classList.toggle('hidden', section !== 'suppliers');
  $('#navInvoices').classList.toggle('active', section === 'invoices');
  $('#navPayments').classList.toggle('active', section === 'payments');
  $('#navSuppliers').classList.toggle('active', section === 'suppliers');
  $('#revenueSection').classList.toggle('hidden', section !== 'revenue');
  $('#navRevenue').classList.toggle('active', section === 'revenue');
  if (section === 'revenue') refreshRevenue().catch(error => toast(error.message, true));
  $('#navDashboard').classList.remove('active');
  $('#pageTitle').textContent = titles[section] || 'Notas fiscais';
  if (section === 'payments') refreshPayments().catch(error => toast(error.message, true));
  if (section === 'suppliers') { closeSupplierDetail(); refreshSuppliers().catch(error => toast(error.message, true)); }
}

$('#paymentSearch').addEventListener('input', () => refreshPayments().catch(error => toast(error.message, true)));
$('#paymentStatusFilter').addEventListener('change', () => refreshPayments().catch(error => toast(error.message, true)));
$('#paymentMethodFilter').addEventListener('change', () => refreshPayments().catch(error => toast(error.message, true)));
$('#paymentDueDateFrom').addEventListener('change', () => refreshPayments().catch(error => toast(error.message, true)));
$('#paymentDueDateTo').addEventListener('change', () => refreshPayments().catch(error => toast(error.message, true)));
$('#clearPaymentDateFilter').addEventListener('click', () => {
  $('#paymentDueDateFrom').value = '';
  $('#paymentDueDateTo').value = '';
  refreshPayments().catch(error => toast(error.message, true));
});
function todayIso() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

$('#addExpenseButton').addEventListener('click', () => {
  $('#expenseForm').reset();
  $('#expenseDueDate').value = todayIso();
  $('#expensePaidDateLabel').hidden = true;
  $('#expenseDialog').showModal();
});
$('#expensePaid').addEventListener('change', event => {
  $('#expensePaidDateLabel').hidden = !event.target.checked;
  if (event.target.checked && !$('#expensePaidDate').value) $('#expensePaidDate').value = todayIso();
});
$('#cancelExpense').addEventListener('click', () => $('#expenseDialog').close());
$('#closeExpense').addEventListener('click', () => $('#expenseDialog').close());
$('#expenseForm').addEventListener('submit', async event => {
  event.preventDefault();
  const saveButton = $('#saveExpense');
  saveButton.disabled = true;
  try {
    const amountCents = centsFromInput($('#expenseAmount').value);
    await window.gestorNfe.addExpense({
      description: $('#expenseDescription').value,
      note: $('#expenseNote').value,
      amountCents,
      dueDate: $('#expenseDueDate').value,
      paidDate: $('#expensePaid').checked ? $('#expensePaidDate').value : ''
    });
    $('#expenseDialog').close();
    await refresh();
    toast(`Despesa lançada: ${$('#expenseDescription').value.trim()} · ${money(amountCents)}.`);
  } catch (error) {
    toast(error.message, true);
  } finally {
    saveButton.disabled = false;
  }
});

$('#addPdfPaymentButton').addEventListener('click', async event => {
  const uploadButton = event.currentTarget;
  uploadButton.disabled = true;
  try {
    const result = await window.gestorNfe.addPdfPayment();
    if (!result) return;
    if (result.requiresReview) {
      pendingPaymentReviewToken = result.uploadToken;
      $('#paymentReviewHint').textContent = result.confidence < 0.85
        ? 'A leitura encontrou campos com baixa confiança. Revise antes de incluir. O Gestor guarda somente os rótulos estruturais confirmados neste computador, nunca o texto do documento.'
        : 'Este formato é novo. Confira os dados uma vez; o Gestor memorizará localmente os rótulos do formato e poderá importar documentos com o mesmo padrão sem repetir a revisão.';
      $('#reviewCompany').value = result.companyName || '';
      $('#reviewDocumentNumber').value = result.documentNumber || '';
      $('#reviewPaymentMethod').value = result.paymentMethod || '';
      $('#reviewDueDate').value = result.dueDate || '';
      $('#reviewAmount').value = (Number(result.amountCents) / 100).toFixed(2).replace('.', ',');
      $('#paymentReviewDialog').showModal();
      return;
    }
    await refreshPayments();
    const documentText = result.documentNumber ? ` · Doc. ${result.documentNumber}` : '';
    toast(`${result.paymentMethod} importado: ${result.companyName}${documentText} · ${money(result.amountCents)} · vence ${datePt(result.dueDate)}.`);
  } catch (error) {
    toast(error.message, true);
  } finally {
    uploadButton.disabled = false;
  }
});
$('#paymentReviewForm').addEventListener('submit', async event => {
  event.preventDefault();
  const confirmButton = $('#confirmPaymentReview');
  confirmButton.disabled = true;
  try {
    const result = await window.gestorNfe.confirmPdfPayment(pendingPaymentReviewToken, {
      companyName: $('#reviewCompany').value,
      documentNumber: $('#reviewDocumentNumber').value,
      dueDate: $('#reviewDueDate').value,
      amountCents: centsFromInput($('#reviewAmount').value)
    });
    pendingPaymentReviewToken = '';
    $('#paymentReviewDialog').close();
    await refreshPayments();
    const documentText = result.documentNumber ? ` · Doc. ${result.documentNumber}` : '';
    toast(`${result.paymentMethod} importado: ${result.companyName}${documentText} · ${money(result.amountCents)} · vence ${datePt(result.dueDate)}. Formato aprendido localmente.`);
  } catch (error) {
    toast(error.message, true);
  } finally {
    confirmButton.disabled = false;
  }
});
$('#cancelPaymentReview').addEventListener('click', () => $('#paymentReviewDialog').close());
$('#closePaymentReview').addEventListener('click', () => $('#paymentReviewDialog').close());
$('#paymentReviewDialog').addEventListener('close', () => {
  if (!pendingPaymentReviewToken) return;
  window.gestorNfe.cancelPdfPaymentReview(pendingPaymentReviewToken)
    .catch(error => toast(error.message, true));
  pendingPaymentReviewToken = '';
});
$('#importDdaButton').addEventListener('click', async () => {
  try {
    const result = await window.gestorNfe.importDdaPayments();
    if (!result) return;
    await refresh();
    const { matched, updated, added, review, duplicate } = result.counts;
    toast(`DDA conciliado: ${matched} já estavam na base, ${updated} ajustado(s), ${added} título(s) avulso(s), ${review} para revisar${duplicate ? `, ${duplicate} duplicado(s)` : ''}.`);
  } catch (error) {
    toast(error.message, true);
  }
});

refresh().catch(error => toast(error.message, true));
refreshRepositoryStatus().catch(error => toast(error.message, true));
