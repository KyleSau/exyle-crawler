// Where the crawler keeps the one thing it remembers between runs: how many Firecrawl credits today has cost.

import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export function stateDir(name) {
  const dir = join(process.env.EXYLE_CRAWLER_STATE || join(homedir(), '.exyle-crawler'), name);
  mkdirSync(dir, { recursive: true });
  return dir;
}
