// Entrypoint for the pump.fun paper sprint entry.
//
// The vendored SDK shim owns the hello/batch/orders wire protocol: it reads
// the hello, tracks account, curves and in-flight orders slot by slot, calls
// the strategy once per batch and writes back exactly one orders reply per
// batch. All trading logic lives in strategy.ts; this file only wires the
// two together so the grader's fixed command `node /bot/main.ts` works.

import { runBot } from './vendor/makefun-bot.ts';
import { createEqualWeightBot } from './strategy.ts';

await runBot(createEqualWeightBot());
