import { Component, DestroyRef, OnInit, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { FormControl, FormGroup, ReactiveFormsModule, ValidatorFn, Validators } from '@angular/forms';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { finalize, forkJoin } from 'rxjs';
import { AutoCompleteModule } from 'primeng/autocomplete';
import { ButtonModule } from 'primeng/button';
import { CheckboxModule } from 'primeng/checkbox';
import { DialogModule } from 'primeng/dialog';
import { InputTextModule } from 'primeng/inputtext';
import { SelectModule } from 'primeng/select';
import { StepsModule } from 'primeng/steps';
import { TableModule } from 'primeng/table';
import { ToastModule } from 'primeng/toast';
import { MessageService } from 'primeng/api';
import { AuthService } from '../../auth/services/auth.service';
import { environment } from '../../../../environments/environment';
import { CartillaMedica, Mascota, ActitudClinica, CondicionCorporal, EstadoDeshidratacion } from '../../../models/snouty.models';

type MascotaResumen = Pick<Mascota, 'id' | 'nombre'> & { especie_nombre?: string; raza_nombre?: string };
// El serializer usa mascota_id; el modelo de dominio usa mascota.
type CartillaApi = Omit<CartillaMedica, 'mascota'> & { mascota_id: number; historial_medico_id?: number | null };
type CartillaPayload = Omit<CartillaApi, 'id' | 'historial_medico_id'>;
type Option<T> = { label: string; value: T };
const toDomain = ({ mascota_id, historial_medico_id: _historial, ...data }: CartillaApi): CartillaMedica => ({ ...data, mascota: mascota_id });
const textOrNull = (value: string | null): string | null => value?.trim() || null;
const decimalValidator = (min: number, max: number, places: number): ValidatorFn => control => {
  const value = control.value;
  if (value == null || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max) return { range: { min, max } };
  if (Math.abs(n * 10 ** places - Math.round(n * 10 ** places)) > 1e-7) return { precision: places };
  return null;
};
const decimalOrNull = (value: number | null, places: number): string | null => value == null ? null : value.toFixed(places);
const localDateTime = (date: Date): string => {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 19);
};
const validDate: ValidatorFn = control => {
  if (!control.value) return null;
  const date = new Date(control.value);
  if (!Number.isFinite(date.getTime())) return { date: true };
  return localDateTime(date).slice(0, 10) > localDateTime(new Date()).slice(0, 10) ? { future: true } : null;
};

