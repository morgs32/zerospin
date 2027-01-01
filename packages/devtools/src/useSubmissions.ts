import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import type { ISqliteClient } from '@zerospin/core/drizzle/types';
import type {
  ISubmission,
  ISubmissionRequest,
} from '@zerospin/core/submission/types';

type ISubmissionClient = Pick<ISqliteClient, 'subscribeToTableChanges'>;

export function useSubmissions(props: {
  readSubmissions: (
    request: ISubmissionRequest,
  ) => Promise<readonly ISubmission[]>;
  subscribe: (listener: () => void) => () => void;
  getClient: () => ISubmissionClient | null;
  getNodeId: () => string | null;
  limit?: number;
}) {
  const {
    readSubmissions,
    subscribe,
    getClient,
    getNodeId,
    limit = 50,
  } = props;
  const client = useSyncExternalStore(subscribe, getClient, () => null);
  const nodeId = useSyncExternalStore(subscribe, getNodeId, () => null);
  const currentAttachment = useRef({ getClient, getNodeId });
  useLayoutEffect(() => {
    currentAttachment.current = { getClient, getNodeId };
  }, [getClient, getNodeId]);
  const [position, setPosition] = useState<{
    client: ISubmissionClient | null;
    nodeId: string | null;
    cursors: readonly number[];
  } | null>(null);
  const cursors =
    position?.client === client && position.nodeId === nodeId
      ? position.cursors
      : [];
  const beforePushIndex = cursors.at(-1);
  const [page, setPage] = useState<{
    client: ISubmissionClient;
    nodeId: string | null;
    beforePushIndex: number | undefined;
    data: readonly ISubmission[];
    error: string | null;
  } | null>(null);

  useEffect(() => {
    if (!client) return;
    const activeClient = client;
    let currentRead = 0;
    let active = true;
    function read() {
      const request = ++currentRead;
      void (async () => {
        const result = await Promise.resolve()
          .then(() =>
            readSubmissions({
              limit,
              ...(beforePushIndex === undefined ? {} : { beforePushIndex }),
            }),
          )
          .then(
            data => ({ data, error: null }),
            (error: unknown) => ({
              data: [],
              error: error instanceof Error ? error.message : String(error),
            }),
          );
        if (
          active &&
          request === currentRead &&
          currentAttachment.current.getClient() === activeClient &&
          currentAttachment.current.getNodeId() === nodeId
        ) {
          setPage({ client: activeClient, nodeId, beforePushIndex, ...result });
        }
      })();
    }
    const stop = activeClient.subscribeToTableChanges(tables => {
      if (tables.has('commands')) read();
    });
    read();
    return () => {
      active = false;
      stop();
    };
  }, [client, nodeId, beforePushIndex, limit, readSubmissions]);

  const current =
    page?.client === client &&
    page.nodeId === nodeId &&
    page.beforePushIndex === beforePushIndex
      ? page
      : null;
  const last = current?.data.at(-1);
  return {
    data: current?.data ?? [],
    error: current?.error ?? null,
    loading: client !== null && current === null,
    hasOlder: current?.data.length === limit,
    hasNewer: cursors.length > 0,
    loadOlder: () => {
      if (last !== undefined) {
        setPosition({ client, nodeId, cursors: [...cursors, last.pushIndex] });
      }
    },
    loadNewer: () =>
      setPosition({ client, nodeId, cursors: cursors.slice(0, -1) }),
  };
}
