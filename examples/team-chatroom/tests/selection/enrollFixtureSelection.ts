import { AggregateReleaseSchema } from '@zerospin/core/aggregate/AggregateReleaseSchema';
import type { ITx } from '@zerospin/core/drizzle/types';
import { max } from 'drizzle-orm';
import * as Schema from 'effect/Schema';

/* oxlint-disable eslint/no-restricted-imports -- Provide a source position for queue fixtures without a VersionRepo. */
import {
  aggregateSelectionWhere,
  serviceSelectionWhere,
} from '../../../../packages/system-worker/src/makeSelectionFanoutQueue/selectionBindingColumns.ts';
import {
  enrollSelectionTx,
  selectionDbConfig,
} from '../../../../packages/system-worker/src/makeSelectionFanoutQueue/selectionStorage.ts';
/* oxlint-enable eslint/no-restricted-imports */

const { selections } = selectionDbConfig.schema;

/** Position of fixtures that seed selected tips directly. */
export function enrollFixtureSelection(
  db: Parameters<typeof enrollSelectionTx>[0],
  binding: Parameters<typeof enrollSelectionTx>[1],
  release: Parameters<typeof enrollSelectionTx>[2],
  readSourceIndex = (tx: ITx) =>
    tx
      .select({ tip: max(selections.tip) })
      .from(selections)
      .get()?.tip ?? 0,
) {
  return enrollSelectionTx(
    db,
    binding,
    release,
    readSourceIndex,
    Schema.is(AggregateReleaseSchema)(release)
      ? aggregateSelectionWhere
      : serviceSelectionWhere,
  );
}
