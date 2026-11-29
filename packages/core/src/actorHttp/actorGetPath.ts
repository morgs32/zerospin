import type { IAggregateSessionDefinition } from '../aggregateSession/types.ts';

function segment(value: string) {
  if (!value || value === '.' || value === '..') {
    throw new Error('Invalid Actor URL segment');
  }
  return encodeURIComponent(value);
}

export function actorGetPath(
  definition: IAggregateSessionDefinition,
  aggregateId: string,
  pattern: string,
  params: Readonly<Record<string, string>>,
) {
  if (!pattern.startsWith('/')) {
    throw new Error('Expected an absolute Actor GET pattern');
  }
  const address = [
    definition.systemName,
    definition.aggregateName,
    String(definition.aggregateVersion),
    aggregateId,
    definition.actorName,
    String(definition.actorVersion),
  ].map(segment);
  const path = pattern
    .slice(1)
    .split('/')
    .map(part => {
      if (!part.startsWith(':')) return segment(part);
      const value = params[part.slice(1)];
      if (value === undefined) {
        throw new Error('Missing Actor URL parameter ' + part);
      }
      return segment(value);
    });
  return '/zerospin/actor/' + [...address, ...path].join('/');
}

export function matchActorGetPattern(pattern: string, pathname: string) {
  const segments = pathname.split('/');
  const names = pattern.split('/');
  if (names.length !== segments.length) return;
  const params: Record<string, string> = {};
  for (const [index, name] of names.entries()) {
    const value = decodeURIComponent(segments[index]!);
    if (name.startsWith(':') && value) params[name.slice(1)] = value;
    else if (name !== value) return;
  }
  return params;
}
