import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fetchOrScrape, fetchPage } from '../src/fetch.mjs';
import { LIMITS, askHosted, forgetRest } from '../src/hosted.mjs';
import { isPersonalAddress, isPublicAddress, leadsOutside, tidyAddress } from '../src/public_address.mjs';

// Nothing here goes online: a server on this computer stands in for Firecrawl, `fetchImpl` for the sites, and there is
// no browser. The key is made up.
const KEY = 'fc-made-up-key';
const state = mkdtempSync(join(tmpdir(), 'exyle-hosted-'));
const story = 'The article as people see it, with plain words about the work that was done there. '.repeat(12);
const html = (body, title = 'Page') => `<html><head><title>${title}</title></head><body>${body}</body></html>`;
const good = html(`<nav><a href="/a">Home</a> <a href="/b">Shop</a></nav><main><h1>The harbour</h1><p>${story}</p><a href="/more">More</a></main><footer>Imprint</footer>`);

const asked = [];
let answer = null; // (request) => { status, headers, body }, or the page's markup
let most = 0;
const server = http.createServer(async (req, res) => {
  let sent = '';
  for await (const part of req) sent += part;
  const request = { path: req.url, key: req.headers.authorization, ...JSON.parse(sent) };
  asked.push(request);
  most = Math.max(most, ++server.now);
  await new Promise((r) => { setTimeout(r, 15); });
  server.now--;
  const given = await answer(request);
  const reply = typeof given === 'string' ? page(given) : given;
  res.writeHead(reply.status || 200, { 'content-type': 'application/json', ...reply.headers });
  res.end(typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body));
});
server.now = 0;
await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
const service = 'http://127.0.0.1:' + server.address().port;
const page = (rawHtml, more = {}) => ({ body: { success: true, data: { markdown: more.markdown ?? '# The harbour', rawHtml, metadata: { statusCode: 200, creditsUsed: 1, url: 'https://site.com/a', ...more.facts } } } });
const refusal = (status, code) => ({ status, body: { success: false, code, error: 'text of the service that nobody needs to see ' + KEY } });

