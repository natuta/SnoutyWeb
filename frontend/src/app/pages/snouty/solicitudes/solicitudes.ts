import { Component, DestroyRef, OnInit, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ActivatedRoute, Router } from '@angular/router';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Observable, Subscription, defer, finalize, forkJoin, map, of, switchMap, timer } from 'rxjs';
import { TableModule } from 'primeng/table';
import { ButtonModule } from 'primeng/button';
import { DialogModule } from 'primeng/dialog';
import { InputTextModule } from 'primeng/inputtext';
import { AutoCompleteModule } from 'primeng/autocomplete';
import { StepsModule } from 'primeng/steps';
import { ToastModule } from 'primeng/toast';
import { SelectModule } from 'primeng/select';
import { MessageService } from 'primeng/api';
import type { Mascota, SolicitudAdopcion, EstadoSolicitud, UserRole } from '../../../models/snouty.models';
import { AuthService } from '../../auth/services/auth.service';
import { environment } from '../../../../environments/environment';

type MascotaOpcion = Pick<Mascota, 'id' | 'nombre' | 'estado'>;
type SolicitudApi = SolicitudAdopcion & { mascota_nombre: string; tutor_email: string; adoptante_email: string };
interface RevisionAdoptante {
  nombres: string; apellidos: string; email: string; telefono: string;
  edad: number | null; sexo: string | null; ocupacion: string | null;
  tiene_patio: boolean; direccion: string | null; ci: string;
  foto_perfil: string | null;
  documentos: { nombre: string; url: string | null }[];
  total_valoraciones: number; promedio: number | null;
  valoraciones: { id: number; puntuacion: number; comentario: string | null; creado_en: string }[];
}
type SolicitudDetalleApi = SolicitudApi & { revision_adoptante?: RevisionAdoptante };
type Decision = Extract<EstadoSolicitud, 'APROBADA' | 'RECHAZADA'>;
type Pagina<T> = { results: T[]; next: string | null };

