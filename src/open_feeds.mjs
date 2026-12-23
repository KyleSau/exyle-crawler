// Pages that a site also publishes for programs. These sites turn programs away at the page itself, or build it by
// script, and answer openly at the address meant for them. So that one is asked first, under a name that does not pose
// as a browser.
//
//   help centers   Zendesk runs those of many companies, at /hc/<language>/articles/<number>
//   npm packages   the registry holds what the page shows: the readme, the version, the licence
//   posts on X     the text, the author and the day, from the service for embedding a post

import { parseHtml, rawText } from './dom.mjs';

const HEADERS = { 'User-Agent': 'Mozilla/5.0 (compatible; page-reader)', Accept: 'application/json' };
const MAX_CHARS = 20_000_000; // a package with thousands of versions is long

const safe = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;');
const web = (s) => (/^(git\+)?https?:\/\//.test(s || '') ? s.replace(/^git\+/, '').replace(/\.git$/, '') : '');

const FEEDS = [
  {
    host: /./,
    path: /^\/hc\/(?:([a-z]{2,3}(?:-[a-z0-9]{2,4})?)\/)?articles\/(\d+)/i,
    at: (u, m) => `${u.origin}/api/v2/help_center/${m[1] ? m[1].toLowerCase() + '/' : ''}articles/${m[2]}.json`,
    read: ({ article: a }) => a?.body && {
      title: a.title, html: `<h1>${safe(a.title)}</h1>${a.body}`, published: a.created_at, modified: a.edited_at || a.updated_at, language: a.locale,
      note: 'This is the article from the help center\'s own open feed, without the comments below it.',
    },
  },
  {
    host: /^(www\.)?npmjs\.com$/,
    path: /^\/package\/((?:@[\w.~-]+\/)?[\w.~-]+)\/?$/,
    at: (u, m) => 'https://registry.npmjs.org/' + m[1].replace('/', '%2F'),
    read: (p) => {
      const version = p['dist-tags']?.latest;
      const now = p.versions?.[version];
      if (!now) return null;
      const facts = [`Version ${version}`, p.time?.[version] && 'published ' + p.time[version].slice(0, 10), now.license && `licence ${now.license.type || now.license}`].filter(Boolean).join(', ');
      const links = [['Homepage', now.homepage], ['Repository', now.repository?.url]].filter(([, to]) => web(to)).map(([name, to]) => `[${name}](${web(to)})`).join(' ');
      const needs = Object.entries(now.dependencies || {}).map(([name, range]) => `${name} ${range}`).join(', ');
      const readme = /^ERROR: No README/.test(p.readme || '') ? '' : (p.readme || '').trim();
      return {
        title: p.name, description: p.description, modified: p.time?.[version],
        markdown: [`# ${p.name}`, p.description, facts + '.', links, `\`npm install ${p.name}\``, needs && 'Dependencies: ' + needs, readme].filter(Boolean).join('\n\n'),
        note: 'This is the package from npm\'s own open registry.',
      };
    },
  },
  {
    host: /^((www|mobile)\.)?(x|twitter)\.com$/,
    path: /^\/\w+\/status(?:es)?\/(\d+)/,
    at: (u, m) => 'https://publish.twitter.com/oembed?omit_script=1&dnt=1&url=' + encodeURIComponent(`https://twitter.com${m[0]}`),
    read: (p) => p.html && {
      title: `${p.author_name} on X`, author: p.author_name, html: p.html, language: parseLanguage(p.html),
      note: 'This is the post from X\'s own service for embedding posts, without replies or pictures.',
    },
  },
];

function parseLanguage(html) { return /<p\b[^>]*\blang="([\w-]+)"/.exec(html)?.[1]; }

/** The open feed that carries a page: { url, read }, or null when there is none for this address. */
export function feedOf(address) {
  let u;
  try { u = new URL(address); } catch { return null; }
  for (const feed of FEEDS) {
    const m = feed.host.test(u.hostname) && /^https?:$/.test(u.protocol) ? feed.path.exec(u.pathname) : null;
    if (m) return { url: feed.at(u, m), read: feed.read };
  }
  return null;
}

/** What the feed holds: { title, html or markdown, description, author, published, modified, language, note }; or null. */
export async function askFeed(address, { fetchImpl = globalThis.fetch, timeoutMs = 10000 } = {}) {
  const feed = feedOf(address);
  if (!feed) return null;
  const response = await fetchImpl(feed.url, { headers: HEADERS, signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) return null;
  const text = await response.text();
  if (text.length > MAX_CHARS) return null;
  const got = feed.read(JSON.parse(text));
  return got && (got.markdown || rawText(parseHtml(got.html)).trim()) ? got : null;
}
