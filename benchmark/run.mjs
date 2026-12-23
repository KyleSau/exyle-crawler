// Reads the pages of the benchmark and saves the answers, for score.py.
//
//   node benchmark/run.mjs <folder> [--credits <n>] [--only <id,id,...>] [--dataset <file>]
//
// Without --credits only Exyle Crawler reads the pages, and nothing is spent. With it, hosted Firecrawl reads each page
// at the same moment, with the key in FIRECRAWL_API_KEY, until <n> credits are used. All 205 pages cost 300 credits.
//
// The crawler's backup is its real code. The service it asks is a stand-in on this computer, which hands back what
// Firecrawl gave for the same page in this run. So no page is paid for twice.
//
// Pages that are in the folder already are left out, so a run that broke off can go on. --dataset takes the pages from a
// JSON file, a list of { id, url, truth_text }, in place of Firecrawl's dataset on Hugging Face.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const { values: options, positionals: [folder] } = parseArgs({ allowPositionals: true, options: { credits: { type: 'string' }, only: { type: 'string' }, dataset: { type: 'string' } } });
const limit = Number(options.credits || 0);
const key = process.env.FIRECRAWL_API_KEY;
const service = process.env.FIRECRAWL_API_URL || 'https://api.firecrawl.dev';
if (!folder) stop('Which folder should the answers go to?');
if (!(limit >= 0)) stop('--credits needs a number.');
if (limit && !key) stop('Set FIRECRAWL_API_KEY, or leave --credits out.');

const PACE = limit ? 6200 : 1000; // a free Firecrawl account takes about ten pages a minute, two at once
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
function stop(why) { console.error(why); process.exit(2); }

/** The pages, in the order of the published results. */
async function pagesToRead() {
  let rows;
  if (options.dataset) rows = JSON.parse(readFileSync(options.dataset, 'utf8'));
  else {
    const from = 'https://datasets-server.huggingface.co/rows?dataset=firecrawl%2Fscrape-content-dataset-v1&config=default&split=train&length=100&offset=';
    rows = (await Promise.all([...Array(10).keys()].map(async (i) => {
      const response = await fetch(from + i * 100);
      if (!response.ok) stop(`Hugging Face did not give the dataset (HTTP ${response.status}). Try again in a minute.`);
      return (await response.json()).rows.map(({ row }) => row);
    }))).flat();
  }
  const byId = new Map(rows.map((row) => [String(row.id), row]));
  const published = readFileSync(new URL('results.csv', import.meta.url), 'utf8').split('\n').slice(1).filter(Boolean).map((line) => line.split(',')[0]);
  const ids = options.only ? options.only.split(',') : options.dataset ? [...byId.keys()] : published;
  return ids.map((id) => byId.get(id.trim()) || stop(`There is no page ${id} in the dataset.`));
}

let credits = 0;
let open = 0;
const waiting = [];

/** One page from hosted Firecrawl: { http, body, ms }, or null when the credits of this run are used up. */
async function firecrawl(url) {
  if (open >= 2) await new Promise((r) => { waiting.push(r); });
  else open++;
  try {
    for (let tries = 0; tries < 6 && credits < limit; tries++) {
      const started = Date.now();
      let answer;
      try {
        const response = await fetch(service + '/v2/scrape', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
          body: JSON.stringify({ url, formats: ['markdown', 'rawHtml'], maxAge: 0 }),
          signal: AbortSignal.timeout(90000),
        });
        if (response.status === 429) { await sleep((Number(response.headers.get('retry-after')) || 10) * 1000); continue; }
        if (response.status === 401 || response.status === 402) stop(`Firecrawl answered HTTP ${response.status}: the key is wrong, or the account is empty.`);
        answer = { http: response.status, body: await response.json().catch(() => ({ success: false })) };
      } catch (error) {
        answer = { http: 500, body: { success: false, error: error.name } };
      }
      credits += answer.body.data?.metadata?.creditsUsed || 0;
      return { ...answer, ms: Date.now() - started };
    }
    return null;
  } finally {
    const next = waiting.shift();
    if (next) next(); else open--;
  }
}

