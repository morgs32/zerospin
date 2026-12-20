import type { AggregateNode } from '@zerospin/core/AggregateNode/AggregateNode';
import { AggregateNodeCommandSchema } from '@zerospin/core/AggregateNode/AggregateNodeCommandSchema';
import type { IAggregateNodeIdentity } from '@zerospin/core/AggregateNode/types';
import { assertSessionClaims } from '@zerospin/core/identity/assertSessionClaims';
import { NodeRetentionSchema } from '@zerospin/core/Node/NodeCommandCoverage';
import { sessionKey } from '@zerospin/core/Node/sessionKey';
import { sessionSubmissionKey } from '@zerospin/core/Node/sessionSubmissionKey';
import { isZerospinError, makeZerospinError } from '@zerospin/error';
import { RpcStub } from 'capnweb';
import * as Schema from 'effect/Schema';

import { awaitConnectionStep } from '../Node/awaitConnectionStep.ts';
import { publicRpcError, restoreRpcError } from '../Node/publicRpcError.ts';
import { makeStagedCommandJournal } from '../stagedCommandJournal/makeStagedCommandJournal.ts';

import type { IAggregateNodeRequest } from './aggregateNodeRequest.ts';
import { aggregateJournalKey } from './clearAggregateJournals.ts';
import { makeAggregateNodeDefinition } from './makeAggregateNodeDefinition.ts';

const ReadSchema = Schema.Struct({
  claims: Schema.Record(Schema.String, Schema.Unknown),
  nodeId: Schema.NonEmptyString,
  offset: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
});
const JournalOriginalSchema = AggregateNodeCommandSchema.members[0];
type IAggregateJournalOriginal = typeof JournalOriginalSchema.Type;
const PageSchema = Schema.Struct({
  commands: Schema.Array(JournalOriginalSchema),
  done: Schema.Boolean,
});
const RetentionsSchema = Schema.Array(NodeRetentionSchema);
const pageSize = 100;

export type IAggregateTabJournal = {
  read(input: unknown): Promise<typeof PageSchema.Type>;
  acknowledge(input: unknown): Promise<void>;
};

/** The initializing page strictly snapshots only its verified identity and producer. */
export function makeAggregateTabJournal(props: {
  request: IAggregateNodeRequest;
  storageGeneration: number;
  aggregateId: string;
  boundClaims: Readonly<Record<string, unknown>> | undefined;
  isCurrent(): boolean;
}): RpcStub<IAggregateTabJournal> {
  const { request, aggregateId, boundClaims, isCurrent, storageGeneration } =
    props;
  const retiredProducers = new Set<string>();
  let selected:
    | {
        identityKey: string;
        nodeId: string;
        journal: ReturnType<
          typeof makeStagedCommandJournal<IAggregateJournalOriginal>
        >;
        commands: readonly IAggregateJournalOriginal[];
        issued: Map<string, IAggregateJournalOriginal>;
      }
    | undefined;
  const check = () => {
    if (!isCurrent()) throw makeZerospinError('node-tab-detached');
  };
  return new RpcStub<IAggregateTabJournal>({
    async read(input) {
      try {
        check();
        const read = Schema.decodeUnknownSync(ReadSchema)(input, {
          onExcessProperty: 'error',
        });
        const definition = await makeAggregateNodeDefinition(
          request,
          read.claims,
          aggregateId,
        );
        assertSessionClaims(boundClaims, definition.identity.claims);
        const identityKey = aggregateJournalKey(
          await sessionKey(definition.identity),
          storageGeneration,
        );
        check();
        if (
          retiredProducers.has(read.nodeId) ||
          (selected && selected.identityKey !== identityKey)
        ) {
          throw makeZerospinError('node-storage-upgrade-journal-invalid');
        }
        if (selected?.nodeId !== read.nodeId) {
          if (read.offset !== 0) {
            throw makeZerospinError('node-storage-upgrade-journal-invalid');
          }
          // Registration may discover a successor after the first journal read.
          if (selected && selected.nodeId !== read.nodeId) {
            retiredProducers.add(selected.nodeId);
          }
          const journal = makeStagedCommandJournal({
            prefix: 'aggregate',
            identityKey,
            nodeId: read.nodeId,
            decode: Schema.decodeUnknownSync(JournalOriginalSchema, {
              onExcessProperty: 'error',
            }),
          });
          selected = {
            identityKey,
            nodeId: read.nodeId,
            journal,
            commands: journal.read(),
            issued: new Map(),
          };
        }
        if (read.offset > selected.commands.length) {
          throw makeZerospinError('node-storage-upgrade-journal-invalid');
        }
        const commands = selected.commands.slice(
          read.offset,
          read.offset + pageSize,
        );
        for (const command of commands) {
          selected.issued.set(sessionSubmissionKey(command), command);
        }
        return {
          commands,
          done: read.offset + commands.length === selected.commands.length,
        };
      } catch (error) {
        throw publicRpcError(
          isZerospinError(error)
            ? error
            : makeZerospinError('node-storage-upgrade-journal-invalid'),
        );
      }
    },
    async acknowledge(input) {
      try {
        check();
        const retentions = Schema.decodeUnknownSync(RetentionsSchema)(input, {
          onExcessProperty: 'error',
        });
        if (
          selected === undefined ||
          retiredProducers.has(selected.nodeId) ||
          retentions.length > pageSize
        ) {
          throw makeZerospinError('node-storage-upgrade-journal-invalid');
        }
        for (const retained of retentions) {
          const original = selected.issued.get(sessionSubmissionKey(retained));
          if (retained.nodeId !== selected.nodeId || original === undefined) {
            throw makeZerospinError('node-storage-upgrade-journal-invalid');
          }
          selected.journal.remove(original);
        }
      } catch (error) {
        throw publicRpcError(
          isZerospinError(error)
            ? error
            : makeZerospinError('node-storage-upgrade-journal-invalid'),
        );
      }
    },
  });
}

