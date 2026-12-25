import type { IDb } from '@zerospin/core/drizzle/types';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { getAcceptedSystemSpec } from '../getAcceptedSystemSpec/getAcceptedSystemSpec.js';
import {
  findHostedOwnerSpec,
  hasHostedPin,
  HostedReleaseRequestSchema,
  readHostedPins,
} from '../hostedCatalog.js';
import { readCurrentSystemSpecHash } from '../requireAcceptedSystemSpec.js';
import type { systemRepoDbConfig } from '../systemRepoDbConfig.js';

export const getHostedSystemSpec = Effect.fn('SystemRepo.getHostedSystemSpec')(
  function* (props: {
    db: IDb<typeof systemRepoDbConfig>;
    kv: DurableObjectStorage['kv'];
    activate: () => Promise<void>;
    input: { scope: unknown; versionId: unknown };
  }) {
    const { db, kv, activate, input } = props;
    const { scope, versionId } = yield* Schema.decodeUnknownEffect(
      HostedReleaseRequestSchema,
    )(input, {
      onExcessProperty: 'error',
    }).pipe(
      mapParseError({
        code: 'system-spec-invalid',
        prefix: 'Invalid hosted SystemSpec request',
      }),
    );
    yield* Effect.promise(activate);
    const hash = readCurrentSystemSpecHash(db);
    const spec =
      hash && hasHostedPin(scope, versionId, readHostedPins(kv, hash))
        ? yield* getAcceptedSystemSpec({ db, selection: hash })
        : yield* findHostedOwnerSpec(db, kv, scope, versionId);
    if (!spec) return yield* makeZerospinError('system-spec-not-accepted');
    return spec;
  },
);
