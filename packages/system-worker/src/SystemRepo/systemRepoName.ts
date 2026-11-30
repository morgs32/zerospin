import { RoutePattern } from '@remix-run/route-pattern';
import * as Schema from 'effect/Schema';
import * as SchemaTransformation from 'effect/SchemaTransformation';

import { getInstanceSystemId } from '../workerConfiguration/getInstanceSystemId.js';

/** The namespace identifies the Instance. The catalog has one fixed address within it. */
export const systemRepoName = {
  abbreviation: undefined,
  namePattern: RoutePattern.parse('/system'),
  keyCodec: Schema.Struct({}).pipe(
    Schema.decodeTo(
      Schema.Struct({ systemId: Schema.String }).check(
        Schema.makeFilter(key => key.systemId === getInstanceSystemId()),
      ),
      SchemaTransformation.transform({
        decode: (): { systemId: string } => ({
          systemId: getInstanceSystemId(),
        }),
        encode: () => ({}),
      }),
    ),
  ),
};
