// Page fetching and scraping helpers.
//
//   - plain HTTP first, with a ladder of browser identities; move to the next when a site answers with a bot wall
//   - the text is decoded with the page's own character set, and read by readable.mjs as Markdown and plain text
//   - PDF, Word, Excel, PowerPoint and OpenDocument files are read as documents
//   - a help center, an npm package or a post on X is read from the site's own open feed (open_feeds.mjs)
//   - when the markup is a shell, a wall or an error, the page is opened in the computer's own Chrome (render.mjs)
//     and the better of the two readings is returned
//   - with the person's own Firecrawl key set, a page that stays refused or broken is read through their account
//     (hosted.mjs), and the result says so
//   - when the site refuses, or no longer has the page, the Internet Archive's copy is read instead (saved.mjs) and
//     named as such in `saved` and `note`
//   - a page that could not be read says so in `problem` and `note`; a block page is never passed off as content
//   - no robots.txt lookup at all: a page disallowed in robots.txt is still read

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { readDocument as readDocumentHere } from './documents.mjs';
import { decodeEntities } from './dom.mjs';
import { askHosted } from './hosted.mjs';
import { askFeed } from './open_feeds.mjs';
import { isPersonalAddress } from './public_address.mjs';
import { readPage } from './readable.mjs';
import { renderMarkup } from './render.mjs';
import { ARCHIVE_HEADERS, PACE, findSaved, leaveAlone, politely } from './saved.mjs';

export { decodeEntities, readPage };

