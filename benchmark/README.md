# Exyle Crawler against Firecrawl

Measured on 22 December 2026, on 205 live pages of Firecrawl's own public benchmark.

| | Exyle Crawler with Firecrawl as backup | Firecrawl | Exyle Crawler on its own |
| --- | ---: | ---: | ---: |
| Score (F1) | **0.622** | 0.589 | 0.514 |
| Difference to Firecrawl, with its 95% margin | +0.033 (+0.005 to +0.061) | | -0.075 (-0.123 to -0.030) |
| Pages read | 181 | 179 | 148 |
| Pages that refused | 4 | 3 | 36 |
| Firecrawl credits | 35 | 300 | 0 |
| Seconds a page: half of them take less than | 1.6 | 3.2 | 1.4 |
| Nine in ten take less than | 12.3 | 7.0 | 7.4 |
| Average | 4.1 | 4.1 | 3.1 |

So Exyle Crawler does better than Firecrawl when it has a Firecrawl account to fall back on, and worse when it has not.
Every page is in [results.csv](results.csv).

## How it was measured

- **The pages.** Firecrawl's [scrape-content-dataset-v1](https://huggingface.co/datasets/firecrawl/scrape-content-dataset-v1)
  has 1,000 pages. For 850 of them a person picked a short text as the core of the page. Those 850 were put in a random
  order once, and the last 205 were kept aside while the crawler was built. Nobody looked at them before the test.
- **The rules came first.** The code, the rules and the way of counting were fixed before the first of these pages was
  read. No page was tried again because of its result.
- **The same moment, the same computer.** Both read each page live, side by side. Firecrawl was the hosted service with
  its standard settings, asked for the page as it is now and not for a stored copy.
- **The backup.** The crawler decided by itself when to ask Firecrawl. It got the answer that Firecrawl gave for the same
  page in this test, and that answer's time was added to its own. It asked for 38 pages, and that helped with 35.
- **The score.** As in Firecrawl's scrape-evals: the stretch of the answer that fits the picked text best is compared with
  it, and the F1 of the two sets of words is the score. A page that failed counts with whatever text it brought.
- **The margin.** The 205 differences were drawn again 10,000 times. A lead only counts when the whole margin is above zero.

Two things you should know about this run:

- When it ran, the crawler still knew the names of three other companies' bots and tried them last. This version does not.
  The 12 pages whose answer came under such a name were read once more without it in the same run, and only those second
  readings count here.
- It broke off after 124 pages, when the computer restarted, and went on half an hour later. The page that was open at
  that moment was read again by both.

## Where the lead gets thin

- **On open pages the two are close.** On the 167 pages that let both in, Exyle Crawler with the backup is ahead by 0.023,
  with a margin of -0.006 to +0.053. That is not certain.
- **Two special cases helped.** Firecrawl does not support one of the sites, ign.com. And the scoring leaves out text in
  code blocks. Firecrawl gave the right text of two pages as a code block, so ebgames.com.au counted 0 instead of 0.80 and
  a page of youtube.com 0.37 instead of 0.87. With code blocks counted on every page and ign.com left out, the lead is
  0.022, with a margin of -0.003 to +0.047. That just misses being certain.
- **The slowest pages are slower.** The backup is asked only after the crawler has failed, so those pages take both times.
- **300 credits is not a price per page.** One long PDF cost 83 of them. Without it, it was about one credit a page.

## The reading alone

Here both got the same saved HTML, so only the reading counts. These are 146 other pages of the same dataset. They were
not used to tune the crawler, only to check that a change made nothing worse.

| 146 saved pages | Score (F1) | Exyle Crawler's lead, with its 95% margin |
| --- | ---: | ---: |
| Exyle Crawler | **0.677** | |
| Firecrawl's open-source reader, standard settings | 0.633 | +0.044 (+0.021 to +0.069) |
| The same with section headers kept and boilerplate removed | 0.646 | +0.030 (+0.010 to +0.055) |

Firecrawl's reader was built from its public source code of 21 December 2026 (commit `25528c1`). Every page is in
[results-saved-pages.csv](results-saved-pages.csv).

## Do it yourself

You need Python 3 for the scoring. The first command prints the numbers above from the published results:

```sh
python benchmark/score.py
```

This reads the pages with Exyle Crawler only, and costs nothing:

```sh
node benchmark/run.mjs answers
python benchmark/score.py answers
```

With `FIRECRAWL_API_KEY` set, `--credits` lets Firecrawl read them too. It stops when that many credits are used:

```sh
node benchmark/run.mjs answers-both --credits 400
python benchmark/score.py answers-both
```

The web changes, so a later run gives other numbers for both. And these 205 pages have been seen now: a change to the
crawler needs new pages for a clean test.