/** Read every current journal page before acknowledging its retained Session positions. */
export async function readAggregateTabJournal(
  journal: IAggregateTabJournal,
  identity: IAggregateNodeIdentity,
  nodeId: string,
  signal: AbortSignal,
  visitPage: (commands: readonly IAggregateJournalOriginal[]) => Promise<void>,
): Promise<void> {
  let offset = 0;
  for (;;) {
    const result = await awaitConnectionStep(
      journal
        .read({
          claims: identity.claims,
          nodeId,
          offset,
        })
        .catch(restoreRpcError),
      signal,
    );
    const decoded = Schema.decodeUnknownOption(PageSchema, {
      onExcessProperty: 'error',
    })(result);
    if (decoded._tag === 'None') {
      throw makeZerospinError('node-storage-upgrade-journal-invalid');
    }
    const { commands, done } = decoded.value;
    if (
      commands.length > pageSize ||
      (!done && commands.length === 0) ||
      commands.some(command => command.id !== null)
    ) {
      throw makeZerospinError('node-storage-upgrade-journal-invalid');
    }
    await visitPage(commands);
    if (done) return;
    offset += commands.length;
  }
}

/** Retain journal originals locally before acknowledging their original session coordinates. */
export async function recoverAggregateTabJournal(props: {
  node: AggregateNode;
  identity: IAggregateNodeIdentity;
  journal: IAggregateTabJournal;
  signal: AbortSignal;
  assertCurrent(): void;
}) {
  const { node, identity, journal, signal, assertCurrent } = props;
  assertCurrent();
  const snapshot = await awaitConnectionStep(
    node.snapshot({ authoritative: true }),
    signal,
  );
  await readAggregateTabJournal(
    journal,
    identity,
    snapshot.metadata.nodeId,
    signal,
    async commands => {
      const retentions = [];
      for (const command of commands) {
        assertCurrent();
        retentions.push(
          await node.accept(command, snapshot.metadata.nodeId, assertCurrent),
        );
      }
      await awaitConnectionStep(
        journal.acknowledge(retentions).catch(restoreRpcError),
        signal,
      );
    },
  );
}
