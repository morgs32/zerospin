import { createFileRoute, lazyRouteComponent } from '@tanstack/react-router';

export const Route = createFileRoute('/')({
  errorComponent: lazyRouteComponent(
    () => import('../GuestRecovery'),
    'GuestRecovery',
  ),
  component: lazyRouteComponent(() => import('../app'), 'App'),
});
