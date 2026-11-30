import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import type { ISystemConfig } from '@zerospin/core/system/types';
import { env } from 'cloudflare:workers';

import { bindAggregateAgentWorker } from './makeAggregateAgentWorker.js';
import { bindServiceAgentWorker } from './makeServiceAgentWorker.js';

/** Local development co-locates every selected Agent in one executable. */
export function makeDevelopmentAgentWorker(authored: ISystemConfig) {
  const config = {
    ...authored,
    get systemSpecHash() {
      return (
        env.ZEROSPIN_SYSTEM_SPEC_HASH ??
        makeSystemSpec({ system: authored.system }).hash
      );
    },
  };
  return {
    ...bindAggregateAgentWorker(config),
    ...bindServiceAgentWorker(config),
  };
}
