import * as sdk from '@zerospin/sdk';

import { system } from './src/zerospin/system';

export default sdk.makeConfig({
  system,
  systemId: 'sys_shopping_20260907_pinned_replicas',
  ...(process.env['ZEROSPIN_TELEMETRY'] === '1'
    ? {
        telemetry: {
          otlp: {
            tracesEndpoint: 'http://127.0.0.1:4318/v1/traces',
            logsEndpoint: 'http://127.0.0.1:4318/v1/logs',
            samplingRate: 1,
          },
        },
      }
    : {}),
});
