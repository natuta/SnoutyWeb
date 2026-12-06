import { Injectable, inject } from '@angular/core';
import { CanActivate, ActivatedRouteSnapshot, RouterStateSnapshot, Router, UrlTree } from '@angular/router';
import { AuthService, UserRole } from '../services/auth.service';

type Role = NonNullable<UserRole>;

@Injectable({ providedIn: 'root' })
export class RoleGuard implements CanActivate {
  private readonly authService = inject(AuthService);
  private readonly router = inject(Router);
  private readonly validRoles: readonly Role[] = ['ADMIN', 'TUTOR', 'ADOPTANTE'];

  canActivate(route: ActivatedRouteSnapshot, state: RouterStateSnapshot): boolean | UrlTree {
    if (!this.authService.isLoggedIn()) {
      const expired = !!(this.authService.getAccessToken() || this.authService.getRefreshToken());
      this.authService.clearSession();
      return this.redirectToLogin(state.url, expired);
    }
    const user = this.authService.getCurrentUser();
    if (!user || !user.rol || !this.validRoles.includes(user.rol) || user.is_active === false) {
      this.authService.clearSession();
      return this.redirectToLogin(state.url, true);
    }
    const expectedRoles: unknown = route.data['roles'];
    if (expectedRoles === undefined) return true;
    if (!Array.isArray(expectedRoles) || expectedRoles.length === 0 || !expectedRoles.every((role: unknown) => this.isValidRole(role))) {
      return this.router.createUrlTree(['/notfound']);
    }
    return this.authService.hasRole(expectedRoles) ? true : this.router.createUrlTree(['/notfound']);
  }

  private isValidRole(value: unknown): value is Role {
    return value === 'ADMIN' || value === 'TUTOR' || value === 'ADOPTANTE';
  }

  private redirectToLogin(returnUrl: string, expired: boolean): UrlTree {
    return this.router.createUrlTree(['/auth/login'], {
      queryParams: expired ? { returnUrl, expired: '1' } : { returnUrl }
    });
  }
}
