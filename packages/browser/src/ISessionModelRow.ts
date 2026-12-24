import type { IProjectedRelations } from '@zerospin/core/drizzle/types';
import type { IAnyModels } from '@zerospin/core/models/types';
import type { BuildQueryResult, DBQueryConfig } from 'drizzle-orm/relations';

/** One row of a session model, with the selected columns and relations. */
export type ISessionModelRow<
  DEFINITION extends { readonly models: IAnyModels },
  MODEL extends keyof DEFINITION['models'] & string,
  OPTIONS extends DBQueryConfig<
    'one',
    IProjectedRelations<DEFINITION['models']>,
    IProjectedRelations<DEFINITION['models']>[MODEL]
  > = {},
> = BuildQueryResult<
  IProjectedRelations<DEFINITION['models']>,
  IProjectedRelations<DEFINITION['models']>[MODEL],
  OPTIONS
>;
