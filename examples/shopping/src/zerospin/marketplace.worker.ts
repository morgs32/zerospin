import { makeSharedWorker } from '@zerospin/browser/makeSharedWorker';
import sqliteWasmUrl from '@zerospin/browser/sqlite.wasm?url';

import { marketplaceSessionDefinition } from './marketplaceSessionDefinition';

makeSharedWorker({
  sqliteWasmUrl,
  sessionDefinition: marketplaceSessionDefinition,
});