const before = {};
for (const [name, value] of Object.entries({ EXYLE_CRAWLER_STATE: state, FIRECRAWL_API_KEY: KEY, FIRECRAWL_API_URL: service, FIRECRAWL_DAILY_CREDITS: undefined })) {
  before[name] = process.env[name];
  if (value === undefined) delete process.env[name]; else process.env[name] = value;
}
after(() => {
  for (const [name, value] of Object.entries(before)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  server.closeAllConnections();
  server.close();
  rmSync(state, { recursive: true, force: true });
});
beforeEach(() => {
  asked.length = 0;
  answer = () => good;
  forgetRest();
  delete process.env.FIRECRAWL_DAILY_CREDITS;
  process.env.FIRECRAWL_API_KEY = KEY;
  rmSync(join(state, 'firecrawl'), { recursive: true, force: true });
});
const spent = () => { const marks = readFileSync(join(state, 'firecrawl', readdirSync(join(state, 'firecrawl')).at(-1)), 'utf8'); return marks.split('+').length - marks.split('-').length; };

/** Reads an address of a site that answers `live`, on a computer without a browser. */
function read(live, { url = 'https://site.com/a', place = '93.184.216.34', ...options } = {}) {
  const fetchImpl = async (address, init) => {
    if (String(address).startsWith(service)) return fetch(address, init);
    if (live instanceof Error) throw live;
    const r = new Response(live.body, { status: live.status || 200, headers: { 'content-type': 'text/html; charset=utf-8', ...live.headers } });
    Object.defineProperty(r, 'url', { value: live.at || String(address) });
    return r;
  };
  return fetchOrScrape(url, { allowSaved: false, renderOptions: { chromePath: '' }, fetchOptions: { fetchImpl, lookup: async () => [{ address: place }] }, ...options });
}
const refused = { status: 403, body: html('<h1>Sorry, you have been blocked</h1>') };

test('a refused page is read through the account, and the result says so and what it cost', async () => {
  const p = await read(refused, { url: 'https://site.com/a?page=2&utm_source=mail&gclid=1#my-notes' });
  assert.deepEqual([p.ok, p.status, p.problem, p.identity, p.via], [true, 200, undefined, 'firecrawl', 'firecrawl']);
  assert.match(p.markdown, /# The harbour\n\nThe article as people see it/);
  assert.doesNotMatch(p.markdown, /Shop|Imprint/, 'read by our own reader');
  assert.match(p.markdown, /\]\(https:\/\/site\.com\/more\)/);
  assert.match(p.note, /^The site refused this computer\. This text is the live page as Firecrawl read it, for 1 credit of the account/);
  assert.equal(asked.length, 1);
  const { path, key, ...sent } = asked[0];
  assert.deepEqual([path, key], ['/v2/scrape', 'Bearer ' + KEY]);
  assert.deepEqual(sent, { url: 'https://site.com/a?page=2', formats: ['markdown', 'rawHtml'], parsers: [], maxAge: 0, storeInCache: false, timeout: LIMITS.askMs });
  assert.ok(!JSON.stringify(p).includes(KEY), 'the key is in no result');
  assert.equal(spent(), 1);
});

test('without a key, or with a cap of 0, nothing is ever sent and a refusal stays a refusal', async () => {
  delete process.env.FIRECRAWL_API_KEY;
  const p = await read(refused);
  assert.deepEqual([p.ok, p.problem, p.via], [false, 'blocked', undefined]);
  assert.doesNotMatch(p.note, /Firecrawl/);
  process.env.FIRECRAWL_API_KEY = KEY;
  for (const cap of ['0', 'none', '-3']) {
    process.env.FIRECRAWL_DAILY_CREDITS = cap;
    assert.equal((await read(refused)).problem, 'blocked', cap);
  }
  assert.equal(asked.length, 0);
});

test('it also helps with an error, an empty page, a page that needs a browser, and a dropped connection', async () => {
  const dropped = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
  for (const [live, why] of [
    [{ status: 502, body: html('<h1>Bad gateway</h1>') }, /error 502/],
    [{ body: '' }, /without any text/],
    [{ body: html('<div id="root">Loading</div><script></script>') }, /almost empty/],
    [{ body: html(`<div id="root"></div><script></script><p>${'Some data that came along. '.repeat(20)} You need to enable JavaScript to run this app.</p>`) }, /needs a browser/],
    [dropped, /did not give this computer a proper answer/],
  ]) {
    const p = await read(live);
    assert.match(p.note || '', why);
    assert.match(p.text, /The harbour/);
  }
});

test('it is not asked for a page that was read, is gone, or asks for a sign-in', async () => {
  const gone = { status: 404, body: html('<h1>Not found</h1>') };
  const never = [
    [{ body: good }], [gone], [{ body: html('<p>Closed today.</p>') }],
    [{ status: 401, headers: { 'www-authenticate': 'Basic' }, body: 'Sign in' }],
    [{ body: html('<form><input type="email"><input type="password"></form><script></script>') }],
    [{ at: 'https://site.com/login?next=/a', status: 403, body: 'No' }],
    [refused, { allowHosted: false }], [refused, { allowRender: false }],
    [Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } })],
  ];
  for (const [live, options] of never) await read(live, options).catch(() => {});
  assert.equal(asked.length, 0);
});

