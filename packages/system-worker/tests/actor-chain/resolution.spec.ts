import { describe, expect, it } from '@effect/vitest';
import * as Effect from 'effect/Effect';

import {
  aggregateCommandResolution,
  serviceCommandResolution,
} from '../../src/actorVersionHistory/commandResolution.js';

describe('Original Session resolution ownership', () => {
  it.effect(
    'derives the recipient from the admitted command before discarding its origin',
    () =>
      Effect.sync(() => {
        const identity = { tenant: 'red', id: 'alice' };
        const actor = { actorName: 'member', actorVersion: 2 };
        const key = { ...actor, systemId: 's', identity };
        const service = { ...key, serviceName: 'mail', serviceVersion: 1 };
        const aggregate = {
          ...key,
          aggregateName: 'team',
          aggregateId: 'red',
          aggregateVersion: 1,
        };
        const recipient = { nodeId: 'phone', sessionName: 'web', pushIndex: 3 };
        const session = {
          ...actor,
          ...recipient,
          origin: 'session',
          sessionId: 'sesn_web',
          sessionIndex: 2,
          id: 'cmd_one',
          contractVersion: 1,
          commandName: 'send',
          payload: '{}',
          claims: { identity, role: 'admin' },
          operations: [],
          dispositionChainHash: 'a'.repeat(64),
          outcome: {
            _tag: 'Success',
            success: null,
            finalizedAt: new Date(1),
          },
        } as const;
        const mail = {
          ...session,
          serviceIndex: 5,
          serviceName: 'mail',
          serviceVersion: 1,
        };
        const team = {
          ...session,
          aggregateIndex: 5,
          aggregateId: 'red',
          aggregateName: 'team',
          aggregateVersion: 1,
          claims: { ...session.claims, aggregateId: 'red' },
        };
        expect(
          serviceCommandResolution({ key: service, command: mail }),
        ).toEqual({
          ...recipient,
          claims: { identity },
          outcome: session.outcome,
        });
        expect(
          aggregateCommandResolution({ key: aggregate, command: team }),
        ).toEqual({
          ...recipient,
          claims: { identity, aggregateId: 'red' },
          outcome: session.outcome,
        });
        const failure = {
          _tag: 'ZerospinError',
          code: 'denied',
          message: 'declined',
          status: null,
          extra: null,
        } as const;
        const outcome = {
          _tag: 'Failure',
          failure,
          finalizedAt: new Date(2),
        } as const;
        expect(
          serviceCommandResolution({
            key: service,
            command: { ...mail, outcome },
          }),
        ).toEqual({ ...recipient, claims: { identity }, outcome });
        expect(
          aggregateCommandResolution({
            key: aggregate,
            command: { ...team, outcome },
          }),
        ).toEqual({
          ...recipient,
          claims: { identity, aggregateId: 'red' },
          outcome,
        });
        expect(
          serviceCommandResolution({
            key: { ...service, serviceName: 'calendar' },
            command: mail,
          }),
        ).toBeNull();
        expect(
          aggregateCommandResolution({
            key: { ...aggregate, aggregateName: 'office' },
            command: team,
          }),
        ).toBeNull();
        const scheduled = {
          origin: 'scheduled',
          schedule: { key: 'notify', sourceIndex: 1 },
        } as const;
        expect(
          serviceCommandResolution({
            key: service,
            command: { ...mail, ...scheduled },
          }),
        ).toBeNull();
        expect(
          aggregateCommandResolution({
            key: aggregate,
            command: { ...team, ...scheduled },
          }),
        ).toBeNull();
        const direct = {
          origin: 'direct',
          claims: { identity, claims: {} },
        } as const;
        expect(
          serviceCommandResolution({
            key: service,
            command: { ...mail, ...direct },
          }),
        ).toBeNull();
        expect(
          aggregateCommandResolution({
            key: aggregate,
            command: { ...team, ...direct },
          }),
        ).toBeNull();
        expect(
          serviceCommandResolution({
            key: { ...service, serviceVersion: 2 },
            command: mail,
          }),
        ).toBeNull();
        expect(
          aggregateCommandResolution({
            key: { ...aggregate, aggregateVersion: 2 },
            command: team,
          }),
        ).toBeNull();
        expect(
          aggregateCommandResolution({
            key: { ...aggregate, aggregateId: 'blue' },
            command: team,
          }),
        ).toBeNull();
        const mismatches = [
          { actorName: 'other' },
          { actorVersion: 1 },
          { identity: { ...identity, id: 'bob' } },
        ];
        for (const mismatch of mismatches) {
          expect(
            serviceCommandResolution({
              key: { ...service, ...mismatch },
              command: mail,
            }),
          ).toBeNull();
          expect(
            aggregateCommandResolution({
              key: { ...aggregate, ...mismatch },
              command: team,
            }),
          ).toBeNull();
        }
      }),
  );
});
