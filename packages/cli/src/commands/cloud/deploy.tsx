import { Text } from 'ink';

import { deployCloud } from '../../deploy/deployCloud.js';
import { ProcedureStep } from '../../ProcedureStep/ProcedureStep.js';
import { ProcedureStepError } from '../../ProcedureStep/ProcedureStepError.js';
import { ProcedureStepLoading } from '../../ProcedureStep/ProcedureStepLoading.js';
import { ProcedureStepSuccess } from '../../ProcedureStep/ProcedureStepSuccess.js';
import { useProgram } from '../../ProcedureStep/useProgram.js';

export default function Deploy() {
  const { error, status } = useProgram({
    fetcher: () => deployCloud(process.cwd()),
  });
  return (
    <ProcedureStep status={status}>
      <ProcedureStepLoading message="Compiling Cloud bundle..." />
      <ProcedureStepSuccess>
        <Text>Instance Worker installation verified</Text>
      </ProcedureStepSuccess>
      <ProcedureStepError description="Cloud deployment failed" error={error} />
    </ProcedureStep>
  );
}
