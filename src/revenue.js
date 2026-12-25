// Regras do faturamento (mesma mecânica da planilha): usadas na tela e nos testes.
(function (root) {
  const pad = number => String(number).padStart(2, '0');
  const delta = (current, previous) => (current && previous ? current / previous - 1 : null);

  function monthSummary(data, year, month) {
    const key = `${year}-${pad(month)}`;
    const days = data.daily.filter(row => row.day.startsWith(`${key}-`));
    const imported = data.monthly.find(row => row.month === key) || {};
    const app = data.payments.find(row => row.month === key) || {};
    const total = field => days.reduce((sum, row) => sum + (row[field] || 0), 0);
    const cash = days.length ? total('cash_cents') : imported.cash_cents || 0;
    const card = days.length ? total('card_cents') : imported.card_cents || 0;
    // A partir de dez/2026 "Boletos" é igual ao gráfico "Valores pagos por mês" (inclui despesas avulsas).
    const fromApp = key >= '2026-12';
    const boleto = fromApp ? (app.boleto_cents || 0) + (app.expense_cents || 0) : imported.boleto_cents ?? (app.boleto_cents || 0);
    const other = fromApp ? imported.extra_cents || 0 : imported.other_cents ?? (app.expense_cents || 0);
    const revenue = cash + card;
    const expense = boleto + other;
    return { month: key, cash, card, revenue, boleto, other, expense, balance: revenue - expense };
  }

  function yearSummary(data, year) {
    return Array.from({ length: 12 }, (_, index) => monthSummary(data, year, index + 1));
  }

  // Acumulado dia a dia; dia sem lançamento fica vazio, sem zerar o acumulado.
  function cumulative(data, year, month) {
    const length = new Date(year, month, 0).getDate();
    let sum = 0;
    return Array.from({ length }, (_, index) => {
      const day = `${year}-${pad(month)}-${pad(index + 1)}`;
      const row = data.daily.find(item => item.day === day);
      const value = row ? (row.cash_cents || 0) + (row.card_cents || 0) : 0;
      sum += value;
      return value ? sum : null;
    });
  }

  // Mês em andamento compara as vendas só até o mesmo dia do ano anterior.
  function monthComparison(data, year, month, today) {
    const current = monthSummary(data, year, month);
    const previous = monthSummary(data, year - 1, month);
    const running = today.getFullYear() === year && today.getMonth() + 1 === month;
    const days = cumulative(data, year, month);
    const lastDay = days.reduce((found, value, index) => (value !== null ? index + 1 : found), 0);
    let previousSales = previous.revenue;
    if (running && lastDay) {
      const before = cumulative(data, year - 1, month).slice(0, lastDay).filter(value => value !== null);
      previousSales = before.length ? before[before.length - 1] : 0;
    }
    return { current, previous, running, lastDay, previousSales };
  }

  const api = { monthSummary, yearSummary, cumulative, delta, monthComparison };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.revenueRules = api;
})(this);
