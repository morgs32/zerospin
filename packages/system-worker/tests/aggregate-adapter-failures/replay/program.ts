import type { IContractProgramInput } from '@zerospin/core/contracts/types';
import { prefixId } from '@zerospin/core/models/prefixId';
import { vi } from 'vitest';

import { replayProbeV1 } from './replayProbeV1.ts';

export const replayOperations = { record: replayProbeV1.operations.create };
export const program = vi.fn(
  ({
    operations,
    name,
    observation,
  }: IContractProgramInput<
    { name: string; observation: string },
    typeof replayOperations
  >) =>
    operations.record({
      resourceId: prefixId(replayProbeV1, name),
      attributes: { observation },
    }),
);
