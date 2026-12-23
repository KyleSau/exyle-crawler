import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchOrScrape } from '../src/fetch.mjs';
import { isPublicAddress } from '../src/public_address.mjs';
import { PACE, findSaved, politely } from '../src/saved.mjs';

PACE.betweenMs = 0;

// No test here goes online: `fetchImpl` stands in for both the site and the Internet Archive.
const story = 'The partner page as it was, with plain words about the work they do together. '.repeat(12);
const html = (body, title = 'Page') => `<html><head><title>${title}</title></head><body>${body}</body></html>`;

/** A site that answers `live` and an Archive that holds `copy` of it from 5 October 2024 (or nothing). */
function world({ live, copy, day = '20241005213551', copyStatus = 200 }) {
  const asked = [];
  const reply = (url, status, body, type = 'text/html; charset=utf-8') => { const r = new Response(body, { status, headers: { 'content-type': type } }); Object.defineProperty(r, 'url', { value: url }); return r; };
  const fetchImpl = async (address, options = {}) => {
    const url = String(address);
    asked.push({ url, agent: new Headers(options.headers).get('user-agent') });
    if (url.startsWith('https://archive.org/wayback/available?url=')) {
      const page = decodeURIComponent(url.split('?url=')[1]);
      return reply(url, 200, JSON.stringify({ url: page, archived_snapshots: copy ? { closest: { status: '200', available: true, url: `http://web.archive.org/web/${day}/${page}`, timestamp: day } } : {} }), 'application/json');
    }
    if (url.startsWith('https://web.archive.org/web/')) return reply(url, copyStatus, copy);
    if (live instanceof Error) throw live;
    return reply(live.at || url, live.status, live.body);
  };
  return { asked, archive: () => asked.filter((a) => /archive\.org/.test(a.url)), read: (url, o) => fetchOrScrape(url, { fetchImpl, allowRender: false, ...o }) };
}
const gone = { status: 404, body: html('<h1>Oops! Page Not Found</h1><p>The link you followed does not exist.</p>') };
const refused = { status: 403, body: html('<h1>Sorry, you have been blocked</h1>') };

