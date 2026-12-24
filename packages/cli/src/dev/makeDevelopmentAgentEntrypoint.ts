/** Wire local Agent classes to the actual project declaration in the shared dev Worker. */
export function makeDevelopmentAgentEntrypoint(
  frameworkMain: string | undefined,
  configPath: string,
) {
  return [
    frameworkMain === undefined
      ? 'const bindAgents = makeDevelopmentAgentWorker;'
      : `import { makeDevelopmentAgentWorker as bindAgents } from ${JSON.stringify(frameworkMain)};`,
    `import project from ${JSON.stringify(configPath)};`,
    'const {AgentWorker, AggregateAgentRepo, ServiceAgentRepo} = bindAgents(project);',
    'export default AgentWorker;',
    'export {AggregateAgentRepo, ServiceAgentRepo};',
  ].join('\n');
}
