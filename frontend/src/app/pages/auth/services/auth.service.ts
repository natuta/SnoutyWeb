import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Router } from '@angular/router';
import { BehaviorSubject, Observable, defer, map, tap } from 'rxjs';
import { environment } from '../../../../environments/environment';

export type UserRole = 'ADMIN' | 'TUTOR' | 'ADOPTANTE' | null;
type ActiveRole = Exclude<UserRole, null>;

export interface AuthUser {
  id: number;
  email: string;
  rol: UserRole;
  nombres: string;
  apellidos: string;
  foto_perfil_s3?: string | null;
  foto_perfil_url?: string | null;
  is_active?: boolean;
  is_staff?: boolean;
}

type JwtClaims = { user_id: number | string; exp: number; token_type: 'access' | 'refresh' };
type ResetResponse = { detail: string };

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

function role(value: unknown): ActiveRole | null {
  return value === 'ADMIN' || value === 'TUTOR' || value === 'ADOPTANTE' ? value : null;
}

function jwtClaims(token: unknown, kind: JwtClaims['token_type']): JwtClaims | null {
  if (typeof token !== 'string' || token.length > 16384) return null;
  try {
    const parts = token.split('.');
    if (parts.length !== 3 || parts.some(p => !/^[A-Za-z0-9_-]+$/.test(p))) return null;
    const payload = (parts[1] ?? '').replace(/-/g, '+').replace(/_/g, '/');
    const bytes = Uint8Array.from(atob(payload.padEnd(Math.ceil(payload.length / 4) * 4, '=')), c => c.charCodeAt(0));
    const data = record(JSON.parse(new TextDecoder().decode(bytes)));
    if (!data || data['token_type'] !== kind || typeof data['exp'] !== 'number' || !Number.isSafeInteger(data['exp'])) return null;
    const rawId = data['user_id'];
    if (typeof rawId !== 'number' && typeof rawId !== 'string') return null;
    if (!/^[1-9]\d*$/.test(String(rawId)) || !Number.isSafeInteger(Number(rawId))) return null;
    return { user_id: rawId, exp: data['exp'], token_type: kind };
  } catch { return null; }
}

function valid(claims: JwtClaims | null): boolean {
  return claims !== null && claims.exp > Date.now() / 1000;
}

function normalizeUser(value: unknown): AuthUser | null {
  const data = record(value);
  if (!data) return null;
  const id = data['id'];
  const rol = role(data['rol']);
  const email = data['email'];
  const nombres = data['nombres'];
  const apellidos = data['apellidos'];
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0 || !rol ||
      typeof email !== 'string' || !email.trim() || typeof nombres !== 'string' ||
      typeof apellidos !== 'string' || data['is_active'] === false) return null;
  // No persistir URLs firmadas en el navegador.
  return { id, rol, email, nombres, apellidos };
}

@Injectable({ providedIn: 'root' })
export class AuthService {
  private readonly http = inject(HttpClient);
  private readonly router = inject(Router);
  private readonly apiUrl = environment.apiUrl.replace(/\/+$/, '');
  private readonly ACCESS_KEY = 'snouty_access_token';
  private readonly REFRESH_KEY = 'snouty_refresh_token';
  private readonly USER_KEY = 'snouty_current_user';
  private readonly USER_KEY_COMPAT = 'snouty_user';
  private readonly currentUserSubject = new BehaviorSubject<AuthUser | null>(null);
  readonly currentUser$ = this.currentUserSubject.asObservable();
  private generation = 0;

  private expiryTimer: ReturnType<typeof setTimeout> | undefined;

  constructor() { this.restoreSession(); }

  getSessionGeneration(): number { return this.generation; }

  expireSession(generation = this.generation): void {
    if (generation !== this.generation) return;
    this.clearSession();
    if (!this.router.url.startsWith('/auth/')) {
      void this.router.navigate(['/auth/login'], {
        replaceUrl: true, queryParams: { expired: '1' }
      }).catch(() => undefined);
    }
  }

  private scheduleExpiry(): void {
    if (this.expiryTimer !== undefined) clearTimeout(this.expiryTimer);
    const a = jwtClaims(this.getAccessToken(), 'access');
    const r = jwtClaims(this.getRefreshToken(), 'refresh');
    if (!this.currentUserSubject.value || !a || !r) return;
    const generation = this.generation;
    const remaining = Math.max(a.exp, r.exp) * 1000 - Date.now();
    this.expiryTimer = setTimeout(() => {
      if (generation !== this.generation) return;
      if (!this.isLoggedIn()) this.expireSession(generation);
      else this.scheduleExpiry();
    }, Math.min(Math.max(remaining, 0) + 50, 2147483647));
  }

