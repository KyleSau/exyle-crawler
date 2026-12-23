#!/usr/bin/env node
// The command line. Pages go to standard output as Markdown, everything about them to standard error.

import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { crawl, map, scrapeAll, search, searchNews } from '../src/index.mjs';

const HELP = `Exyle Crawler reads web pages as Markdown.

  exyle-crawler <address> [more addresses]   read pages
  exyle-crawler crawl <address>              read a page and the pages of the same site it links to
  exyle-crawler map <address>                list a site's addresses
  exyle-crawler search <words>               search the web

  all commands   --json           everything that is known, as JSON
  pages          --render         open each page in Chrome or Edge at once
                 --images         keep the pictures in the text
                 --raw            the whole page, with its menus and footers
                 --no-firecrawl   never ask Firecrawl, even when FIRECRAWL_API_KEY is set
                 --no-archive     never ask the Internet Archive
  crawl          --pages <n>      at most this many pages (20)
                 --depth <n>      at most this many links away from the start (2)
                 --images, --raw  as above
  map            --search <word>  only addresses with this word in them
                 --limit <n>      at most this many (100)
                 --allow-local    also for addresses on this computer or in its network
  search         --limit <n>      at most this many results (10)
                 --news           news only
`;

const flag = { type: 'boolean' };
const value = { type: 'string' };
const COMMANDS = {
  scrape: { json: flag, render: flag, images: flag, raw: flag, 'no-firecrawl': flag, 'no-archive': flag },
  crawl: { json: flag, pages: value, depth: value, images: flag, raw: flag },
  map: { json: flag, search: value, limit: value, 'allow-local': flag },
  search: { json: flag, limit: value, news: flag },
};

class UsageError extends Error {}

function number(options, name) {
  if (options[name] === undefined) return undefined;
  const n = Number(options[name]);
  if (!Number.isInteger(n) || n < 0) throw new UsageError(`--${name} needs a whole number.`);
  return n;
}

function address(given) {
  const url = /^[a-z][a-z\d+.-]*:\/\//i.test(given) ? given : 'https://' + given;
  if (!URL.canParse(url) || !/^https?:/i.test(url)) throw new UsageError(`This is not a web address: ${given}`);
  return url;
}

const json = (what) => console.log(JSON.stringify(what, null, 2));

/** Pages as Markdown, each under its address when there are several. Says on standard error what went wrong. */
function printPages(pages, several) {
  for (const page of pages) {
    if (several) console.log(`<!-- ${page.finalUrl || page.url} -->\n`);
    const body = page.markdown || page.text;
    if (body && !page.wall) console.log(body + (several ? '\n' : ''));
    const said = page.note || page.error;
    if (said) console.error(`${page.url}: ${said}`);
  }
}

async function run(args) {
  const command = Object.hasOwn(COMMANDS, args[0]) ? args[0] : 'scrape';
  let given;
  try {
    given = parseArgs({ args: command === args[0] ? args.slice(1) : args, options: COMMANDS[command], allowPositionals: true });
  } catch (error) {
    throw new UsageError(error.message);
  }
  const { values: options, positionals: words } = given;
  if (!words.length) throw new UsageError(command === 'search' ? 'What should be searched for?' : 'Which address?');
  if (words.length > 1 && (command === 'crawl' || command === 'map')) throw new UsageError(`${command} takes one address.`);

  if (command === 'search') {
    const found = await (options.news ? searchNews : search)(words.join(' '), { limit: number(options, 'limit') });
    if (options.json) json(found);
    else found.results.forEach((r, i) => console.log(`${i + 1}. ${r.title}\n   ${r.url}${r.snippet ? '\n   ' + r.snippet : ''}\n`));
    for (const note of options.json ? [] : found.notes) console.error(note);
    return found.results.length > 0;
  }
  if (command === 'map') {
    const found = await map(address(words[0]), { search: options.search, limit: number(options, 'limit'), allowLocal: options['allow-local'] });
    if (options.json) json(found);
    else {
      for (const url of found.urls) console.log(url);
      for (const note of found.notes) console.error(note);
    }
    return found.urls.length > 0;
  }
  if (command === 'crawl') {
    const { images, raw } = options;
    const found = await crawl(address(words[0]), { maxPages: number(options, 'pages'), maxDepth: number(options, 'depth'), fetchOptions: { images, raw } });
    if (options.json) json(found);
    else printPages(found.pages, true);
    return found.pages.some((page) => page.ok);
  }
  const { render, images, raw } = options;
  const pages = await scrapeAll(words.map(address), { render, images, raw, allowHosted: !options['no-firecrawl'], allowSaved: !options['no-archive'] });
  if (options.json) json(words.length > 1 ? pages : pages[0]);
  else printPages(pages, words.length > 1);
  return pages.every((page) => page.ok);
}

const args = process.argv.slice(2);
if (!args.length || args.includes('--help') || args.includes('-h')) {
  console.log(HELP);
} else if (args.includes('--version')) {
  console.log(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version);
} else {
  try {
    if (!(await run(args))) process.exitCode = 1;
  } catch (error) {
    console.error(error instanceof UsageError ? `${error.message} See exyle-crawler --help.` : error.message || String(error));
    process.exitCode = error instanceof UsageError ? 2 : 1;
  }
}
