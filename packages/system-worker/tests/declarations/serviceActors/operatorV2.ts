import { upgradeActor } from '@zerospin/core/actor/upgradeActor';

import { operatorV1 } from './operatorV1.ts';
export const operatorV2 = upgradeActor({ from: operatorV1, version: 2 });
