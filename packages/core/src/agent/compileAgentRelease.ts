import * as Schema from 'effect/Schema';
import { mapValues } from 'es-toolkit';

import { AuthoredNameSchema } from '../declaration/AuthoredNameSchema.ts';
import {
  isProjectionDescription,
  prepareStructuredSelection,
  type IProjectionDescription,
  type IAnyQueryDbVersion,
} from '../models/make/makeQueryDbVersion.ts';
import type { IModel } from '../models/types.ts';

import { compileAgentSelections } from './compileAgentSelections.ts';
import {
  isAgentCommandRef,
  type IAgentCommandRefs,
} from './makeAgentCommandRef.ts';
import { compileAgentWake, type IAuthoredWakeRules } from './makeAgentWake.ts';

export type IAgentReleaseProps = Readonly<{
  agentName: string;
  agentVersion: number;
  db: IAnyQueryDbVersion;
  selections: Readonly<Record<string, IProjectionDescription<IModel, true>>>;
  contracts: IAgentCommandRefs;
}>;

/** Each authored wake names one selected model on this Agent release. */
export function compileAgentRelease<const PROPS extends IAgentReleaseProps>(
  props: PROPS & {
    wakeRules?: IAuthoredWakeRules<NoInfer<PROPS['db']['models']>>;
  },
) {
  if ('callbacks' in props || 'initialize' in props || 'onWake' in props) {
    throw new Error('Agent releases declare wake behavior in wakeRules');
  }
  Schema.decodeUnknownSync(Schema.Struct({ agentName: AuthoredNameSchema }))(
    props,
  );
  if (!Number.isSafeInteger(props.agentVersion) || props.agentVersion < 1) {
    throw new Error(
      'Agent declarations require a positive safe integer version',
    );
  }
  mapValues(props.contracts, (contract, name) => {
    if (!isAgentCommandRef(contract) || contract.commandName !== name) {
      throw new Error(
        `Agent command ${String(name)} must reference a declared command of the same name`,
      );
    }
  });
  const selections = new Map<
    string,
    ReturnType<typeof prepareStructuredSelection>
  >();
  mapValues(props.selections, (query, name) => {
    if (
      !isProjectionDescription(query) ||
      props.db.models[name] === undefined
    ) {
      throw new Error(`Invalid query selection ${String(name)}`);
    }
    selections.set(name, prepareStructuredSelection(query, props.db, name));
  });
  mapValues(props.db.models, (_model, name) => {
    if (!selections.has(name)) {
      throw new Error(`Agent view model ${name} requires a selection`);
    }
  });
  const wakeRules = mapValues(props.wakeRules ?? {}, (rule, name) => {
    if (
      !name ||
      typeof rule?.wakeAt !== 'function' ||
      typeof rule.onWake?.program !== 'function' ||
      typeof rule.onWake.onFailure !== 'function'
    ) {
      throw new Error(
        'Agent wakes require a name, selection, wakeAt, onWake.program and onWake.onFailure',
      );
    }
    if (!selections.has(rule.selection)) {
      throw new Error(
        `Agent wake ${name} references undeclared selection ${rule.selection}`,
      );
    }
    return compileAgentWake(props.db.models[rule.selection]!, rule);
  });
  const {
    selections: _selections,
    wakeRules: _wakeRules,
    ...definition
  } = props;
  const contracts: PROPS['contracts'] = props.contracts;
  return {
    ...definition,
    selections: compileAgentSelections({ db: props.db, selections }),
    contracts: Object.freeze({ ...contracts }),
    wakeRules,
  };
}
