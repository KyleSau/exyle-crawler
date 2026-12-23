// The person's own Firecrawl account, for a page this computer cannot get itself.
//
// Off unless they set FIRECRAWL_API_KEY. One page is one request and costs one credit. FIRECRAWL_DAILY_CREDITS caps
// what a day may cost: 30 when it is not set, which keeps a month inside the free 1,000, and 0 for never. The count is
// kept on disk, so several programs on this computer share one cap. FIRECRAWL_API_URL names a server of their own.
//
// The service learns which address was read, so it is asked only after this computer has failed, and never for an
// address that is private, personal or holds a key (public_address.mjs). It is told to keep no copy. The key goes into
// the request's header and nowhere else.

import { appendFileSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { isPersonalAddress, isPublicAddress, leadsOutside, tidyAddress } from './public_address.mjs';
import { stateDir } from './state.mjs';

const SERVICE = 'https://api.firecrawl.dev';
export const LIMITS = {
  dayCredits: 30,
  atOnce: 2, // what a free account may have open
  askMs: 45000,
  leastMs: 8000, // with less time than this left, it is not asked at all
  waitMs: 20000, // the longest pause it may ask for and still be waited for
  restMs: 10 * 60 * 1000, // after a refused key or an empty account
};
// It buys these pages from other companies, at 5 to 40 credits each.
const DEAR = /(^|\.)(linkedin\.com|instagram\.com|tiktok\.com|x\.com|twitter\.com)$/i;

let open = 0;
const queue = [];
let rest = { until: 0, why: '' };

/** For tests: forget that the service asked to be left alone. */
export function forgetRest() { rest = { until: 0, why: '' }; }

function setup(env) {
  const key = String(env.FIRECRAWL_API_KEY || '').trim();
  const given = String(env.FIRECRAWL_DAILY_CREDITS ?? '').trim();
  const cap = given ? Math.floor(Number(given)) || 0 : LIMITS.dayCredits;
  return key && cap > 0 ? { key, cap, service: String(env.FIRECRAWL_API_URL || SERVICE).trim().replace(/\/+$/, '') } : null;
}

/** Today's count: a file with one + for each credit and one - for each that was not charged after all. */
function countFile() {
  const dir = stateDir('firecrawl');
  const today = new Date().toISOString().slice(0, 10) + '.txt';
  for (const name of readdirSync(dir)) if (/^\d{4}-\d\d-\d\d\.txt$/.test(name) && name < today) rmSync(join(dir, name), { force: true });
  return join(dir, today);
}

/** Counts one credit before it is spent. False when the day is full, and also when the count cannot be kept. */
function take(cap) {
  try {
    const file = countFile();
    appendFileSync(file, '+');
    const marks = readFileSync(file, 'utf8');
    const spent = marks.split('+').length - marks.split('-').length;
    if (spent <= cap) return { settle: (credits) => { try { appendFileSync(file, credits > 0 ? '+'.repeat(Math.ceil(credits) - 1) : '-'); } catch { /* the first mark stands */ } } };
    appendFileSync(file, '-');
  } catch { /* nowhere to write */ }
  return false;
}

async function inTurn(work) {
  if (open >= LIMITS.atOnce) await new Promise((r) => { queue.push(r); });
  else open++;
  try { return await work(); } finally {
    const next = queue.shift();
    if (next) next(); else open--;
  }
}

const first = (x) => { const v = Array.isArray(x) ? x[0] : x; return typeof v === 'string' ? v : ''; };

/**
 * Ask for one page, with an answer before the time `until`. Gives null when no account is set up; { missed } with a sentence saying why there is no page; or
 * { html, markdown, bytes, status, finalUrl, contentType, title, description, credits }.
 */
export async function askHosted(address, { fetchImpl = globalThis.fetch, lookup, until = Infinity, env = process.env } = {}) {
  const account = setup(env);
  if (!account) return null;
  if (!isPublicAddress(address) || isPersonalAddress(address) || /^#[/!]/.test(new URL(address).hash)) return { missed: 'Firecrawl was not asked, because the address looks private.' };
  const url = tidyAddress(address);
  const host = new URL(url).hostname;
  if (DEAR.test(host)) return { missed: 'Firecrawl was not asked, because it charges many credits for this site.' };
  if (!(await leadsOutside(host, lookup))) return { missed: 'Firecrawl was not asked, because the address looks private.' };

  return inTurn(async () => {
    if (Date.now() < rest.until) return { missed: rest.why };
    const askMs = Math.min(LIMITS.askMs, until - Date.now() - 2000);
    if (askMs < LIMITS.leastMs) return { missed: 'Firecrawl was not asked, because there was no time left for it.' };
    const credit = take(account.cap);
    if (!credit) return { missed: `Firecrawl was not asked: today's limit of ${account.cap} credits (FIRECRAWL_DAILY_CREDITS) is used up.` };
    const request = {
      method: 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + account.key },
      // The page as it is now, kept nowhere, and a PDF as the file itself: read there, it would cost a credit a page.
      body: JSON.stringify({ url, formats: ['markdown', 'rawHtml'], parsers: [], maxAge: 0, storeInCache: false, timeout: askMs }),
    };
    let response;
    let answer;
    try {
      for (let again = true; ; again = false) {
        response = await fetchImpl(account.service + '/v2/scrape', { ...request, signal: AbortSignal.timeout(Math.max(1, Math.min(askMs + 10000, until - Date.now()))) });
        if (response.status !== 429 || !again) break;
        const pause = (Number(response.headers.get('retry-after')) || 5) * 1000;
        if (pause > LIMITS.waitMs || Date.now() + pause + LIMITS.leastMs > until) break;
        await new Promise((r) => { setTimeout(r, pause); });
      }
      answer = await response.json().catch(() => null);
    } catch {
      return { missed: 'Firecrawl was asked and did not answer.' }; // it may still have been charged, so it stays counted
    }

    const data = answer?.success ? answer.data : null;
    if (!data) {
      credit.settle(0);
      const why = { 401: 'Firecrawl did not accept the key in FIRECRAWL_API_KEY.', 402: 'The Firecrawl account has no credits left.', 429: 'Firecrawl is over its limit of requests for now.' }[response.status];
      if (!why) return { missed: 'Firecrawl was asked and could not read it either.' };
      rest = { until: Date.now() + (response.status === 429 ? LIMITS.waitMs : LIMITS.restMs), why };
      return { missed: why };
    }
    const facts = data.metadata || {};
    const credits = Number.isFinite(facts.creditsUsed) ? facts.creditsUsed : 1;
    credit.settle(credits);
    const text = [data.markdown, data.rawHtml].map((x) => (typeof x === 'string' ? x : ''));
    const file = text.find((x) => /^\s*JVBERi0/.test(x)); // %PDF- in base64
    return {
      html: file ? '' : text[1],
      markdown: file ? '' : text[0].trim(),
      bytes: file ? Buffer.from(file, 'base64') : null,
      status: Number(facts.statusCode) || 200,
      finalUrl: first(facts.url) || first(facts.sourceURL) || url,
      contentType: first(facts.contentType) || 'text/html',
      title: first(facts.title),
      description: first(facts.description),
      credits,
    };
  });
}
