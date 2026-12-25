import type * as Effect from 'effect/Effect';

import type { makeSystemApi } from './makeSystemApi.js';

export type ISystemApi = ReturnType<typeof makeSystemApi>;

/** Each call commits independently. Seeds decide where a refusal stops the program. */
export type ISeedProgram = (api: ISystemApi) => Effect.Effect<void, unknown>;
