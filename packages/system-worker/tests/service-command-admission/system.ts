import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';

import { reservationsV1 } from '../declarations/services/reservationsV1.ts';

import { auditV1 } from './auditV1.ts';
export const system = makeSystem({
  name: 'service-publication',
  aggregates: {},
  services: {
    audit: { releases: { 1: auditV1 } },
    reservations: { releases: { 1: reservationsV1 } },
  },
});

// oxlint-disable-next-line import/no-default-export -- The production config alias supplies this scenario's System.
export default makeConfig({ system });
