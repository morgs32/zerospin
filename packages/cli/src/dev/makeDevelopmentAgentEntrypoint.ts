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
    'const {AgentWorker, AggregateAgentVersionRepo, AggregateAgentVersionChain, AggregateAgentNodeRepo, ServiceAgentVersionRepo, ServiceAgentVersionChain, ServiceAgentNodeRepo} = bindAgents(project);',
    'export default AgentWorker;',
    'export {AggregateAgentVersionRepo, AggregateAgentVersionChain, AggregateAgentNodeRepo, ServiceAgentVersionRepo, ServiceAgentVersionChain, ServiceAgentNodeRepo};',
  ].join('\n');
}
