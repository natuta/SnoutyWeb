import { Routes } from '@angular/router';
import { RoleGuard } from '../auth/guards/role.guard';

const ROLES = {
  ADMIN: ['ADMIN'],
  ADMIN_TUTOR: ['ADMIN', 'TUTOR'],
  ALL: ['ADMIN', 'TUTOR', 'ADOPTANTE']
} as const;

export const SNOUTY_ROUTES: Routes = [
  {
    path: 'especies',
    loadComponent: () =>
      import('./especies/especies')
        .then(m => m.SnoutyEspeciesPage),
    canActivate: [RoleGuard],
    data: { roles: ROLES.ADMIN }
  },
  {
    path: 'razas',
    loadComponent: () =>
      import('./razas/razas')
        .then(m => m.SnoutyRazasPage),
    canActivate: [RoleGuard],
    data: { roles: ROLES.ADMIN }
  },
  {
    path: 'usuarios',
    loadComponent: () =>
      import('./usuarios/usuarios')
        .then(m => m.SnoutyUsuariosPage),
    canActivate: [RoleGuard],
    data: { roles: ROLES.ADMIN }
  },
  {
    path: 'mascotas',
    loadComponent: () =>
      import('./mascotas/mascotas')
        .then(m => m.SnoutyMascotasPage),
    canActivate: [RoleGuard],
    data: { roles: ROLES.ADMIN_TUTOR }
  },
  {
    path: 'fotos-mascota',
    loadComponent: () =>
      import('./fotos/fotos')
        .then(m => m.SnoutyFotosMascotaPage),
    canActivate: [RoleGuard],
    data: { roles: ROLES.ADMIN_TUTOR }
  },
  {
    path: 'historiales-medicos',
    loadComponent: () =>
      import('./cartillas-medicas/historiales')
        .then(m => m.SnoutyHistorialesPage),
    canActivate: [RoleGuard],
    data: { roles: ROLES.ADMIN_TUTOR }
  },
  {
    path: 'cartillas-medicas',
    loadComponent: () =>
      import('./cartillas-medicas/cartillas')
        .then(m => m.SnoutyCartillasPage),
    canActivate: [RoleGuard],
    data: { roles: ROLES.ADMIN_TUTOR }
  },
  {
    path: 'vacunas',
    loadComponent: () =>
      import('./vacunas/vacunas')
        .then(m => m.SnoutyVacunasPage),
    canActivate: [RoleGuard],
    data: { roles: ROLES.ADMIN_TUTOR }
  },
  {
    path: 'seguimiento',
    loadComponent: () =>
      import('./seguimientos/seguimiento')
        .then(m => m.SeguimientoPage),
    canActivate: [RoleGuard],
    data: { roles: ROLES.ALL }
  },
  {
    path: 'solicitudes-adopcion',
    loadComponent: () =>
      import('./solicitudes/solicitudes')
        .then(m => m.SnoutySolicitudesAdopcionPage),
    canActivate: [RoleGuard],
    data: { roles: ROLES.ALL }
  },
  {
    path: 'valoraciones',
    loadComponent: () =>
      import('./valoraciones/valoraciones')
        .then(m => m.SnoutyValoracionesPage),
    canActivate: [RoleGuard],
    data: { roles: ROLES.ADMIN_TUTOR }
  },
  {
    path: 'reportes',
    redirectTo: '/reportes',
    pathMatch: 'full'
  },
  {
    path: 'mascotas-disponibles',
    redirectTo: '/mascotas-disponibles',
    pathMatch: 'full'
  },
  {
    path: '**',
    redirectTo: '/notfound'
  }
];