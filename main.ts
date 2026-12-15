// Entrypoint: hybrid momentum bot for the pump.fun 6H paper-trading replay.
// The grader runs `node /bot/main.ts`; strategy logic lives in strategy.ts
// and the protocol shim is the kit SDK vendored byte for byte.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
