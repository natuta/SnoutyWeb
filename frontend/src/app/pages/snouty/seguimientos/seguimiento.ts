import { Component, DestroyRef, OnInit, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Observable, forkJoin, of, switchMap, map, finalize, defer } from 'rxjs';
import { TableModule } from 'primeng/table';
import { ButtonModule } from 'primeng/button';
import { DialogModule } from 'primeng/dialog';
import { InputTextModule } from 'primeng/inputtext';
import { ToastModule } from 'primeng/toast';
import { MessageService } from 'primeng/api';
import type { SolicitudAdopcion, SeguimientoConfig, SeguimientoSolicitud, SeguimientoModo, SeguimientoFrecuencia } from '../../../models/snouty.models';
import { AuthService } from '../../auth/services/auth.service';
import { environment } from '../../../../environments/environment';

// Proyecciones del contrato HTTP, no modelos de dominio duplicados.
type SolicitudApi = SolicitudAdopcion & { mascota_nombre: string; tutor_email: string; adoptante_email: string };
type ConfigApi = Omit<SeguimientoConfig, 'perfil_tutor'> & {
  mascota_nombre: string; tutor_email: string; adoptante_email: string;
  estado_solicitud: SolicitudAdopcion['estado']; fecha_fin: string | null;
  estado_seguimiento: 'CONFIGURADO' | 'EN_CURSO' | 'SUSPENDIDO' | 'FINALIZADO';
};
type EvidenciaApi = Omit<SeguimientoSolicitud, 's3_url'> & { imagen_url: string | null; s3_url: string | null };
type AccionCorreo = { correo_enviado: boolean; config?: ConfigApi };
type Pagina<T> = { results: T[]; next: string | null };