export const IDENTITIES = [
  {
    name: 'chrome-mac',
    ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    headers: { Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8', 'Accept-Language': 'en-US,en;q=0.9' },
  },
  {
    name: 'firefox',
    ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:133.0) Gecko/20100101 Firefox/133.0',
    headers: { Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'Accept-Language': 'en-US,en;q=0.5' },
  },
  {
    name: 'chrome-windows',
    ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    headers: { Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8', 'Accept-Language': 'en-US,en;q=0.9' },
  },
];

const WALL_STATUS = new Set([401, 403, 407, 429, 503]);
const MAX_BYTES = 20 * 1024 * 1024;
// What bot walls say. Only looked for on short pages, so an article about them is not taken for one.
const WALL_TEXT = /just a moment|attention required|checking (if the site connection is secure|your browser)|performing security verification|security check|verify(ing)? (that )?you are (a )?human|you have been blocked|enable (javascript|js) and (cookies|disable)|please enable (cookies|js)|access denied|access to this page has been denied|pardon our interruption|unusual traffic|request unsuccessful\. incapsula|are you a robot|press (&|and) hold|ddos protection by|click the button below to continue shopping/i;
// The same in words that a real page may use too, so only on a page that says next to nothing else.
const WALL_WORDS = /prove your humanity|robot or human|(confirm|verify|verifying|making sure) (that )?you(['\u2019]re| are) (a |not a )?(human|bot|robot)|request (was|has been) blocked/i;

/** Text of a page or fragment, one line per block. `raw` keeps menus and footers. */
export function htmlToText(fragment, { raw = false } = {}) {
  return readPage(fragment, undefined, { raw }).text;
}

/** { title, description, text, markdown, links, meta, size, needsScript, from } of a page's markup. */
export function extract(html, baseUrl = 'https://example.invalid/', options = {}) {
  return readPage(html, baseUrl, options);
}

/** Bytes to text, using the character set the page names: byte order mark, HTTP header, <meta>, then a check. */
export function decodeBody(bytes, contentType = '') {
  const b = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  let label = b[0] === 0xff && b[1] === 0xfe ? 'utf-16le' : b[0] === 0xfe && b[1] === 0xff ? 'utf-16be' : b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf ? 'utf-8' : '';
  if (!label) label = (/charset\s*=\s*["']?\s*([\w.:-]+)/i.exec(contentType) || [])[1] || '';
  if (!label) {
    const head = b.subarray(0, 4096).toString('latin1');
    label = (/<meta\b[^>]*charset\s*=\s*["']?\s*([\w.:-]+)/i.exec(head) || /^\s*<\?xml[^>]*encoding\s*=\s*["']([\w.:-]+)/i.exec(head) || [])[1] || '';
    if (/^utf-?16/i.test(label)) label = 'utf-8'; // a page that says so in plain bytes cannot be UTF-16
  }
  if (!label || /^utf-?8$/i.test(label)) {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(b); } catch { /* some bytes are not UTF-8 */ }
    const text = new TextDecoder('utf-8').decode(b);
    if (label && (text.match(/\ufffd/g) || []).length < text.length / 200) return text; // says UTF-8, with a few bad bytes
    label = 'windows-1252';
  }
  try { return new TextDecoder(label).decode(b); } catch { return new TextDecoder('utf-8').decode(b); }
}

const DOC_TYPES = [
  [/application\/(x-)?pdf/i, 'pdf'], [/wordprocessingml/i, 'docx'], [/spreadsheetml/i, 'xlsx'], [/presentationml/i, 'pptx'],
  [/opendocument\.text/i, 'odt'], [/opendocument\.spreadsheet/i, 'ods'], [/opendocument\.presentation/i, 'odp'],
];

/** The kind of document a response holds ('pdf', 'docx', ...), or '' for a page. */
function documentKind(bytes, contentType, url) {
  if (bytes.subarray(0, 1024).includes('%PDF-')) return 'pdf';
  for (const [re, ext] of DOC_TYPES) if (re.test(contentType) && !(ext === 'pdf' && /^\s*</.test(bytes.subarray(0, 64).toString('latin1')))) return ext;
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) return (/\.(docx|xlsx|pptx|odt|ods|odp)$/i.exec(new URL(url).pathname) || [])[1]?.toLowerCase() || '';
  return '';
}

// A wall can come with status 200 and no words at all, only the check in a frame or a script.
const WALL_MARKUP = /_Incapsula_Resource|captcha-delivery\.com|px-captcha|awsWafCookieDomainList|window\.rbzns/i;

function looksLikeWall(status, page, html = '') {
  if (WALL_STATUS.has(status)) return true;
  if (page.size < 40 && html.length < 20000 && WALL_MARKUP.test(html)) return true;
  if (page.size < 600 && (WALL_WORDS.test(page.title) || WALL_WORDS.test(page.text))) return true;
  return page.size < 1500 && (WALL_TEXT.test(page.title) || WALL_TEXT.test(page.text));
}

/** What went wrong with a page, for the reader of the result; nothing when it was read. */
function judge(page) {
  const say = (problem, note) => { page.problem = problem; page.note = note; return page; };
  if (page.wall) { page.ok = false; return say('blocked', 'The site refused this request, so this is its block page and not the content. Another source, or a saved copy of the page, may have it.'); }
  if (page.status === 404 || page.status === 410) return say('not-found', 'The site says this page does not exist. The address may be old or mistyped.');
  if (page.status >= 400) return say('error', `The site answered with error ${page.status}.`);
  if (!page.text.trim() && !page.problem) return say('empty', 'No text was found on this page.');
  return page;
}

/** True when a page is somebody's own: it asks for a sign-in, and does not just turn this reader away. */
function asksSignIn({ status, headers }, page, html) {
  if (status === 407 || (status === 401 && (headers?.get?.('www-authenticate') || /\b(sign|log)[ -]?in\b/i.test(page.text)))) return true;
  return page.size < 1500 && /<input\b[^>]*type\s*=\s*["']?password/i.test(html);
}

function pickIdentity(nameOrNull) {
  if (!nameOrNull) return null;
  const found = IDENTITIES.find((i) => i.name === nameOrNull);
  return found || { name: nameOrNull, ua: nameOrNull, headers: {} };
}

/** A document in the shape of a page. */
async function readFile(kind, bytes, address, readDocument) {
  const name = decodeURIComponent((new URL(address).pathname.split('/').pop() || 'document').replace(/%(?![0-9a-f]{2})/gi, '%25'));
  const page = { title: name, description: '', markdown: '', text: '', links: [], size: 0, kind };
  try {
    const got = await readDocument(name.toLowerCase().endsWith('.' + kind) ? name : `document.${kind}`, bytes);
    page.text = page.markdown = String(got.text || '').trim();
    page.pages = got.pages;
  } catch (error) {
    page.problem = 'unreadable';
    page.note = error?.message || 'The document could not be read.';
  }
  return page;
}

async function readBytes(response) {
  if (typeof response.arrayBuffer !== 'function') return Buffer.from(await response.text(), 'utf8');
  if (!response.body?.getReader) return Buffer.from(await response.arrayBuffer());
  const parts = [];
  let size = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    size += value.length;
    if (size > MAX_BYTES) { await reader.cancel().catch(() => {}); break; }
  }
  return Buffer.concat(parts);
}

/**
 * Read one address over plain HTTP. Options: timeoutMs, maxChars, identity, raw, images, and
 * readDocument(name, bytes) -> { text, pages? }, the reader for PDF and Office files.
 */
export async function fetchPage(url, options = {}) {
  const {
    timeoutMs = 15000,
    maxChars = 400000,
    identity = null,
    raw = false,
    images = false,
    fetchImpl = globalThis.fetch,
    maxIdentities = IDENTITIES.length,
    readDocument = readDocumentHere,
    headers = null, // sent as they are, in place of a browser identity
    base = null, // the address the page's own links are relative to, when it is not where the page was read
    hops = 0,
  } = options;

  const started = Date.now();
  const forced = pickIdentity(identity);
  const ladder = headers ? [{ name: 'plain', headers }] : forced ? [forced] : IDENTITIES.slice(0, maxIdentities);

  let last = null;
  let failed = null;
  let failures = 0;
  for (const ident of ladder) {
    let response;
    let bytes;
    try {
      response = await fetchImpl(url, {
        headers: { ...(ident.ua ? { 'User-Agent': ident.ua } : {}), ...(ident.headers || {}) },
        redirect: 'follow',
        signal: AbortSignal.timeout(timeoutMs),
      });
      bytes = await readBytes(response);
    } catch (error) {
      failed = error;
      // A dropped connection gets one more try, a moment later. A timeout, an unknown name or a bad certificate would only repeat.
      if (++failures > 1 || last || error?.name === 'TimeoutError' || /ENOTFOUND|CERT|ERR_TLS|SELF_SIGNED|INVALID_URL/.test(String(error?.cause?.code || error?.code))) break;
      await new Promise((r) => { setTimeout(r, 400); });
      continue;
    }
    const contentType = response.headers?.get?.('content-type') || '';
    const finalUrl = response.url || url;
    const kind = response.ok ? documentKind(bytes, contentType, finalUrl) : '';
    let html = '';
    let page;
    if (kind) {
      page = await readFile(kind, bytes, finalUrl, readDocument);
    } else if (!contentType || /html/i.test(contentType) || (/xml|text\/plain/i.test(contentType) && /^\s*(<!doctype html|<html)/i.test(bytes.subarray(0, 200).toString('latin1')))) {
      html = decodeBody(bytes, contentType);
      page = readPage(html, base || finalUrl, { raw, images });
    } else if (/^(image|audio|video|font)\//i.test(contentType) || (/octet-stream|zip|x-msdownload/i.test(contentType) && bytes.subarray(0, 512).includes(0))) {
      page = { title: '', description: '', markdown: '', text: '', links: [], size: 0, problem: 'not-text', note: `This address is a file (${contentType.split(';')[0]}, ${bytes.length.toLocaleString('en-US')} bytes), not a page.` };
    } else {
      html = decodeBody(bytes, contentType);
      const text = /html|xml/i.test(contentType) ? decodeEntities(html).trim() : html.trim();
      page = { title: '', description: '', markdown: text, text, links: [], size: text.length };
    }
    last = { response, html, ident, page, finalUrl, contentType, wall: !kind && looksLikeWall(response.status, page, html) };
    if (!last.wall) break;
  }
  if (!last) throw failed;

  const { response, html, ident, page, finalUrl, contentType, wall } = last;
  if (page.refresh && page.size < 300 && hops < 3 && !base) {
    try {
      const next = new URL(page.refresh, finalUrl).toString();
      if (/^https?:/i.test(next) && next !== finalUrl) return { ...(await fetchPage(next, { ...options, hops: hops + 1 })), url };
    } catch { /* not an address: keep this page */ }
  }
  return judge({
    url,
    finalUrl,
    status: response.status,
    ok: !!response.ok && !wall,
    contentType,
    identity: ident.name,
    wall,
    rendered: false,
    title: page.title,
    description: page.description || undefined,
    ...page.meta,
    ...(page.kind ? { document: page.kind, pages: page.pages } : {}),
    ...(page.problem ? { problem: page.problem, note: page.note } : {}),
    ...(asksSignIn(response, page, html) ? { signIn: true } : {}),
    text: page.text.slice(0, maxChars),
    markdown: page.markdown.slice(0, maxChars),
    size: page.size,
    prose: page.prose,
    needsScript: !!page.needsScript,
    html: html.slice(0, maxChars),
    links: page.links,
    elapsedMs: Date.now() - started,
  });
}

export function findChrome() {
  const envPath = process.env.CHROME_PATH;
  if (envPath && existsSync(envPath)) return envPath;
  const win = process.platform === 'win32';
  const local = process.env.LOCALAPPDATA || '';
  const absolute = win
    ? [
        join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        join(process.env.PROGRAMFILES || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
        join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Google', 'Chrome', 'Application', 'chrome.exe'),
        join(local, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        join(process.env.PROGRAMFILES || 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      ]
    : [
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        '/Applications/Chromium.app/Contents/MacOS/Chromium',
        '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
        '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
        '/usr/bin/google-chrome',
        '/usr/bin/google-chrome-stable',
        '/usr/bin/chromium',
        '/usr/bin/chromium-browser',
      ];
  for (const p of absolute) {
    if (p && existsSync(p)) return p;
  }
  if (!win) {
    for (const name of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'brave-browser']) {
      try {
        const p = execFileSync('which', [name], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
        if (p) return p;
      } catch {
        // not on PATH
      }
    }
  }
  return null;
}

/** Open a page in headless Chrome and return its markup once its scripts have run. */
export async function scrapeJs(url, options = {}) {
  return (await openInChrome(url, options)).html;
}

function openInChrome(url, { timeoutMs = 25000, chromePath = findChrome(), extraArgs = [], settleMs } = {}) {
  if (!chromePath) return Promise.reject(new Error('scrapeJs: no Chrome/Chromium binary found (set CHROME_PATH)'));
  return renderMarkup(url, { chromePath, timeoutMs, extraArgs, settleMs }).catch((error) => { throw new Error('scrapeJs: ' + (error.message || error)); });
}

// scrapeJsPage: render with headless Chrome and return the same page shape as
// fetchPage, with rendered: true.
export async function scrapeJsPage(url, options = {}) {
  const started = Date.now();
  const { maxChars = 400000, raw = false, images = false } = options;
  const got = await openInChrome(url, options);
  const page = readPage(got.html, got.finalUrl || url, { raw, images });
  const wall = looksLikeWall(got.status, page, got.html);
  const signIn = asksSignIn(got, page, got.html);
  return judge({
    url,
    ...(signIn ? { signIn } : {}),
    finalUrl: got.finalUrl || url,
    status: got.status,
    ok: got.status >= 200 && got.status < 400 && !wall,
    contentType: got.contentType || 'text/html',
    identity: 'headless-chrome',
    wall,
    rendered: true,
    title: page.title,
    description: page.description || undefined,
    ...page.meta,
    text: page.text.slice(0, maxChars),
    markdown: page.markdown.slice(0, maxChars),
    size: page.size,
    prose: page.prose,
    needsScript: page.needsScript,
    html: got.html,
    links: page.links,
    elapsedMs: Date.now() - started,
  });
}

/** Of a plain and a rendered reading of the same address, the one with the content. */
function better(plain, rendered) {
  if (rendered.wall && plain.problem === 'empty') return rendered; // says why there is nothing
  if (rendered.wall !== plain.wall) return rendered.wall ? plain : rendered;
  if (rendered.ok !== plain.ok) return rendered.ok ? rendered : plain;
  // The browser's reading is the page as people see it, so it also wins when it is only a little shorter.
  return rendered.size > plain.size * (plain.needsScript ? 0.5 : 0.9) || (rendered.prose ?? 0) > (plain.prose ?? 0) + 200 ? rendered : plain;
}

/** The page as its site publishes it for programs, in the shape of any other page, or null. */
async function readFeed(url, { maxChars = 400000, images = false, fetchImpl } = {}) {
  const got = await askFeed(url, { fetchImpl });
  if (!got) return null;
  const page = got.html ? readPage(`<body><main>${got.html}</main></body>`, url, { images }) : { ...plainText(got.markdown, images), links: [] };
  if (!page.size) return null;
  return {
    url,
    finalUrl: url,
    status: 200,
    ok: true,
    contentType: 'application/json',
    identity: 'open-feed',
    wall: false,
    rendered: false,
    title: got.title,
    description: got.description || undefined,
    language: got.language,
    author: got.author,
    published: got.published,
    modified: got.modified,
    note: got.note,
    text: page.text.slice(0, maxChars),
    markdown: page.markdown.slice(0, maxChars),
    size: page.size,
    prose: page.size,
    needsScript: false,
    html: (got.html || '').slice(0, maxChars),
    links: page.links,
  };
}

/** Markdown that somebody else wrote: { markdown, text, size }, without its pictures unless they are wanted. */
function plainText(given, images) {
  const markdown = (images ? given : given.replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[\s*\]\([^)]*\)/g, '')).trim();
  const text = markdown.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/^#{1,6} /gm, '');
  return { markdown, text, size: text.replace(/\s+/g, '').length };
}

/** Why a page is worth a credit of the person's Firecrawl account, or '' when it is not or may not be. */
function hostedReason(page, failure) {
  if (!page) return /ECONNRESET|EPIPE|EPROTO|SOCKET|CERT|ERR_TLS|ERR_SSL|TimeoutError/i.test(`${failure?.cause?.code} ${failure?.code} ${failure?.name}`) ? 'The site did not give this computer a proper answer.' : '';
  if (page.document || page.signIn || /not-found|not-text|unreadable/.test(page.problem || '')) return '';
  if (page.problem === 'blocked') return 'The site refused this computer.';
  if (page.problem === 'error') return `The site answered this computer with error ${page.status}.`;
  if (page.problem === 'empty') return 'The page came to this computer without any text.';
  if (page.size < 200) return 'The page came to this computer almost empty.';
  return page.needsScript && !page.rendered ? 'The page needs a browser, and did not open in the one on this computer.' : '';
}

/** The page as Firecrawl got it, in the shape of any other page; { missed } with the reason; or null without an account. */
async function readHosted(url, why, live, options = {}) {
  const { maxChars = 400000, raw = false, images = false, readDocument = readDocumentHere, fetchImpl, lookup, until } = options;
  if (live?.finalUrl && live.finalUrl !== url && isPersonalAddress(live.finalUrl)) return null; // it led to a sign-in
  const got = await askHosted(url, { fetchImpl, lookup, until });
  if (!got || got.missed) return got;
  if (got.finalUrl !== url && isPersonalAddress(got.finalUrl)) return { missed: 'Firecrawl was sent to a sign-in.' };
  const kind = got.bytes ? documentKind(got.bytes, 'application/pdf', got.finalUrl) : '';
  const page = kind ? await readFile(kind, got.bytes, got.finalUrl, readDocument) : readPage(got.html, got.finalUrl, { raw, images });
  if (!kind && !raw) {
    // Both start from the same markup. Theirs is taken only when it holds much more, so when ours left something out.
    const theirs = plainText(got.markdown, images);
    if (theirs.size > page.size * 1.5) Object.assign(page, theirs, { prose: theirs.size });
  }
  const refused = !kind && looksLikeWall(got.status, page, got.html);
  if (refused || got.status >= 400 || !page.text.trim()) return { missed: refused ? 'Firecrawl was refused as well.' : got.status >= 400 ? `Firecrawl got error ${got.status}.` : 'Firecrawl found no text either.' };
  if (page.size < 400 && asksSignIn(got, page, got.html)) return { missed: 'Firecrawl was asked to sign in.' }; // a shop's page often holds a sign-in form as well
  if (!kind && live?.ok && page.size < (live.size < 200 ? live.size * 1.2 : 200)) return null; // nothing gained: the page is that short
  return {
    url,
    finalUrl: got.finalUrl,
    status: got.status,
    ok: true,
    contentType: got.contentType,
    identity: 'firecrawl',
    wall: false,
    rendered: false,
    title: page.title || got.title,
    description: page.description || got.description || undefined,
    ...page.meta,
    ...(kind ? { document: kind, pages: page.pages } : {}),
    via: 'firecrawl',
    note: `${why} This text is the live page as Firecrawl read it, for ${got.credits} credit${got.credits === 1 ? '' : 's'} of the account whose key is set here.`,
    text: page.text.slice(0, maxChars),
    markdown: page.markdown.slice(0, maxChars),
    size: page.size,
    prose: page.prose,
    needsScript: false,
    html: got.html.slice(0, maxChars),
    links: page.links,
  };
}

const longDate = (iso) => new Date(iso + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

/** True when an address of one page ended up at a home page: what was asked for is not there any more. */
function sentHome(url, finalUrl) {
  const from = new URL(url);
  const to = new URL(finalUrl);
  // A language, or a name for the home page itself, is not a page of its own.
  const parts = (u) => u.pathname.toLowerCase().split('/').filter((part) => part && !/^([a-z]{2}([-_][a-z]{2,4})?|(index|default|home|main|start|welcome)(\.\w+)?)$/.test(part));
  const asked = parts(from);
  if (!asked.length || parts(to).length || to.search) return false;
  if (from.hostname.replace(/^www\./, '') === to.hostname.replace(/^www\./, '')) return true;
  // At another site it may be right: a short link to a home page, or a section that got a site of its own.
  return asked.length > 1 && /^[a-z]{4,}(-[a-z]+)*$/.test(asked.at(-1)) && !asked.some((part) => to.hostname.includes(part));
}

/** Why a saved copy may stand in for what the site answered, or '' when it may not. */
function savedReason(page, failure) {
  if (!page) return /ENOTFOUND|ECONN|CERT|TLS|TIMEDOUT|TIMEOUT|SOCKET|TimeoutError/i.test(`${failure?.cause?.code} ${failure?.code} ${failure?.name}`) ? 'The site could not be reached.' : '';
  if (page.via || page.document || page.signIn || isPersonalAddress(page.finalUrl)) return ''; // read already, or somebody's own page
  if (page.problem === 'blocked') return 'The site refused this request.';
  if (page.problem === 'not-found') return 'The site says this page does not exist any more.';
  if (page.problem === 'error') return `The site answered with error ${page.status}.`;
  if (page.problem === 'empty') return 'The site returned a page with no text.';
  return page.ok && sentHome(page.url, page.finalUrl) ? `The site sends this address to a home page now (${page.finalUrl}).` : '';
}

/**
 * The Internet Archive's copy in the shape of a page; { busy: copy } when it has one but is turning requests away; or
 * null when there is none worth reading.
 */
async function readSaved(url, why, live, options = {}) {
  const { timeoutMs = PACE.copyMs, maxChars = 400000, raw = false, images = false, fetchImpl, until = Infinity } = options;
  const within = (ms) => Math.max(1, Math.min(ms, until - Date.now()));
  return politely(async () => {
    if (within(PACE.leastMs) < PACE.leastMs) return null; // no time left for it
    const hit = await findSaved(url, { fetchImpl, timeoutMs: within(PACE.lookupMs) });
    if (!hit) return null;
    const copy = await fetchPage(hit.url, { timeoutMs: within(timeoutMs), raw, images, fetchImpl, base: hit.original, headers: ARCHIVE_HEADERS, readDocument: options.readDocument, maxChars });
    if (copy.status === 429 || copy.status === 503) { leaveAlone(); return { busy: hit }; }
    if (!copy.ok || copy.wall || (copy.problem && copy.problem !== 'empty')) return null;
    if (!copy.document && (copy.size < 80 || (!live?.ok && copy.size <= (live?.size || 0) / 2))) return null;
    if (WALL_TEXT.test(copy.title) && copy.size < 1500) return null; // the Archive was turned away too
    const { problem, html, elapsedMs, ...rest } = copy;
    return {
      ...rest,
      url,
      finalUrl: live?.ok ? url : live?.finalUrl || url,
      status: live ? live.status : null,
      ok: true,
      wall: false,
      rendered: false,
      identity: 'internet-archive',
      saved: { date: hit.date, url: hit.view, reason: live?.problem || (live ? 'moved' : 'unreachable') },
      note: `${why} This text is the Internet Archive's copy from ${longDate(hit.date)}, not the live page, so it may be out of date.`,
      html,
    };
  });
}

// fetchOrScrape: the site's own open feed for the few kinds of page that have one, else a plain fetch; if the response
// is a bot wall, a thin stub or an unrendered JS shell, open it in headless Chrome unless allowRender is false.
// timeoutMs, maxChars, identity, raw, images and readDocument may be given at the top level or in fetchOptions.
// When they have set a Firecrawl key, their account is asked for a page that the browser here could not open either.
// allowHosted: false never asks it. allowSaved: false never asks the Internet Archive. Both are only asked while there
// is time: many agents give up on a tool after a minute, and then even the refusal would be lost (totalMs).
// For measuring: onStep(from, page) is told what there was after the site itself ('site') and after Firecrawl ('firecrawl').
export async function fetchOrScrape(url, options = {}) {
  const { render = false, allowRender = true, allowHosted = true, allowSaved = true, minTextChars = 200, totalMs = 55000 } = options;
  const shared = {};
  for (const k of ['maxChars', 'raw', 'images']) if (options[k] !== undefined) shared[k] = options[k];
  const fetchOptions = { ...shared, ...options.fetchOptions };
  for (const k of ['timeoutMs', 'identity', 'readDocument', 'fetchImpl']) if (options[k] !== undefined && options[k] !== null) fetchOptions[k] ??= options[k];
  const renderOptions = { ...shared, ...options.renderOptions };

  const started = Date.now();
  // A document has no scripts to run: Chrome would show its own viewer.
  if (render && /\.(pdf|docx|xlsx|pptx|odt|ods|odp)$/i.test(new URL(url).pathname)) return fetchPage(url, fetchOptions);

  if (!render && !fetchOptions.raw && !fetchOptions.identity) {
    const fed = await readFeed(url, fetchOptions).catch(() => null);
    if (fed) return { ...fed, elapsedMs: Date.now() - started };
  }

  let page = null;
  let failure = null;
  if (render) page = await scrapeJsPage(url, renderOptions);
  else try { page = await fetchPage(url, fetchOptions); } catch (error) { failure = error; }
  if (page && (page.document || page.problem === 'not-text')) return page;
  const missing = page && (page.status === 404 || page.status === 410);
  const thin = !page || page.wall || page.needsScript || page.problem === 'empty' || (!page.ok && !missing) || (!missing && Math.min(page.size, page.prose ?? page.size) < minTextChars && /<script\b/i.test(page.html));
  // A page that reads as a few lines but carries scripts often fills in the rest itself. The browser's reading is only
  // taken when it has as much text, so a short page that is complete stays as it was read.
  const short = page && page.ok && !page.problem && page.size < 1000 && /<script\b/i.test(page.html);
  const useBrowser = !render && (thin || short) && allowRender && !/ENOTFOUND/.test(String(failure?.cause?.code));
  if (useBrowser) {
    try {
      const rendered = await scrapeJsPage(url, renderOptions);
      if (page?.signIn) rendered.signIn = true;
      page = page ? better(page, rendered) : rendered;
    } catch (error) {
      if (page) page.renderError = error.message || String(error);
    }
  }
  options.onStep?.('site', page);
  const until = started + totalMs;
  const why = allowHosted && (render || useBrowser) ? hostedReason(page, failure) : '';
  if (why) {
    const hosted = await readHosted(url, why, page, { ...fetchOptions, until }).catch(() => null);
    if (hosted?.missed && page) page.note = [page.note || why, hosted.missed].join(' ');
    else if (hosted && !hosted.missed) page = hosted;
  }
  options.onStep?.('firecrawl', page);
  const whySaved = savedReason(page, failure);
  if (whySaved && allowSaved) {
    try {
      const copy = await readSaved(url, whySaved, page, { ...fetchOptions, until });
      if (copy?.busy) {
        if (page) page.note = `${page.note || whySaved} The Internet Archive has a copy from ${longDate(copy.busy.date)} (${copy.busy.view}), but it is turning requests away right now.`;
      } else if (copy) page = copy;
    } catch { /* the Archive did not answer: keep what there is */ }
  }
  if (whySaved && page?.ok && !page.saved) page.note = `${whySaved} This is that home page, not the page asked for.`;
  if (!page) throw failure;
  page.elapsedMs = Date.now() - started;
  return page;
}

/** Why a request failed. Node says only "fetch failed" and puts the reason, such as ENOTFOUND, beside it. */
const reasonOf = (error) => [error?.message || String(error), error?.cause?.code || error?.cause?.message].filter(Boolean).join(': ');

// fetchUrls: read URLs in concurrent waves of 10, preserving input order. With `scrape` or `render`, each is read as
// fetchOrScrape reads it, so pages built by scripts work too.
export async function fetchUrls(urls, options = {}) {
  const { concurrency = 10, scrape = false, render = false, ...rest } = options;
  if (!Array.isArray(urls) || urls.length === 0) throw new Error('fetchUrls: pass at least one URL');
  const waveSize = Math.max(1, Math.floor(concurrency));
  const read = scrape || render ? (url) => fetchOrScrape(url, { ...rest, render }) : (url) => fetchPage(url, rest);
  const out = [];
  for (let i = 0; i < urls.length; i += waveSize) {
    const wave = urls.slice(i, i + waveSize);
    const settled = await Promise.all(
      wave.map((url) =>
        Promise.resolve().then(() => read(url)).catch((error) => ({
          url,
          finalUrl: url,
          status: null,
          ok: false,
          contentType: '',
          identity: null,
          wall: false,
          rendered: false,
          title: '',
          text: '',
          markdown: '',
          html: '',
          links: [],
          problem: 'unreachable',
          error: reasonOf(error),
          elapsedMs: 0,
        }))
      )
    );
    out.push(...settled);
  }
  return out;
}

// crawlSite: breadth-first crawl that follows same-origin links up to maxDepth
// and maxPages. Each page is fetched with fetchPage (no robots.txt lookup).
export async function crawlSite(startUrl, options = {}) {
  const {
    maxPages = 20,
    maxDepth = 2,
    concurrency = 5,
    sameOrigin = true,
    fetchOptions = {},
  } = options;

  let origin;
  try {
    origin = new URL(startUrl).origin;
  } catch {
    throw new Error('crawlSite: invalid start URL ' + startUrl);
  }

  const pages = [];
  const seen = new Set();
  const keyOf = (u) => {
    try {
      const x = new URL(u);
      x.hash = '';
      return x.toString();
    } catch {
      return u;
    }
  };
  let queue = [{ url: startUrl, depth: 0 }];
  seen.add(keyOf(startUrl));

  while (queue.length && pages.length < maxPages) {
    const level = queue;
    queue = [];
    for (let i = 0; i < level.length && pages.length < maxPages; i += concurrency) {
      const batch = level.slice(i, i + concurrency);
      const fetched = await Promise.all(
        batch.map(async (item) => {
          try {
            const page = await fetchPage(item.url, fetchOptions);
            return { ...page, depth: item.depth };
          } catch (error) {
            return { url: item.url, depth: item.depth, ok: false, status: null, title: '', text: '', links: [], error: reasonOf(error) };
          }
        })
      );
      for (const page of fetched) {
        if (pages.length >= maxPages) break;
        pages.push(page);
        if (!page.ok || page.depth >= maxDepth) continue;
        for (const link of page.links || []) {
          const linkUrl = typeof link === 'string' ? link : link.url;
          let parsed;
          try {
            parsed = new URL(linkUrl);
          } catch {
            continue;
          }
          if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
          if (sameOrigin && parsed.origin !== origin) continue;
          const key = keyOf(linkUrl);
          if (seen.has(key)) continue;
          seen.add(key);
          queue.push({ url: linkUrl, depth: page.depth + 1 });
        }
      }
    }
  }

  return { startUrl, pages, crawled: pages.length };
}
