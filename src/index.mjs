// Exyle Crawler. What each function returns is described in the README.

import { fetchUrls } from './fetch.mjs';

/** Read one page: over plain HTTP, in the browser on this computer when it needs one, then through the backups. */
export { fetchOrScrape as scrape } from './fetch.mjs';

/** Read several pages, ten at a time, in the order given. A page that cannot be reached is in the list with its error. */
export const scrapeAll = (urls, options = {}) => fetchUrls(urls, { scrape: true, ...options });

/** Follow a site's own links from one page on. Over plain HTTP only. */
export { crawlSite as crawl } from './fetch.mjs';

/** The addresses a site has, from its sitemaps and the links on the page. */
export { siteMap as map } from './site_map.mjs';

/** Search the web, or the news, on several engines at once. No key needed. */
export { webSearch as search, searchNews } from './search.mjs';

/** The parts: plain HTTP only, the browser only, and markup you already have. */
export { fetchPage, scrapeJsPage as renderPage, readPage } from './fetch.mjs';

/** Where Chrome or Edge is on this computer, and a way to close it before it closes itself. */
export { findChrome } from './fetch.mjs';
export { closeBrowser } from './render.mjs';
