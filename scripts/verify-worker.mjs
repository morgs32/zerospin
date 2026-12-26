import { verifyVitest } from './verify-vitest.mjs';

function modulePair({ project, moduleId }) {
  return { projectName: project.name, file: moduleId };
}

// The Nx coordinator may receive only a non-cacheable task's exit status.
// Verify that worker's assigned pairs before reporting success.
export default class VerifyWorker {
  onInit(vitest) {
    if (!process.env.ZEROSPIN_VITEST_RUN)
      throw new Error('Missing Vitest execution identifier');

    if (vitest.config.shard)
      this.sequencer = new vitest.config.sequence.sequencer(vitest);
  }

  async onTestRunStart(specifications) {
    // Vitest gives reporters the owner inventory before the pool shards it.
    const assigned = this.sequencer
      ? await this.sequencer.shard([...specifications])
      : specifications;
    this.expected = assigned.map(modulePair);
    this.executed = [];
  }

  onTestModuleEnd(module) {
    if (module.state() === 'passed' || module.state() === 'failed')
      this.executed.push(modulePair(module));
  }

  onTestRunEnd() {
    verifyVitest(this.expected, this.executed);
  }
}
