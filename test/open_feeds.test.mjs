import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchOrScrape } from '../src/fetch.mjs';
import { feedOf } from '../src/open_feeds.mjs';

// No test here goes online: `fetchImpl` answers from this table, and refuses everything else.
function world(answers) {
  const asked = [];
  const fetchImpl = async (address, options = {}) => {
    const url = String(address);
    asked.push({ url, agent: new Headers(options.headers).get('user-agent') });
    const body = answers[url];
    const r = new Response(body === undefined ? '<h1>Access denied</h1>' : typeof body === 'string' ? body : JSON.stringify(body), { status: body === undefined ? 403 : 200, headers: { 'content-type': typeof body === 'object' ? 'application/json' : 'text/html' } });
    Object.defineProperty(r, 'url', { value: url });
    return r;
  };
  return { asked, read: (url, o) => fetchOrScrape(url, { fetchImpl, allowRender: false, ...o }) };
}
const story = 'Hold the button for three seconds until the light turns green, then let it go. '.repeat(8);
const article = { article: { title: 'Pair & reset the frame', body: `<p>${story}</p><ul><li><a href="/hc/en-us/articles/2">More help</a></li></ul>`, locale: 'en-us', created_at: '2024-01-02T03:04:05Z', edited_at: '2025-02-03T04:05:06Z' } };
const FEED = 'https://help.site.com/api/v2/help_center/en-us/articles/360051589374.json';

test('a help-center article comes from its open feed, in one request and under the reader\'s own name', async () => {
  const w = world({ [FEED]: article });
  const p = await w.read('https://help.site.com/hc/en-us/articles/360051589374-Pair-and-reset?utm_source=x');
  assert.deepEqual(w.asked.map((a) => a.url), [FEED]);
  assert.match(w.asked[0].agent, /compatible; page-reader/);
  assert.match(p.markdown, /^# Pair & reset the frame\n\nHold the button/);
  assert.match(p.markdown, /- \[More help\]\(https:\/\/help\.site\.com\/hc\/en-us\/articles\/2\)/);
  assert.deepEqual([p.ok, p.identity, p.title, p.language, p.published, p.modified], [true, 'open-feed', 'Pair & reset the frame', 'en-us', '2024-01-02T03:04:05Z', '2025-02-03T04:05:06Z']);
  assert.match(p.note, /own open feed/);
});

test('without an answer from the feed the page itself is read, as before', async () => {
  const url = 'https://help.site.com/hc/en-us/articles/360051589374-Pair';
  for (const feed of [undefined, { error: 'RecordNotFound' }, { article: { title: 'Empty', body: '' } }, 'not json']) {
    const w = world({ [FEED]: feed, [url]: `<html><body><main><h1>The page</h1><p>${story}</p></main></body></html>` });
    const p = await w.read(url);
    assert.match(p.markdown, /# The page/);
    assert.equal(p.identity, 'chrome-mac');
  }
  const w = world({ [FEED]: article, [url]: `<html><body><nav>Menu here</nav><main><p>${story}</p></main></body></html>` });
  for (const o of [{ raw: true }, { identity: 'firefox' }]) assert.notEqual((await w.read(url, o)).identity, 'open-feed');
});

test('an npm package is read from the registry, also one with a scope', async () => {
  const doc = (name) => ({ name, description: 'Small web framework', 'dist-tags': { latest: '5.1.0' }, time: { '5.1.0': '2025-03-31T14:01:01Z' }, readme: `![badge](https://b.io/x.svg)\n\n## Install\n\nSee [docs](https://x.org).\n\n${story}`,
    versions: { '4.0.0': {}, '5.1.0': { license: 'MIT', homepage: 'https://x.org/', repository: { url: 'git+https://github.com/x/x.git' }, dependencies: { accepts: '^2.0.0' } } } });
  const w = world({ 'https://registry.npmjs.org/express': doc('express'), 'https://registry.npmjs.org/@scope%2Fname': doc('@scope/name') });
  const p = await w.read('https://www.npmjs.com/package/express');
  assert.match(p.markdown, /^# express\n\nSmall web framework\n\nVersion 5\.1\.0, published 2025-03-31, licence MIT\.\n\n\[Homepage\]\(https:\/\/x\.org\/\) \[Repository\]\(https:\/\/github\.com\/x\/x\)\n\n`npm install express`\n\nDependencies: accepts \^2\.0\.0/);
  assert.match(p.markdown, /## Install\n\nSee \[docs\]/);
  assert.doesNotMatch(p.markdown, /badge/);
  assert.equal((await w.read('https://www.npmjs.com/package/@scope/name')).title, '@scope/name');
});

test('a post on X gives its text, author and day', async () => {
  const feed = 'https://publish.twitter.com/oembed?omit_script=1&dnt=1&url=https%3A%2F%2Ftwitter.com%2Fjack%2Fstatus%2F20';
  const w = world({ [feed]: { author_name: 'jack', html: '<blockquote class="twitter-tweet"><p lang="en" dir="ltr">just setting up my twttr</p>&mdash; jack (@jack) <a href="https://twitter.com/jack/status/20">March 21, 2006</a></blockquote>' } });
  for (const url of ['https://x.com/jack/status/20?s=20', 'https://twitter.com/jack/status/20/photo/1']) {
    const p = await w.read(url);
    assert.match(p.text, /just setting up my twttr\n— jack \(@jack\) March 21, 2006/);
    assert.deepEqual([p.author, p.language, p.title], ['jack', 'en', 'jack on X']);
  }
});

test('only the pages these sites publish are looked up there', () => {
  for (const url of ['https://help.site.com/hc/en-us', 'https://help.site.com/hc/en-us/sections/12', 'https://www.npmjs.com/search?q=x', 'https://www.npmjs.com/package/express/v/4.0.0', 'https://x.com/jack', 'https://notx.com/jack/status/20', 'ftp://help.site.com/hc/articles/1', 'nonsense']) assert.equal(feedOf(url), null, url);
  assert.equal(feedOf('https://help.site.com/hc/articles/12').url, 'https://help.site.com/api/v2/help_center/articles/12.json');
});
