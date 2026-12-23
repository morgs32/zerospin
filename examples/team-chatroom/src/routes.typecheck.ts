import { routes } from './routes.ts';

export function attachmentRouteExamples() {
  routes.teamAttachment.href({ teamId: 'red', assetId: 'asset' });
  // @ts-expect-error A Team attachment requires the asset within that Team.
  routes.teamAttachment.href({ teamId: 'red' });
  // @ts-expect-error An asset alone cannot select a Team.
  routes.teamAttachment.href({ assetId: 'asset' });
}
