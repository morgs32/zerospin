import * as sdk from '@zerospin/sdk/browser';

export const purchaseItem = sdk.defineModel({
  name: 'purchaseItem',
  abbreviation: 'pit',
});

export function purchaseItemId(purchaseId: string, cartItemId: string) {
  // A purchase suffix may itself start with `pit_`. Replay must retain it verbatim.
  return `${purchaseItem.abbreviation}_${purchaseId.slice(4)}_${cartItemId.slice(4)}` as const;
}
