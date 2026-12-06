import { Component, DestroyRef, OnInit, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { FormBuilder, ReactiveFormsModule } from '@angular/forms';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Observable, defer, finalize, map, of, switchMap } from 'rxjs';
import { TableModule } from 'primeng/table';
import { ButtonModule } from 'primeng/button';
import { InputTextModule } from 'primeng/inputtext';
import { DialogModule } from 'primeng/dialog';
import { TagModule } from 'primeng/tag';
import type { Usuario, PerfilAdoptante, PerfilTutor } from '../../../models/snouty.models';
import { AuthService } from '../../auth/services/auth.service';
import { environment } from '../../../../environments/environment';

type UsuarioFila = Pick<Usuario, 'id' | 'email' | 'rol' | 'nombres' | 'apellidos' | 'telefono' | 'is_active' | 'date_joined'> &
  Partial<Pick<PerfilAdoptante, 'ci' | 'tiene_patio' | 'ocupacion' | 'direccion' | 'fecha_nacimiento' | 'sexo'>> &
  { nit?: PerfilTutor['nit'] | null; foto_perfil_s3?: string | null };
type UsuarioApi = UsuarioFila & Partial<Record<'foto_ci_s3' | 'foto_recibo_luz_s3' | 'foto_domicilio_s3' | 'foto_croquis_s3', string | null>>;
type Pagina<T> = { results: T[]; next: string | null };

function fotoPerfilSegura(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port &&
      /^(?:[a-z0-9.-]+\.)?s3(?:[.-][a-z0-9-]+)*\.amazonaws\.com$/.test(url.hostname)
      ? value : null;
  } catch { return null; }
}

function adaptar(u: UsuarioApi): UsuarioFila {
  const { id, email, rol, nombres, apellidos, telefono, is_active, date_joined,
    nit, ci, tiene_patio, ocupacion, direccion, fecha_nacimiento, sexo } = u;
  return { id, email, rol, nombres, apellidos, telefono, is_active, date_joined,
    nit, ci, tiene_patio, ocupacion, direccion, fecha_nacimiento, sexo,
    foto_perfil_s3: fotoPerfilSegura(u.foto_perfil_s3) };
}

