import { DirectSystemAggregateCommandSchema } from '@zerospin/core/contracts/CommandSchema';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { ITx } from '@zerospin/core/drizzle/types';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import * as Schema from 'effect/Schema';

import { type aggregateChainDbConfig } from './aggregateChainDbConfig.js';
import { appendAggregateCommand } from './appendAggregateCommand.js';
import { prepareAggregateAdmission } from './prepareAggregateAdmission.js';

/** A fresh invocation has no retained-ID recovery path, even after an ambiguous timeout. */
export const admitDirectSystemAggregateCommandTx = makeTx(
  'AggregateChain.admitDirectSystemAggregateCommandTx',
)(function* (
  tx: ITx<typeof aggregateChainDbConfig>,
  props: {
    command: typeof DirectSystemAggregateCommandSchema.Type;
    key: { systemId: string; aggregateName: string; aggregateId: string };
    systemSpec: ISystemSpec;
  },
) {
  const { key } = props;
  const command = yield* Schema.decodeUnknownEffect(
    DirectSystemAggregateCommandSchema,
  )(props.command, { onExcessProperty: 'error' }).pipe(
    mapParseError({
      code: 'system-command-input-invalid',
      prefix: 'Invalid direct System input',
    }),
  );
  if (
    command.aggregateName !== key.aggregateName ||
    command.aggregateId !== key.aggregateId
  ) {
    return yield* makeZerospinError('aggregate-command-scope-mismatch');
  }
  yield* prepareAggregateAdmission(tx, command, props.systemSpec);

  return yield* appendAggregateCommand(tx, command);
});
