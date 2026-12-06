import { Component, DestroyRef, OnInit, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Observable, defer, finalize, forkJoin, map, of, switchMap } from 'rxjs';
import { TableModule } from 'primeng/table';
import { ButtonModule } from 'primeng/button';
import { DialogModule } from 'primeng/dialog';
import { RatingModule } from 'primeng/rating';
import { InputTextModule } from 'primeng/inputtext';
import { ToastModule } from 'primeng/toast';
import { MessageService } from 'primeng/api';
import type { Valoracion, SolicitudAdopcion } from '../../../models/snouty.models';
import { AuthService } from '../../auth/services/auth.service';
import { environment } from '../../../../environments/environment';

type PerfilApi = { id: number; user: { id: number; email?: string; perfil_usuario: { nombres: string; apellidos: string } } };
type ValoracionApi = Omit<Valoracion, 'autor'> & { autor_id: number; autor_email?: string; usuario_id: number };
type RankingApi = { usuario: number; promedio_puntuacion: number; total_valoraciones: number };
type Pagina<T> = { results: T[]; next: string | null };
type UsuarioFila = { id: number; displayName: string; promedio: number; total: number; elegible: boolean };

@Component({
  selector: 'app-snouty-valoraciones-page',
  standalone: true,
  imports: [CommonModule, ReactiveFormsModule, TableModule, ButtonModule, DialogModule, RatingModule, InputTextModule, ToastModule],
  providers: [MessageService],
  templateUrl: './valoraciones.html',
  styles: [`
    .snouty-page { min-height: calc(100vh - 2rem); padding: 2rem 1rem; background: var(--surface-ground, #f3f5f8); }
    .snouty-container { max-width: 1200px; margin: auto; }
    .snouty-card { background: var(--surface-card, #fff); border: 1px solid var(--surface-border, #eef2f7); border-radius: 18px; box-shadow: 0 14px 40px rgba(16,24,40,.10); padding: 1.25rem; }
    .title { margin: 0; font-weight: 800; font-size: 1.3rem; }
    .subtitle, .hint { color: var(--text-color-secondary, #6b7280); font-size: .9rem; }
    .toolbar, .search, .actions { display: flex; align-items: center; gap: .75rem; flex-wrap: wrap; }
    .toolbar { justify-content: space-between; margin: 1rem 0; }
    .search { flex: 1; max-width: 560px; }
    .search input { flex: 1; min-width: 150px; }
    .table-wrap { overflow-x: auto; }
    .section-title { margin: 1rem 0; font-weight: 700; }
    .form-grid { display: grid; gap: .75rem; }
    .textarea { width: 100%; resize: vertical; min-height: 110px; }
    .actions { justify-content: flex-end; margin-top: 1rem; }
    .error-text { color: var(--red-600, #dc2626); font-size: .9rem; }
    .comment { white-space: pre-wrap; overflow-wrap: anywhere; }
    .stars { color: #b7791f; white-space: nowrap; }
  `]
})
export class SnoutyValoracionesPage implements OnInit {
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthService);
  private readonly fb = inject(FormBuilder);
  private readonly msg = inject(MessageService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly api = environment.apiUrl.replace(/\/+$/, '');
  private readonly base = `${this.api}/valoraciones/`;
  private session = '';

  usuarios: UsuarioFila[] = [];
  valoracionesUsuario: ValoracionApi[] = [];
  search = '';
  selectedUsuario: UsuarioFila | null = null;
  displayDialog = false;
  loading = false;
  detailLoading = false;
  saving = false;
  loaded = false;
  detailLoaded = false;
  loadError = '';
  detailError = '';
  readonly form = this.fb.group({
    puntuacion: this.fb.control<number | null>(null, [Validators.required, Validators.min(1), Validators.max(5)]),
    comentario: this.fb.nonNullable.control('', Validators.maxLength(280))
  });

  get isAdmin(): boolean { return this.auth.hasRole(['ADMIN']); }
  get isTutor(): boolean { return this.auth.hasRole(['TUTOR']); }
  get canRead(): boolean { return this.isAdmin || this.isTutor; }
  get busy(): boolean { return this.loading || this.detailLoading || this.saving; }
  get filteredUsuarios(): UsuarioFila[] {
    const q = this.normalize(this.search);
    return q ? this.usuarios.filter(u => this.normalize(u.displayName).includes(q)) : this.usuarios;
  }
  get propia(): ValoracionApi | undefined {
    const email = this.auth.getCurrentUser()?.email;
    return email ? this.valoracionesUsuario.find(v => v.autor_email === email) : undefined;
  }
  get canWrite(): boolean {
    return this.isTutor && this.sameSession() && this.loaded && this.detailLoaded &&
      !!this.selectedUsuario?.elegible && this.usuarios.some(u => u.id === this.selectedUsuario?.id && u.elegible);
  }

  ngOnInit(): void {
    this.auth.currentUser$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => {
      const key = this.sessionKey();
      if (key === this.session && this.loaded) return;
      if (key !== this.session) {
        this.session = key;
        this.usuarios = []; this.valoracionesUsuario = []; this.loaded = false;
        this.resetDialog();
      }
      if (this.canRead && !this.busy) this.refresh();
    });
    if (this.canRead && !this.busy && !this.loaded) { this.session = this.sessionKey(); this.refresh(); }
  }

  private sessionKey(): string {
    const u = this.auth.getCurrentUser();
    return this.canRead && u?.email ? `${u.rol}:${u.email}` : '';
  }
  private sameSession(): boolean { return !!this.session && this.session === this.sessionKey(); }
  private normalize(s: string): string { return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase(); }
  private validId(id: number): boolean { return Number.isSafeInteger(id) && id > 0; }

  private getAll<T>(endpoint: string): Observable<T[]> {
    return defer(() => {
      const base = new URL(endpoint);
      const visited = new Set<string>();
      const read = (next: string): Observable<T[]> => {
        const url = new URL(next, base);
        if (url.origin !== base.origin || url.pathname !== base.pathname || url.username || url.password || url.hash || visited.has(url.href) || visited.size >= 1000) throw new Error('Paginación inválida');
        for (const [key, value] of base.searchParams.entries()) {
          if (url.searchParams.getAll(key).length !== 1 || url.searchParams.get(key) !== value) throw new Error('Filtro de paginación inválido');
        }
        visited.add(url.href);
        return this.http.get<T[] | Pagina<T>>(url.href).pipe(switchMap(r => {
          if (Array.isArray(r)) return of(r);
          if (!r || !Array.isArray(r.results) || (r.next !== null && typeof r.next !== 'string')) throw new Error('Respuesta inválida');
          return r.next ? read(r.next).pipe(map(rows => [...r.results, ...rows])) : of(r.results);
        }));
      };
      return read(endpoint);
    });
  }

  refresh(): void {
    if (!this.canRead || !this.sameSession() || this.busy || this.displayDialog) return;
    const session = this.session;
    this.loading = true; this.loaded = false; this.loadError = ''; this.usuarios = [];
    forkJoin({
      perfiles: this.getAll<PerfilApi>(`${this.api}/perfiles-adoptante/`),
      ranking: this.getAll<RankingApi>(`${this.base}ranking/`),
      aprobadas: this.isTutor ? this.getAll<SolicitudAdopcion>(`${this.api}/tutor/seguimientos/solicitudes/`) : of([] as SolicitudAdopcion[])
    }).pipe(takeUntilDestroyed(this.destroyRef), finalize(() => { this.loading = false; })).subscribe({
      next: ({ perfiles, ranking, aprobadas }) => {
        if (session !== this.session || !this.sameSession()) return;
        const elegibles = new Set(aprobadas.filter(s => s.estado === 'APROBADA').map(s => s.perfil_adoptante));
        const stats = new Map(ranking.map(r => [r.usuario, r]));
        const rows = new Map<number, UsuarioFila>();
        for (const p of perfiles) {
          if (!this.validId(p.id) || !this.validId(p.user.id)) continue;
          const nombre = `${p.user.perfil_usuario.nombres} ${p.user.perfil_usuario.apellidos}`.trim();
          const email = p.user.email;
          const r = stats.get(p.user.id);
          rows.set(p.user.id, { id: p.user.id, displayName: [nombre, email ? `(${email})` : ''].filter(Boolean).join(' ') || `Usuario #${p.user.id}`, promedio: r?.promedio_puntuacion ?? 0, total: r?.total_valoraciones ?? 0, elegible: this.isTutor && elegibles.has(p.id) });
        }
        this.usuarios = [...rows.values()].sort((a, b) => b.promedio - a.promedio || a.displayName.localeCompare(b.displayName));
        this.loaded = true;
      },
      error: (e: unknown) => { if (session === this.session && this.sameSession()) this.loadError = this.errorText(e); }
    });
  }

  abrirDetalle(row: UsuarioFila): void {
    if (!this.canRead || !this.sameSession() || !this.loaded || this.busy || this.displayDialog) return;
    const known = this.usuarios.find(u => u.id === row.id);
    if (!known) return;
    this.selectedUsuario = known;
    this.displayDialog = true;
    this.loadDetail();
  }

  loadDetail(): void {
    const id = this.selectedUsuario?.id;
    if (!id || !this.canRead || !this.sameSession() || this.busy || !this.displayDialog) return;
    const session = this.session;
    this.detailLoading = true; this.detailLoaded = false; this.detailError = ''; this.valoracionesUsuario = [];
    this.form.reset({ puntuacion: null, comentario: '' });
    this.getAll<ValoracionApi>(`${this.base}?usuario=${id}`).pipe(takeUntilDestroyed(this.destroyRef), finalize(() => { this.detailLoading = false; })).subscribe({
      next: rows => {
        if (session !== this.session || !this.sameSession() || this.selectedUsuario?.id !== id) return;
        this.valoracionesUsuario = rows.filter(v => v.usuario === id && v.usuario_id === id);
        this.detailLoaded = true;
        const propia = this.propia;
        if (propia) this.form.reset({ puntuacion: propia.puntuacion, comentario: propia.comentario ?? '' });
      },
      error: (e: unknown) => { if (session === this.session && this.sameSession()) this.detailError = this.errorText(e); }
    });
  }

  cerrarDetalle(): void { if (!this.busy) this.resetDialog(); }
  private resetDialog(): void {
    this.displayDialog = false; this.selectedUsuario = null; this.valoracionesUsuario = [];
    this.detailLoaded = false; this.detailError = ''; this.form.reset({ puntuacion: null, comentario: '' });
  }

  guardarValoracion(): void {
    const target = this.selectedUsuario;
    if (!target || !this.canWrite || !this.displayDialog || this.busy || !this.validId(target.id)) return;
    this.form.markAllAsTouched();
    const { puntuacion, comentario } = this.form.getRawValue();
    if (this.form.invalid || puntuacion === null || !Number.isInteger(puntuacion) || puntuacion < 1 || puntuacion > 5) return;
    const previous = this.propia;
    const payload = { puntuacion, comentario: comentario.trim() || null };
    const request = previous
      ? this.http.patch<ValoracionApi>(`${this.base}${previous.id}/`, payload)
      : this.http.post<ValoracionApi>(this.base, { usuario: target.id, ...payload });
    const session = this.session;
    this.saving = true; this.form.disable();
    request.pipe(takeUntilDestroyed(this.destroyRef), finalize(() => { this.saving = false; this.form.enable(); })).subscribe({
      next: () => {
        if (session !== this.session || !this.sameSession()) return;
        this.msg.add({ severity: 'success', summary: 'Valoraciones', detail: previous ? 'Valoración actualizada.' : 'Valoración registrada.' });
        this.resetDialog(); this.saving = false; this.refresh();
      },
      error: (e: unknown) => {
        if (session === this.session && this.sameSession()) this.msg.add({ severity: 'error', summary: 'No se pudo guardar', detail: this.errorText(e) });
      }
    });
  }

  private errorText(e: unknown): string {
    if (e instanceof HttpErrorResponse) {
      switch (e.status) {
        case 0: return 'No se pudo conectar al servidor.';
        case 400: case 409: return 'Datos rechazados. Comprueba la adopción aprobada y si ya existe una valoración; actualiza la lista antes de reintentar.';
        case 401: return 'La sesión expiró. Inicia sesión nuevamente.';
        case 403: return 'No tienes autorización para esta operación.';
        case 404: return 'El registro no está disponible.';
        case 429: return 'Demasiadas solicitudes. Intenta más tarde.';
      }
    }
    return 'No se pudo completar la operación.';
  }
}
