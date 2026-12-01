import { get, route } from '@remix-run/fetch-router/routes';

export const routes = route('/api', {
  teamAttachment: get('/teams/:teamId/files/*assetId'),
});
