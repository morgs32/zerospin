import { routes } from './routes.ts';

export function attachmentRouteExamples() {
  // @ts-expect-error An attachment URL requires both teamId and assetId.
  routes.teamAttachment.href({ teamId: 'red' });
}
