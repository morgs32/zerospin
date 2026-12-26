import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const dir = (process.env.ZEROSPIN_TEST_NET_DIR ??= mkdtempSync(
  join(tmpdir(), 'standalone-request-'),
));
const path = join(dir, 'requests.json');
export const logFlag = '--log-net-log=' + path;
export function report() {
  try {
    const lines = readFileSync(path, 'utf8').split('\n');
    const { logEventTypes, netError } = JSON.parse(
      lines[0].slice('{"constants":'.length, -1),
    );
    const name = new Map(
      Object.keys(logEventTypes).map(key => [logEventTypes[key], key]),
    );
    const errors = new Map(
      Object.keys(netError).map(key => [netError[key], key]),
    );
    const requests = new Map();
    const events = [];
    const counts = new Map();
    for (const raw of lines.slice(2)) {
      if (!raw.startsWith('{"')) continue;
      let e;
      try {
        e = JSON.parse(raw.replace(/,?\]?[,]?$/, ''));
      } catch {
        continue;
      }
      const { source, params: p = {}, time } = e;
      const kind = name.get(e.type);
      if (
        kind === 'REQUEST_ALIVE' &&
        p.url?.includes('/dist/sqlite.wasm') &&
        p.url.includes('/standalone-sync-')
      )
        requests.set(source.id, []);
      if (
        /NETWORK_CHANGED|IP_ADDRESSES_CHANGED|DNS_CONFIG_CHANGED|HTTP2_SESSION_(CLOSE|RECV_RST_STREAM|RECV_GOAWAY|INVALID_HEADER|STREAM_ERROR)|SSL_CONNECT_JOB_CONNECT/.test(
          kind,
        )
      )
        events.push(
          [Number(time), kind, p.net_error, p.error_code, p.stream_id].map(v =>
            typeof v === 'number' || v === kind ? v : null,
          ),
        );
      if (requests.has(source.id)) {
        const status = Array.isArray(p.headers)
          ? Number(
              p.headers
                .join(' ')
                .match(/(?:HTTP\/[0-9.]+ |:status: )(\d{3})/)?.[1],
            ) || 0
          : 0;
        if (
          !kind.includes('BYTES_READ') &&
          (!kind.includes('CACHE_READ_DATA') || p.net_error)
        )
          requests
            .get(source.id)
            .push([
              Number(time),
              kind,
              errors.get(p.net_error) || p.net_error || 0,
              status,
            ]);
      }
    }
    for (const [id, req] of requests) {
      const start = req[0][0];
      const result = req.find(x => x[3])?.[3] ?? 0;
      const err = req.filter(x => x[2] || x[1] === 'CANCELLED');
      counts.set(result, 1 + (counts.get(result) ?? 0));
      if (!result || err.length) {
        console.log(
          '[DEBUG-net] failed/partial',
          id,
          JSON.stringify(
            req.map(([t, k, n, s]) => [t - start, k, n, s].filter(Boolean)),
          ),
          JSON.stringify(
            events.filter(e => Math.abs(e[0] - start) < 250).slice(-10),
          ),
        );
      }
    }
    console.log(
      '[DEBUG-net] SQLite responses',
      JSON.stringify([...counts]),
      'network changes',
      JSON.stringify(
        events
          .filter(e =>
            /NETWORK_CHANGED|IP_ADDRESSES_CHANGED|DNS_CONFIG_CHANGED/.test(
              e[1],
            ),
          )
          .slice(-10),
      ),
    );
  } catch {
    console.log('[DEBUG-net] no trace');
  } finally {
    rmSync(path, { force: true });
  }
}
