# Exyle Crawler

Reads web pages as clean Markdown, for people and for AI agents. It scrapes a page, crawls a site, lists a site's
addresses and searches the web. It runs on your own computer with Node.js and needs no npm packages and no API key.

## Compared with Firecrawl

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="benchmark/score-dark.svg">
  <img alt="Score on 205 live pages: Exyle Crawler with Firecrawl as backup 0.622, Firecrawl 0.589, Exyle Crawler on its own 0.514" src="benchmark/score-light.svg" width="760">
</picture>

| 205 live pages, read at the same moment | Exyle Crawler with Firecrawl as backup | Firecrawl | Exyle Crawler on its own |
| --- | ---: | ---: | ---: |
| Score (F1) | **0.622** | 0.589 | 0.514 |
| Pages read | 181 | 179 | 148 |
| Firecrawl credits | 35 | 300 | 0 |
| Seconds a page, typical | 1.6 | 3.2 | 1.4 |
| Seconds a page, average | 4.1 | 4.1 | 3.1 |

**With a Firecrawl account as its backup, Exyle Crawler does better than Firecrawl**, for 35 credits instead of 300. The
lead is 0.033, with a 95% margin of 0.005 to 0.061.

**On its own it does not.** 36 of the 205 sites turned it away, and Firecrawl got into most of those. Where both get the
same HTML, Exyle Crawler reads it better than Firecrawl's open-source reader: 0.677 against 0.633 on 146 saved pages.

The pages and the way of scoring are Firecrawl's own.
[How it was measured, and where the lead gets thin](benchmark/README.md)

## Install

You need [Node.js](https://nodejs.org) 22.13 or newer. Pages that are built by scripts are opened in the Chrome or Edge
that is already on your computer. If it is not found, set `CHROME_PATH` to it.

```sh
npm install -g github:KyleSau/exyle-crawler
```

## Use it

```sh
exyle-crawler https://example.com                     # a page as Markdown
exyle-crawler https://example.com --json              # with its title, author, date, links and more
exyle-crawler crawl https://example.com --pages 50    # a page and the pages of the same site it links to
exyle-crawler map https://example.com --search blog   # the addresses of a site
exyle-crawler search light hiking boots               # the web
```

`exyle-crawler --help` lists every option.

In your own code, after `npm install github:KyleSau/exyle-crawler`:

```js
import { scrape, scrapeAll, crawl, map, search } from 'exyle-crawler';

const page = await scrape('https://example.com');
console.log(page.title, page.markdown);

const pages = await scrapeAll(['https://example.com', 'https://example.org']);
const site = await crawl('https://example.com', { maxPages: 50, maxDepth: 2 });
const { urls } = await map('https://example.com', { search: 'blog', limit: 100 });
const { results } = await search('light hiking boots', { limit: 5 });
```

What `scrape` gives:

| Field | What it holds |
| --- | --- |
| `ok` | `true` when the site gave the page |
| `markdown`, `text` | The main text, without menus, footers and cookie notices |
| `title`, `description`, `author`, `published`, `modified`, `language` | What the page says about itself, where it does |
| `links` | The links in it, each `{ text, url }` |
| `status`, `finalUrl` | The site's answer, and the address it led to |
| `problem` | What is wrong, if anything: `blocked`, `not-found`, `error`, `empty`, `unreadable` or `not-text` |
| `note` | The same in a sentence, or where the text came from |
| `via`, `saved` | `'firecrawl'` when Firecrawl read the page; the date and address when it is a saved copy |

It throws an error when a site cannot be reached at all. In `scrapeAll`, that page is in the list with its `error`.

The options are `render` (open the page in the browser at once), `images` (keep the pictures), `raw` (the whole page, with
its menus), `allowRender`, `allowHosted` and `allowSaved` (set to `false`: never use the browser, Firecrawl or the
Internet Archive).

## How a page is read

1. **The site's own open feed**, for Zendesk help centers, npm packages and posts on X.
2. **Plain HTTP**, under the name of an ordinary browser. PDF, Word, Excel, PowerPoint and OpenDocument files are read as
   text.
3. **Chrome or Edge on your computer**, in the background, when the page needs scripts or the site refused the first try.
4. **Your own Firecrawl account**, if you set one up, when the page is still refused, broken or nearly empty.
5. **A saved copy** from the Internet Archive, with its date, when the page is gone or still refused.

The result always says where the text came from. A page that refuses is reported as refused, and its block page is never
passed off as content.

## Firecrawl as the backup

It is off until you set `FIRECRAWL_API_KEY`. Then Firecrawl learns the addresses of the pages it is asked for, and only
of those. It is never asked for an address that looks private: a sign-in, a local network, a link with a key in it.

| Environment variable | What it does |
| --- | --- |
| `FIRECRAWL_API_KEY` | Turns the backup on |
| `FIRECRAWL_DAILY_CREDITS` | The most credits a day, 30 if not set. `0` turns the backup off, even with a key |
| `FIRECRAWL_API_URL` | A Firecrawl server of your own, in place of the hosted one |

## What it does not do

- It does not check `robots.txt`. Please keep to the rules of the sites you read, and keep crawls small.
- It solves no CAPTCHAs and uses no proxies of its own.
- `crawl` reads over plain HTTP only, without the browser and the backups.
- It cannot read text in pictures, so a scanned PDF gives nothing.

## Tests

`npm test` runs against small servers on your own computer and spends no credits. `npm run test:live` asks the real
search engines and example.com. Tested on Windows 11 with Node.js 22. The code is written for macOS and Linux as well, but
this package has not been tried there yet.

## Licence

MIT, see [LICENSE](LICENSE). PDF.js is included under its own licence, see [THIRD_PARTY.md](THIRD_PARTY.md). There is no
Firecrawl code in the crawler.
