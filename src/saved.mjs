// The Internet Archive's copy of a page, for when a site refuses the request or no longer has the page.
//
// This asks another library for its own public copy. It does not try the site again, and the result always says that it
// is a saved copy and from which day. Only plain public addresses are looked up (public_address.mjs): one that names a
// private network, a sign-in or a key says something about the person who has it, so it is never sent.

import { isPersonalAddress, isPublicAddress, tidyAddress } from './public_address.mjs';

const API = 'https://archive.org/wayback/available';
const HEADERS = { 'User-Agent': 'Mozilla/5.0 (compatible; exyle-page-reader)', Accept: 'text/html,application/json;q=0.9,*/*;q=0.8' };
// The Archive is a library run on donations. One copy at a time with a pause between, only a few waiting, and nothing at
// all for a while once it says "too many requests".
// It is slow to answer: 8 seconds for the lookup and 6 for the copy are usual.
export const PACE = { betweenMs: 4000, waiting: 3, restMs: 15 * 60 * 1000, lookupMs: 20000, copyMs: 30000, leastMs: 8000 };

let turn = Promise.resolve();
let waiting = 0;
let lastAt = 0;
let restUntil = 0;

/** The Archive asked for fewer requests: leave it alone for a while. */
export function leaveAlone() { restUntil = Date.now() + PACE.restMs; }

/**
 * Find the newest saved copy: { url, original, date } where `url` gives the page's own markup without the Archive's
 * bar, or null when there is none.
 */
export async function findSaved(address, { timeoutMs = PACE.lookupMs, fetchImpl = globalThis.fetch } = {}) {
  if (!isPublicAddress(address) || isPersonalAddress(address) || Date.now() < restUntil) return null;
  const response = await fetchImpl(`${API}?url=${encodeURIComponent(tidyAddress(address))}`, { headers: HEADERS, signal: AbortSignal.timeout(timeoutMs) });
  if (response.status === 429 || response.status === 503) { leaveAlone(); return null; }
  if (!response.ok) return null;
  const hit = (await response.json())?.archived_snapshots?.closest;
  const at = /^https?:\/\/web\.archive\.org\/web\/(\d{14})\/(.+)$/.exec(hit?.url || '');
  if (!hit?.available || String(hit.status) !== '200' || !at) return null;
  const day = at[1];
  return { url: `https://web.archive.org/web/${day}id_/${at[2]}`, original: at[2], view: `https://web.archive.org/web/${day}/${at[2]}`, date: `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6, 8)}` };
}

/** Run `work` when it is its turn. Gives null at once when too many wait already or the Archive wants to be left alone. */
export async function politely(work) {
  if (waiting >= PACE.waiting || Date.now() < restUntil) return null;
  waiting++;
  const before = turn;
  let done;
  turn = new Promise((r) => { done = r; });
  try {
    await before;
    if (Date.now() < restUntil) return null; // it said so while this one waited
    const pause = lastAt + PACE.betweenMs - Date.now();
    if (pause > 0) await new Promise((r) => { setTimeout(r, pause); });
    lastAt = Date.now();
    return await work();
  } finally {
    waiting--;
    done();
  }
}

export const ARCHIVE_HEADERS = HEADERS;
