import { inject } from '@angular/core';
import {
  Routes,
  CanActivateChildFn
} from '@angular/router';

import { AppLayout } from './app/layout/component/app.layout';
import { RoleGuard } from './app/pages/auth/guards/role.guard';

const protegerRutaHija: CanActivateChildFn = (route, state) =>
  inject(RoleGuard).canActivate(route, state);

export const appRoutes: Routes = [
  {
    path: '',
    redirectTo: 'auth/login',
    pathMatch: 'full'
  },

  {
    path: 'auth',
    loadChildren: () =>
      import('./app/pages/auth/auth.routes')
        .then(m => m.AUTH_ROUTES)
  },

  {
    path: '',
    component: AppLayout,

    canActivate: [RoleGuard],
    canActivateChild: [protegerRutaHija],

    data: {
      roles: ['ADMIN', 'TUTOR', 'ADOPTANTE']
    },

    children: [
      {
        path: 'reportes',

        loadComponent: () =>
          import('./app/pages/snouty/reports/reportes-admin')
            .then(m => m.ReportesAdminPage),

        data: {
          roles: ['ADMIN']
        }
      },

      {
        path: 'mascotas-disponibles',

        loadComponent: () =>
          import('./app/pages/snouty/buscador/mascotas-dashboard')
            .then(m => m.MascotasDashboard),

        data: {
          roles: ['ADOPTANTE']
        }
      },

      {
        path: 'snouty',

        loadChildren: () =>
          import('./app/pages/snouty/snouty.routes')
            .then(m => m.SNOUTY_ROUTES),

        data: {
          roles: ['ADMIN', 'TUTOR', 'ADOPTANTE']
        }
      }
    ]
  },

  {
    path: 'notfound',

    loadComponent: () =>
      import('./app/pages/notfound/notfound')
        .then(m => m.Notfound)
  },

  {
    path: '**',
    redirectTo: 'notfound'
  }
];