test('an address that is private, holds a key or is somebody\'s own never leaves the computer', async () => {
  const p = await read(refused, { place: '10.1.2.3' });
  assert.equal(p.problem, 'blocked');
  assert.match(p.note, /Firecrawl was not asked, because the address looks private/);
  for (const url of ['http://localhost/a', 'http://192.168.1.4/a', 'http://8.8.8.8/a', 'http://[::1]/a', 'https://wiki.corp/a', 'https://nas/a', 'https://me:pw@site.com/a', 'https://site.com:8443/a',
    'https://site.com/a?token=1', 'https://site.com/a?X-Amz-Signature=1', 'https://site.com/reset?key=9', 'https://docs.site.com/d/1aB9xKq27LmZpQ84rTyUvWx3/edit', 'https://site.com/s/1aB9-xKq27_LmZpQ84rTyUv', 'https://site.com/view?doc=1aB9xKq27LmZpQ84rTyUvWx3',
    'https://site.com/share/550e8400-e29b-41d4-a716-446655440000', 'https://site.com/Diary-0123456789abcdef0123456789abcdef', 'https://site.com/u?m=ann%40mail.com', 'https://site.com/my-account/orders', 'https://team.slack.com/archives/C1',
    'https://firm.sharepoint.com/a', 'https://site.com/#/inbox', 'https://www.linkedin.com/company/a', 'https://x.com/a']) {
    await read(refused, { url }).catch(() => {});
    assert.equal(asked.length, 0, url);
  }
  for (const url of ['https://site.com/', 'https://www.site.co.uk/blog/2024/a-long-title-with-words?page=2', 'https://help.site.com/hc/en-us/articles/360051589374-Showing-two-Calendars-Side-By-Side', 'https://site.com/SomeLongArticleTitleLikeThis2024?author=ann']) assert.equal(isPublicAddress(url), true, url);
  assert.equal(isPersonalAddress('https://site.com/blog/how-to-login'), false);
  assert.equal(tidyAddress('https://site.com/p?id=4&srsltid=AfmBOopPslyc_XkI1fUxu8q#top'), 'https://site.com/p?id=4');
});

test('a public name that leads into the own network is told apart', async () => {
  const leads = (...list) => leadsOutside('site.com', async () => list.map((address) => ({ address })));
  assert.deepEqual(await Promise.all([leads('93.184.216.34'), leads('2606:2800:220:1::1', '93.184.216.34')]), [true, true]);
  assert.deepEqual(await Promise.all([leads('10.1.2.3'), leads('93.184.216.34', '192.168.0.2'), leads('::ffff:10.0.0.1'), leads('fd00::1'), leads('100.100.1.1'), leads()]), Array(6).fill(false));
  assert.equal(await leadsOutside('site.com', async () => { throw new Error('ENOTFOUND'); }), false);
});

