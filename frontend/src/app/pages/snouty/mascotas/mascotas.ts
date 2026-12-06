import { Component, DestroyRef, OnInit, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { AbstractControl, FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Observable, finalize, forkJoin } from 'rxjs';
import { TableModule } from 'primeng/table';
import { ButtonModule } from 'primeng/button';
import { InputTextModule } from 'primeng/inputtext';
import { DialogModule } from 'primeng/dialog';
import { StepsModule } from 'primeng/steps';
import { ToastModule } from 'primeng/toast';
import { MessageService } from 'primeng/api';
import { AutoCompleteModule } from 'primeng/autocomplete';
import { Mascota, Especie, Raza, SexoMascota, EstadoMascota } from '../../../models/snouty.models';
import { AuthService } from '../../auth/services/auth.service';
import { environment } from '../../../../environments/environment';

// Contrato del serializer: las relaciones de dominio se adaptan en el límite HTTP.
type MascotaApi = Omit<Mascota, 'raza' | 'perfil_tutor' | 'administrador'> & {
  raza_id: number; perfil_tutor_id: number; administrador_id: number;
  especie_id: number; especie_nombre: string; raza_nombre: string;
  tutor_nombres: string; tutor_apellidos: string; edad_meses: number | null;
};
type MascotaFila = Mascota & Pick<MascotaApi, 'especie_id' | 'especie_nombre' | 'raza_nombre' | 'tutor_nombres' | 'tutor_apellidos' | 'edad_meses'>;
type RazaApi = Omit<Raza, 'especie'> & { especie_id: number };
type TutorApi = { id: number; user: { email?: string; perfil_usuario: { nombres: string; apellidos: string } } };
type TutorOption = { id: number; label: string };
type MascotaPayload = Pick<Mascota, 'nombre' | 'sexo' | 'estado' | 'fecha_nacimiento' | 'fecha_registro' | 'color' | 'tamanio' | 'ubicacion' | 'descripcion'> & {
  raza_id: number; perfil_tutor_assign_id?: number;
};

function fechaLocal(date = new Date()): string {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 19);
}
function fechaValida(control: AbstractControl) {
  if (!control.value) return null;
  const time = new Date(control.value).getTime();
  return Number.isFinite(time) && time <= Date.now() ? null : { fecha: true };
}
function idValido(id: unknown): id is number {
  return typeof id === 'number' && Number.isSafeInteger(id) && id > 0;
}
function nullable(text: string): string | null { return text.trim() || null; }
function adaptar(m: MascotaApi): MascotaFila {
  const { raza_id, perfil_tutor_id, administrador_id, ...rest } = m;
  // Seleccionar solo propiedades usadas; no conservar URLs firmadas de fotos.
  return { id: rest.id, nombre: rest.nombre, sexo: rest.sexo, estado: rest.estado,
    fecha_nacimiento: rest.fecha_nacimiento, fecha_registro: rest.fecha_registro,
    color: rest.color, tamanio: rest.tamanio, ubicacion: rest.ubicacion, descripcion: rest.descripcion,
    raza: raza_id, perfil_tutor: perfil_tutor_id, administrador: administrador_id,
    especie_id: rest.especie_id, especie_nombre: rest.especie_nombre, raza_nombre: rest.raza_nombre,
    tutor_nombres: rest.tutor_nombres, tutor_apellidos: rest.tutor_apellidos, edad_meses: rest.edad_meses };
}

