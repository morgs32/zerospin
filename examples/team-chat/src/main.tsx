import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import { createRoot } from 'react-dom/client';

import { TeamChat } from './TeamChat';
import './style.css';

const root = createRootRoute({ component: Outlet });
const chat = createRoute({
  getParentRoute: () => root,
  path: '/',
  component: TeamChat,
});
const router = createRouter({ routeTree: root.addChildren([chat]) });
createRoot(document.getElementById('root')!).render(
  <RouterProvider router={router} />,
);
