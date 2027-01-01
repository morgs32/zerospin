import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';

import { AggregateChain } from '../../src/AggregateChain/AggregateChain.ts';
import { getNativeSystemApi } from '../../src/getNativeSystemApi/getNativeSystemApi.ts';
import { getAggregateVersionChain } from '../../src/ownerOperations/releaseRepoNamespaces.ts';
import SystemWorker from '../../src/SystemWorker.ts';
import { getInstanceSystemId } from '../../src/workerConfiguration/getInstanceSystemId.ts';

import { teamV2 } from './teamV2.ts';

const aggregateId = 'renewal';

/** Only the isolated Miniflare fixture serves these controls and browser assets. */
export class TeamBrowserWorker extends SystemWorker {
  declare protected readonly env: Cloudflare.Env & { BROWSER_ASSETS: Fetcher };

  override async fetch(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname.startsWith('/fixture/') && request.method !== 'POST') {
      return new Response(null, { status: 405 });
    }
    if (pathname === '/fixture/initialize') {
      const api = getNativeSystemApi(getInstanceSystemId());
      await Effect.runPromise(api.acceptSystemSpec());
      await Effect.runPromise(api.initialize());
      for (const userId of ['user_alice', 'user_bob']) {
        const outcome = await Effect.runPromise(
          api.executeSystemAggregateCommand(teamV2, {
            aggregateId,
            contractName: 'addTeamMember',
            payload: { userId },
          }),
        );
        if (outcome._tag === 'Failure') {
          throw new Error('Team membership failed');
        }
      }
      return Response.json(true);
    }
    if (pathname === '/fixture/add-members') {
      const { after, through } = await request.json<{
        after: number;
        through: number;
      }>();
      if (
        !Number.isInteger(after) ||
        !Number.isInteger(through) ||
        after < 0 ||
        through > 500 ||
        through <= after ||
        through - after > 20
      ) {
        return new Response(null, { status: 400 });
      }
      const api = getNativeSystemApi(getInstanceSystemId());
      for (let index = after + 1; index <= through; index++) {
        const outcome = await Effect.runPromise(
          api.executeSystemAggregateCommand(teamV2, {
            aggregateId,
            contractName: 'addTeamMember',
            payload: { userId: 'user_recovery_' + index },
          }),
        );
        if (outcome._tag === 'Failure') {
          throw new Error('Team recovery membership failed at ' + index);
        }
      }
      return Response.json(true);
    }
    if (pathname === '/fixture/remove-first-recovery-member') {
      const api = getNativeSystemApi(getInstanceSystemId());
      const outcome = await Effect.runPromise(
        api.executeSystemAggregateCommand(teamV2, {
          aggregateId,
          contractName: 'removeTeamMember',
          payload: { userId: 'user_recovery_102' },
        }),
      );
      if (outcome._tag === 'Failure') {
        throw new Error('Team recovery membership removal failed');
      }
      return Response.json(true);
    }
    if (pathname === '/fixture/expire') {
      // Cross the admission deadline while Chromium still considers the ticket valid.
      Effect.runSync(Clock.Clock).currentTimeMillisUnsafe = () =>
        Date.UTC(2100, 0, 1);
      return Response.json(true);
    }
    if (pathname === '/fixture/schedule') {
      const api = getNativeSystemApi(getInstanceSystemId());
      const outcome = await Effect.runPromise(
        api.executeSystemAggregateCommand(teamV2, {
          aggregateId,
          contractName: 'addTeamMember',
          payload: { userId: 'user_schedule_trigger' },
        }),
      );
      if (outcome._tag === 'Failure') {
        throw new Error('Team schedule trigger failed');
      }
      return Response.json(true);
    }
    if (pathname === '/fixture/scheduled-admission') {
      const key = {
        systemId: getInstanceSystemId(),
        aggregateId,
        aggregateName: 'team',
      };
      const chain = Effect.runSync(AggregateChain.getRepo({ key }));
      const { sourceIndex } = await request.json<{ sourceIndex: number }>();
      const occurrence = await Effect.runPromise(
        readRpcEnvelope(
          await chain.readScheduledCommandAdmission({
            key: 'browser-journal',
            sourceIndex,
          }),
        ),
      );
      if (!occurrence) return Response.json(null);
      const command = await Effect.runPromise(
        readRpcEnvelope(
          await chain.getAggregateCommand({
            aggregateIndex: occurrence.ownerIndex,
          }),
        ),
      );
      return Response.json({ occurrence, command });
    }
    if (pathname === '/fixture/history') {
      const key = {
        systemId: getInstanceSystemId(),
        aggregateId,
        aggregateName: 'team',
      };
      const versions = await Effect.runPromise(
        getAggregateVersionChain({ key: { ...key, aggregateVersion: 2 } }),
      );
      const page = await Effect.runPromise(
        readRpcEnvelope(
          await versions.getEvaluatedCommandPage({ afterIndex: 0 }),
        ),
      );
      const history = page.rows.filter(
        row => row.commandName === 'sendMessage',
      );
      const last = history.at(-1);
      if (!last) throw new Error('Missing Team send');
      const chain = Effect.runSync(AggregateChain.getRepo({ key }));
      const admission = await Effect.runPromise(
        readRpcEnvelope(
          await chain.getAggregateCommand({
            aggregateIndex: last.aggregateIndex,
          }),
        ),
      );
      const following = await Effect.runPromise(
        readRpcEnvelope(
          await chain.getAggregateCommand({
            aggregateIndex: last.aggregateIndex + 1,
          }),
        ),
      );
      return Response.json({ history, admission, following });
    }
    if (pathname.startsWith('/browser/')) {
      const file = new URL(request.url);
      file.pathname = pathname.slice('/browser'.length);
      const asset = await this.env.BROWSER_ASSETS.fetch(file);
      const type = pathname.endsWith('.js')
        ? 'text/javascript'
        : pathname.endsWith('.wasm')
          ? 'application/wasm'
          : 'text/html';
      return new Response(asset.body, {
        status: asset.status,
        headers: { 'Content-Type': type },
      });
    }
    return super.fetch(request);
  }
}
