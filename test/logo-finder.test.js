const test = require('node:test');
const assert = require('node:assert/strict');
const { extractDomain, findIconUrls } = require('../src/logo-finder');

test('extractDomain ignora e-mail gratuito e de contabilidade', () => {
  assert.equal(extractDomain('vendas@empresa.com.br'), 'empresa.com.br');
  assert.equal(extractDomain('fulano@gmail.com'), '');
  assert.equal(extractDomain('fiscal@contabilexemplo.com.br'), '');
  assert.equal(extractDomain('sem-arroba'), '');
});

test('findIconUrls prefere apple-touch-icon e inclui favicon.ico', () => {
  const html = '<link rel="icon" href="/a.png"><link rel="apple-touch-icon" href="/b.png">';
  const urls = findIconUrls(html, 'https://empresa.com.br/');
  assert.deepEqual(urls, ['https://empresa.com.br/b.png', 'https://empresa.com.br/a.png', 'https://empresa.com.br/favicon.ico']);
});
