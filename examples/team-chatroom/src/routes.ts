import { get, post, route } from '@remix-run/fetch-router/routes';

export const routes = route('/api', {
  personalUpload: post('/me/files'),
  teamAttachment: get('/teams/:teamId/files/:assetId'),
});
