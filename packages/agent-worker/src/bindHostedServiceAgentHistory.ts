import type { IServiceAgentRelease } from '@zerospin/core/agent/types';
import { makeZerospinError } from '@zerospin/error';
import type { ServiceAgentVersionChain } from '@zerospin/system-worker';
import { serviceAgentVersionChainNameUtils } from '@zerospin/system-worker/ServiceAgentVersionChain/serviceAgentVersionChainName';
import { DurableObject } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';

/** Workerd can deliver a native alarm for an older Chain to this stable Agent namespace. */
export function bindHostedServiceAgentHistory(
  Chain: typeof ServiceAgentVersionChain,
  installed: IServiceAgentRelease,
) {
  class RetiredHistoryAlarm extends DurableObject<Cloudflare.Env> {
    override async alarm() {
      const issuer = this.env.ZEROSPIN_HOSTED_REGISTRATION;
      const versionId = this.env.ZEROSPIN_VERSION_METADATA?.id;
      const name = this.ctx.id.name;
      if (!issuer || !versionId || !name)
        throw makeZerospinError('system-spec-not-accepted');
      if (
        (await issuer.checkServiceAgentHistoryAlarm(name, versionId)) ===
        'pending'
      ) {
        // Preserve the wake through an interrupted restore, including a slow provider response.
        await this.ctx.storage.setAlarm(Date.now() + 1000);
      }
      // A committed replacement cannot deliver this older Agent's history to its own Node.
    }
  }

  // Keep the entire ordinary Chain surface on the exact release. The alternate
  // object exposes only the platform alarm handler and never opens the history for RPC.
  return new Proxy(Chain, {
    construct(
      ActiveChain,
      [ctx, env]: [DurableObjectState, Cloudflare.Env],
      newTarget,
    ) {
      if (env.ZEROSPIN_HOSTED_REGISTRATION && ctx.id.name) {
        const key = Effect.runSync(
          serviceAgentVersionChainNameUtils.parseName(ctx.id.name),
        );
        if (
          key.systemId === env.ZEROSPIN_SYSTEM_ID &&
          key.serviceName === installed.serviceName &&
          key.agentName === installed.agentName &&
          key.agentVersion !== installed.agentVersion
        ) {
          // This table can only be provisioned after successful Repo registration. An
          // unknown address must never create a schema or acquire a retirement watchdog.
          if (
            ctx.storage.sql
              .exec(
                "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'initialCheckpoint'",
              )
              .toArray().length !== 1
          ) {
            throw makeZerospinError('agent-version-owner-unavailable');
          }
          return new RetiredHistoryAlarm(ctx, env);
        }
      }
      return Reflect.construct(ActiveChain, [ctx, env], newTarget);
    },
  });
}
