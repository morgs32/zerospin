/* oxlint-disable react-hooks/rules-of-hooks -- Effect Context service use is not a React hook. */
import { makeExternalContract } from '@zerospin/core/contracts/make/makeExternalContract';

import { ChooseComputerMove } from '../chooseComputerMove';

import { applyComputerMoveV1 } from './applyComputerMoveV1';
import { playExternalOMoveDefinitionV1 } from './playExternalOMoveDefinitionV1';

export const playExternalOMoveV1 = makeExternalContract({
  definition: playExternalOMoveDefinitionV1,
  request: ({ aggregateId, payload }) =>
    ChooseComputerMove.use(choose => choose(payload.board, aggregateId)),
  continuation: applyComputerMoveV1,
});
