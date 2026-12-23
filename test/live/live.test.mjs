// These ask the real internet: the search engines and example.com. Run them with "npm run test:live".

import test from 'node:test';
import assert from 'node:assert/strict';
import { webSearch, searchNews } from '../../src/search.mjs';
import { fetchPage, fetchOrScrape, fetchUrls } from '../../src/fetch.mjs';

delete process.env.FIRECRAWL_API_KEY; // a test spends nobody's credits
const live = (name, fn) => test(name, { timeout: 45000 }, fn);

live('live web search returns fused results with scores and engine tags', async () => {
  const result = await webSearch('web page to markdown', { limit: 8 });
  assert.ok(result.results.length >= 1, 'expected at least one result, notes: ' + result.notes.join(' | '));
  for (const r of result.results) {
    assert.ok(r.rank >= 1);
    assert.ok(typeof r.title === 'string' && r.title.length > 0);
    assert.match(r.url, /^https?:\/\//);
    assert.ok(r.score > 0);
    assert.ok(Array.isArray(r.engines) && r.engines.length >= 1);
  }
  assert.ok(result.engines.some((e) => e.ok && e.count > 0), 'at least one engine should have answered');
  assert.ok(Array.isArray(result.notes));
  for (const note of result.notes) assert.match(note, /^web_search: /);
  assert.ok(result.elapsedMs < 15000, 'search took ' + result.elapsedMs + 'ms');
});

live('live news search uses the news vertical', async () => {
  const result = await searchNews('artificial intelligence', { limit: 5 });
  assert.equal(result.vertical, 'news');
  assert.ok(result.results.length >= 1, 'expected at least one news result, notes: ' + result.notes.join(' | '));
  const enginesUsed = new Set(result.results.flatMap((r) => r.engines));
  assert.ok(enginesUsed.has('gnews-rss') || enginesUsed.has('bing-news-rss'));
});

live('live fetchPage and fetchOrScrape read example.com', async () => {
  const page = await fetchPage('https://example.com/');
  assert.equal(page.ok, true);
  assert.equal(page.status, 200);
  assert.match(page.title, /Example Domain/i);
  assert.match(page.text, /documentation examples/i);

  const scraped = await fetchOrScrape('https://example.com/');
  assert.equal(scraped.ok, true);
  assert.match(scraped.text, /documentation examples/i);
});

live('live fetchUrls reads three URLs in one wave batch', async () => {
  const urls = ['https://example.com/', 'https://example.org/', 'https://example.net/'];
  const pages = await fetchUrls(urls, { timeoutMs: 15000 });
  assert.equal(pages.length, 3);
  assert.ok(pages.every((p) => p.ok && p.status === 200));
  assert.ok(pages.every((p) => /documentation examples/i.test(p.text)));
});