test('the day\'s cap holds for pages read at once and for other copies of the app, and what was free is not counted', async () => {
  process.env.FIRECRAWL_DAILY_CREDITS = '2';
  const got = await Promise.all([1, 2, 3, 4, 5].map((n) => read(refused, { url: 'https://site.com/' + n })));
  assert.deepEqual([got.filter((p) => p.ok).length, asked.length, spent()], [2, 2, 2]);
  assert.match(got.find((p) => !p.ok).note, /today's limit of 2 credits \(FIRECRAWL_DAILY_CREDITS\) is used up/);

  process.env.FIRECRAWL_DAILY_CREDITS = '4';
  answer = () => page('', { markdown: 'No', facts: { statusCode: 403, creditsUsed: 0 } });
  assert.match((await read(refused)).note, /Firecrawl was refused as well/);
  assert.equal(spent(), 2);
  answer = () => page(good, { facts: { creditsUsed: 5 } });
  assert.match((await read(refused)).note, /for 5 credits/);
  assert.equal(spent(), 7);
  await read(refused);
  assert.equal(asked.length, 4, 'nothing more today');
});

test('only a few pages are asked for at the same time', async () => {
  most = 0;
  const got = await Promise.all([1, 2, 3, 4, 5, 6].map((n) => read(refused, { url: 'https://site.com/' + n })));
  assert.deepEqual([got.filter((p) => p.ok).length, most], [6, LIMITS.atOnce]);
});

test('yesterday\'s count is not today\'s', async () => {
  await read(refused);
  const file = join(state, 'firecrawl', readdirSync(join(state, 'firecrawl'))[0]);
  rmSync(file);
  writeFileSync(join(state, 'firecrawl', '2020-01-01.txt'), '+'.repeat(500));
  assert.equal((await read(refused)).ok, true);
  assert.equal(readdirSync(join(state, 'firecrawl')).length, 1);
});

test('what went wrong at the service is told in plain words, and a refused key is not tried on every page', async () => {
  for (const [reply, why, again] of [
    [refusal(401), /did not accept the key/, 1], [refusal(402), /no credits left/, 1],
    [{ ...refusal(429), headers: { 'retry-after': '900' } }, /over its limit/, 1],
    [refusal(500, 'SCRAPE_TIMEOUT'), /could not read it either/, 2], [{ status: 200, body: 'not json' }, /could not read it either/, 2],
    [page('', { markdown: '' }), /found no text either/, 2], [page('<p>Gone</p>', { facts: { statusCode: 404 } }), /got error 404/, 2],
    [page('<h1>Just a moment...</h1>', { markdown: '' }), /refused as well/, 2],
  ]) {
    forgetRest();
    asked.length = 0;
    answer = () => reply;
    const p = await read(refused);
    assert.deepEqual([p.ok, p.problem], [false, 'blocked']);
    assert.match(p.note, why);
    assert.ok(!JSON.stringify(p).includes(KEY));
    assert.match((await read(refused)).note, why);
    assert.equal(asked.length, again, String(why));
  }
});

test('a short pause it asks for is kept, and then it is asked once more', async () => {
  let n = 0;
  answer = () => (n++ ? good : { ...refusal(429), headers: { 'retry-after': '0.05' } });
  assert.equal((await read(refused)).ok, true);
  assert.equal(asked.length, 2);
  assert.equal(spent(), 1);
});

test('their text is taken when it holds much more than ours, without pictures, and a PDF comes as the file', async () => {
  answer = () => page(html('<div style="display:none">x</div><p>Short.</p>'), { markdown: `# The harbour\n\n![boat](https://site.com/b.png)\n\n[![](x.png)](https://site.com/c)\n\n${story}[More](https://site.com/more)` });
  const p = await read(refused);
  assert.match(p.markdown, /^# The harbour\n+The article/);
  assert.doesNotMatch(p.markdown, /b\.png|x\.png/);
  assert.match(p.text, /More$/);
  answer = () => page('', { markdown: Buffer.from('%PDF-1.7 pretend').toString('base64'), facts: { url: 'https://site.com/files/report.pdf' } });
  const seen = [];
  const pdf = await read(refused, { url: 'https://site.com/files/report.pdf', readDocument: async (name, bytes) => { seen.push(name, bytes.toString()); return { text: 'Revenue grew', pages: 3 }; } });
  assert.deepEqual(seen, ['report.pdf', '%PDF-1.7 pretend']);
  assert.deepEqual([pdf.ok, pdf.document, pdf.pages, pdf.text, pdf.via], [true, 'pdf', 3, 'Revenue grew', 'firecrawl']);
  const thin = await read({ body: html('<div id="root">Loading</div><script></script>') }, { readDocument: async () => ({ text: 'Revenue grew' }) });
  assert.deepEqual([thin.document, thin.text], ['pdf', 'Revenue grew']);
});

test('what the site itself gave can be told apart from what the backup brought', async () => {
  const seen = [];
  const p = await read(refused, { onStep: (from, now) => seen.push([from, now.problem, now.via]) });
  assert.deepEqual(seen, [['site', 'blocked', undefined], ['firecrawl', undefined, 'firecrawl']]);
  assert.equal(p.via, 'firecrawl');
});

test('it is asked only while there is time for an answer', async () => {
  const p = await read(refused, { totalMs: 6000 });
  assert.equal(asked.length, 0);
  assert.deepEqual([p.ok, p.problem], [false, 'blocked']);
  assert.match(p.note, /no time left/);
  assert.equal((await read(refused, { totalMs: 20000 })).via, 'firecrawl');
  assert.ok(asked[0].timeout > 15000 && asked[0].timeout <= 18000, String(asked[0].timeout));
  answer = () => ({ ...refusal(429, 'RATE_LIMITED'), headers: { 'retry-after': '15' } });
  assert.match((await read(refused, { totalMs: 20000 })).note, /over its limit of requests/);
  assert.equal(asked.length, 2, 'a pause that is too long for the time left is not waited for');
});

test('a sign-in that Firecrawl was sent to is not taken for the page', async () => {
  for (const given of [page(good, { facts: { url: 'https://site.com/login?next=/a' } }), page(html('<h1>Welcome back, please enter your details</h1><form><input type="email"><input type="password"></form>'))]) {
    answer = () => given;
    const p = await read(refused);
    assert.deepEqual([p.ok, p.problem, p.via], [false, 'blocked', undefined]);
    assert.match(p.note, /sign/);
  }
  answer = () => good.replace('</main>', '</main><div class="drawer"><form><input type="password"></form></div>');
  assert.equal((await read(refused)).via, 'firecrawl', 'a page that only has a sign-in form at its side is a page');
});

test('with both, the live page comes before a saved copy, and the copy is the last resort', async () => {
  const p = await read(refused, { allowSaved: true });
  assert.deepEqual([p.via, p.saved], ['firecrawl', undefined]);
  const day = '20241005213551';
  const world = async (address, init) => {
    const url = String(address);
    if (url.startsWith(service)) return fetch(address, init);
    const reply = (body, status = 200, type = 'text/html') => { const r = new Response(body, { status, headers: { 'content-type': type } }); Object.defineProperty(r, 'url', { value: url }); return r; };
    if (url.startsWith('https://archive.org/')) return reply(JSON.stringify({ archived_snapshots: { closest: { status: '200', available: true, url: `http://web.archive.org/web/${day}/https://site.com/a` } } }), 200, 'application/json');
    return url.startsWith('https://web.archive.org/') ? reply(good) : reply(refused.body, 403);
  };
  answer = () => page('', { markdown: '', facts: { statusCode: 403, creditsUsed: 0 } });
  const copy = await fetchOrScrape('https://site.com/a', { renderOptions: { chromePath: '' }, fetchOptions: { fetchImpl: world, lookup: async () => [{ address: '93.184.216.34' }] } });
  assert.deepEqual([copy.via, copy.saved?.date, copy.ok], [undefined, '2024-10-05', true]);
});

test('asked by itself it gives null without an account', async () => {
  assert.equal(await askHosted('https://site.com/a', { env: {} }), null);
});

test('checks that come as a page are called refused, and a page that only mentions one is not', async () => {
  const at = (body, title, status) => fetchPage('https://site.com/a', { fetchImpl: async () => new Response(html(body, title), { status: status || 200, headers: { 'content-type': 'text/html' } }) });
  for (const [body, title] of [
    ['<h1>Prove your humanity</h1><p>Complete the challenge below and let us know you are a real person.</p>'],
    ['<h1>Robot or human?</h1><p>Activate and hold the button to confirm that you\u2019re human. Thank You!</p>'],
    ['<h1>Making sure you\'re not a bot!</h1><p>Loading...</p>', 'Making sure you\'re not a bot!'],
    ['<script>window.awsWafCookieDomainList = [];</script>'], ['<script>window.rbzns={"seed":"g3"};winsocks();</script>'],
  ]) assert.equal((await at(body, title)).problem, 'blocked', body);
  assert.equal((await at('<h1>Not Acceptable</h1><p>Request was blocked due to suspicious behavior.</p>', '', 406)).problem, 'blocked');
  for (const body of ['<h1>Contact</h1><p>If you are a human seeing this field, please leave it empty.</p>', `<h1>Robot or human?</h1><p>${story}</p>`]) assert.equal((await at(body)).problem, undefined, body);
});
