import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';

import {
  OwnerReleaseSchema,
  type IOwnerRelease,
} from '@zerospin/core/system/ownerReleaseDeployment';
import type { ISystemSpec } from '@zerospin/core/system/types';
import * as Option from 'effect/Option';
import * as Schema from 'effect/Schema';

import type { ILoadedAgentRelease } from './loadReleaseSources.js';

export interface ICloudBundle {
  bundleVersion: 3;
  systemSpec: ISystemSpec;
  modules: readonly ((IOwnerRelease | ILoadedAgentRelease['release']) & {
    javascript: string;
  })[];
}

const readServingDeployment = Schema.decodeUnknownOption(
  Schema.Struct({
    attemptId: Schema.String,
    status: Schema.Literals(['activated', 'reused']),
    deploymentId: Schema.NonEmptyString,
    servingDeploymentId: Schema.NonEmptyString,
  }),
);

const agent = { agentName: Schema.String, agentVersion: Schema.Number };
const readInstallation = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Union([
      Schema.Struct({
        ...OwnerReleaseSchema.members[0].fields,
        ...agent,
        aggregateId: Schema.NonEmptyString,
      }),
      Schema.Struct({ ...OwnerReleaseSchema.members[1].fields, ...agent }),
    ]),
  ),
  { onExcessProperty: 'error' },
);

/** SystemRepo appends an untrusted failure message after each installation identity. */
function failedAgentInstallations(
  detail: string,
  spec: ISystemSpec,
  secretKey: string,
) {
  const failures = new Set<string>();
  for (const line of detail.split('\n')) {
    const end = line.indexOf('}: ');
    if (end < 0) continue;
    const decoded = readInstallation(line.slice(0, end + 1));
    if (Option.isNone(decoded)) continue;
    const installation = decoded.value;
    const { agentName, agentVersion } = installation;
    const message = `Could not install Agent ${agentName}@${agentVersion} on`;
    if ('aggregateName' in installation) {
      const { aggregateName, aggregateVersion, aggregateId } = installation;
      const selected = spec.aggregateAgents[aggregateName]?.[agentName];
      if (
        selected?.agentVersion !== agentVersion ||
        selected.aggregateVersion !== aggregateVersion
      ) {
        continue;
      }
      const showId =
        /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(aggregateId) &&
        !/sk_|pk_|bearer/i.test(aggregateId) &&
        !aggregateId.includes(secretKey);
      failures.add(
        `${message} Aggregate ${aggregateName}@${aggregateVersion}${showId ? ' (' + aggregateId + ')' : ''}.`,
      );
    } else {
      const { serviceName, serviceVersion } = installation;
      const selected = spec.serviceAgents[serviceName]?.[agentName];
      if (
        selected?.agentVersion !== agentVersion ||
        selected.serviceVersion !== serviceVersion
      ) {
        continue;
      }
      failures.add(`${message} Service ${serviceName}@${serviceVersion}.`);
    }
  }
  return Array.from(failures).join('\n');
}

export async function sendCloudBundle(
  deployUrl: URL,
  bundle: ICloudBundle,
  secretKey: string,
  attemptId: string,
) {
  const body = Buffer.from(JSON.stringify(bundle));
  const sent = createHash('sha256').update(body).digest('hex');
  const options: RequestInit = {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': attemptId,
      Authorization: 'Bearer ' + secretKey,
    },
    body,
    redirect: 'manual',
  };
  // Cloud may have accepted the first POST even when the reply was lost.
  const submit = async () => {
    const response = await fetch(deployUrl, options);
    if (!response.ok) return { response, reply: undefined };
    const reply: unknown = await response.json().catch((error: unknown) => {
      if (error instanceof SyntaxError) return undefined;
      throw error;
    });
    return { response, reply };
  };
  const { response, reply } = await submit()
    .catch(submit)
    .catch(() => {
      throw new Error(
        'Cloud bundle submission failed before receiving a response.',
      );
    });
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    if (response.status === 409) {
      if (
        /^(?:Cannot change accepted release (?:Aggregate|Service) [a-z0-9-]+@[1-9]\d*\. Bump its version\.|Cannot (?:replace|remove) Agent [a-z0-9-]+ on (?:Aggregate|Service) [a-z0-9-]+@[1-9]\d*\.)$/.test(
          detail,
        ) &&
        !detail.includes(secretKey)
      ) {
        throw new Error(detail);
      }
      const failures = failedAgentInstallations(
        detail,
        bundle.systemSpec,
        secretKey,
      );
      if (failures) throw new Error(failures);
    }
    if (response.status === 503 && detail === 'Upgrade Cloud and redeploy.') {
      throw new Error(detail);
    }
    if (response.status === 422) {
      const versions =
        /^Unsupported bundle version\. Accepted: (\d+(?:, \d+)*)$/.exec(
          detail,
        )?.[1];
      if (
        versions
          ?.split(', ')
          .every(version => Number(version) < bundle.bundleVersion)
      ) {
        throw new Error('Upgrade Cloud and redeploy.');
      }
      if (versions || detail === 'Upgrade the Zerospin CLI and redeploy.') {
        throw new Error('Upgrade the Zerospin CLI and redeploy.');
      }
    }
    const safe =
      /^(?:Instance Worker installation unconfirmed\.|Cloudflare rejected the Instance Worker upload \(HTTP (?:400|401|403|413|422)\)\.|Installed Instance Worker requires a runtime upgrade\.|(?:SYSTEM_REPO|AGGREGATE_CHAIN|SERVICE_CHAIN) expected [a-zA-Z0-9_/-]+, observed [a-zA-Z0-9_/-]+)$/.test(
        detail,
      ) && !/(?:sk_|pk_|Bearer )/.test(detail);
    if (safe) throw new Error(detail);
    throw new Error(
      `Cloud bundle submission failed with HTTP ${response.status}.`,
    );
  }
  const received =
    reply && typeof reply === 'object' && 'sha256' in reply
      ? reply.sha256
      : undefined;
  if (typeof received !== 'string' || !/^[a-f0-9]{64}$/.test(received)) {
    throw new Error('Cloud bundle receipt is missing a valid SHA-256 digest.');
  }
  if (sent !== received) {
    throw new Error(`Cloud bundle digest mismatch: sent ${sent}.`);
  }
  const serving = readServingDeployment(reply);
  if (
    Option.isNone(serving) ||
    serving.value.attemptId !== attemptId ||
    serving.value.deploymentId !== serving.value.servingDeploymentId
  ) {
    throw new Error('Cloud did not confirm this deployment is serving.');
  }
  return serving.value.deploymentId;
}
