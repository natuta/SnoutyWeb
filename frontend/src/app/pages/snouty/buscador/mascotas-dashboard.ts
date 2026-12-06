import { Component, DestroyRef, OnInit, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Router } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Observable, Subscription, defer, finalize, forkJoin, map, of, switchMap } from 'rxjs';
import { ButtonModule } from 'primeng/button';
import { DialogModule } from 'primeng/dialog';
import { InputTextModule } from 'primeng/inputtext';
import { TableModule } from 'primeng/table';
import type { Mascota, CartillaMedica, HistorialVacunacion, SolicitudAdopcion, SexoMascota } from '../../../models/snouty.models';
import { AuthService } from '../../auth/services/auth.service';
import { environment } from '../../../../environments/environment';

type MascotaApi = Pick<Mascota, 'id' | 'nombre' | 'sexo' | 'estado' | 'ubicacion' | 'descripcion' | 'color' | 'tamanio'> & {
  especie_nombre: string; raza_nombre: string; edad_meses: number | null;
  foto_url: string | null; fotos: { mascota_id: number; imagen_url: string | null }[];
};
type MascotaCard = Omit<MascotaApi, 'fotos' | 'foto_url'> & { foto: string | null };
type CartillaApi = Omit<CartillaMedica, 'mascota'> & { mascota_id: number };
type VacunaApi = Omit<HistorialVacunacion, 'url'> & { vacuna_nombre: string };
type Pagina<T> = { results: T[]; next: string | null };
type Filtro = 'nombre' | 'especie' | 'raza';

