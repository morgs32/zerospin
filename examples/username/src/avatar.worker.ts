import { makeSharedWorker } from '@zerospin/browser/makeSharedWorker';
import sqliteWasmUrl from '@zerospin/browser/sqlite.wasm?url';

import { avatarSession } from './avatarSession';

makeSharedWorker({
  sqliteWasmUrl,
  sessionDefinition: avatarSession,
});
