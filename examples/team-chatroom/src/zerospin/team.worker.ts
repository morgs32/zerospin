import { makeSharedWorker } from '@zerospin/browser/makeSharedWorker';
import sqliteWasmUrl from '@zerospin/browser/sqlite.wasm?url';

import { teamSession } from './sessions.ts';
makeSharedWorker({ sqliteWasmUrl, sessionDefinition: teamSession });
