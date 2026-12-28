import { HistoryRequestSchema } from '@zerospin/core/commandHistory/CommandHistorySchema';
import { mapParseError } from '@zerospin/error';
import * as Schema from 'effect/Schema';

import { BrowserRpc } from '../Node/BrowserRpc.ts';

const requestSchema = Schema.Struct({
  request: HistoryRequestSchema,
  cached: Schema.Boolean,
});
export function decodeHistoryRequest(request: unknown, cached: unknown) {
  return BrowserRpc.run(
    Schema.decodeUnknownEffect(requestSchema)(
      { request, cached },
      { onExcessProperty: 'error' },
    ).pipe(
      mapParseError({
        code: 'actor-command-page-invalid',
        prefix: 'Invalid Actor command history page',
      }),
    ),
  );
}
