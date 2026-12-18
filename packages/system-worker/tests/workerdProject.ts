import { inject, test, TestRunner } from 'vitest';

declare module 'vitest' {
  interface ProvidedContext {
    workerd: { name: string; projects: readonly string[] };
  }
}

export function isWorkerdProject(project: string) {
  const { name, projects } = inject('workerd');
  if (!projects.includes(project)) {
    throw new Error('Unknown Workerd project for this spec: ' + project);
  }
  return name === project;
}

// Register cases only in their fixture. Vitest name filters would count every
// other fixture's cases as skipped. The selected fixture keeps Vitest's real
// test API, including skip, skipIf, todo and parameterized cases.
export function testIn(project: string) {
  return isWorkerdProject(project)
    ? test
    : TestRunner.createTaskCollector(() => {});
}
