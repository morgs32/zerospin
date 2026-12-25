import { assertSessionClaims } from '@zerospin/core/identity/assertSessionClaims';
import { assertAggregateSessionClaims } from '@zerospin/core/identity/sameSessionIdentity';
import type { INodeStream } from '@zerospin/core/Node/types';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { RpcStub } from 'capnweb';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { awaitConnectionStep } from '../Node/awaitConnectionStep.ts';
import { publicRpcError, restoreRpcError } from '../Node/publicRpcError.ts';

import { makeStagedCommandJournal } from './makeStagedCommandJournal.ts';

const ReadSchema = Schema.Struct({
  storageGeneration: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  claims: Schema.Record(Schema.String, Schema.Unknown),
  nodeId: Schema.NonEmptyString,
  offset: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});
const pageSize = 100;

// Schema diagnostics can include claims or command payloads. Only return the
// public failure code across the attachment boundary.
function decodeJournal<A>(schema: Schema.Decoder<A>) {
  const decode = Schema.decodeUnknownEffect(schema, {
    onExcessProperty: 'error',
  });
  return (input: unknown) =>
    decode(input).pipe(
      mapParseError({
        code: 'node-storage-upgrade-journal-invalid',
        prefix: 'Invalid tab journal',
      }),
      Effect.mapError(error => makeZerospinError(error.code)),
      Effect.runSync,
    );
}
const decodeRead = decodeJournal(ReadSchema);

export type ITabJournalSnapshot<COMMAND> = {
  sessionKey: string;
  storageGeneration: number;
  nodeId: string;
  commands: readonly COMMAND[];
};

export type ITabJournal<COMMAND> = {
  read(
    input: unknown,
  ): Promise<{ commands: readonly COMMAND[]; done: boolean }>;
};

export type ITabJournalCapture<COMMAND> = {
  reader: RpcStub<ITabJournal<COMMAND>>;
  snapshot(
    expectedKey?: string,
    expectedNodeId?: string,
  ): ITabJournalSnapshot<COMMAND>;
};

/** Page a single selection. The subscription needs the exact originals read by this attachment, even if storage changes. */
export function makeTabJournal<COMMAND extends INodeStream['command']>(props: {
  prefix: string;
  userId: string;
  localAccountId: string;
  boundClaims: Readonly<Record<string, unknown>> | undefined;
  sessionKey(claims: Readonly<Record<string, unknown>>): Promise<string>;
  journalKey(sessionKey: string, generation: number): string;
  decode(input: unknown): COMMAND;
  isCurrent(): boolean;
}): ITabJournalCapture<COMMAND> {
  const {
    prefix,
    userId,
    localAccountId,
    boundClaims,
    sessionKey,
    journalKey,
    decode,
    isCurrent,
  } = props;
  let selected: ITabJournalSnapshot<COMMAND> | undefined;
  const retiredProducers = new Set<string>();
  const check = () => {
    if (!isCurrent()) throw makeZerospinError('node-tab-detached');
  };
  const reader = new RpcStub<ITabJournal<COMMAND>>({
    async read(input) {
      try {
        check();
        const { claims, nodeId, offset, storageGeneration } = decodeRead(input);
        if (localAccountId !== userId) {
          throw makeZerospinError('node-authentication-identity-mismatch');
        }
        if (prefix === 'aggregate') {
          assertAggregateSessionClaims(boundClaims, claims);
        } else {
          assertSessionClaims(boundClaims, claims);
        }
        const key = await sessionKey(claims);
        check();
        if (
          retiredProducers.has(nodeId) ||
          (selected &&
            (key !== selected.sessionKey ||
              selected.storageGeneration !== storageGeneration))
        ) {
          throw makeZerospinError('node-storage-upgrade-journal-invalid');
        }
        if (selected?.nodeId !== nodeId) {
          // Registration can discover a successor during the same development attachment.
          if (offset !== 0) {
            throw makeZerospinError('node-storage-upgrade-journal-invalid');
          }
          if (selected) retiredProducers.add(selected.nodeId);
          const journal = makeStagedCommandJournal({
            prefix,
            identityKey: journalKey(key, storageGeneration),
            nodeId,
            decode,
          });
          selected = {
            sessionKey: key,
            nodeId,
            storageGeneration,
            commands: journal.read(),
          };
        }
        if (offset > selected.commands.length) {
          throw makeZerospinError('node-storage-upgrade-journal-invalid');
        }
        const commands = selected.commands.slice(offset, offset + pageSize);
        return {
          commands,
          done: offset + commands.length === selected.commands.length,
        };
      } catch (error) {
        throw publicRpcError(
          error instanceof Error ? error : new Error('Tab journal read failed'),
        );
      }
    },
  });
  return {
    reader,
    snapshot(expectedKey, expectedNodeId) {
      check();
      if (!selected) {
        throw makeZerospinError('node-storage-upgrade-journal-invalid');
      }
      if (expectedKey !== undefined && expectedKey !== selected.sessionKey) {
        throw makeZerospinError('node-authentication-identity-mismatch');
      }
      if (expectedNodeId !== undefined && expectedNodeId !== selected.nodeId) {
        throw makeZerospinError('node-epoch-changed');
      }
      return selected;
    },
  };
}

/** Retry each original before snapshot capture. Only installation may remove the journal entry. */
export async function recoverTabJournal<
  COMMAND extends INodeStream['command'],
>(props: {
  journal: ITabJournal<COMMAND>;
  storageGeneration: number;
  claims: Readonly<Record<string, unknown>>;
  nodeId: string;
  signal: AbortSignal;
  assertCurrent(): void;
  checkSelection(): Promise<void>;
  original: Schema.Decoder<COMMAND>;
  receive(rows: readonly COMMAND[]): Promise<void>;
}) {
  const {
    journal,
    storageGeneration,
    claims,
    nodeId,
    signal,
    assertCurrent,
    checkSelection,
    original,
    receive,
  } = props;
  const decode = decodeJournal(
    Schema.Struct({ commands: Schema.Array(original), done: Schema.Boolean }),
  );
  let offset = 0;
  for (;;) {
    assertCurrent();
    const page = decode(
      await awaitConnectionStep(
        journal
          .read({ claims, nodeId, offset, storageGeneration })
          .catch(restoreRpcError),
        signal,
      ),
    );
    if (
      page.commands.length > pageSize ||
      (!page.done && page.commands.length === 0)
    ) {
      throw makeZerospinError('node-storage-upgrade-journal-invalid');
    }
    // A delayed tab may return after a logout or a denial in another tab.
    await checkSelection();
    assertCurrent();
    if (page.commands.length > 0) await receive(page.commands);
    if (page.done) return;
    offset += page.commands.length;
  }
}
