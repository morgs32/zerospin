import { makeSharedWorker } from '@zerospin/browser/makeSharedWorker';
import sqliteWasmUrl from '@zerospin/browser/sqlite.wasm?url';

import { librarySession } from './librarySession.ts';
makeSharedWorker({ sqliteWasmUrl, sessionDefinition: librarySession });
