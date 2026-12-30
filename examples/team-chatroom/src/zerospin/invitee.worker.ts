import { makeSharedWorker } from '@zerospin/browser/makeSharedWorker';
import sqliteWasmUrl from '@zerospin/browser/sqlite.wasm?url';

import { inviteeSession } from './inviteeSession.ts';

makeSharedWorker({ sqliteWasmUrl, sessionDefinition: inviteeSession });
