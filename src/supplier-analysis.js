(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SupplierAnalysis = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  const digitsOf = value => String(value || '').replace(/\D/g, '');

  function normalize(value) {
    return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase()
      .replace(/[^A-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
  }

  function dayNumber(iso) {
    const match = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!match) return null;
    return Math.round(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) / 86400000);
  }

  function belongsToSupplier(invoice, supplier) {
    const taxId = digitsOf(supplier.taxId);
    if (taxId && digitsOf(invoice.issuerTaxId) === taxId) return true;
    return normalize(invoice.issuerName) === supplier.key;
  }

  function lastMonths(todayIso, count) {
    const year = Number(todayIso.slice(0, 4));
    const month = Number(todayIso.slice(5, 7)) - 1;
    const months = [];
    for (let offset = count - 1; offset >= 0; offset -= 1) {
      const date = new Date(Date.UTC(year, month - offset, 1));
      months.push(`${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`);
    }
    return months;
  }

  function analyzeProducts(invoices) {
    const map = new Map();
    invoices.forEach(invoice => {
      (invoice.items || []).forEach(item => {
        const key = normalize(item.description) || normalize(item.product_code);
        if (!key) return;
        if (!map.has(key)) {
          map.set(key, { key, name: item.description || item.product_code, unit: item.unit || '', quantity: 0, totalCents: 0, invoiceKeys: new Set(), history: [], units: new Set() });
        }
        const entry = map.get(key);
        const quantity = Number(item.quantity) || 0;
        const total = Number(item.total_cents) || 0;
        entry.name = item.description || entry.name;
        entry.unit = item.unit || entry.unit;
        entry.units.add(String(item.unit || '').toUpperCase());
        entry.quantity += quantity;
        entry.totalCents += total;
        entry.invoiceKeys.add(invoice.accessKey);
        if (quantity > 0) entry.history.push({ date: invoice.issueDate || '', unitCents: total / quantity });
      });
    });
    return [...map.values()].map(entry => {
      entry.history.sort((a, b) => String(a.date).localeCompare(String(b.date)));
      const first = entry.history[0];
      const last = entry.history[entry.history.length - 1];
      const comparable = entry.history.length >= 2 && entry.units.size === 1 && first.unitCents > 0;
      return {
        key: entry.key, name: entry.name, unit: entry.unit, quantity: entry.quantity, totalCents: entry.totalCents,
        purchases: entry.invoiceKeys.size,
        avgUnitCents: entry.quantity > 0 ? entry.totalCents / entry.quantity : 0,
        firstUnitCents: first ? first.unitCents : 0, lastUnitCents: last ? last.unitCents : 0,
        variationPct: comparable ? ((last.unitCents - first.unitCents) / first.unitCents) * 100 : null
      };
    });
  }

  function analyzePayments(invoices, todayIso) {
    const today = dayNumber(todayIso);
    const result = { avgTermDays: null, paidCount: 0, paidCents: 0, openCents: 0, lateCount: 0, avgLateDays: null, overdueCount: 0, overdueCents: 0 };
    let termSum = 0; let termCount = 0; let lateSum = 0;
    invoices.forEach(invoice => {
      const issued = dayNumber(invoice.issueDate);
      (invoice.payments || []).forEach(payment => {
        const due = dayNumber(payment.due_date);
        const amount = Number(payment.amount_cents) || 0;
        if (due !== null && issued !== null) { termSum += due - issued; termCount += 1; }
        if (payment.paid_date) {
          result.paidCount += 1; result.paidCents += amount;
          const paid = dayNumber(payment.paid_date);
          if (due !== null && paid !== null && paid > due) { result.lateCount += 1; lateSum += paid - due; }
        } else {
          result.openCents += amount;
          if (due !== null && today !== null && due < today) { result.overdueCount += 1; result.overdueCents += amount; }
        }
      });
    });
    if (termCount) result.avgTermDays = Math.round(termSum / termCount);
    if (result.lateCount) result.avgLateDays = Math.round(lateSum / result.lateCount);
    return result;
  }

  function invoiceStatus(invoice) {
    const payments = invoice.payments || [];
    if (!payments.length) return 'none';
    const paid = payments.filter(payment => payment.paid_date).length;
    if (paid === payments.length) return 'paid';
    return paid ? 'partial' : 'pending';
  }

  function analyze(allInvoices, supplier, todayIso) {
    const list = (allInvoices || []).filter(invoice => belongsToSupplier(invoice, supplier))
      .sort((a, b) => String(a.issueDate).localeCompare(String(b.issueDate)));
    const grandTotal = (allInvoices || []).reduce((sum, invoice) => sum + (Number(invoice.totalCents) || 0), 0);
    const totalCents = list.reduce((sum, invoice) => sum + (Number(invoice.totalCents) || 0), 0);
    const dates = [...new Set(list.map(invoice => String(invoice.issueDate || '').slice(0, 10)).filter(Boolean))];
    let avgIntervalDays = null;
    if (dates.length >= 2) avgIntervalDays = Math.round((dayNumber(dates[dates.length - 1]) - dayNumber(dates[0])) / (dates.length - 1));

    const months = lastMonths(todayIso, 12);
    const monthly = months.map(month => ({
      month,
      totalCents: list.filter(invoice => String(invoice.issueDate || '').startsWith(month)).reduce((sum, invoice) => sum + (Number(invoice.totalCents) || 0), 0)
    }));

    const products = analyzeProducts(list);
    const byValue = [...products].sort((a, b) => b.totalCents - a.totalCents);
    const byQuantity = [...products].sort((a, b) => b.quantity - a.quantity);
    const itemsTotal = products.reduce((sum, product) => sum + product.totalCents, 0);
    const top3Share = itemsTotal > 0 ? (byValue.slice(0, 3).reduce((sum, product) => sum + product.totalCents, 0) / itemsTotal) * 100 : null;
    const priceAlerts = products.filter(product => product.variationPct !== null && Math.abs(product.variationPct) >= 10)
      .sort((a, b) => Math.abs(b.variationPct) - Math.abs(a.variationPct)).slice(0, 8);

    return {
      invoiceCount: list.length, totalCents,
      avgTicketCents: list.length ? Math.round(totalCents / list.length) : 0,
      firstDate: dates[0] || '', lastDate: dates[dates.length - 1] || '',
      avgIntervalDays, shareOfTotal: grandTotal > 0 ? (totalCents / grandTotal) * 100 : null,
      monthly, products: { byValue, byQuantity, count: products.length }, top3Share, priceAlerts,
      payments: analyzePayments(list, todayIso),
      invoices: [...list].reverse().map(invoice => ({
        accessKey: invoice.accessKey, number: invoice.invoiceNumber, date: invoice.issueDate, totalCents: invoice.totalCents,
        itemCount: (invoice.items || []).length, status: invoiceStatus(invoice)
      }))
    };
  }

  return { analyze, normalize, belongsToSupplier };
});
