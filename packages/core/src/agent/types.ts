import type { IAgentResource } from '../contracts/agentContract.ts';
import type {
  IReadModel,
  IReadProjection,
} from '../contracts/readProjection.ts';
import type {
  IAggregateContractRelease,
  IContractRelease,
  IServiceContractRelease,
} from '../contracts/types.ts';

export type IScheduleBindings<
  CONTRACT extends IContractRelease = IContractRelease,
> = Readonly<
  Record<
    string,
    IReadProjection & {
      readonly contract: CONTRACT & { readonly agentResource: IAgentResource };
    }
  >
>;

// Infer the model and field tuple for each key before contextual typing of dueAt.
// A widened string index would lose both the name check and row visibility.
export type IAuthoredCommandSchedules<BINDINGS extends IScheduleBindings> = {
  readonly [NAME in keyof BINDINGS]: {
    readonly [KEY in keyof BINDINGS[NAME]]: KEY extends
      | 'contract'
      | 'model'
      | 'fields'
      | 'dueAt'
      ? BINDINGS[NAME][KEY]
      : never;
  } & {
    readonly contract: {
      commandName: NAME;
      agentResource: {
        name: BINDINGS[NAME]['model']['modelName'];
        abbreviation: BINDINGS[NAME]['model']['abbreviation'];
      };
    };
    readonly fields: readonly (keyof BINDINGS[NAME]['model']['table']['shape'] &
      string)[];
    dueAt(props: {
      row: Readonly<
        Pick<
          BINDINGS[NAME]['model']['table']['codec']['Type'],
          Extract<
            'id' | BINDINGS[NAME]['fields'][number],
            keyof BINDINGS[NAME]['model']['table']['codec']['Type']
          >
        >
      >;
    }): number | null;
  };
} & (string extends keyof BINDINGS
  ? never
  : keyof BINDINGS extends never
    ? never
    : unknown);

type IAgentRelease<BINDINGS extends IScheduleBindings> = Readonly<{
  agentName: string;
  agentVersion: number;
  commandSchedules: {
    readonly [NAME in keyof BINDINGS]: Pick<
      BINDINGS[NAME],
      'contract' | 'model' | 'fields'
    > & {
      readonly dueAt: (
        encodedRow: Readonly<Record<string, unknown>>,
      ) => number | null;
    };
  };
  projections: Readonly<Record<string, IReadProjection & IReadModel>>;
}>;

export type IAggregateAgentRelease<
  BINDINGS extends IScheduleBindings<IAggregateContractRelease> =
    IScheduleBindings<IAggregateContractRelease>,
> = IAgentRelease<BINDINGS> &
  Readonly<{
    aggregateName: string;
    aggregateVersion: number;
  }>;

export type IServiceAgentRelease<
  BINDINGS extends IScheduleBindings<IServiceContractRelease> =
    IScheduleBindings<IServiceContractRelease>,
> = IAgentRelease<BINDINGS> &
  Readonly<{
    serviceName: string;
    serviceVersion: number;
  }>;