@Component({
  selector: 'app-snouty-seguimiento', standalone: true,
  imports: [CommonModule, ReactiveFormsModule, TableModule, ButtonModule, DialogModule, InputTextModule, ToastModule],
  templateUrl: './seguimiento.html', providers: [MessageService]
})
export class SeguimientoPage implements OnInit {
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthService);
  private readonly fb = inject(FormBuilder);
  private readonly msg = inject(MessageService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly api = environment.apiUrl.replace(/\/+$/, '');
  private readonly configUrl = `${this.api}/seguimiento-config/`;
  private readonly evidenciaUrl = `${this.api}/seguimientos/evidencias/`;

  solicitudes: SolicitudApi[] = [];
  configs: ConfigApi[] = [];
  evidencias: EvidenciaApi[] = [];
  loading = false;
  loaded = false;
  loadError = '';
  dialogTutorVisible = false;
  dialogEvidenciaVisible = false;
  selectedSolicitud: SolicitudApi | null = null;
  selectedConfig: ConfigApi | null = null;
  selectedFile: File | null = null;
  readonly formConfig = this.fb.group({
    modo: this.fb.nonNullable.control<SeguimientoModo>('MANUAL', Validators.required),
    frecuencia: this.fb.control<SeguimientoFrecuencia | null>(null),
    activo: this.fb.nonNullable.control(true)
  });
  readonly uploadForm = this.fb.nonNullable.group({ obs: ['', Validators.maxLength(2000)] });
  get isAdmin(): boolean { return this.auth.hasRole(['ADMIN']); }
  get isTutor(): boolean { return this.auth.hasRole(['TUTOR']); }
  get isAdoptante(): boolean { return this.auth.hasRole(['ADOPTANTE']); }
  get canRead(): boolean { return this.isAdmin || this.isTutor || this.isAdoptante; }
  get adoptanteConfigs(): ConfigApi[] { return this.configs.filter(c => !!c.inicio && c.estado_solicitud === 'APROBADA'); }
  get evidenciasSeleccionadas(): EvidenciaApi[] { return this.evidencias.filter(e => e.seguimiento === this.selectedConfig?.id); }
  get puedeConfigurar(): boolean { return this.isTutor && !!this.selectedSolicitud && (!this.selectedConfig || this.selectedConfig.estado_seguimiento !== 'FINALIZADO'); }
  get puedeEnviar(): boolean { return this.isAdoptante && this.vigente(this.selectedConfig); }
  get puedeRecordar(): boolean { return this.isTutor && this.vigente(this.selectedConfig) && this.selectedConfig?.modo === 'MANUAL'; }
  ngOnInit(): void { this.refresh(); }

  private vigente(c: ConfigApi | null): boolean {
    return !!c && c.activo && !!c.inicio && c.estado_solicitud === 'APROBADA' && c.estado_seguimiento === 'EN_CURSO' && !!c.fecha_fin && c.fecha_fin > new Intl.DateTimeFormat('sv-SE', {timeZone:'America/La_Paz', year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  }
  private getAll<T>(url: string): Observable<T[]> {
    return defer(() => {
      const base = new URL(url);
      const seen = new Set<string>();
      const read = (next: string): Observable<T[]> => {
        const parsed = new URL(next, base);
        if (parsed.origin !== base.origin || parsed.pathname !== base.pathname || parsed.username || parsed.password || seen.has(parsed.href) || seen.size >= 1000) throw new Error('Paginación inválida');
        seen.add(parsed.href);
        return this.http.get<T[] | Pagina<T>>(parsed.href).pipe(switchMap(r => {
          if (Array.isArray(r)) return of(r);
          if (!r || !Array.isArray(r.results) || (r.next !== null && typeof r.next !== 'string')) throw new Error('Respuesta inválida');
          return r.next ? read(r.next).pipe(map(rows => [...r.results, ...rows])) : of(r.results);
        }));
      };
      return read(url);
    });
  }
  refresh(): void {
    if (!this.canRead || this.loading) return;
    this.loaded = false;
    this.loadError = '';
    this.solicitudes = []; this.configs = []; this.evidencias = [];
    this.run(forkJoin({
      solicitudes: this.isAdoptante ? of([] as SolicitudApi[]) : this.getAll<SolicitudApi>(`${this.api}/tutor/seguimientos/solicitudes/`),
      configs: this.getAll<ConfigApi>(this.isAdoptante ? `${this.api}/adoptante/seguimientos/configs/` : this.configUrl),
      evidencias: this.getAll<EvidenciaApi>(this.evidenciaUrl)
    }), data => {
      this.solicitudes = data.solicitudes.filter(s => s.estado === 'APROBADA');
      this.configs = data.configs;
      this.evidencias = data.evidencias;
      if (this.selectedConfig) this.selectedConfig = this.configs.find(c => c.id === this.selectedConfig?.id) ?? null;
      this.loaded = true;
    }, true);
  }
  private run<T>(request: Observable<T>, success: (value: T) => void, initial = false): void {
    if (this.loading || !this.canRead) return;
    this.loading = true;
    request.pipe(takeUntilDestroyed(this.destroyRef), finalize(() => this.loading = false)).subscribe({
      next: value => { if (this.canRead) success(value); },
      error: (error: unknown) => {
        const message = this.errorText(error);
        if (initial) this.loadError = message;
        this.toast('error', message);
      }
    });
  }
  private errorText(error: unknown): string {
    if (error instanceof HttpErrorResponse) {
      switch (error.status) {
        case 0: return 'No se pudo conectar con el servidor.';
        case 400: return 'La operación no cumple las reglas del seguimiento. Revisa el estado o si ya se envió un recordatorio hoy.';
        case 401: return 'La sesión expiró. Inicia sesión nuevamente.';
        case 403: return 'No tienes autorización para esta operación.';
        case 404: return 'El recurso no está disponible.';
        case 413: return 'El archivo supera el tamaño permitido.';
        case 429: return 'Demasiadas solicitudes. Intenta más tarde.';
        case 502: return 'El servidor de correo no confirmó el envío.';
      }
    }
    return 'No se pudo completar la operación.';
  }
  private toast(severity: 'success' | 'error' | 'warn', detail: string): void {
    this.msg.add({ severity, summary: severity === 'success' ? 'Seguimiento' : 'Atención', detail });
  }
  private updateConfig(c: ConfigApi): void {
    this.configs = [...this.configs.filter(row => row.id !== c.id), c];
    this.selectedConfig = c;
    this.formConfig.reset({ modo: c.modo, frecuencia: c.frecuencia, activo: c.activo });
  }
  openTutor(s: SolicitudApi): void {
    if (!this.isTutor || this.loading || !this.loaded) return;
    const row = this.solicitudes.find(x => x.id === s.id);
    if (!row) return;
    this.selectedSolicitud = row;
    this.selectedConfig = this.configs.find(c => c.solicitud === row.id) ?? null;
    this.formConfig.reset({ modo: this.selectedConfig?.modo ?? 'MANUAL', frecuencia: this.selectedConfig?.frecuencia ?? null, activo: this.selectedConfig?.activo ?? true });
    this.dialogTutorVisible = true;
  }
  closeTutor(): void {
    if (this.loading) return;
    this.dialogTutorVisible = false; this.selectedSolicitud = null; this.selectedConfig = null;
  }
  guardarTutorConfig(): void {
    if (!this.puedeConfigurar || !this.dialogTutorVisible || this.loading || !this.loaded) return;
    const sid = this.selectedSolicitud?.id;
    if (!this.solicitudes.some(s => s.id === sid)) return;
    const { modo, frecuencia, activo } = this.formConfig.getRawValue();
    if (this.formConfig.invalid || !['MANUAL','AUTO'].includes(modo) || (modo === 'AUTO' && (frecuencia === null || ![15,30,90].includes(frecuencia)))) {
      this.toast('warn', 'Selecciona una frecuencia válida para el modo automático.'); return;
    }
    const payload = { modo, frecuencia: modo === 'AUTO' ? frecuencia : null, activo };
    const cfg = this.selectedConfig;
    const request = cfg ? this.http.patch<ConfigApi>(`${this.configUrl}${cfg.id}/`, payload) : this.http.post<ConfigApi>(this.configUrl, { solicitud: sid, ...payload });
    this.run(request, c => { this.updateConfig(c); this.toast('success', 'Configuración guardada.'); });
  }
  iniciarSeguimientoTutor(): void {
    const cfg = this.selectedConfig;
    if (!this.isTutor || !this.dialogTutorVisible || !cfg || cfg.inicio || !this.loaded || this.loading) return;
    this.run(this.http.post<AccionCorreo>(`${this.configUrl}${cfg.id}/iniciar/`, {}), r => {
      if (r.config) this.updateConfig(r.config);
      else { this.dialogTutorVisible = false; this.selectedConfig = null; this.selectedSolicitud = null; this.loaded = false; this.loadError = 'Actualiza la lista para confirmar el estado.'; }
      this.toast(r.correo_enviado ? 'success' : 'warn', r.correo_enviado ? 'Seguimiento iniciado. SMTP confirmó el envío.' : 'Seguimiento iniciado, pero el correo no fue confirmado.');
    });
  }
  solicitarEvidenciaTutor(): void {
    const cfg = this.selectedConfig;
    if (!cfg || !this.puedeRecordar || !this.dialogTutorVisible || !this.loaded || this.loading) return;
    this.run(this.http.post<AccionCorreo>(`${this.configUrl}${cfg.id}/recordatorio-manual/`, {}), r => this.toast(r.correo_enviado ? 'success' : 'warn', r.correo_enviado ? 'Recordatorio aceptado por SMTP.' : 'No se confirmó el envío del correo.'));
  }
  openAdoptante(c: ConfigApi): void {
    if (!this.isAdoptante || this.loading || !this.loaded) return;
    const cfg = this.adoptanteConfigs.find(x => x.id === c.id);
    if (!cfg) return;
    this.selectedConfig = cfg; this.selectedFile = null; this.uploadForm.reset(); this.dialogEvidenciaVisible = true;
  }
  closeAdoptante(): void {
    if (this.loading) return;
    this.dialogEvidenciaVisible = false; this.selectedConfig = null; this.selectedFile = null; this.uploadForm.reset();
  }
  onFileSelected(event: Event): void {
    if (!this.puedeEnviar || this.loading || !this.dialogEvidenciaVisible) return;
    const input = event.target;
    if (!(input instanceof HTMLInputElement)) return;
    const file = input.files?.[0]; input.value = ''; this.selectedFile = null;
    if (!file) return;
    if (!['image/jpeg','image/png','image/webp'].includes(file.type) || file.size <= 0 || file.size > 5 * 1024 * 1024) {
      this.toast('warn', 'Selecciona JPG, PNG o WebP de hasta 5 MB.'); return;
    }
    this.selectedFile = file;
  }
  clearFile(): void { if (!this.loading) this.selectedFile = null; }
  enviarEvidenciaAdoptante(): void {
    const cfg = this.selectedConfig;
    if (!cfg || !this.puedeEnviar || !this.loaded || !this.dialogEvidenciaVisible || this.loading || !this.selectedFile || this.uploadForm.invalid) return;
    const data = new FormData();
    data.append('seguimiento', String(cfg.id));
    data.append('imagen', this.selectedFile, this.selectedFile.name);
    const obs = this.uploadForm.controls.obs.value.trim();
    if (obs) data.append('obs', obs);
    this.run(this.http.post<EvidenciaApi>(this.evidenciaUrl, data), e => {
      this.evidencias = [e, ...this.evidencias.filter(row => row.id !== e.id)];
      this.selectedFile = null; this.uploadForm.reset(); this.toast('success', 'Evidencia registrada.');
    });
  }
  verEvidencia(e: EvidenciaApi): void {
    if (!this.canRead || !this.loaded || this.loading || !this.evidencias.some(row => row.id === e.id)) return;
    // Solicita una URL firmada nueva, sin reutilizar enlaces vencidos.
    this.run(this.http.get<EvidenciaApi>(`${this.evidenciaUrl}${e.id}/`), row => {
      try {
        const url = new URL(row.imagen_url ?? '');
        if (url.protocol !== 'https:' || url.username || url.password || !/^(?:[a-z0-9.-]+\.)?s3(?:[.-][a-z0-9-]+)?\.amazonaws\.com$/i.test(url.hostname)) throw new Error();
        const link = document.createElement('a'); link.href = url.href; link.target = '_blank'; link.rel = 'noopener noreferrer'; link.click();
      } catch { this.toast('warn', 'La imagen no está disponible mediante una URL S3 autorizada.'); }
    });
  }
}
