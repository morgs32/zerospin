import type { IZerospinErrorJson } from '@zerospin/error';
import { RpcTarget, type RpcStub } from 'capnweb';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import type { ICredentialsAdmission } from '../browserSession/types.ts';
import { BrowserRpc } from '../Node/BrowserRpc.ts';

import { attach } from './attach/attach.ts';
import { ready } from './ready/ready.ts';
import type { IServiceTabJournal } from './recoverServiceTabJournal.ts';
import type {
  IServiceBrowserSessionApi,
  ServiceBrowserSessionApi,
} from './ServiceBrowserSessionApi.ts';
import { ServiceNodeRequestSchema } from './serviceNodeRequest.ts';
export const ServiceAttachmentSchema = Schema.Struct({
  request: ServiceNodeRequestSchema,
  userId: Schema.NonEmptyString,
  revision: Schema.Number,
  storageGeneration: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  offline: Schema.Boolean,
  boundClaims: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  retryConnection: Schema.optional(Schema.Literal(true)),
  newSessionAttempt: Schema.optional(Schema.Literal(true)),
});

export type IServiceSharedWorkerHost = {
  ready(): Promise<{ version: string; artifactUrl: string }>;
  attach(
    attachment: typeof ServiceAttachmentSchema.Type,
    getAdmission: () => Promise<ICredentialsAdmission>,
    signal: AbortSignal,
    recoveryNotice?: (error: IZerospinErrorJson) => Promise<void>,
    journalBootstrap?: IServiceTabJournal,
  ): Promise<ServiceBrowserSessionApi>;
};

export class ServiceSharedWorkerApi extends RpcTarget {
  #disposed = false;
  #connections = new Set<() => void>();
  #host;
  #lifetime = new AbortController();

  constructor(host: IServiceSharedWorkerHost) {
    super();
    this.#host = host;
  }

  async ready() {
    return BrowserRpc.run(
      ready({ disposed: this.#disposed, ready: () => this.#host.ready() }),
    );
  }

  async attach(
    input: unknown,
    admission: RpcStub<() => Promise<ICredentialsAdmission>>,
    recoveryNotice?: RpcStub<(error: IZerospinErrorJson) => Promise<void>>,
    journalBootstrap?: RpcStub<IServiceTabJournal>,
  ): Promise<RpcStub<IServiceBrowserSessionApi>> {
    return BrowserRpc.run(
      Schema.decodeUnknownEffect(ServiceAttachmentSchema)(input, {
        onExcessProperty: 'error',
      }).pipe(
        Effect.orDie,
        Effect.flatMap(attachment =>
          attach({
            attachment,
            admission,
            recoveryNotice,
            journalBootstrap,
            host: this.#host,
            signal: this.#lifetime.signal,
            isDisposed: () => this.#disposed,
            connections: this.#connections,
          }),
        ),
      ),
    );
  }

  [Symbol.dispose]() {
    this.#disposed = true;
    this.#lifetime.abort();
    for (const close of this.#connections) close();
    this.#connections.clear();
  }
}