test('a page that is gone or refused is read from the Archive, and says so with the date', async () => {
  for (const [live, status, why] of [[gone, 404, /does not exist any more/], [refused, 403, /refused this request/]]) {
    const w = world({ live, copy: html(`<main><h1>Cloudera</h1><p>${story}</p><a href="/more">More about it</a></main>`) });
    const p = await w.read('https://site.com/partner/cloudera/');
    assert.match(p.markdown, /# Cloudera/);
    assert.equal(p.status, status, 'the site\'s own answer is kept');
    assert.equal(p.saved.date, '2024-10-05');
    assert.match(p.saved.url, /^https:\/\/web\.archive\.org\/web\/20241005213551\/https:\/\/site\.com\//);
    assert.match(p.note, why);
    assert.match(p.note, /copy from 5 October 2024, not the live page/);
    assert.match(p.markdown, /\]\(https:\/\/site\.com\/more\)/, 'links lead to the site, not into the Archive');
    assert.ok(w.archive().every((a) => /exyle-page-reader/.test(a.agent)), 'the Archive is told who asks');
  }
});

test('nothing is made up: no copy, a copy of a block page, or a busy Archive leave the site\'s answer as it was', async () => {
  for (const o of [{ live: refused }, { live: refused, copy: html('<p>Checking your browser</p>', 'Just a moment...') }]) {
    const p = await world(o).read('https://site.com/a');
    assert.equal(p.problem, 'blocked');
    assert.equal(p.saved, undefined);
  }
  const dead = Object.assign(new Error('fetch failed'), { cause: { code: 'ENOTFOUND' } });
  await assert.rejects(world({ live: dead }).read('https://site.com/a'), /fetch failed/);
});

test('a page that was read, asks for a sign-in, or is not to be looked up never reaches the Archive', async () => {
  const copy = html(`<main><p>${story}</p></main>`);
  const good = world({ live: { status: 200, body: html(`<main><p>${story}</p></main>`) }, copy });
  assert.equal((await good.read('https://site.com/a')).saved, undefined);
  const login = world({ live: { status: 401, body: html('<p>Sign in</p>') }, copy });
  await login.read('https://site.com/a');
  const off = world({ live: gone, copy });
  await off.read('https://site.com/a', { allowSaved: false });
  for (const w of [good, login, off]) assert.equal(w.archive().length, 0);
  for (const url of ['http://localhost/a', 'http://192.168.1.4/a', 'http://[::1]/a', 'https://wiki.corp/a', 'https://nas/a', 'https://me:pw@site.com/a', 'https://site.com:8443/a',
    'https://site.com/a?token=1', 'https://site.com/a?X-Amz-Signature=1', 'https://site.com/reset?key=9', 'https://docs.site.com/d/1aB9xKq27LmZpQ84rTyUvWx3/edit', 'file:///c:/a', 'nonsense']) {
    assert.equal(isPublicAddress(url), false, url);
    const w = world({ live: gone, copy });
    await w.read(url).catch(() => {});
    assert.equal(w.archive().length, 0, url);
  }
  for (const url of ['https://site.com/', 'https://www.site.co.uk/blog/2024/a-long-title-with-words?page=2', 'http://site.com/News/Item_12.html']) assert.equal(isPublicAddress(url), true, url);
});

test('an address that leads to a home page now is read from the Archive, or named as what it is', async () => {
  const home = (at) => ({ status: 200, at, body: html(`<main><h1>Welcome</h1><p>${'All that our company does, in a few words. '.repeat(12)}</p></main>`) });
  const copy = html(`<main><h1>Cloudera</h1><p>${story}</p></main>`);
  const p = await world({ live: home('https://www.site.com/en/'), copy }).read('https://site.com/partner/cloudera');
  assert.match(p.markdown, /# Cloudera/);
  assert.deepEqual([p.ok, p.status, p.finalUrl, p.saved.reason], [true, 200, 'https://site.com/partner/cloudera', 'moved']);
  assert.match(p.note, /^The site sends this address to a home page now \(https:\/\/www\.site\.com\/en\/\)\. This text is the Internet Archive's copy from 5 October 2024/);
  assert.equal((await world({ live: home('https://www.site.com/'), copy }).read('https://site.com/7781')).saved?.reason, 'moved');
  const none = await world({ live: home('https://newname.com/') }).read('https://site.com/partner/cloudera');
  assert.match(none.markdown, /# Welcome/);
  assert.match(none.note, /This is that home page, not the page asked for/);
  for (const [url, at] of [['https://site.com/en', 'https://site.com/'], ['https://site.com/index.html', 'https://site.com/'], ['https://site.com/a', 'https://site.com/a/'], ['https://site.com/search', 'https://site.com/?q='],
    ['https://short.link/x7Kq2', 'https://site.com/'], ['https://short.link/offer', 'https://site.com/'], ['https://site.com/blog', 'https://blog.site.com/'], ['https://site.com/products/gadget', 'https://gadget.com/'], ['https://go.site.com/l/91/2020-01-01/b7x', 'https://site.com/']]) {
    const w = world({ live: home(at), copy });
    const q = await w.read(url);
    assert.deepEqual([q.saved, q.note, w.archive().length], [undefined, undefined, 0], url);
  }
});

test('the Archive is asked only while there is time for an answer', async () => {
  const w = world({ live: gone, copy: html(`<main><p>${story}</p></main>`) });
  assert.equal((await w.read('https://site.com/a', { totalMs: 5000 })).problem, 'not-found');
  assert.equal(w.archive().length, 0);
});

test('copies are read one after another with a pause, and only a few may wait', async () => {
  PACE.betweenMs = 40;
  try {
    const at = [];
    let now = 0;
    let most = 0;
    const one = () => politely(async () => { at.push(Date.now()); most = Math.max(most, ++now); await new Promise((r) => { setTimeout(r, 5); }); now--; return 'read'; });
    const got = await Promise.all([one(), one(), one(), one(), one()]);
    assert.deepEqual(got, ['read', 'read', 'read', null, null]);
    assert.equal(most, 1);
    assert.ok(at[2] - at[0] >= 70, String(at[2] - at[0]));
  } finally { PACE.betweenMs = 0; }
});

test('after a rest the Archive is asked again, and a copy it will not hand over is named with its address', async () => {
  PACE.restMs = 60;
  try {
    const w = world({ live: refused, copy: '<h1>429 Too Many Requests</h1>', copyStatus: 429 });
    const p = await w.read('https://site.com/a');
    assert.equal(p.problem, 'blocked');
    assert.equal(p.ok, false);
    assert.equal(p.saved, undefined);
    assert.match(p.note, /has a copy from 5 October 2024 \(https:\/\/web\.archive\.org\/web\/20241005213551\/https:\/\/site\.com\/a\), but it is turning requests away/);
    const asked = w.archive().length;
    await w.read('https://site.com/b');
    assert.equal(w.archive().length, asked, 'nothing more is sent while it rests');
    await new Promise((r) => { setTimeout(r, 80); });
    const back = world({ live: gone, copy: html(`<main><p>${story}</p></main>`) });
    assert.equal((await back.read('https://site.com/c')).saved.date, '2024-10-05');
  } finally { PACE.restMs = 15 * 60 * 1000; }
});

// Last on purpose: it makes the reader leave the Archive alone.
test('the part of an address after # is not sent, and a busy Archive is left alone for a while', async () => {
  const w = world({ live: gone, copy: html(`<main><p>${story}</p></main>`) });
  await w.read('https://site.com/a#my-notes');
  assert.ok(!w.archive()[0].url.includes('my-notes'));
  let asked = 0;
  const busy = async () => { asked++; return new Response('', { status: 429 }); };
  assert.equal(await findSaved('https://site.com/a', { fetchImpl: busy }), null);
  assert.equal(await findSaved('https://site.com/b', { fetchImpl: busy }), null);
  assert.equal(asked, 1);
});