  private restoreSession(): void {
    try {
      const stored = localStorage.getItem(this.USER_KEY) ?? localStorage.getItem(this.USER_KEY_COMPAT);
      const user = normalizeUser(stored ? JSON.parse(stored) : null);
      const access = jwtClaims(this.getAccessToken(), 'access');
      const refresh = jwtClaims(this.getRefreshToken(), 'refresh');
      if (!user || !access || !refresh || Number(access.user_id) !== user.id ||
          Number(refresh.user_id) !== user.id || (!valid(access) && !valid(refresh))) {
        this.clearSession(); return;
      }
      localStorage.setItem(this.USER_KEY, JSON.stringify(user));
      localStorage.removeItem(this.USER_KEY_COMPAT);
      this.currentUserSubject.next(user);
      this.scheduleExpiry();
    } catch { this.clearSession(); }
  }

  login(email: string, password: string): Observable<AuthUser> {
    return defer(() => {
      this.clearSession();
      const generation = this.generation;
      return this.http.post<unknown>(`${this.apiUrl}/token/`, {
        email: email.trim().toLowerCase(), password
      }).pipe(map(response => {
        const data = record(response);
        const user = normalizeUser(data?.['user']);
        const access = data?.['access'];
        const refresh = data?.['refresh'];
        const a = jwtClaims(access, 'access');
        const r = jwtClaims(refresh, 'refresh');
        if (generation !== this.generation) throw new Error('Autenticación cancelada.');
        if (!user || typeof access !== 'string' || typeof refresh !== 'string' ||
            !a || !r || !valid(a) || !valid(r) || Number(a.user_id) !== user.id || Number(r.user_id) !== user.id) {
          throw new Error('Respuesta de autenticación inválida.');
        }
        try {
          localStorage.setItem(this.ACCESS_KEY, access);
          localStorage.setItem(this.REFRESH_KEY, refresh);
          localStorage.setItem(this.USER_KEY, JSON.stringify(user));
        } catch (error) { this.clearSession(); throw error; }
        const raw = record(data?.['user']);
        const photo = raw?.['foto_perfil_url'];
        const authenticated: AuthUser = { ...user, foto_perfil_url: typeof photo === 'string' ? photo : null,
          foto_perfil_s3: typeof photo === 'string' ? photo : null };
        this.currentUserSubject.next(authenticated);
        this.scheduleExpiry();
        return authenticated;
      }));
    });
  }

  private storedToken(key: string): string | null {
    try { return localStorage.getItem(key); } catch { return null; }
  }

  // Se conserva el access vencido para que el interceptor pueda gestionar el 401.
  getAccessToken(): string | null { return this.storedToken(this.ACCESS_KEY); }
  getRefreshToken(): string | null { return this.storedToken(this.REFRESH_KEY); }

  private setToken(token: string, kind: JwtClaims['token_type'], key: string): void {
    const claims = jwtClaims(token, kind);
    const user = this.currentUserSubject.value;
    if (!claims || !valid(claims) || !user || Number(claims.user_id) !== user.id) {
      throw new Error('Token de sesión inválido.');
    }
    try { localStorage.setItem(key, token); this.scheduleExpiry(); }
    catch (error) { this.clearSession(); throw error; }
  }

  setAccessToken(token: string): void { this.setToken(token, 'access', this.ACCESS_KEY); }
  setRefreshToken(token: string): void { this.setToken(token, 'refresh', this.REFRESH_KEY); }

  isLoggedIn(): boolean {
    const user = this.currentUserSubject.value;
    const a = jwtClaims(this.getAccessToken(), 'access');
    const r = jwtClaims(this.getRefreshToken(), 'refresh');
    return !!user && !!a && !!r && Number(a.user_id) === user.id &&
      Number(r.user_id) === user.id && (valid(a) || valid(r));
  }

  hasRole(expectedRoles: readonly ActiveRole[]): boolean {
    const rol = this.currentUserSubject.value?.rol;
    return this.isLoggedIn() && !!rol && expectedRoles.includes(rol);
  }

  getCurrentUser(): AuthUser | null {
    const user = this.currentUserSubject.value;
    return this.isLoggedIn() && user ? { ...user } : null;
  }

  requestPasswordReset(email: string): Observable<ResetResponse> {
    return this.http.post<ResetResponse>(`${this.apiUrl}/auth/password-reset/`, {
      email: email.trim().toLowerCase()
    });
  }

  confirmPasswordReset(uid: string, token: string, newPassword: string, confirmPassword: string): Observable<ResetResponse> {
    return this.http.post<ResetResponse>(`${this.apiUrl}/auth/password-reset-confirm/`, {
      uid, token, new_password: newPassword, confirm_password: confirmPassword
    }).pipe(tap(() => this.clearSession()));
  }

  logout(silent = false): void {
    this.clearSession();
    if (!silent) void this.router.navigate(['/auth/login'], { replaceUrl: true });
  }

  clearSession(): void {
    this.generation++;
    if (this.expiryTimer !== undefined) clearTimeout(this.expiryTimer);
    this.expiryTimer = undefined;
    try {
      for (const key of [this.ACCESS_KEY, this.REFRESH_KEY, this.USER_KEY, this.USER_KEY_COMPAT]) {
        localStorage.removeItem(key);
      }
    } catch { /* El almacenamiento puede estar bloqueado por el navegador. */ }
    finally { this.currentUserSubject.next(null); }
  }
}