@Component({
  selector: 'app-snouty-cartillas',
  standalone: true,
  imports: [CommonModule, ReactiveFormsModule, TableModule, ButtonModule, InputTextModule,
    DialogModule, SelectModule, CheckboxModule, AutoCompleteModule, StepsModule, ToastModule],
  providers: [MessageService],
  templateUrl: './cartillas.html',
  styles: [
    `
      /* ====== LOOK & FEEL (estilo como tu login: glass + limpio) ====== */
      .page-wrap {
        padding: 1rem;
      }
      .page-header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 1rem;
        margin-bottom: 1rem;
      }
      .title {
        display: flex;
        flex-direction: column;
        gap: 0.15rem;
      }
      .title h5 {
        margin: 0;
      }
      .title small {
        opacity: 0.8;
      }
      /* Dialog contenido “glass” */
      .glass {
        background: rgba(255, 255, 255, 0.10);
        border: 1px solid rgba(255, 255, 255, 0.18);
        border-radius: 16px;
        backdrop-filter: blur(12px);
        -webkit-backdrop-filter: blur(12px);
        padding: 1rem;
      }
      /* Form grid bonito */
      .form-grid {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 1rem;
      }
      .field {
        display: flex;
        flex-direction: column;
        gap: 0.35rem;
      }
      .field label {
        font-weight: 600;
      }
      .hint {
        font-size: 0.78rem;
        opacity: 0.85;
      }
      .err {
        font-size: 0.78rem;
      }
      .section-title {
        display: flex;
        align-items: center;
        justify-content: space-between;
        margin: 0.25rem 0 0.5rem;
      }
      .section-title h6 {
        margin: 0;
        font-size: 0.95rem;
      }
      /* Mucosas en grid */
      .mucosa-grid {
        display: grid;
        grid-template-columns: repeat(2, 1fr);
        gap: 0.75rem;
      }
      .step-actions {
        display: flex;
        justify-content: space-between;
        gap: 0.5rem;
        margin-top: 1rem;
      }
      .step-actions.right {
        justify-content: flex-end;
      }
      @media (max-width: 900px) {
        .form-grid {
          grid-template-columns: 1fr;
        }
        .mucosa-grid {
          grid-template-columns: 1fr;
        }
      }
    `,
  ],

})
export class SnoutyCartillasPage implements OnInit {
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthService);
  private readonly messages = inject(MessageService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly api = environment.apiUrl.replace(/\/+$/, '');
  private readonly baseCartillas = `${this.api}/cartillas-medicas/`;
  private readonly baseMascotas = `${this.api}/mascotas/`;
  get isAdmin(): boolean { return this.auth.hasRole(['ADMIN']); }

  cartillas: CartillaMedica[] = [];
  mascotas: MascotaResumen[] = [];
  mascotaSuggestions: MascotaResumen[] = [];
  loading = false;
  loaded = false;
  saving = false;
  dialogVisible = false;
  readOnlyMode = false;
  stepIndex = 0;
  private editing: CartillaMedica | null = null;
  get editingId(): number | null { return this.editing?.id ?? null; }
  readonly steps = [{ label: 'Datos básicos' }, { label: 'Estado clínico' }, { label: 'Mucosas y notas' }];
  readonly actitudOptions: Option<ActitudClinica>[] = [
    { label: 'Asténico', value: 'ASTENICO' }, { label: 'Apoplético', value: 'APOPLETICO' }, { label: 'Linfático', value: 'LINFATICO' }];
  readonly condicionOptions: Option<CondicionCorporal>[] = [
    { label: 'Obeso', value: 'OBESO' }, { label: 'Normal', value: 'NORMAL' }, { label: 'Delgado', value: 'DELGADO' }, { label: 'Caquéctico', value: 'CAQUECTICO' }];
  readonly deshidratacionOptions: Option<EstadoDeshidratacion>[] = [
    { label: 'Normal', value: 'NORMAL' }, { label: 'Al 5%', value: '5' }, { label: 'Al 6-7%', value: '6-7' }, { label: 'Al 8-9%', value: '8-9' }, { label: '10% o más', value: '10+' }];
  readonly mucosaEstadoOptions = [{ label: 'Normal', value: 'Normal' }, { label: 'Anormal', value: 'Anormal' }];
  readonly mucosas = [
    { key: 'mucosa_oral_conjuntival', label: 'Oral / conjuntival' }, { key: 'mucosa_piel', label: 'Piel' },
    { key: 'mucosa_intima', label: 'Íntima' }, { key: 'mucosa_rectal', label: 'Rectal' },
    { key: 'mucosa_ojos', label: 'Ojos' }, { key: 'mucosa_nodulos', label: 'Nódulos' },
  ] as const;
  readonly form = new FormGroup({
    mascota: new FormControl<MascotaResumen | null>(null, Validators.required),
    fecha: new FormControl('', { nonNullable: true, validators: [Validators.required, validDate] }),
    peso_kg: new FormControl<number | null>(null, decimalValidator(0, 999.99, 2)),
    esterilizado: new FormControl(false, { nonNullable: true }),
    actitud: new FormControl<ActitudClinica | null>(null),
    condicion_corporal: new FormControl<CondicionCorporal | null>(null),
    estado_deshidratacion: new FormControl<EstadoDeshidratacion | null>(null),
    temperatura_c: new FormControl<number | null>(null, decimalValidator(-999.9, 999.9, 1)),
    frec_cardiaca_lpm: new FormControl<number | null>(null, decimalValidator(0, 65535, 0)),
    frec_respiratoria_rpm: new FormControl<number | null>(null, decimalValidator(0, 65535, 0)),
    enfermedades_anteriores: new FormControl<string | null>(null),
    alergias: new FormControl<string | null>(null),
    mucosa_oral_conjuntival: new FormControl<string | null>(null, Validators.maxLength(50)),
    mucosa_piel: new FormControl<string | null>(null, Validators.maxLength(50)),
    mucosa_intima: new FormControl<string | null>(null, Validators.maxLength(50)),
    mucosa_rectal: new FormControl<string | null>(null, Validators.maxLength(50)),
    mucosa_ojos: new FormControl<string | null>(null, Validators.maxLength(50)),
    mucosa_nodulos: new FormControl<string | null>(null, Validators.maxLength(50)),
    locomocion: new FormControl<string | null>(null, Validators.maxLength(50)),
  });

  ngOnInit(): void { this.loadData(); }
  loadData(): void {
    if (this.loading) return;
    this.loading = true;
    forkJoin({ mascotas: this.http.get<MascotaResumen[]>(this.baseMascotas), cartillas: this.http.get<CartillaApi[]>(this.baseCartillas) })
      .pipe(takeUntilDestroyed(this.destroyRef), finalize(() => this.loading = false))
      .subscribe({ next: ({ mascotas, cartillas }) => {
        this.mascotas = mascotas.map(({ id, nombre, especie_nombre, raza_nombre }) => ({ id, nombre, especie_nombre, raza_nombre }));
        this.cartillas = cartillas.map(toDomain);
        this.loaded = true;
      }, error: (error: unknown) => this.showError(error, 'No se pudieron cargar las cartillas.') });
  }
  nombreMascota(id: number): string { return this.mascotas.find(m => m.id === id)?.nombre ?? `Mascota #${id}`; }
  private availableMascotas(): MascotaResumen[] {
    const occupied = new Set(this.cartillas.map(c => c.mascota));
    return this.mascotas.filter(m => !occupied.has(m.id));
  }
  filterMascotas(event: { query: string }): void {
    const query = event.query.trim().toLocaleLowerCase();
    this.mascotaSuggestions = this.availableMascotas().filter(m => m.nombre.toLocaleLowerCase().includes(query));
  }
  openNew(): void {
    if (!this.isAdmin || !this.loaded || this.loading || this.saving) return;
    this.editing = null;
    this.readOnlyMode = false;
    this.form.enable();
    this.form.reset({ fecha: localDateTime(new Date()), esterilizado: false });
    this.mascotaSuggestions = this.availableMascotas();
    this.stepIndex = 0;
    this.dialogVisible = true;
  }
  view(row: CartillaMedica): void { this.edit(row, true); }
  edit(row: CartillaMedica, readOnlyMode = false): void {
    if (this.saving || (!readOnlyMode && !this.isAdmin)) return;
    this.editing = row;
    this.readOnlyMode = readOnlyMode;
    this.form.enable();
    const { id: _id, mascota, fecha, peso_kg, temperatura_c, ...clinical } = row;
    this.form.reset({ ...clinical, mascota: { id: mascota, nombre: this.nombreMascota(mascota) },
      fecha: localDateTime(new Date(fecha)), peso_kg: peso_kg == null ? null : Number(peso_kg),
      temperatura_c: temperatura_c == null ? null : Number(temperatura_c) });
    this.form.controls.mascota.disable();
    if (readOnlyMode) this.form.disable();
    this.stepIndex = 0;
    this.dialogVisible = true;
  }
  closeDialog(): void { if (!this.saving) this.dialogVisible = false; }
  isInvalid(name: string): boolean { const control = this.form.get(name); return !!control && control.invalid && control.touched; }
  errMsg(name: string): string {
    const e = this.form.get(name)?.errors;
    if (!e) return '';
    if (e['required']) return 'Este campo es obligatorio.';
    if (e['maxlength']) return `Máximo ${e['maxlength'].requiredLength} caracteres.`;
    if (e['range']) return `Debe estar entre ${e['range'].min} y ${e['range'].max}.`;
    if (e['precision'] !== undefined) return `Máximo ${e['precision']} decimales.`;
    if (e['future']) return 'La fecha no puede ser futura.';
    if (e['date']) return 'Fecha inválida.';
    return 'Campo inválido.';
  }
  private selectedMascota(): number | null {
    if (this.editing) return this.editing.mascota;
    const selected = this.form.controls.mascota.value;
    return selected && this.availableMascotas().some(m => m.id === selected.id) ? selected.id : null;
  }
  goNext(): void {
    if (this.saving) return;
    if (this.readOnlyMode) { this.stepIndex = Math.min(this.stepIndex + 1, 2); return; }
    const fields = this.stepIndex === 0 ? ['mascota', 'fecha', 'peso_kg'] : ['temperatura_c', 'frec_cardiaca_lpm', 'frec_respiratoria_rpm'];
    fields.forEach(name => this.form.get(name)?.markAsTouched());
    if (fields.some(name => this.form.get(name)?.invalid) || (this.stepIndex === 0 && !this.selectedMascota())) {
      this.messages.add({ severity: 'warn', summary: 'Revisa los datos', detail: 'Completa los campos válidos y selecciona una mascota sin cartilla.' }); return;
    }
    this.stepIndex = Math.min(this.stepIndex + 1, 2);
  }
  goBack(): void { if (this.saving) return; this.stepIndex = Math.max(this.stepIndex - 1, 0); }
  save(): void {
    if (!this.isAdmin || this.readOnlyMode || this.saving) return;
    this.form.markAllAsTouched();
    const mascota = this.selectedMascota();
    if (this.form.invalid || mascota === null) {
      if (mascota === null || ['mascota', 'fecha', 'peso_kg'].some(name => this.form.get(name)?.invalid)) this.stepIndex = 0;
      else if (['temperatura_c', 'frec_cardiaca_lpm', 'frec_respiratoria_rpm'].some(name => this.form.get(name)?.invalid)) this.stepIndex = 1;
      else this.stepIndex = 2;
      this.messages.add({ severity: 'warn', summary: 'Formulario inválido', detail: 'Revisa los campos y la mascota seleccionada.' }); return;
    }
    const { mascota: _selection, fecha, peso_kg, temperatura_c, ...clinical } = this.form.getRawValue();
    const previous = this.editing;
    const date = previous && fecha === localDateTime(new Date(previous.fecha)) ? previous.fecha : new Date(fecha).toISOString();
    if (previous && Date.parse(date) < Date.parse(previous.fecha)) {
      this.messages.add({ severity: 'warn', summary: 'Fecha inválida', detail: 'No puede ser anterior a la última evaluación.' }); return;
    }
    const payload: CartillaPayload = { ...clinical, mascota_id: mascota, fecha: date,
      peso_kg: decimalOrNull(peso_kg, 2), temperatura_c: decimalOrNull(temperatura_c, 1),
      enfermedades_anteriores: textOrNull(clinical.enfermedades_anteriores), alergias: textOrNull(clinical.alergias),
      locomocion: textOrNull(clinical.locomocion), mucosa_oral_conjuntival: textOrNull(clinical.mucosa_oral_conjuntival),
      mucosa_piel: textOrNull(clinical.mucosa_piel), mucosa_intima: textOrNull(clinical.mucosa_intima),
      mucosa_rectal: textOrNull(clinical.mucosa_rectal), mucosa_ojos: textOrNull(clinical.mucosa_ojos), mucosa_nodulos: textOrNull(clinical.mucosa_nodulos) };
    this.saving = true;
    this.form.disable();
    const request = previous ? this.http.put<CartillaApi>(`${this.baseCartillas}${previous.id}/`, payload) : this.http.post<CartillaApi>(this.baseCartillas, payload);
    request.pipe(takeUntilDestroyed(this.destroyRef), finalize(() => {
      this.saving = false;
      if (!this.readOnlyMode) {
        this.form.enable();
        if (this.editing) this.form.controls.mascota.disable();
      }
    })).subscribe({
      next: data => {
        const row = toDomain(data);
        this.cartillas = previous ? this.cartillas.map(c => c.id === row.id ? row : c) : [row, ...this.cartillas];
        this.dialogVisible = false;
        this.messages.add({ severity: 'success', summary: 'Éxito', detail: previous ? 'Cartilla actualizada correctamente.' : 'Cartilla registrada correctamente.' });
      }, error: (error: unknown) => this.showError(error, 'No se pudo guardar la cartilla.') });
  }
  private showError(error: unknown, fallback: string): void {
    const detail = error instanceof HttpErrorResponse && error.status === 401 ? 'Inicia sesión nuevamente.' :
      error instanceof HttpErrorResponse && error.status === 403 ? 'No tienes permiso para esta operación.' : fallback;
    this.messages.add({ severity: 'error', summary: 'Error', detail });
  }
}
