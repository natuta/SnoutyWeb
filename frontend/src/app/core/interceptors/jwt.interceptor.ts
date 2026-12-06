import { HttpClient, HttpErrorResponse, HttpEvent, HttpInterceptorFn, HttpRequest } from '@angular/common/http';
import { DOCUMENT } from '@angular/common';
import { inject } from '@angular/core';
import { catchError, finalize, map, Observable, shareReplay, switchMap, throwError } from 'rxjs';
import { AuthService } from '../../pages/auth/services/auth.service';
import { environment } from '../../../environments/environment';

interface RefreshResponse { access: string; refresh?: string; }
interface PendingRefresh { generation: number; refreshToken: string; request$: Observable<string>; }
const API_BASE = environment.apiUrl.replace(/\/+$/, '');
const PUBLIC_ENDPOINTS = new Set(['/token', '/token/refresh', '/registro', '/auth/password-reset', '/auth/password-reset-confirm']);
let pendingRefresh: PendingRefresh | null = null;

function getApiPath(requestUrl: string, baseUri: string): string | null {
  try {
    const api = new URL(API_BASE, baseUri);
    const request = new URL(requestUrl, baseUri);
    const basePath = api.pathname.replace(/\/+$/, '');
    if (request.origin !== api.origin || request.username || request.password || !request.pathname.startsWith(`${basePath}/`)) return null;
    return request.pathname.slice(basePath.length).replace(/\/+$/, '');
  } catch { return null; }
}
function isValidToken(token: unknown): token is string {
  return typeof token === 'string' && /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token);
}
function withToken(request: HttpRequest<unknown>, token: string): HttpRequest<unknown> {
  return request.clone({ setHeaders: { Authorization: `Bearer ${token}` } });
}
export const jwtInterceptor: HttpInterceptorFn = (req, next): Observable<HttpEvent<unknown>> => {
  const auth = inject(AuthService);
  const http = inject(HttpClient);
  const document = inject(DOCUMENT);
  const path = getApiPath(req.url, document.baseURI);
  if (path === null) return next(req);
  if (PUBLIC_ENDPOINTS.has(path)) return next(req.clone({ headers: req.headers.delete('Authorization') }));

  const generation = auth.getSessionGeneration();
  const access = auth.getAccessToken();
  const sameSession = () => auth.getSessionGeneration() === generation;
  const closeSession = () => { if (sameSession()) auth.expireSession(generation); };
  const retry = (token: string) => {
    if (!sameSession()) return throwError(() => new Error('La sesión cambió.'));
    return next(withToken(req, token)).pipe(catchError((error: unknown) => {
      if (error instanceof HttpErrorResponse && error.status === 401 && auth.getAccessToken() === token) closeSession();
      return throwError(() => error);
    }));
  };
  return next(isValidToken(access) ? withToken(req, access) : req).pipe(
    catchError((error: unknown) => {
      if (!(error instanceof HttpErrorResponse) || error.status !== 401 || !sameSession()) return throwError(() => error);
      const current = auth.getAccessToken();
      if (isValidToken(current) && current !== access && auth.isLoggedIn()) return retry(current);
      const refresh = auth.getRefreshToken();
      if (!isValidToken(refresh) || !auth.isLoggedIn()) {
        closeSession();
        return throwError(() => error);
      }
      if (!pendingRefresh || pendingRefresh.generation !== generation || pendingRefresh.refreshToken !== refresh) {
        const state: PendingRefresh = {
          generation, refreshToken: refresh,
          request$: http.post<RefreshResponse>(`${API_BASE}/token/refresh/`, { refresh }).pipe(
            map(response => {
              if (!sameSession() || auth.getRefreshToken() !== refresh) throw new Error('La sesión cambió durante la renovación.');
              if (!response || !isValidToken(response.access) || (response.refresh !== undefined && !isValidToken(response.refresh))) throw new Error('Respuesta de renovación inválida.');
              if (response.refresh) auth.setRefreshToken(response.refresh);
              auth.setAccessToken(response.access);
              return response.access;
            }),
            catchError((err: unknown) => {
              // Una respuesta antigua no debe cerrar una nueva sesión.
              // Los errores temporales de red no invalidan por sí mismos el refresh.
              if (!(err instanceof HttpErrorResponse) || [400, 401, 403].includes(err.status)) closeSession();
              return throwError(() => err);
            }),
            finalize(() => { if (pendingRefresh === state) pendingRefresh = null; }),
            shareReplay({ bufferSize: 1, refCount: false })
          )
        };
        pendingRefresh = state;
      }
      return pendingRefresh.request$.pipe(switchMap(token => retry(token)));
    })
  );
};
