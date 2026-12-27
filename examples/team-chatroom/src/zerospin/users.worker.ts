import { makeSharedWorker } from '@zerospin/browser/makeSharedWorker';
import sqliteWasmUrl from '@zerospin/browser/sqlite.wasm?url';

import { usersSession } from './usersSession.ts';

makeSharedWorker({ sqliteWasmUrl, sessionDefinition: usersSession });