@Component({
  selector: 'app-snouty-usuarios', standalone: true,
  imports: [CommonModule, ReactiveFormsModule, TableModule, ButtonModule, InputTextModule, DialogModule, TagModule],
  templateUrl: './usuarios.html',
  styles: [`
      .profile-avatar {
        display: inline-grid;
        place-items: center;
        grid-template: minmax(0, 1fr) / minmax(0, 1fr);
        width: 48px;
        height: 48px;
        flex-shrink: 0;
        overflow: hidden;
        border-radius: 50%;
        background: var(--surface-200, #e5e7eb);
        color: var(--text-color-secondary, #6b7280);
      }
      .profile-avatar img {
        display: block;
        width: 100%;
        height: 100%;
        min-width: 0;
        min-height: 0;
        object-fit: cover;
        object-position: center;
      }
      .profile-avatar i { font-size: 1.25rem; }
      .profile-header { display: flex; flex-direction: column; align-items: center; gap: .5rem; margin-bottom: 1.25rem; }
      .success-text { color: var(--green-600, #15803d); }
      .profile-avatar.large { width: 120px; height: 120px; max-width: 100%; }
      .profile-avatar.large i { font-size: 2.5rem; }
      .page-hero {
        position: relative;
        overflow: hidden;
        border-radius: 18px;
        padding: 1.25rem 1.25rem 1.5rem;
        margin-bottom: 1rem;
        background: radial-gradient(
            1200px 400px at 20% 0%,
            rgba(255, 255, 255, 0.18),
            rgba(255, 255, 255, 0)
          ),
          linear-gradient(
            135deg,
            rgba(16, 185, 129, 0.18),
            rgba(59, 130, 246, 0.12)
          );
        border: 1px solid rgba(255, 255, 255, 0.16);
        backdrop-filter: blur(10px);
      }

      .page-hero::before {
        content: '';
        position: absolute;
        inset: -2px;
        background: radial-gradient(
            700px 250px at 15% 25%,
            rgba(34, 197, 94, 0.2),
            rgba(34, 197, 94, 0)
          ),
          radial-gradient(
            700px 250px at 85% 35%,
            rgba(59, 130, 246, 0.18),
            rgba(59, 130, 246, 0)
          );
        pointer-events: none;
      }

      .page-hero > * {
        position: relative;
        z-index: 1;
      }

      .hero-title {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 1rem;
        flex-wrap: wrap;
      }

      .hero-title h2 {
        margin: 0;
        font-weight: 800;
        letter-spacing: 0.2px;
      }

      .hero-sub {
        margin: 0.35rem 0 0;
        color: var(--text-color-secondary);
      }

      .glass-card {
        border-radius: 18px;
        background: rgba(255, 255, 255, 0.08);
        border: 1px solid rgba(255, 255, 255, 0.14);
        backdrop-filter: blur(10px);
        overflow: hidden;
      }

      .card-inner {
        padding: 1rem;
      }

      .form-grid {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 1rem;
      }

      @media (max-width: 900px) {
        .form-grid {
          grid-template-columns: 1fr;
        }
      }

      .field {
        display: flex;
        flex-direction: column;
        gap: 0.35rem;
      }

      .field label {
        font-weight: 650;
      }

      .hint {
        color: var(--text-color-secondary);
        font-size: 0.85rem;
      }

      .error-text {
        color: var(--red-500);
        font-size: 0.85rem;
        margin-top: 0.1rem;
      }


      .actions {
        display: flex;
        justify-content: flex-end;
        gap: 0.5rem;
        margin-top: 1.1rem;
      }

      .table-topbar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 0.75rem;
        flex-wrap: wrap;
        padding: 0.75rem 1rem;
        background: rgba(0, 0, 0, 0.03);
        border-bottom: 1px solid rgba(0, 0, 0, 0.06);
      }

      .searchbox {
        width: min(420px, 100%);
      }

      .muted {
        color: var(--text-color-secondary);
      }

    `,
  ]
})
export class SnoutyUsuariosPage implements OnInit {
  private readonly http = inject(HttpClient);
  private readonly fb = inject(FormBuilder);
  private readonly auth = inject(AuthService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly url = `${environment.apiUrl.replace(/\/+$/, '')}/usuarios/`;
  readonly filterForm = this.fb.nonNullable.group({ global: '' });
  usuarios: UsuarioFila[] = [];
  selectedUser: UsuarioFila | null = null;
  pendingUser: UsuarioFila | null = null;
  dialogVisible = false;
  confirmVisible = false;
  loading = false;
  saving = false;
  loaded = false;
  error = '';
  notice = '';
  viewing = false;
  photoError = '';
  private readonly photoRetries = new Set<number>();
  private detailPhotoRetried = false;
  get isAdmin(): boolean { return this.auth.hasRole(['ADMIN']); }
  get busy(): boolean { return this.loading || this.saving || this.viewing; }
  ngOnInit(): void { this.loadUsuarios(); }

  private getAll(): Observable<UsuarioApi[]> {
    return defer(() => {
      const base = new URL(this.url);
      const seen = new Set<string>();
      const read = (link: string): Observable<UsuarioApi[]> => {
        const url = new URL(link, base);
        if (url.origin !== base.origin || url.pathname !== base.pathname || url.username || url.password || seen.has(url.href) || seen.size >= 1000) {
          throw new Error('Paginación inválida');
        }
        seen.add(url.href);
        return this.http.get<UsuarioApi[] | Pagina<UsuarioApi>>(url.href).pipe(switchMap((data: UsuarioApi[] | Pagina<UsuarioApi>) => {
          if (Array.isArray(data)) return of(data);
          if (!data || !Array.isArray(data.results) || (data.next !== null && typeof data.next !== 'string')) throw new Error('Respuesta inválida');
          return data.next ? read(data.next).pipe(map((rows: UsuarioApi[]) => [...data.results, ...rows])) : of(data.results);
        }));
      };
      return read(this.url);
    });
  }

  loadUsuarios(): void {
    if (!this.isAdmin || this.busy) return;
    this.loading = true; this.loaded = false; this.error = ''; this.notice = ''; this.usuarios = [];
    this.photoRetries.clear();
    this.getAll().pipe(takeUntilDestroyed(this.destroyRef), finalize(() => this.loading = false)).subscribe({
      next: (rows: UsuarioApi[]) => {
        if (!this.isAdmin) return;
        this.usuarios = rows.map(adaptar);
        this.loaded = true;
      },
      error: (err: unknown) => { this.error = this.errorText(err); }
    });
  }

  roleSeverity(rol: UsuarioFila['rol']): 'danger' | 'info' | 'success' | 'secondary' {
    return rol === 'ADMIN' ? 'danger' : rol === 'TUTOR' ? 'info' : rol === 'ADOPTANTE' ? 'success' : 'secondary';
  }
  canChange(row: UsuarioFila): boolean {
    return this.isAdmin && this.loaded && !this.busy && Number.isSafeInteger(row.id) && row.id > 0 &&
      row.id !== this.auth.getCurrentUser()?.id && (row.rol === 'TUTOR' || row.rol === 'ADOPTANTE') &&
      this.usuarios.some(u => u.id === row.id && u.rol === row.rol && u.is_active === row.is_active);
  }
  view(row: UsuarioFila): void {
    if (!this.isAdmin || this.busy || !this.loaded) return;
    const user = this.usuarios.find(u => u.id === row.id);
    if (!user || !Number.isSafeInteger(user.id) || user.id <= 0) return;
    // Obtener una URL nueva antes de mostrar la fotografía ampliada.
    this.selectedUser = { ...user, foto_perfil_s3: null };
    this.photoError = '';
    this.detailPhotoRetried = false;
    this.dialogVisible = true;
    this.refreshPhoto();
  }

  private refreshPhoto(): void {
    const selected = this.selectedUser;
    if (!this.isAdmin || !this.dialogVisible || this.viewing || !selected) return;
    const id = selected.id;
    const session = this.auth.getCurrentUser()?.id;
    this.viewing = true;
    this.photoError = '';
    this.http.get<UsuarioApi>(`${this.url}${id}/`).pipe(
      takeUntilDestroyed(this.destroyRef), finalize(() => this.viewing = false)
    ).subscribe({
      next: (data: UsuarioApi) => {
        if (!this.isAdmin || this.auth.getCurrentUser()?.id !== session ||
            !this.dialogVisible || this.selectedUser !== selected) return;
        if (data.id !== id) { this.photoError = 'Fotografía no disponible.'; return; }
        const user = adaptar(data);
        this.selectedUser = { ...user };
        this.usuarios = this.usuarios.map(u => u.id === id ? user : u);
        if (!user.foto_perfil_s3) this.photoError = 'Fotografía no disponible.';
      },
      error: () => {
        if (this.dialogVisible && this.selectedUser === selected) {
          this.photoError = 'No se pudo cargar la fotografía.';
        }
      }
    });
  }

  fotoNoDisponible(row: UsuarioFila, detalle = false): void {
    if (!this.isAdmin || !row.foto_perfil_s3) return;
    if (detalle) {
      if (!this.dialogVisible || this.selectedUser !== row) return;
      row.foto_perfil_s3 = null;
      if (this.detailPhotoRetried) {
        this.photoError = 'Fotografía no disponible.';
        return;
      }
      this.detailPhotoRetried = true;
      this.refreshPhoto();
      return;
    }

    // Un único reintento por usuario y por carga del listado.
    if (!this.usuarios.includes(row) || !Number.isSafeInteger(row.id) || row.id <= 0) return;
    row.foto_perfil_s3 = null;
    if (this.photoRetries.has(row.id)) return;
    this.photoRetries.add(row.id);
    const session = this.auth.getCurrentUser()?.id;
    this.http.get<UsuarioApi>(`${this.url}${row.id}/`).pipe(
      takeUntilDestroyed(this.destroyRef)
    ).subscribe({
      next: (data: UsuarioApi) => {
        if (!this.isAdmin || this.auth.getCurrentUser()?.id !== session ||
            !this.usuarios.includes(row) || data.id !== row.id) return;
        row.foto_perfil_s3 = fotoPerfilSegura(data.foto_perfil_s3);
      },
      error: () => { /* Se conserva el icono de perfil predeterminado. */ }
    });
  }

  closeDialog(): void {
    this.dialogVisible = false;
    this.selectedUser = null;
    this.photoError = '';
    this.detailPhotoRetried = false;
  }
  openConfirm(row: UsuarioFila): void {
    if (!this.canChange(row)) return;
    this.pendingUser = row; this.confirmVisible = true; this.error = '';
  }
  cancelConfirm(): void {
    if (this.saving) return;
    this.confirmVisible = false; this.pendingUser = null;
  }
  confirmChange(): void {
    const row = this.pendingUser;
    if (!this.confirmVisible || !row || !this.canChange(row)) return;
    const active = !row.is_active;
    const session = this.auth.getCurrentUser()?.id;
    this.saving = true; this.error = '';
    this.http.patch<UsuarioApi>(`${this.url}${row.id}/`, { is_active: active })
      .pipe(takeUntilDestroyed(this.destroyRef), finalize(() => this.saving = false)).subscribe({
        next: updated => {
          if (!this.isAdmin || this.auth.getCurrentUser()?.id !== session) return;
          if (updated.id !== row.id || updated.is_active !== active) {
            this.loaded = false; this.error = 'Actualiza el listado para confirmar el estado.';
          } else {
            this.usuarios = this.usuarios.map(u => u.id === row.id ? adaptar(updated) : u);
            this.notice = active ? 'Usuario activado.' : 'Usuario desactivado.';
          }
          this.confirmVisible = false; this.pendingUser = null; this.closeDialog();
        },
        error: (err: unknown) => { this.error = this.errorText(err);  }
      });
  }
  private errorText(err: unknown): string {
    if (err instanceof HttpErrorResponse) {
      switch (err.status) {
        case 0: return 'No se pudo conectar con el servidor.';
        case 400: return 'La operación no cumple las reglas del servidor.';
        case 401: return 'Inicia sesión nuevamente.';
        case 403: return 'No tienes permiso para esta operación.';
        case 404: return 'El usuario no está disponible.';
        case 429: return 'Demasiadas solicitudes. Intenta más tarde.';
      }
    }
    return 'No se pudo completar la operación.';
  }
}