@Component({
  selector: 'app-snouty-mascotas', standalone: true,
  imports: [CommonModule, ReactiveFormsModule, TableModule, ButtonModule, InputTextModule,
    DialogModule, StepsModule, ToastModule, AutoCompleteModule],
  providers: [MessageService], templateUrl: './mascotas.html'
})
export class SnoutyMascotasPage implements OnInit {
  private readonly http = inject(HttpClient);
  private readonly fb = inject(FormBuilder);
  private readonly auth = inject(AuthService);
  private readonly msg = inject(MessageService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly api = environment.apiUrl;
  private readonly baseMascotas = `${this.api}/mascotas/`;

  mascotas: MascotaFila[] = [];
  especies: Especie[] = [];
  razas: Raza[] = [];
  razasFiltradasPorEspecie: Raza[] = [];
  tutores: TutorOption[] = [];
  tutoresFiltrados: TutorOption[] = [];
  loading = false;
  loadingCatalogos = false;
  catalogosListos = false;
  saving = false;
  loadError = '';
  catalogError = '';
  dialogVisible = false;
  editingId: number | null = null;
  confirmVisible = false;
  mascotaToDelete: MascotaFila | null = null;
  desactivar = false;
  deleteError = '';
  activeStepIndex = 0;
  readonly stepItems = ['Datos básicos', 'Características', 'Ubicación', 'Confirmar'].map(label => ({ label }));
  readonly sexoOptions: { label: string; value: SexoMascota }[] = [{ label: 'Macho', value: 'M' }, { label: 'Hembra', value: 'F' }];
  readonly estadoOptions: { label: string; value: EstadoMascota }[] = [{ label: 'Disponible', value: 'DISPONIBLE' }, { label: 'Reservado', value: 'RESERVADO' }, { label: 'Inactivo', value: 'INACTIVO' }];
  readonly form = this.fb.group({
    nombre: this.fb.nonNullable.control('', [Validators.required, Validators.maxLength(100), Validators.pattern(/\S/)]),
    sexo: this.fb.nonNullable.control<SexoMascota>('M', Validators.required),
    estado: this.fb.nonNullable.control<EstadoMascota>('DISPONIBLE', Validators.required),
    fecha_registro: this.fb.nonNullable.control(fechaLocal(), [Validators.required, fechaValida]),
    fecha_nacimiento: this.fb.nonNullable.control('', fechaValida),
    especie: this.fb.control<number | null>(null, Validators.required),
    raza: this.fb.control<number | null>(null, Validators.required),
    tutor: this.fb.control<TutorOption | null>(null, Validators.required),
    color: this.fb.nonNullable.control('', Validators.maxLength(50)),
    tamanio: this.fb.nonNullable.control('', Validators.maxLength(50)),
    ubicacion: this.fb.nonNullable.control('', Validators.maxLength(255)),
    descripcion: this.fb.nonNullable.control('')
  });
  get isAdminUser(): boolean { return this.auth.hasRole(['ADMIN']); }
  get isTutor(): boolean { return this.auth.hasRole(['TUTOR']); }
  get canRead(): boolean { return this.auth.hasRole(['ADMIN', 'TUTOR', 'ADOPTANTE']); }
  get busy(): boolean { return this.saving || this.loading || this.loadingCatalogos; }
  get canCreate(): boolean { return this.isAdminUser && this.catalogosListos && !this.busy; }

  ngOnInit(): void {
    this.form.controls.especie.valueChanges.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(id => {
      this.filtrarRazasPorEspecie(id);
      if (!this.razasFiltradasPorEspecie.some(r => r.id === this.form.controls.raza.value)) this.form.controls.raza.setValue(null);
    });
    this.loadMascotas();
    if (this.isAdminUser) this.loadCatalogos();
  }
  loadMascotas(): void {
    if (!this.canRead || this.loading) return;
    this.loading = true; this.loadError = '';
    this.http.get<MascotaApi[]>(this.baseMascotas).pipe(takeUntilDestroyed(this.destroyRef), finalize(() => this.loading = false)).subscribe({
      next: data => { this.mascotas = this.canRead ? data.map(adaptar) : []; },
      error: (err: HttpErrorResponse) => { this.mascotas = []; this.loadError = this.errorHttp(err, 'No se pudo cargar la lista de mascotas.'); }
    });
  }
  loadCatalogos(): void {
    if (!this.isAdminUser || this.loadingCatalogos || this.saving) return;
    this.loadingCatalogos = true; this.catalogosListos = false; this.catalogError = '';
    forkJoin({ especies: this.http.get<Especie[]>(`${this.api}/especies/`), razas: this.http.get<RazaApi[]>(`${this.api}/razas/`), tutores: this.http.get<TutorApi[]>(`${this.api}/perfiles-tutor/`) })
      .pipe(takeUntilDestroyed(this.destroyRef), finalize(() => this.loadingCatalogos = false)).subscribe({
        next: ({ especies, razas, tutores }) => {
          if (!this.isAdminUser) return;
          this.especies = especies;
          this.razas = razas.map(r => ({ id: r.id, nombre: r.nombre, especie: r.especie_id }));
          this.tutores = tutores.map(t => ({ id: t.id, label: `${t.user.perfil_usuario.nombres} ${t.user.perfil_usuario.apellidos}`.trim() || t.user.email || `Tutor #${t.id}` }));
          this.tutoresFiltrados = [...this.tutores]; this.catalogosListos = true;
        },
        error: (err: HttpErrorResponse) => { this.catalogError = this.errorHttp(err, 'No se pudieron cargar los catálogos.'); }
      });
  }
  filtrarRazasPorEspecie(id: number | null): void { this.razasFiltradasPorEspecie = this.razas.filter(r => r.especie === id); }
  onTutorComplete(event: { query: string }): void { const q = event.query.trim().toLowerCase(); this.tutoresFiltrados = this.tutores.filter(t => t.label.toLowerCase().includes(q)); }
  clearTutor(): void { if (!this.saving) this.form.controls.tutor.setValue(null); }
  getTutorSeleccionadoLabel(): string { return this.form.controls.tutor.value?.label || '-'; }
  nombreEspecie(id: number | null): string { return this.especies.find(e => e.id === id)?.nombre || '-'; }
  nombreRaza(id: number | null): string { return this.razas.find(r => r.id === id)?.nombre || '-'; }
  tutorLabel(row: MascotaFila): string { return `${row.tutor_nombres} ${row.tutor_apellidos}`.trim() || '-'; }
  edadLabel(row: MascotaFila): string {
    const m = row.edad_meses;
    if (m === null || m === undefined) return '-';
    return m < 12 ? `${m} mes(es)` : `${Math.floor(m / 12)} año(s)${m % 12 ? ` y ${m % 12} mes(es)` : ''}`;
  }
  private known(row: Mascota): boolean { return idValido(row.id) && this.mascotas.some(m => m.id === row.id); }
  canEdit(row: Mascota): boolean { return this.isAdminUser && this.catalogosListos && this.known(row) && !this.busy; }
  canDelete(row: Mascota): boolean { return this.isAdminUser && this.known(row) && !this.busy; }
  canDeactivate(row: Mascota): boolean { return this.isTutor && row.estado === 'DISPONIBLE' && this.known(row) && !this.busy; }
  openNew(): void {
    if (!this.canCreate || this.dialogVisible || this.confirmVisible) return;
    this.editingId = null; this.activeStepIndex = 0;
    this.form.reset({ nombre: '', sexo: 'M', estado: 'DISPONIBLE', fecha_registro: fechaLocal(), fecha_nacimiento: '', especie: null, raza: null, tutor: null, color: '', tamanio: '', ubicacion: '', descripcion: '' });
    this.tutoresFiltrados = [...this.tutores]; this.dialogVisible = true;
  }
  edit(row: MascotaFila): void {
    if (!this.canEdit(row) || this.dialogVisible || this.confirmVisible) return;
    this.editingId = row.id; this.activeStepIndex = 0;
    this.form.reset({ nombre: row.nombre, sexo: row.sexo, estado: row.estado, fecha_registro: fechaLocal(new Date(row.fecha_registro)), fecha_nacimiento: row.fecha_nacimiento || '', especie: row.especie_id, raza: row.raza, tutor: this.tutores.find(t => t.id === row.perfil_tutor) || null, color: row.color || '', tamanio: row.tamanio || '', ubicacion: row.ubicacion || '', descripcion: row.descripcion || '' }, { emitEvent: false });
    this.filtrarRazasPorEspecie(row.especie_id); this.tutoresFiltrados = [...this.tutores]; this.dialogVisible = true;
  }
  closeDialog(): void { if (!this.saving) this.dialogVisible = false; }
  private validarPaso(index: number): boolean {
    const fields = index === 0 ? ['nombre','sexo','estado','fecha_registro','fecha_nacimiento','especie','raza','tutor'] : index === 1 ? ['color','tamanio','descripcion'] : ['ubicacion'];
    fields.forEach(f => this.form.get(f)?.markAsTouched());
    if (fields.some(f => this.form.get(f)?.invalid)) return false;
    if (index === 0) {
      const v = this.form.getRawValue();
      if (!idValido(v.raza) || !this.razas.some(r => r.id === v.raza && r.especie === v.especie) || !v.tutor || !this.tutores.some(t => t.id === v.tutor?.id)) return false;
      if (v.fecha_nacimiento && v.fecha_nacimiento > v.fecha_registro.slice(0, 10)) { this.form.controls.fecha_nacimiento.setErrors({ ordenFecha: true }); return false; }
    }
    return true;
  }
  goStep(index: number): void {
    if (this.saving || !Number.isInteger(index) || index < 0 || index > 3) return;
    for (let i = this.activeStepIndex; i < index; i++) if (!this.validarPaso(i)) { this.activeStepIndex = i; this.toast('warn', 'Revisa los datos', 'Completa correctamente los campos del paso.'); return; }
    this.activeStepIndex = index;
  }
  prevStep(): void { this.goStep(this.activeStepIndex - 1); }
  nextStep(): void { this.goStep(this.activeStepIndex + 1); }
  save(): void {
    if (!this.isAdminUser || this.busy || !this.dialogVisible || this.activeStepIndex !== 3) return;
    this.form.controls.nombre.setValue(this.form.controls.nombre.value.trim().replace(/\s+/g, ' '));
    this.form.controls.fecha_nacimiento.updateValueAndValidity();
    for (let i = 0; i < 3; i++) if (!this.validarPaso(i)) { this.activeStepIndex = i; this.toast('warn', 'Datos inválidos', 'Revisa los campos del formulario.'); return; }
    const v = this.form.getRawValue();
    const id = this.editingId;
    if (!idValido(v.raza) || !v.tutor || !idValido(v.tutor.id) || (id !== null && !this.mascotas.some(m => m.id === id))) return;
    const payload: MascotaPayload = { nombre: v.nombre, sexo: v.sexo, estado: v.estado, fecha_nacimiento: nullable(v.fecha_nacimiento), fecha_registro: new Date(v.fecha_registro).toISOString(), raza_id: v.raza, color: nullable(v.color), tamanio: nullable(v.tamanio), ubicacion: nullable(v.ubicacion), descripcion: nullable(v.descripcion) };
    if (id === null || this.mascotas.find(m => m.id === id)?.perfil_tutor !== v.tutor.id) payload.perfil_tutor_assign_id = v.tutor.id;
    this.saving = true; this.form.disable({ emitEvent: false });
    const request = id === null ? this.http.post<MascotaApi>(this.baseMascotas, payload) : this.http.patch<MascotaApi>(`${this.baseMascotas}${id}/`, payload);
    request.pipe(takeUntilDestroyed(this.destroyRef), finalize(() => { this.saving = false; this.form.enable({ emitEvent: false }); })).subscribe({
      next: () => { this.dialogVisible = false; this.toast('success', 'Guardado', 'Mascota guardada correctamente.'); this.loadMascotas(); },
      error: (err: HttpErrorResponse) => this.toast('error', 'No se pudo guardar', this.errorHttp(err, 'Verifica los datos, el nombre único y las restricciones de adopción.'))
    });
  }
  openDeleteConfirm(row: MascotaFila): void { if (this.canDelete(row)) this.openConfirm(row, false); }
  openDeactivateConfirm(row: MascotaFila): void { if (this.canDeactivate(row)) this.openConfirm(row, true); }
  private openConfirm(row: MascotaFila, desactivar: boolean): void {
    if (this.dialogVisible || this.confirmVisible) return;
    this.mascotaToDelete = row; this.desactivar = desactivar; this.deleteError = ''; this.confirmVisible = true;
  }
  cancelDelete(): void { if (!this.saving) { this.confirmVisible = false; this.mascotaToDelete = null; this.deleteError = ''; } }
  confirmDelete(): void {
    const row = this.mascotaToDelete;
    if (!row || !this.confirmVisible || this.busy || !(this.desactivar ? this.canDeactivate(row) : this.canDelete(row))) return;
    const desactivar = this.desactivar;
    this.saving = true; this.deleteError = '';
    const url = `${this.baseMascotas}${row.id}/`;
    const request: Observable<unknown> = desactivar ? this.http.patch<MascotaApi>(url, { estado: 'INACTIVO' }) : this.http.delete<void>(url);
    request.pipe(takeUntilDestroyed(this.destroyRef), finalize(() => this.saving = false)).subscribe({
      next: () => { this.confirmVisible = false; this.mascotaToDelete = null; this.toast('success', 'Operación realizada', desactivar ? 'Mascota desactivada.' : 'Mascota eliminada.'); this.loadMascotas(); },
      error: (err: HttpErrorResponse) => { this.deleteError = this.errorHttp(err, 'Operación rechazada. Verifica las solicitudes y los registros asociados.'); }
    });
  }
  isInvalid(name: string): boolean { const c = this.form.get(name); return !!c && c.invalid && (c.touched || c.dirty); }
  errorText(name: string): string {
    const e = this.form.get(name)?.errors;
    if (e?.['required'] || e?.['pattern']) return 'Campo obligatorio.';
    if (e?.['maxlength']) return `Máximo ${e['maxlength'].requiredLength} caracteres.`;
    if (e?.['ordenFecha']) return 'El nacimiento no puede ser posterior al registro.';
    if (e?.['fecha']) return 'Fecha inválida o futura.';
    return 'Campo inválido.';
  }
  private errorHttp(err: HttpErrorResponse, fallback: string): string {
    switch (err.status) { case 0: return 'No se pudo conectar al servidor.'; case 401: return 'La sesión expiró o no es válida.'; case 403: return 'No tienes autorización.'; case 404: return 'Registro no disponible.'; case 429: return 'Demasiadas solicitudes.'; default: return err.status >= 500 ? 'Error interno del servidor.' : fallback; }
  }
  private toast(severity: 'success' | 'warn' | 'error', summary: string, detail: string): void { this.msg.add({ severity, summary, detail, life: 3500 }); }
}
