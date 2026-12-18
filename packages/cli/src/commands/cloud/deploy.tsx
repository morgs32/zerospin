import { Text, useStderr } from 'ink';

import { deployCloud } from '../../deploy/deployCloud.js';
import { ProcedureStep } from '../../ProcedureStep/ProcedureStep.js';
import { ProcedureStepError } from '../../ProcedureStep/ProcedureStepError.js';
import { ProcedureStepLoading } from '../../ProcedureStep/ProcedureStepLoading.js';
import { ProcedureStepSuccess } from '../../ProcedureStep/ProcedureStepSuccess.js';
import { useProgram } from '../../ProcedureStep/useProgram.js';

export default function Deploy() {
  const { write } = useStderr();
  const { data, error, status } = useProgram({
    fetcher: () =>
      deployCloud({
        cwd: process.cwd(),
        progress: message => write(message + '\n'),
      }),
  });
  return (
    <ProcedureStep status={status}>
      <ProcedureStepLoading message="Deploying to Cloud..." />
      <ProcedureStepSuccess>
        <Text>Cloud deployment {data} is serving.</Text>
      </ProcedureStepSuccess>
      <ProcedureStepError description="Cloud deployment failed" error={error} />
    </ProcedureStep>
  );
}
