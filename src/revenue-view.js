// Tela de faturamento. Usa $ e toast do renderer.js e as regras de revenue.js.
const revenueMonths = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
let revenueData = { daily: [], monthly: [], payments: [] };

const revenueMoney = value => (value / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const revenuePercent = value => (value === null ? '' : `<span class="${value < 0 ? 'down' : 'up'}">${(value * 100).toFixed(1).replace('.', ',')}%</span>`);
const revenueInput = (value, attributes) => `<input inputmode="decimal" ${attributes} value="${value === null || value === undefined ? '' : revenueMoney(value)}">`;

function revenueCents(value) {
  const clean = value.replace(/R\$|\s/g, '');
  if (!clean) return null;
  if (!/^(\d+|\d{1,3}(\.\d{3})+)(,\d{1,2})?$/.test(clean)) throw new Error('Use o formato 1234,56.');
  return Math.round(Number(clean.replace(/\./g, '').replace(',', '.')) * 100);
}

function revenueSelectors() {
  const now = new Date();
  const yearSelect = $('#revenueYear');
  const selected = Number(yearSelect.value) || now.getFullYear();
  const years = new Set([now.getFullYear(), now.getFullYear() + 1, ...revenueData.daily.map(row => Number(row.day.slice(0, 4))),
    ...revenueData.monthly.map(row => Number(row.month.slice(0, 4)))]);
  yearSelect.innerHTML = [...years].sort().map(year => `<option${year === selected ? ' selected' : ''}>${year}</option>`).join('');
  const monthSelect = $('#revenueMonth');
  if (!monthSelect.options.length) {
    monthSelect.innerHTML = revenueMonths.map((name, index) => `<option value="${index + 1}">${name}</option>`).join('');
    monthSelect.value = String(now.getMonth() + 1);
  }
}

function renderRevenueAnnual(year) {
  const previous = revenueRules.yearSummary(revenueData, year - 1);
  const current = revenueRules.yearSummary(revenueData, year);
  const lines = [['Espécie', 'cash'], ['Máquina', 'card'], ['Faturamento', 'revenue', true], ['Boleto', 'boleto'], ['Outros', 'other'], ['Despesa', 'expense', true], ['Saldo de Caixa', 'balance', true]];
  const block = (label, months, compare) => `<tr class="revenue-year"><th>${label}</th>${revenueMonths.map(name => `<th>${name.slice(0, 3)}</th>`).join('')}</tr>` +
    lines.map(([title, field, total]) => {
      const cells = months.map(item => {
        if (compare && field === 'other') return `<td>${revenueInput(item.other || null, `data-other="${item.month}"`)}</td>`;
        return `<td>${item.revenue || item.expense ? revenueMoney(item[field]) : ''}</td>`;
      }).join('');
      let row = `<tr class="${total ? 'revenue-total' : ''}"><td>${title}</td>${cells}</tr>`;
      if (compare && total) {
        row += `<tr class="revenue-delta"><td>Delta</td>${months.map((item, index) => `<td>${item.revenue ? revenuePercent(revenueRules.delta(item[field], compare[index][field])) : ''}</td>`).join('')}</tr>`;
      }
      return row;
    }).join('');
  $('#revenueAnnual').innerHTML = `<table class="revenue-table">${block(year - 1, previous)}${block(year, current, previous)}</table>`;
}

function renderRevenueDaily(year, month) {
  const length = new Date(year, month, 0).getDate();
  const days = Array.from({ length }, (_, index) => `${year}-${String(month).padStart(2, '0')}-${String(index + 1).padStart(2, '0')}`);
  const byDay = new Map(revenueData.daily.map(row => [row.day, row]));
  const weekday = day => new Date(`${day}T12:00:00`).toLocaleDateString('pt-BR', { weekday: 'short' }).replace('.', '');
  $('#revenueDaily').innerHTML = `<table class="revenue-table daily"><tr><th>Dia</th><th>Espécie</th><th>Máquina</th><th>Total</th></tr>${days.map(day => {
    const row = byDay.get(day) || {};
    const total = (row.cash_cents || 0) + (row.card_cents || 0);
    return `<tr data-day="${day}"><td>${day.slice(8)} ${weekday(day)}</td><td>${revenueInput(row.cash_cents, 'data-field="cash"')}</td><td>${revenueInput(row.card_cents, 'data-field="card"')}</td><td class="day-total">${total ? revenueMoney(total) : ''}</td></tr>`;
  }).join('')}</table>`;
}

function renderRevenueChart(year, month) {
  const current = revenueRules.cumulative(revenueData, year, month);
  const previous = revenueRules.cumulative(revenueData, year - 1, month);
  const maximum = Math.max(1, ...current, ...previous);
  const x = index => 40 + index * (920 / 30);
  const points = series => series.map((value, index) => (value === null ? null : `${x(index).toFixed(1)},${(230 - value / maximum * 200).toFixed(1)}`)).filter(Boolean).join(' ');
  const last = current.reduce((found, value, index) => (value !== null ? index : found), -1);
  const compared = last >= 0 ? previous.slice(0, last + 1).filter(value => value !== null).pop() : null;
  const variation = revenueRules.delta(last >= 0 ? current[last] : 0, compared);
  $('#revenueLegend').innerHTML = `<span class="legend-current">● ${year}: R$ ${revenueMoney(last >= 0 ? current[last] : 0)}</span> · <span class="legend-previous">● ${year - 1} até o mesmo dia: R$ ${revenueMoney(compared || 0)}</span> ${revenuePercent(variation)}`;
  $('#revenueChart').innerHTML = `<svg viewBox="0 0 1000 260" role="img" aria-label="Faturamento acumulado">
    <line class="axis" x1="40" y1="230" x2="960" y2="230"/>
    <polyline class="line-previous" points="${points(previous)}"/>
    <polyline class="line-current" points="${points(current)}"/>
    ${current.map((_, index) => `<text x="${x(index).toFixed(1)}" y="250">${index + 1}</text>`).join('')}
    <text x="40" y="20" class="scale">R$ ${revenueMoney(maximum > 1 ? maximum : 0)}</text></svg>`;
}

function renderRevenue() {
  revenueSelectors();
  const year = Number($('#revenueYear').value);
  const month = Number($('#revenueMonth').value);
  renderRevenueAnnual(year);
  renderRevenueDaily(year, month);
  renderRevenueChart(year, month);
}

async function refreshRevenue() {
  revenueData = await window.gestorNfe.getRevenue();
  renderRevenue();
}

$('#navRevenue').addEventListener('click', () => showSection('revenue'));
$('#revenueYear').addEventListener('change', renderRevenue);
$('#revenueMonth').addEventListener('change', renderRevenue);

// Salva sem redesenhar a tabela diária, para o Tab continuar no próximo campo.
$('#revenueDaily').addEventListener('change', async event => {
  const row = event.target.closest('tr[data-day]');
  if (!row) return;
  try {
    const cash = revenueCents(row.querySelector('[data-field="cash"]').value);
    const card = revenueCents(row.querySelector('[data-field="card"]').value);
    await window.gestorNfe.setRevenueDay(row.dataset.day, cash, card);
    revenueData = await window.gestorNfe.getRevenue();
    const total = (cash || 0) + (card || 0);
    row.querySelector('.day-total').textContent = total ? revenueMoney(total) : '';
    const year = Number($('#revenueYear').value);
    renderRevenueAnnual(year);
    renderRevenueChart(year, Number($('#revenueMonth').value));
  } catch (error) { toast(error.message, true); }
});

$('#revenueAnnual').addEventListener('change', async event => {
  const month = event.target.dataset.other;
  if (!month) return;
  try {
    await window.gestorNfe.setRevenueOther(month, revenueCents(event.target.value));
    await refreshRevenue();
  } catch (error) { toast(error.message, true); }
});

$('#importRevenueButton').addEventListener('click', async () => {
  try {
    const result = await window.gestorNfe.importRevenue();
    if (!result) return;
    await refreshRevenue();
    toast(`Importação concluída: ${result.days} dias novos.`);
  } catch (error) { toast(error.message, true); }
});
