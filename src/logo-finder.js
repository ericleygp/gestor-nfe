const FREE_MAIL = new Set([
  'gmail.com', 'hotmail.com', 'outlook.com', 'yahoo.com', 'yahoo.com.br', 'live.com', 'icloud.com', 'uol.com.br',
  'bol.com.br', 'terra.com.br', 'ig.com.br', 'globo.com', 'msn.com', 'protonmail.com', 'hotmail.com.br',
  'outlook.com.br', 'gmx.com', 'zipmail.com.br', 'r7.com'
]);

const ACCOUNTANT_HINTS = /(contab|assessoria|escritorio|contador)/i;

function extractDomain(email) {
  const match = String(email || '').trim().toLowerCase().match(/@([a-z0-9-]+(?:\.[a-z0-9-]+)+)$/);
  if (!match) return '';
  const domain = match[1];
  if (FREE_MAIL.has(domain) || ACCOUNTANT_HINTS.test(domain)) return '';
  return domain;
}

function findIconUrls(html, baseUrl) {
  const urls = [];
  const tags = String(html || '').match(/<link\b[^>]*>/gi) || [];
  const candidates = [];
  tags.forEach(tag => {
    const rel = (tag.match(/\brel\s*=\s*["']([^"']+)["']/i) || [])[1] || '';
    const href = (tag.match(/\bhref\s*=\s*["']([^"']+)["']/i) || [])[1];
    if (!href || !/icon/i.test(rel)) return;
    const rank = /apple-touch-icon/i.test(rel) ? 0 : 1;
    try { candidates.push({ rank, url: new URL(href, baseUrl).href }); } catch (error) { /* ignora */ }
  });
  candidates.sort((a, b) => a.rank - b.rank).forEach(item => urls.push(item.url));
  try { urls.push(new URL('/favicon.ico', baseUrl).href); } catch (error) { /* ignora */ }
  return [...new Set(urls)];
}

async function fetchWithTimeout(fetchFn, url, ms = 8000, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try { return await fetchFn(url, { ...options, signal: controller.signal, redirect: 'follow' }); }
  finally { clearTimeout(timer); }
}

async function findCompanyDomain(fetchFn, taxId) {
  const digits = String(taxId || '').replace(/\D/g, '');
  if (digits.length !== 14) return '';
  const response = await fetchWithTimeout(fetchFn, `https://brasilapi.com.br/api/cnpj/v1/${digits}`);
  if (!response.ok) return '';
  const data = await response.json();
  return extractDomain(data.email);
}

// Devolve [{ url, buffer }] com os icones candidatos do site, do melhor para o pior.
async function downloadIconCandidates(fetchFn, domain) {
  const found = [];
  let html = '';
  let base = `https://${domain}/`;
  try {
    const page = await fetchWithTimeout(fetchFn, base);
    if (page.ok) { html = await page.text(); base = page.url || base; }
  } catch (error) { /* tenta so o favicon */ }
  for (const url of findIconUrls(html, base)) {
    try {
      const res = await fetchWithTimeout(fetchFn, url);
      if (!res.ok) continue;
      const buffer = Buffer.from(await res.arrayBuffer());
      if (buffer.length > 20 && buffer.length < 2000000) found.push({ url, buffer });
    } catch (error) { /* proximo */ }
  }
  return found;
}

module.exports = { extractDomain, findIconUrls, findCompanyDomain, downloadIconCandidates };
