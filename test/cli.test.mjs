// The command line, run as a program of its own against a small server on this computer.

import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { makePdf } from './doc-fixtures.cjs';

const BIN = fileURLToPath(new URL('../bin/exyle-crawler.mjs', import.meta.url));
const words = 'A sentence that belongs to the page. '.repeat(12);
const page = (title, body) => `<html><head><title>${title}</title></head><body><nav><a href="/nav">Menu</a></nav><main><h1>${title}</h1><p>${words}</p>${body}</main></body></html>`;
const PAGES = {
  '/': page('Start', '<p><a href="/one">First</a> and <a href="/two">second</a></p>'),
  '/one': page('One', '<p><a href="/deep">Deeper</a></p>'),
  '/two': page('Two', ''),
  '/deep': page('Deep', ''),
  '/nav': page('Nav', ''),
};
let server;
let base;

before(async () => {
  server = http.createServer((req, res) => {
    const path = new URL(req.url, 'http://x').pathname;
    if (path === '/report.pdf') { res.writeHead(200, { 'content-type': 'application/pdf' }); return res.end(makePdf([['Sales went up.']])); }
    if (path === '/wall') { res.writeHead(403, { 'content-type': 'text/html' }); return res.end('<h1>Access denied</h1>'); }
    if (path === '/sitemap.xml') { res.writeHead(200, { 'content-type': 'application/xml' }); return res.end(`<urlset><url><loc>${base}/one</loc></url><url><loc>${base}/two</loc></url></urlset>`); }
    res.writeHead(PAGES[path] ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(PAGES[path] || '<h1>Not here</h1>');
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  base = 'http://127.0.0.1:' + server.address().port;
});
after(() => { server.closeAllConnections(); server.close(); });

/** Runs the command. It gets no Firecrawl key and no browser, so nothing is spent and nothing opens. */
function run(...args) {
  const env = { ...process.env, CHROME_PATH: process.execPath };
  for (const name of Object.keys(env)) if (/^FIRECRAWL_/i.test(name)) delete env[name];
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BIN, ...args], { env, windowsHide: true });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, out, err }));
  });
}

test('a page comes out as Markdown, without its menu and with nothing else around it', async () => {
  const got = await run(base + '/one');
  assert.equal(got.code, 0, got.err);
  assert.ok(got.out.startsWith('# One\n'), got.out.slice(0, 80));
  assert.ok(!got.out.includes('Menu'));
  assert.equal(got.err, '');
  assert.equal((await run('scrape', base + '/one')).out, got.out);
});

test('a PDF comes out as its text only', async () => {
  const got = await run(base + '/report.pdf');
  assert.deepEqual([got.code, got.out.trim(), got.err], [0, 'Sales went up.', '']);
});

test('a refused page prints no content, says so, and ends with code 1', async () => {
  const got = await run(base + '/wall', '--no-archive');
  assert.deepEqual([got.code, got.out], [1, '']);
  assert.match(got.err, /\/wall: The site refused this request/);
});

test('a site that cannot be reached is named with the reason', async () => {
  const spare = http.createServer();
  await new Promise((r) => { spare.listen(0, '127.0.0.1', r); });
  const { port } = spare.address();
  await new Promise((r) => { spare.close(r); }); // now nobody answers there
  const got = await run(`http://127.0.0.1:${port}/`, '--no-archive');
  assert.deepEqual([got.code, got.out], [1, '']);
  assert.match(got.err, /: fetch failed: ECONNREFUSED/);
});

test('several pages come in the order given, each under its address, and --json gives them as a list', async () => {
  const got = await run(base + '/two', base + '/one');
  assert.equal(got.code, 0, got.err);
  assert.deepEqual(got.out.match(/^<!-- .* -->$/gm), [`<!-- ${base}/two -->`, `<!-- ${base}/one -->`]);
  const list = JSON.parse((await run(base + '/two', base + '/one', '--json')).out);
  assert.deepEqual(list.map((p) => [p.title, p.ok]), [['Two', true], ['One', true]]);
});

test('crawl follows the site\'s links as far as it is told', async () => {
  const titles = async (...more) => JSON.parse((await run('crawl', base + '/', '--json', ...more)).out).pages.map((p) => p.title).sort();
  const all = await titles();
  assert.ok(['Deep', 'One', 'Start', 'Two'].every((t) => all.includes(t)), String(all));
  assert.ok(!(await titles('--depth', '1')).includes('Deep'));
  assert.equal((await titles('--pages', '2')).length, 2);
});

test('map lists a site\'s addresses, and refuses this computer unless told otherwise', async () => {
  const got = await run('map', base + '/', '--allow-local', '--search', 'one');
  assert.deepEqual([got.code, got.out.trim()], [0, base + '/one']);
  const refused = await run('map', base + '/');
  assert.equal(refused.code, 1);
  assert.match(refused.err, /private or localhost/);
});

test('help, the version and mistakes in a command', async () => {
  assert.match((await run('--help')).out, /exyle-crawler crawl <address>/);
  assert.equal((await run('--version')).out.trim(), JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version);
  for (const [args, said] of [[['--nonsense', base], /nonsense/], [['crawl'], /Which address/], [['crawl', base, '--pages', 'many'], /--pages needs a whole number/], [['ftp://site.com/a'], /not a web address/], [['search'], /searched for/]]) {
    const got = await run(...args);
    assert.deepEqual([got.code, got.out], [2, ''], String(args));
    assert.match(got.err, said);
  }
});