@Component({
  selector: 'app-mascotas-dashboard', standalone: true,
  imports: [CommonModule, ButtonModule, DialogModule, InputTextModule, TableModule],
  templateUrl: './mascotas-dashboard.html',
  styles: [`
    .mascotas-container { max-width:1180px; margin:1.5rem auto; display:grid; gap:1.5rem; padding:0 1rem; }
    .search-card,.grid-card { background:var(--surface-card,#fff); border-radius:22px; padding:24px; box-shadow:0 12px 34px rgba(0,0,0,.12); }
    .title,.subtitle { text-align:center; margin:0; } .title { font-weight:800; font-size:1.6rem; } .subtitle { opacity:.75; margin-top:6px; }
    .filters { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:1rem; margin-top:1.5rem; }
    .filter-item { display:flex; flex-direction:column; gap:.45rem; } .field-label { font-weight:700; font-size:.85rem; }
    .sexo-chips,.grid-header { display:flex; flex-wrap:wrap; gap:.6rem; align-items:center; } .grid-header { justify-content:space-between; }
    .chip { padding:.48rem .95rem; border:1px solid var(--surface-border,#ddd); border-radius:999px; background:var(--surface-ground,#f1f3f5); color:var(--text-color,#333); cursor:pointer; }
    .chip.active { background:#10b981; color:#fff; } .pets-grid { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:16px; margin-top:1rem; }
    .pet-card { border-radius:18px; overflow:hidden; box-shadow:0 8px 20px rgba(0,0,0,.12); display:flex; flex-direction:column; }
    .img-wrap { position:relative; height:230px; background:#f1f3f5; } .pet-img { width:100%; height:100%; object-fit:cover; display:block; }
    .placeholder { width:100%; height:100%; display:grid; place-content:center; justify-items:center; gap:8px; color:#495057; }
    .badge-row { position:absolute; left:10px; bottom:10px; display:flex; gap:6px; flex-wrap:wrap; } .badge { padding:6px 10px; border-radius:999px; background:rgba(0,0,0,.65); color:white; font-size:.78rem; }
    .pet-body { padding:14px; display:grid; gap:10px; text-align:center; flex:1; } .pet-name { font-weight:800; font-size:1.15rem; } .pet-sub { opacity:.8; font-size:.9rem; }
    .dlg-body { display:grid; grid-template-columns:minmax(0,1fr) minmax(0,1.5fr); gap:16px; } .dlg-photo { height:280px; overflow:hidden; border-radius:14px; background:#f1f3f5; }
    .info-grid { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:10px; } .info-item,.desc-box { padding:10px 12px; border-radius:12px; background:var(--surface-ground,#f8f9fa); overflow-wrap:anywhere; }
    .k { font-weight:700; font-size:.85rem; } .v { margin-top:4px; } .desc-box { margin-top:12px; white-space:pre-wrap; }
    .medical { margin-top:1.5rem; } .medical h3 { margin-bottom:.75rem; } .empty { text-align:center; padding:22px; } .error { color:#b91c1c; } .table-wrap { overflow-x:auto; }
    @media(max-width:900px) { .pets-grid,.filters { grid-template-columns:repeat(2,minmax(0,1fr)); } }
    @media(max-width:600px) { .pets-grid,.filters,.dlg-body,.info-grid { grid-template-columns:1fr; } }
  `]
})
export class MascotasDashboard implements OnInit {
  private readonly http = inject(HttpClient);
  private readonly router = inject(Router);
  private readonly auth = inject(AuthService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly api = environment.apiUrl.replace(/\/+$/, '');
  private detalleRequest?: Subscription;
  private readonly failedImages = new Set<number>();
  private pendientes = new Set<number>();
  mascotas: MascotaCard[] = [];
  mascotasFiltradas: MascotaCard[] = [];
  filtros: Record<Filtro, string> = { nombre: '', especie: '', raza: '' };
  sexoSeleccionado: SexoMascota | '' = '';
  readonly sexos: { value: SexoMascota | ''; label: string }[] = [{value:'',label:'Todos'}, {value:'M',label:'Macho'}, {value:'F',label:'Hembra'}];
  loading = false;
  loaded = false;
  loadError = '';
  medicalLoading = false;
  medicalError = '';
  navigationError = '';
  navigating = false;
  selectedMascota: MascotaCard | null = null;
  mostrarModal = false;
  cartilla: CartillaApi | null = null;
  vacunas: VacunaApi[] = [];
  get canRead(): boolean { return this.auth.hasRole(['ADMIN','TUTOR','ADOPTANTE']); }
  get isAdoptante(): boolean { return this.auth.hasRole(['ADOPTANTE']); }
  ngOnInit(): void { this.cargarMascotas(); }
  private validId(id: number): boolean { return Number.isSafeInteger(id) && id > 0; }
  private getAll<T>(endpoint: string): Observable<T[]> {
    return defer(() => {
      const base = new URL(endpoint);
      const seen = new Set<string>();
      const read = (next: string): Observable<T[]> => {
        const url = new URL(next, base);
        if (url.origin !== base.origin || url.pathname !== base.pathname || url.username || url.password || seen.has(url.href) || seen.size >= 1000) throw new Error('Paginación inválida');
        // Los filtros originales no pueden cambiar entre páginas.
        base.searchParams.forEach((value, key) => { if (url.searchParams.get(key) !== value) throw new Error('Filtro de paginación inválido'); });
        seen.add(url.href);
        return this.http.get<T[] | Pagina<T>>(url.href).pipe(switchMap(data => {
          if (Array.isArray(data)) return of(data);
          if (!data || !Array.isArray(data.results) || (data.next !== null && typeof data.next !== 'string')) throw new Error('Respuesta inválida');
          return data.next ? read(data.next).pipe(map(rows => [...data.results,...rows])) : of(data.results);
        }));
      };
      return read(endpoint);
    });
  }
  private safeImage(raw: string | null | undefined): string | null {
    if (!raw) return null;
    try {
      const u = new URL(raw);
      return u.protocol === 'https:' && !u.username && !u.password && !u.port && /^(?:[a-z0-9.-]+\.)?s3(?:[.-][a-z0-9-]+)?\.amazonaws\.com$/i.test(u.hostname) ? u.href : null;
    } catch { return null; }
  }
  cargarMascotas(): void {
    if (!this.canRead || this.loading || this.mostrarModal) return;
    const userId = this.auth.getCurrentUser()?.id;
    const adoptante = this.isAdoptante;
    this.loading = true; this.loaded = false; this.loadError = ''; this.mascotas = []; this.mascotasFiltradas = []; this.failedImages.clear(); this.pendientes.clear();
    forkJoin({ mascotas: this.getAll<MascotaApi>(`${this.api}/mascotas/`), solicitudes: adoptante ? this.getAll<SolicitudAdopcion>(`${this.api}/solicitudes-adopcion/`) : of<SolicitudAdopcion[]>([]) })
      .pipe(takeUntilDestroyed(this.destroyRef), finalize(() => this.loading = false)).subscribe({
        next: data => {
          if (!this.canRead || this.auth.getCurrentUser()?.id !== userId || this.isAdoptante !== adoptante) return;
          this.pendientes = new Set(data.solicitudes.filter(s => s.estado === 'PENDIENTE').map(s => s.mascota));
          this.mascotas = [...new Map(data.mascotas.filter(m => this.validId(m.id) && m.estado === 'DISPONIBLE').map(m => {
            const { fotos, foto_url, ...rest } = m;
            const foto = (fotos ?? []).filter(f => f.mascota_id === m.id).map(f => this.safeImage(f.imagen_url)).find(Boolean) ?? this.safeImage(foto_url);
            return [m.id, { ...rest, foto }] as const;
          })).values()];
          this.aplicarFiltros(); this.loaded = true;
        }, error: (e: unknown) => this.loadError = this.errorText(e)
      });
  }
  private normalizar(s: string | null | undefined): string { return (s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim().toLowerCase(); }
  setFiltro(key: Filtro, value: string): void { this.filtros[key] = value.slice(0,100); this.aplicarFiltros(); }
  setSexo(value: SexoMascota | ''): void { this.sexoSeleccionado = value; this.aplicarFiltros(); }
  aplicarFiltros(): void {
    const { nombre, especie, raza } = this.filtros;
    this.mascotasFiltradas = this.mascotas.filter(m => this.normalizar(m.nombre).includes(this.normalizar(nombre)) && this.normalizar(m.especie_nombre).includes(this.normalizar(especie)) && this.normalizar(m.raza_nombre).includes(this.normalizar(raza)) && (!this.sexoSeleccionado || m.sexo === this.sexoSeleccionado));
  }
  limpiarFiltros(): void { this.filtros = { nombre:'', especie:'', raza:'' }; this.setSexo(''); }
  trackByMascotaId(_: number, m: MascotaCard): number { return m.id; }
  getFotoMascota(m: MascotaCard): string | null { return this.failedImages.has(m.id) ? null : m.foto; }
  onImgError(id: number): void { this.failedImages.add(id); }
  getSexoLabel(m: MascotaCard): string { return m.sexo === 'M' ? 'Macho' : m.sexo === 'F' ? 'Hembra' : 'Sin dato'; }
  getEdadLabel(m: MascotaCard): string {
    const n = m.edad_meses;
    if (n === null || !Number.isSafeInteger(n) || n < 0) return 'Sin dato';
    if (n < 12) return `${n} mes(es)`;
    return `${Math.floor(n/12)} año(s)${n%12 ? ` y ${n%12} mes(es)` : ''}`;
  }
  onClickMascota(m: MascotaCard): void {
    if (!this.canRead || !this.loaded || this.loading || this.navigating) return;
    const row = this.mascotas.find(p => p.id === m.id);
    if (!row) return;
    this.cerrarModal(); this.selectedMascota = row; this.mostrarModal = true; this.cargarSalud();
  }
  cargarSalud(): void {
    const id = this.selectedMascota?.id;
    if (!this.canRead || !this.mostrarModal || id === undefined || !this.validId(id) || this.medicalLoading) return;
    const userId = this.auth.getCurrentUser()?.id;
    this.cartilla = null; this.vacunas = []; this.medicalError = ''; this.medicalLoading = true;
    this.detalleRequest = forkJoin({ cartillas: this.getAll<CartillaApi>(`${this.api}/cartillas-medicas/?mascota_id=${id}`), vacunas: this.getAll<VacunaApi>(`${this.api}/historiales-vacunacion/?mascota_id=${id}`) })
      .pipe(takeUntilDestroyed(this.destroyRef), finalize(() => this.medicalLoading = false)).subscribe({
        next: data => {
          if (!this.canRead || this.auth.getCurrentUser()?.id !== userId || this.selectedMascota?.id !== id) return;
          this.cartilla = data.cartillas.find(c => c.mascota_id === id) ?? null;
          this.vacunas = data.vacunas.filter(v => v.mascota === id);
        }, error: (e: unknown) => this.medicalError = this.errorText(e)
      });
  }
  cerrarModal(): void {
    this.detalleRequest?.unsubscribe(); this.mostrarModal = false; this.selectedMascota = null; this.cartilla = null; this.vacunas = []; this.medicalError = ''; this.navigationError = '';
  }
  tienePendiente(m: MascotaCard): boolean { return this.pendientes.has(m.id); }
  canSolicitar(m: MascotaCard): boolean { return this.isAdoptante && this.loaded && !this.loading && !this.navigating && m.estado === 'DISPONIBLE' && this.mascotas.some(p => p.id === m.id) && !this.tienePendiente(m); }
  async irASolicitudAdopcion(m: MascotaCard): Promise<void> {
    if (!this.canSolicitar(m) || this.selectedMascota?.id !== m.id || !this.validId(m.id)) return;
    this.navigating = true; this.navigationError = '';
    try {
      if (!await this.router.navigate(['/snouty/solicitudes-adopcion'], { queryParams: { mascotaId: m.id } })) this.navigationError = 'No se pudo abrir la solicitud.';
    } catch { this.navigationError = 'No se pudo abrir la solicitud.'; }
    finally { this.navigating = false; }
  }
  private errorText(e: unknown): string {
    if (e instanceof HttpErrorResponse) {
      switch(e.status) { case 0: return 'No se pudo conectar con el servidor.'; case 401: return 'La sesión expiró.'; case 403: return 'No tienes permiso para consultar estos datos.'; case 404: return 'El registro ya no está disponible.'; case 429: return 'Demasiadas consultas. Intenta más tarde.'; }
    }
    return 'No se pudieron consultar los datos.';
  }
}