@Component({
  selector: 'app-snouty-solicitudes-adopcion',
  standalone: true,
  imports: [CommonModule, ReactiveFormsModule, TableModule, ButtonModule, DialogModule,
    InputTextModule, AutoCompleteModule, StepsModule, ToastModule, SelectModule],
  providers: [MessageService],
  templateUrl: './solicitudes.html',
  styles: [`
    .page-container { max-width:1100px; margin:0 auto; padding:1rem 1rem 2rem; }
    .toolbar,.actions,.actions-right { display:flex; align-items:center; gap:.75rem; flex-wrap:wrap; }
    .toolbar,.actions { justify-content:space-between; }
    .actions { margin-top:1rem; }
    .dialog-shell { border-radius:16px; overflow:hidden; }
    .dialog-hero { padding:1rem 1.25rem; color:#fff; background:linear-gradient(135deg,#14b8a6,#3b82f6); }
    .dialog-hero h3 { margin:0; font-weight:800; }
    .dialog-body { padding:1.25rem; }
    .form-grid { display:grid; grid-template-columns:1fr 1fr; gap:1rem; }
    .field { display:flex; flex-direction:column; gap:.4rem; }
    .field label { font-weight:700; }
    .hint { font-size:.85rem; opacity:.85; }
    .error { color:#b91c1c; font-size:.85rem; }
    .summary-card { border:1px solid #e5e7eb; border-radius:12px; padding:1rem; overflow-wrap:anywhere; }
    .summary-row { padding:.5rem 0; border-bottom:1px dashed #e5e7eb; white-space:pre-wrap; }
    .summary-row:last-child { border:0; }
    .table-wrap { overflow-x:auto; }
    @media(max-width:768px) { .form-grid { grid-template-columns:1fr; } }
  `]
})
export class SnoutySolicitudesAdopcionPage implements OnInit {
  private readonly http = inject(HttpClient);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private mascotaIdPendiente: string | null = null;
  private readonly fb = inject(FormBuilder);
  private readonly auth = inject(AuthService);
  private readonly msg = inject(MessageService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly api = environment.apiUrl.replace(/\/+$/, '');
  private readonly baseSolicitudes = `${this.api}/solicitudes-adopcion/`;

  solicitudes: SolicitudApi[] = [];
  mascotas: MascotaOpcion[] = [];
  mascotasSugerencias: MascotaOpcion[] = [];
  selected: SolicitudApi | null = null;
  revision: RevisionAdoptante | null = null;
  revisionLoading = false;
  revisionError = '';
  private revisionGeneration = 0;
  private revisionTimer?: Subscription;
  private revisionRequest?: Subscription;
  private revisionSession = -1;
  dialogVisible = false;
  loading = false;
  saving = false;
  loaded = false;
  loadError = '';
  activeStep = 0;
  readonly stepsAdoptante = ['Mascota', 'Motivación', 'Confirmar'].map(label => ({ label }));
  readonly estadoOptions: { label: string; value: Decision }[] = [
    { label: 'Aprobar', value: 'APROBADA' }, { label: 'Rechazar', value: 'RECHAZADA' }
  ];
  readonly form = this.fb.group({
    mascota: this.fb.control<MascotaOpcion | null>(null, Validators.required),
    motivacion: this.fb.nonNullable.control('', [Validators.required, Validators.minLength(20), Validators.maxLength(500)])
  });
  readonly decision = this.fb.control<Decision | null>(null, Validators.required);

  get rolUsuario(): UserRole | null {
    if (this.auth.hasRole(['ADMIN'])) return 'ADMIN';
    if (this.auth.hasRole(['TUTOR'])) return 'TUTOR';
    if (this.auth.hasRole(['ADOPTANTE'])) return 'ADOPTANTE';
    return null;
  }
  get correoUsuario(): string { return this.auth.getCurrentUser()?.email ?? ''; }
  get busy(): boolean { return this.loading || this.saving; }
  get canCreate(): boolean { return this.rolUsuario === 'ADOPTANTE' && this.loaded && !this.busy && !this.dialogVisible && this.mascotas.length > 0; }
  get mascotaResumen(): string { return this.selected?.mascota_nombre ?? this.mascotaElegida()?.nombre ?? '-'; }
  ngOnInit(): void {
    this.mascotaIdPendiente = this.route.snapshot.queryParamMap.get('mascotaId');
    this.refresh();
  }
  private abrirDesdeBuscador(): void {
    const raw = this.mascotaIdPendiente;
    if (raw === null) return;
    this.mascotaIdPendiente = null;
    // Consumir el parámetro una vez, sin crear otra entrada de historial.
    void this.router.navigate([], { relativeTo: this.route, queryParams: { mascotaId: null }, queryParamsHandling: 'merge', replaceUrl: true }).catch(() => undefined);
    if (this.rolUsuario !== 'ADOPTANTE') return;
    const id = Number(raw);
    const mascota = /^[1-9]\d*$/.test(raw) && Number.isSafeInteger(id) ? this.mascotas.find(m => m.id === id) : undefined;
    if (!mascota) {
      this.toast('warn', 'La mascota seleccionada no está disponible o ya tienes una solicitud pendiente.');
      return;
    }
    this.selected = null;
    this.form.reset({ mascota, motivacion: '' });
    this.mascotasSugerencias = [...this.mascotas];
    this.activeStep = 1;
    this.dialogVisible = true;
  }

  private getAll<T>(endpoint: string): Observable<T[]> {
    return defer(() => {
      const base = new URL(endpoint);
      const seen = new Set<string>();
      const read = (next: string): Observable<T[]> => {
        const url = new URL(next, base);
        if (url.origin !== base.origin || url.pathname !== base.pathname || url.username || url.password || seen.has(url.href) || seen.size >= 1000) throw new Error('Paginación inválida');
        seen.add(url.href);
        return this.http.get<T[] | Pagina<T>>(url.href).pipe(switchMap(data => {
          if (Array.isArray(data)) return of(data);
          if (!data || !Array.isArray(data.results) || (data.next !== null && typeof data.next !== 'string')) throw new Error('Respuesta inválida');
          return data.next ? read(data.next).pipe(map(rows => [...data.results, ...rows])) : of(data.results);
        }));
      };
      return read(endpoint);
    });
  }
  refresh(): void {
    const rol = this.rolUsuario;
    if (!rol || this.busy || this.dialogVisible) return;
    this.loading = true; this.loaded = false; this.loadError = '';
    this.solicitudes = []; this.mascotas = []; this.mascotasSugerencias = [];
    forkJoin({
      solicitudes: this.getAll<SolicitudApi>(this.baseSolicitudes),
      mascotas: rol === 'ADOPTANTE' ? this.getAll<MascotaOpcion>(`${this.api}/mascotas/`) : of<MascotaOpcion[]>([])
    }).pipe(takeUntilDestroyed(this.destroyRef), finalize(() => this.loading = false)).subscribe({
      next: ({ solicitudes, mascotas }) => {
        if (this.rolUsuario !== rol) return;
        this.solicitudes = solicitudes;
        const pendientes = new Set(solicitudes.filter(s => s.estado === 'PENDIENTE').map(s => s.mascota));
        this.mascotas = mascotas.filter(m => Number.isSafeInteger(m.id) && m.id > 0 && m.estado === 'DISPONIBLE' && !pendientes.has(m.id));
        this.loaded = true;
        this.abrirDesdeBuscador();
      },
      error: (error: unknown) => { this.loadError = this.errorText(error); }
    });
  }
  filtrarMascotas(event: { query: string }): void {
    const q = event.query.trim().toLowerCase();
    this.mascotasSugerencias = this.mascotas.filter(m => m.nombre.toLowerCase().includes(q));
  }
  private mascotaElegida(): MascotaOpcion | undefined {
    const value = this.form.controls.mascota.value;
    return value && typeof value === 'object' ? this.mascotas.find(m => m.id === value.id) : undefined;
  }
  canEditRow(row: SolicitudApi): boolean {
    return this.rolUsuario === 'TUTOR' && this.loaded && !this.busy && !this.dialogVisible && Number.isSafeInteger(row.id) && row.id > 0 && this.solicitudes.some(s => s.id === row.id && s.estado === 'PENDIENTE');
  }
  openNew(): void {
    if (!this.canCreate) return;
    this.selected = null; this.activeStep = 0; this.form.reset();
    this.mascotasSugerencias = [...this.mascotas]; this.dialogVisible = true;
  }
  edit(row: SolicitudApi): void {
    if (!this.canEditRow(row)) return;
    this.selected = this.solicitudes.find(s => s.id === row.id) ?? null;
    if (!this.selected) return;
    this.decision.reset(); this.dialogVisible = true;
    this.revisionSession = this.auth.getSessionGeneration();
    this.cargarRevision();
  }
  private revisionActiva(): boolean {
    return this.dialogVisible && !!this.selected && this.rolUsuario === 'TUTOR' &&
      this.auth.getSessionGeneration() === this.revisionSession;
  }
  private detenerRenovacion(): void {
    this.revisionTimer?.unsubscribe();
    this.revisionTimer = undefined;
    this.revisionRequest?.unsubscribe();
    this.revisionRequest = undefined;
  }
  private programarRenovacion(ms = 240000): void {
    this.revisionTimer?.unsubscribe();
    if (!this.revisionActiva()) return;
    this.revisionTimer = timer(ms).pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => {
      if (!this.revisionActiva()) { this.revision = null; return; }
      if (this.saving || this.revisionLoading) { this.programarRenovacion(5000); return; }
      this.cargarRevision();
    });
  }
  cargarRevision(): void {
    const row = this.selected;
    if (!row || !this.revisionActiva() || this.revisionLoading || this.saving) return;
    this.revisionTimer?.unsubscribe();
    const generation = ++this.revisionGeneration;
    this.revisionError = ''; this.revisionLoading = true;
    this.revisionRequest = this.http.get<SolicitudDetalleApi>(`${this.baseSolicitudes}${row.id}/`).pipe(
      takeUntilDestroyed(this.destroyRef),
      finalize(() => { if (generation === this.revisionGeneration) this.revisionLoading = false; })
    ).subscribe({
      next: detail => {
        if (generation !== this.revisionGeneration || !this.revisionActiva() || this.selected?.id !== row.id) return;
        if (detail.id !== row.id || detail.perfil_adoptante !== row.perfil_adoptante || !detail.revision_adoptante) {
          this.revision = null;
          this.revisionError = 'No se recibieron los datos autorizados del adoptante.'; return;
        }
        if (detail.estado !== 'PENDIENTE') {
          this.revision = null;
          this.revisionError = 'La solicitud ya fue resuelta. Cierra y actualiza la lista.'; return;
        }
        this.selected = detail;
        this.revision = detail.revision_adoptante;
        this.programarRenovacion();
      },
      error: error => {
        if (generation !== this.revisionGeneration) return;
        this.revision = null;
        this.revisionError = this.errorText(error);
        if (error instanceof HttpErrorResponse && (error.status === 0 || error.status >= 500 || error.status === 429)) {
          this.programarRenovacion(30000);
        }
      }
    });
  }
  enlaceSeguro(value: string | null): string | null {
    if (!value || !this.revisionActiva()) return null;
    try {
      const url = new URL(value);
      if (url.protocol !== 'https:' || url.username || url.password || url.port ||
        !/^(?:[a-z0-9.-]+\.)?s3(?:[.-][a-z0-9-]+)?\.amazonaws\.com$/i.test(url.hostname)) return null;
      const q = url.searchParams;
      let expiry = 0;
      if (q.get('X-Amz-Algorithm') === 'AWS4-HMAC-SHA256' && q.get('X-Amz-Signature') && q.get('X-Amz-Credential')) {
        const date = q.get('X-Amz-Date') ?? '';
        const seconds = Number(q.get('X-Amz-Expires'));
        if (!/^\d{8}T\d{6}Z$/.test(date) || !Number.isFinite(seconds) || seconds <= 0) return null;
        expiry = Date.parse(`${date.slice(0,4)}-${date.slice(4,6)}-${date.slice(6,8)}T${date.slice(9,11)}:${date.slice(11,13)}:${date.slice(13,15)}Z`) + seconds * 1000;
      } else if (q.get('AWSAccessKeyId') && q.get('Signature')) {
        expiry = Number(q.get('Expires')) * 1000;
      }
      return Number.isFinite(expiry) && expiry > Date.now() + 5000 ? value : null;
    } catch { return null; }
  }
  verificarDocumento(event: MouseEvent, value: string | null): void {
    if (this.enlaceSeguro(value)) return;
    event.preventDefault();
    this.cargarRevision();
    this.toast('warn', 'Renovando el enlace. Vuelve a abrir el documento cuando esté disponible.');
  }
  closeDialog(): void {
    if (this.saving) return;
    this.revisionGeneration++; this.detenerRenovacion(); this.revisionSession = -1; this.revision = null; this.revisionLoading = false; this.revisionError = '';
    this.dialogVisible = false; this.selected = null; this.activeStep = 0;
    this.form.reset(); this.decision.reset();
  }
  private validarMotivacion(): boolean {
    const control = this.form.controls.motivacion;
    control.setValue(control.value.trim()); control.markAsTouched();
    return control.valid;
  }
  nextStep(): void {
    if (this.rolUsuario !== 'ADOPTANTE' || !this.dialogVisible || this.busy) return;
    if (this.activeStep === 0) {
      this.form.controls.mascota.markAsTouched();
      if (!this.mascotaElegida()) { this.toast('warn', 'Selecciona una mascota disponible.'); return; }
    } else if (this.activeStep === 1) {
      if (!this.validarMotivacion()) return;
    } else return;
    this.activeStep++;
  }
  prevStep(): void { if (!this.busy && this.activeStep > 0) this.activeStep--; }
  save(): void {
    const rol = this.rolUsuario;
    if (!this.dialogVisible || !this.loaded || this.busy) return;
    let request: Observable<unknown>;
    if (rol === 'ADOPTANTE') {
      if (this.activeStep !== 2 || this.selected) return;
      const mascota = this.mascotaElegida();
      if (!mascota) { this.activeStep = 0; return; }
      if (!this.validarMotivacion()) { this.activeStep = 1; return; }
      request = this.http.post(this.baseSolicitudes, { mascota: mascota.id, motivacion: this.form.controls.motivacion.value });
    } else if (rol === 'TUTOR') {
      if (!this.revision || this.revisionLoading || this.revisionError) return;
      const row = this.selected;
      const estado = this.decision.value;
      this.decision.markAsTouched();
      if (!row || !this.solicitudes.some(s => s.id === row.id && s.estado === 'PENDIENTE') || !Number.isSafeInteger(row.id) || row.id <= 0 || (estado !== 'APROBADA' && estado !== 'RECHAZADA')) return;
      request = this.http.patch(`${this.baseSolicitudes}${row.id}/`, { estado });
    } else return;
    this.saving = true;
    this.form.disable(); this.decision.disable();
    request.pipe(takeUntilDestroyed(this.destroyRef), finalize(() => {
      this.saving = false; this.form.enable(); this.decision.enable();
    })).subscribe({
      next: () => {
        this.saving = false; this.closeDialog();
        if (this.rolUsuario !== rol) return;
        this.toast('success', rol === 'ADOPTANTE' ? 'Solicitud registrada en estado pendiente.' : 'Solicitud resuelta correctamente.');
        this.refresh();
      },
      error: (error: unknown) => this.toast('error', this.errorText(error))
    });
  }
  private errorText(error: unknown): string {
    if (error instanceof HttpErrorResponse) {
      switch (error.status) {
        case 0: return 'No se pudo conectar con el servidor.';
        case 400: return 'La operación no cumple las reglas de adopción. Verifica disponibilidad, duplicados y estado.';
        case 401: return 'La sesión expiró. Inicia sesión nuevamente.';
        case 403: return 'No tienes autorización para esta operación.';
        case 404: return 'El registro ya no está disponible.';
        case 409: return 'Existe un conflicto con el estado actual del registro.';
        case 429: return 'Demasiadas solicitudes. Intenta más tarde.';
      }
    }
    return 'No se pudo completar la operación.';
  }
  private toast(severity: 'success' | 'warn' | 'error', detail: string): void {
    this.msg.add({ severity, summary: 'Solicitudes de adopción', detail, life: 4000 });
  }
}
