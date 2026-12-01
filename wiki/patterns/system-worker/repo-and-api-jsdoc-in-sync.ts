/**
 * Keep chain and Repo RPC JSDoc aligned with *Api gateway methods and architecture docs.
 *
 * @bad Change a delegation chain without updating method JSDoc or architecture links.
 */
export class AggregateChain {
  /**
   * Secret-key finalization path: SystemApi → AggregateChain →
   * AggregateVersionRepo; its results outbox publishes to VAC.
   */
  async executeSystemAggregateCommand(props: { command: unknown }) {
    return execution.runPromise(
      executeSystemAggregateCommand(props).pipe(settleResult),
    );
  }
}

declare const execution: {
  runPromise: (effect: unknown) => Promise<unknown>;
};
declare const settleResult: (effect: unknown) => unknown;
declare const executeSystemAggregateCommand: (props: unknown) => {
  pipe(next: unknown): unknown;
};
