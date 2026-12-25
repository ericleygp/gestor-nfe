// Tela de faturamento. Usa $ e toast do renderer.js e as regras de revenue.js.
const revenueMonths = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
let revenueData = { daily: [], monthly: [], payments: [] };

const revenueMoney = value => (value / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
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

const revenueReais = value => `${value < 0 ? '− ' : ''}R$ ${revenueMoney(Math.abs(value))}`;
const revenueShort = value => (value >= 100000 ? `R$ ${Math.round(value / 100000)} mil` : `R$ ${Math.round(value / 100)}`);

// "▲ 12% a mais": para os gastos, subir é ruim.
function revenueTrend(current, previous, lowerIsBetter) {
  const change = revenueRules.delta(current, previous);
  if (change === null) return '';
  const percent = Math.round(Math.abs(change) * 100);
  if (!percent) return '<span class="trend">● igual</span>';
  const good = lowerIsBetter ? change < 0 : change > 0;
  return `<span class="trend ${good ? 'up' : 'down'}">${change > 0 ? '▲' : '▼'} ${percent}% ${change > 0 ? 'a mais' : 'a menos'}</span>`;
}

function renderRevenueCards(year, month) {
  const { current, previous, running, lastDay, previousSales } = revenueRules.monthComparison(revenueData, year, month, new Date());
  const label = `${revenueMonths[month - 1].toLowerCase()} de ${year - 1}`;
  const card = (kind, title, value, detail, note) => `<article class="revenue-card ${kind}"><span>${title}</span><strong>${value}</strong><small>${detail}</small><em>${note}</em></article>`;
  const salesNote = !current.revenue || !previousSales ? '' : `${revenueTrend(current.revenue, previousSales)} que ${running ? `até o dia ${lastDay} de ` : ''}${label}`;
  const spentNote = running || !current.expense || !previous.expense ? '' : `${revenueTrend(current.expense, previous.expense, true)} que ${label}`;
  const empty = !current.revenue && !current.expense;
  const left = current.balance >= 0;
  $('#revenueCards').innerHTML =
    card('sales', 'Vendemos', revenueReais(current.revenue), `Dinheiro ${revenueReais(current.cash)} · Maquininha ${revenueReais(current.card)}`, salesNote) +
    card('spent', 'Gastamos', revenueReais(current.expense), `Boletos ${revenueReais(current.boleto)} · Outros ${revenueReais(current.other)}`, spentNote) +
    card(empty ? '' : left ? 'left' : 'missing', empty ? 'Resultado' : left ? 'Sobrou' : 'Faltou', revenueReais(Math.abs(current.balance)), 'Vendas menos gastos',
      running ? 'Mês em andamento: ainda pode mudar' : empty ? 'Sem lançamentos neste mês' : '');
}

function renderRevenueAnnual(year) {
  const today = new Date();
  const current = revenueRules.yearSummary(revenueData, year);
  const value = amount => (amount ? revenueMoney(amount) : '<span class="muted">—</span>');
  const rows = current.map((item, index) => {
    const { running, previousSales } = revenueRules.monthComparison(revenueData, year, index + 1, today);
    const empty = !item.revenue && !item.expense;
    return `<tr class="${Number($('#revenueMonth').value) === index + 1 ? 'selected' : ''}"><td><button type="button" class="month-link" data-month="${index + 1}">${revenueMonths[index]}</button>${running ? '<small class="badge">em andamento</small>' : ''}</td>
      <td>${value(item.cash)}</td><td>${value(item.card)}</td><td class="strong">${value(item.revenue)}</td><td>${item.revenue ? revenueTrend(item.revenue, previousSales) : ''}</td>
      <td>${value(item.boleto)}</td><td>${item.month >= '2026-12' ? value(item.other) : revenueInput(item.other || null, `data-other="${item.month}" aria-label="Outros gastos"`)}</td><td class="strong">${value(item.expense)}</td>
      <td>${empty ? '' : `<span class="pill ${item.balance >= 0 ? 'up' : 'down'}">${revenueReais(item.balance)}</span>`}</td></tr>`;
  }).join('');
  const sum = field => current.reduce((total, item) => total + item[field], 0);
  $('#revenueAnnual').innerHTML = `<table class="revenue-table"><tr><th>Mês</th><th>Dinheiro</th><th>Maquininha</th><th>Total vendido</th><th>Vendas vs. ${year - 1}</th><th>Boletos</th><th>Outros gastos</th><th>Total gasto</th><th>Sobrou</th></tr>${rows}
    <tr class="revenue-total"><td>Ano todo</td><td>${value(sum('cash'))}</td><td>${value(sum('card'))}</td><td>${value(sum('revenue'))}</td><td></td><td>${value(sum('boleto'))}</td><td>${value(sum('other'))}</td><td>${value(sum('expense'))}</td><td>${revenueReais(sum('balance'))}</td></tr></table>`;
}

function renderRevenueDaily(year, month) {
  const length = new Date(year, month, 0).getDate();
  const byDay = new Map(revenueData.daily.map(row => [row.day, row]));
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const rows = Array.from({ length }, (_, index) => {
    const day = `${year}-${String(month).padStart(2, '0')}-${String(index + 1).padStart(2, '0')}`;
    const row = byDay.get(day) || {};
    const total = (row.cash_cents || 0) + (row.card_cents || 0);
    const date = new Date(`${day}T12:00:00`);
    const weekday = date.toLocaleDateString('pt-BR', { weekday: 'short' }).replace('.', '');
    return `<tr data-day="${day}" class="${day === today ? 'selected' : date.getDay() === 0 ? 'sunday' : ''}"><td><b>${index + 1}</b> ${weekday}${day === today ? '<small class="badge">hoje</small>' : ''}</td><td>${revenueInput(row.cash_cents, 'data-field="cash" aria-label="Dinheiro"')}</td><td>${revenueInput(row.card_cents, 'data-field="card" aria-label="Maquininha"')}</td><td class="strong day-total">${total ? revenueMoney(total) : ''}</td></tr>`;
  }).join('');
  $('#revenueDaily').innerHTML = `<table class="revenue-table daily"><tr><th>Dia</th><th>Dinheiro</th><th>Maquininha</th><th>Total</th></tr>${rows}</table>`;
  const focus = $('#revenueDaily').querySelector('tr.selected');
  if (focus) $('#revenueDaily').scrollTop = Math.max(0, focus.offsetTop - 200);
}

function revenueGrid(maximum) {
  return [0, 0.5, 1].map(step => `<line class="grid" x1="70" x2="690" y1="${210 - step * 180}" y2="${210 - step * 180}"/><text class="scale" x="62" y="${214 - step * 180}">${revenueShort(maximum * step)}</text>`).join('');
}

function renderRevenueChart(year, month) {
  const current = revenueRules.cumulative(revenueData, year, month);
  const previous = revenueRules.cumulative(revenueData, year - 1, month);
  const maximum = Math.max(100000, ...current, ...previous);
  const x = index => 75 + index * (605 / 30);
  const y = value => 210 - value / maximum * 180;
  const series = values => values.map((value, index) => (value === null ? null : { x: x(index).toFixed(1), y: y(value).toFixed(1), value, day: index + 1 })).filter(Boolean);
  const line = points => points.map(point => `${point.x},${point.y}`).join(' ');
  const dots = (points, kind, label) => points.map(point => `<circle class="${kind}" cx="${point.x}" cy="${point.y}" r="3.5"><title>Até ${point.day}/${month}/${label}: ${revenueReais(point.value)}</title></circle>`).join('');
  const now = series(current);
  const before = series(previous);
  $('#revenueLegend').innerHTML = `Soma das vendas dia após dia. <span class="legend-current">● ${year}</span> <span class="legend-previous">● ${year - 1}</span>. Linha verde acima: estamos vendendo mais.`;
  $('#revenueChart').innerHTML = now.length || before.length ? `<svg viewBox="0 0 700 235" role="img" aria-label="Vendas acumuladas no mês">${revenueGrid(maximum)}
    ${now.length ? `<polygon class="area-current" points="${now[0].x},210 ${line(now)} ${now[now.length - 1].x},210"/>` : ''}
    <polyline class="line-previous" points="${line(before)}"/><polyline class="line-current" points="${line(now)}"/>
    ${dots(before, 'dot-previous', year - 1)}${dots(now, 'dot-current', year)}
    ${[1, 5, 10, 15, 20, 25, 30].map(day => `<text x="${x(day - 1).toFixed(1)}" y="228">dia ${day}</text>`).join('')}</svg>` : '<p class="chart-empty">Ainda não há vendas anotadas neste mês.</p>';
}

function renderRevenueBars(year, month) {
  const current = revenueRules.yearSummary(revenueData, year);
  const previous = revenueRules.yearSummary(revenueData, year - 1);
  const maximum = Math.max(100000, ...current.map(item => item.revenue), ...previous.map(item => item.revenue));
  const bar = (item, x, kind, label, name) => `<rect class="${kind}" x="${x}" y="${210 - item.revenue / maximum * 180}" width="17" height="${item.revenue / maximum * 180}" rx="3"><title>${name} de ${label}: ${revenueReais(item.revenue)}</title></rect>`;
  $('#revenueBarsLegend').innerHTML = `<span class="legend-previous">● ${year - 1}</span> <span class="legend-current">● ${year}</span>. Passe o mouse para ver o valor.`;
  $('#revenueBars').innerHTML = `<svg viewBox="0 0 700 235" role="img" aria-label="Vendas por mês">${revenueGrid(maximum)}
    ${revenueMonths.map((name, index) => {
      const x = 76 + index * 51.5;
      return `${bar(previous[index], x, 'bar-previous', year - 1, name)}${bar(current[index], x + 19, 'bar-current', year, name)}<text class="${index + 1 === month ? 'marked' : ''}" x="${x + 18}" y="228">${name.slice(0, 3)}</text>`;
    }).join('')}</svg>`;
}

function renderRevenueSummary(year, month) {
  renderRevenueCards(year, month);
  renderRevenueChart(year, month);
  renderRevenueBars(year, month);
  renderRevenueAnnual(year);
}

function renderRevenue() {
  revenueSelectors();
  const year = Number($('#revenueYear').value);
  const month = Number($('#revenueMonth').value);
  renderRevenueDaily(year, month);
  renderRevenueSummary(year, month);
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
    renderRevenueSummary(Number($('#revenueYear').value), Number($('#revenueMonth').value));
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

function moveRevenueMonth(step) {
  const date = new Date(Number($('#revenueYear').value), Number($('#revenueMonth').value) - 1 + step, 1);
  if (![...$('#revenueYear').options].some(option => Number(option.value) === date.getFullYear())) return;
  $('#revenueYear').value = String(date.getFullYear());
  $('#revenueMonth').value = String(date.getMonth() + 1);
  renderRevenue();
}
$('#revenuePrevious').addEventListener('click', () => moveRevenueMonth(-1));
$('#revenueNext').addEventListener('click', () => moveRevenueMonth(1));
$('#revenueAnnual').addEventListener('click', event => {
  if (!event.target.dataset.month) return;
  $('#revenueMonth').value = event.target.dataset.month;
  renderRevenue();
  $('#revenueCards').scrollIntoView({ behavior: 'smooth' });
});

$('#importRevenueButton').addEventListener('click', async () => {
  try {
    const result = await window.gestorNfe.importRevenue();
    if (!result) return;
    await refreshRevenue();
    toast(`Importação concluída: ${result.days} dias novos.`);
  } catch (error) { toast(error.message, true); }
});
