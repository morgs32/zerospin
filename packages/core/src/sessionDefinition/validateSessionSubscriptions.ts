import { assertNoSubscribedWrites } from '../contracts/assertOperationsUseModels.ts';
import type { IAnyContracts } from '../contracts/types.ts';
import { checkOwnedReferences } from '../models/checkOwnedReferences.ts';
import type { IAnyModels } from '../models/types.ts';

/** Both Session kinds check the local declarations before merging their model maps. */
export function validateSessionSubscriptions(props: {
  owned: IAnyModels;
  selected: IAnyModels;
  contracts: IAnyContracts;
}) {
  const { owned, selected, contracts } = props;
  const names = new Set<string>();
  for (const name of Object.keys(selected)) {
    const key = name.toLowerCase();
    if (names.has(key)) throw new Error(`Duplicate Session model ${name}`);
    names.add(key);
  }
  for (const name of Object.keys(owned)) {
    if (names.has(name.toLowerCase())) {
      throw new Error(`Duplicate Session model ${name}`);
    }
    const checked = checkOwnedReferences(owned[name]!, names);
    if (checked !== true) throw new Error(checked);
  }
  assertNoSubscribedWrites(Object.values(contracts), names);
}