// ---- the stand-in that the crawler's backup asks

const answers = new Map(); // address -> what Firecrawl gives for it, in this run
const asked = new Set();
const standIn = http.createServer(async (req, res) => {
  let text = '';
  for await (const chunk of req) text += chunk;
  const { url } = JSON.parse(text);
  asked.add(url);
  const answer = await answers.get(url);
  res.writeHead(answer?.http || 500, { 'content-type': 'application/json' });
  res.end(JSON.stringify(answer?.body || { success: false }));
});
await new Promise((r) => { standIn.listen(0, '127.0.0.1', r); });
delete process.env.FIRECRAWL_API_KEY;
Object.assign(process.env, {
  ...(limit ? { FIRECRAWL_API_KEY: 'stand-in' } : {}),
  FIRECRAWL_API_URL: 'http://127.0.0.1:' + standIn.address().port,
  FIRECRAWL_DAILY_CREDITS: '1000000',
  EXYLE_CRAWLER_STATE: mkdtempSync(join(tmpdir(), 'exyle-benchmark-')), // so the real count of the day stays as it is
});
const { scrape } = await import('../src/index.mjs');
const { tidyAddress } = await import('../src/public_address.mjs');

// ---- one page, read by both

function resultOf(page) {
  if (!page) return 'unreachable';
  if (page.via === 'firecrawl') return 'read by Firecrawl';
  return { blocked: 'refused', 'not-found': 'gone' }[page.problem] || page.problem || 'read';
}

function firecrawlResult({ http: status, body }) {
  if (!body.success) return status === 403 ? 'not supported' : 'error';
  const code = body.data?.metadata?.statusCode ?? 200;
  return [401, 403, 405, 429].includes(code) ? 'refused' : code === 404 || code === 410 ? 'gone' : code >= 400 ? 'error' : 'read';
}

async function readPage({ id, url, truth_text }) {
  const theirs = limit ? firecrawl(url) : Promise.resolve(null);
  answers.set(url, theirs).set(tidyAddress(url), theirs);
  const started = Date.now();
  const steps = {};
  const last = await scrape(url, { allowSaved: false, onStep: (from, page) => { steps[from] = { page: page && { ...page }, ms: Date.now() - started }; } })
    .then((page) => ({ page, ms: Date.now() - started }), () => ({ page: null, ms: Date.now() - started }));
  const alone = steps.site || last;
  const backup = steps.firecrawl || last;
  const given = await theirs;
  if (limit && !given) return false; // no credits left for it: it stays open for the next run
  const used = backup.page?.via === 'firecrawl';
  const price = given?.body.data?.metadata?.creditsUsed || 0;
  const save = ({ page, ms }) => ({ markdown: page?.markdown || '', result: resultOf(page), ms });
  writeFileSync(join(folder, id + '.json'), JSON.stringify({
    id, url, truth_text,
    alone: save(alone),
    ...(given ? {
      firecrawl: { markdown: given.body.data?.markdown || '', result: firecrawlResult(given), ms: given.ms, credits: price },
      // Outside this test Firecrawl is only asked after the crawler has failed, so its time comes on top.
      backup: { ...save(backup), ms: used ? alone.ms + given.ms : backup.ms, credits: asked.has(url) || asked.has(tidyAddress(url)) ? price : 0 },
    } : {}),
  }));
  console.log(`${String(id).padStart(4)}  ${save(alone).result.padEnd(12)} ${given ? firecrawlResult(given).padEnd(14) : ''}${url.slice(0, 90)}`);
  return true;
}

mkdirSync(folder, { recursive: true });
const pages = (await pagesToRead()).filter((page) => !existsSync(join(folder, page.id + '.json')));
const running = [];
for (const [i, page] of pages.entries()) {
  if (limit && credits >= limit) break;
  if (i) await sleep(PACE);
  running.push(readPage(page));
}
const done = (await Promise.all(running)).filter(Boolean).length;
console.log(`${done} of ${pages.length} pages read${limit ? `, for ${credits} credits` : ''}. Now: python benchmark/score.py ${folder}`);
process.exit(0);
