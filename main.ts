// Entry point: the grader runs `node main.ts`. The strategy lives in
// strategy.ts; the protocol shim in vendor/ is the kit SDK, vendored as-is.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
