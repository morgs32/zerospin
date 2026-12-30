import type { ISelectionBinding } from '@zerospin/core/models/selectionBinding';
import type { ISelectionInput } from '@zerospin/core/models/selectionInput';

export function appliedAssignments(props: {
  binding: ISelectionBinding;
  inputs: readonly ISelectionInput[];
}) {
  const { binding, inputs } = props;
  return inputs.map(({ sourceIndex }) => ({
    binding,
    applied: true,
    id: `cmd_${sourceIndex}`,
    sourceIndex,
    destinationIndex: sourceIndex + 1,
  }));
}
