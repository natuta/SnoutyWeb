import {
  Component,
  OnInit,
  DestroyRef,
  inject
} from '@angular/core';

import { CommonModule } from '@angular/common';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';

import {
  FormControl,
  FormRecord,
  ReactiveFormsModule,
  ValidatorFn,
  Validators
} from '@angular/forms';

import { takeUntilDestroyed } from '@angular/core/rxjs-interop';

import {
  Observable,
  forkJoin,
  finalize,
  switchMap,
  map,
  of
} from 'rxjs';

import { TableModule } from 'primeng/table';
import { ButtonModule } from 'primeng/button';
import { InputTextModule } from 'primeng/inputtext';
import { DialogModule } from 'primeng/dialog';
import { SelectModule } from 'primeng/select';

import {
  Vacuna,
  Especie,
  EsquemaVacunacion,
  DetalleEsquema,
  EsquemaMascota,
  HistorialVacunacion
} from '../../../models/snouty.models';

import { AuthService } from '../../auth/services/auth.service';
import { environment } from '../../../../environments/environment';

type Modulo =
  | 'vacunas'
  | 'esquemas'
  | 'detalles'
  | 'asignaciones'
  | 'historial';

type Recurso = Modulo | 'mascotas' | 'especies';

type Valor = string | number | null;

type Registro = { id: number } & Partial<
  Vacuna &
  Especie &
  EsquemaVacunacion &
  DetalleEsquema &
  EsquemaMascota &
  HistorialVacunacion
> & {
  especie_id?: number;
  especie_nombre?: string;
  vacuna_nombre?: string;
};

type CampoClave = Exclude<
  keyof Registro,
  'id' | 'url' | 'especie_id' | 'especie_nombre'
>;

interface Campo {
  clave: CampoClave;
  etiqueta: string;
  tipo: 'text' | 'number' | 'date' | 'select' | 'textarea';
  requerido?: boolean;
  origen?: Recurso;
  min?: number;
  max?: number;
  maxLength?: number;
  inmutable?: boolean;
}

interface ModuloConfig {
  titulo: string;
  etiqueta: string;
  icono: string;
  campos: Campo[];
  dependencias: Recurso[];
}

interface ApiPage<T> {
  results: T[];
  next: string | null;
}

const CONFIG: Record<Modulo, ModuloConfig> = {

  vacunas: {
    titulo: 'Catálogo de vacunas',
    etiqueta: '1. Catálogo',
    icono: 'pi pi-list',
    dependencias: [],
    campos: [
      {
        clave: 'nombre',
        etiqueta: 'Nombre de la vacuna',
        tipo: 'text',
        requerido: true,
        maxLength: 100
      }
    ]
  },

  esquemas: {
    titulo: 'Esquemas de vacunación',
    etiqueta: '2. Planes',
    icono: 'pi pi-calendar',
    dependencias: ['especies'],
    campos: [
      {
        clave: 'nombre',
        etiqueta: 'Nombre del esquema',
        tipo: 'text',
        requerido: true,
        maxLength: 100
      },
      {
        clave: 'especie',
        etiqueta: 'Especie',
        tipo: 'select',
        origen: 'especies',
        requerido: true
      }
    ]
  },

  detalles: {
    titulo: 'Dosis e intervalos',
    etiqueta: '3. Dosis programadas',
    icono: 'pi pi-sliders-h',
    dependencias: ['esquemas', 'vacunas'],
    campos: [
      {
        clave: 'esquema_vacunacion',
        etiqueta: 'Esquema',
        tipo: 'select',
        origen: 'esquemas',
        requerido: true
      },
      {
        clave: 'vacuna',
        etiqueta: 'Vacuna',
        tipo: 'select',
        origen: 'vacunas',
        requerido: true
      },
      {
        clave: 'nro_dosis',
        etiqueta: 'Número de dosis dentro del plan',
        tipo: 'number',
        requerido: true,
        min: 1,
        max: 32767
      },
      {
        clave: 'edad_min_sem',
        etiqueta: 'Edad mínima (semanas)',
        tipo: 'number',
        requerido: true,
        min: 0,
        max: 32767
      },
      {
        clave: 'intervalo_min_dias',
        etiqueta: 'Intervalo mínimo (días)',
        tipo: 'number',
        requerido: true,
        min: 0,
        max: 32767
      }
    ]
  },

  asignaciones: {
    titulo: 'Esquemas asignados a mascotas',
    etiqueta: '4. Asignar plan',
    icono: 'pi pi-heart',
    dependencias: [
      'mascotas',
      'esquemas',
      'detalles',
      'especies'
    ],
    campos: [
      {
        clave: 'mascota',
        etiqueta: 'Mascota',
        tipo: 'select',
        origen: 'mascotas',
        requerido: true,
        inmutable: true
      },
      {
        clave: 'esquema_vacunacion',
        etiqueta: 'Esquema de vacunación',
        tipo: 'select',
        origen: 'esquemas',
        requerido: true
      },
      {
        clave: 'fecha_inicio',
        etiqueta: 'Fecha de inicio',
        tipo: 'date',
        requerido: true
      },
      {
        clave: 'fecha_fin',
        etiqueta: 'Fecha de finalización (opcional)',
        tipo: 'date'
      }
    ]
  },

  historial: {
    titulo: 'Historial de vacunación',
    etiqueta: '5. Vacunas aplicadas',
    icono: 'pi pi-book',
    dependencias: [
      'mascotas',
      'vacunas',
      'esquemas',
      'asignaciones',
      'detalles'
    ],
    campos: [
      {
        clave: 'mascota',
        etiqueta: 'Mascota',
        tipo: 'select',
        origen: 'mascotas',
        requerido: true,
        inmutable: true
      },
      {
        clave: 'vacuna',
        etiqueta: 'Vacuna',
        tipo: 'select',
        origen: 'vacunas',
        requerido: true
      },
      {
        clave: 'esquema_mascota',
        etiqueta: 'Plan asignado (opcional)',
        tipo: 'select',
        origen: 'asignaciones'
      },
      {
        clave: 'detalle_esquema',
        etiqueta: 'Dosis programada (opcional)',
        tipo: 'select',
        origen: 'detalles'
      },
      {
        clave: 'fecha_aplicacion',
        etiqueta: 'Fecha de aplicación',
        tipo: 'date',
        requerido: true
      },
      {
        clave: 'observacion',
        etiqueta: 'Observación (opcional)',
        tipo: 'textarea'
      }
    ]
  }
};

@Component({
  selector: 'app-snouty-vacunas',
  standalone: true,

  imports: [
    CommonModule,
    ReactiveFormsModule,
    TableModule,
    ButtonModule,
    InputTextModule,
    DialogModule,
    SelectModule
  ],


  templateUrl: './vacunas.html',

  styles: [`
    .snouty-bg {
      min-height: calc(100vh - 2rem);
      padding: 2.25rem 1rem;
      background: #f6f8fb;
    }

    .snouty-wrap {
      max-width: 1200px;
      margin: 0 auto;
    }

    .glass {
      background: #fff;
      border: 1px solid #eef2f7;
      border-radius: 18px;
      box-shadow: 0 14px 40px rgba(16,24,40,.10);
      overflow: hidden;
    }

    .glass-header {
      padding: 1.25rem;
    }

    .glass-body {
      padding: 0 1.25rem 1.25rem;
    }

    .title {
      margin: 0;
      font-weight: 800;
      color: #111827;
    }

    .subtitle {
      margin: .35rem 0 0;
      color: #6b7280;
      font-size: .95rem;
    }

    .toolbar,
    .module-tabs,
    .actions-right {
      display: flex;
      gap: .75rem;
      align-items: center;
      flex-wrap: wrap;
    }

    .toolbar {
      justify-content: space-between;
      margin: 1rem 0;
    }

    .module-tabs {
      padding-bottom: 1rem;
      border-bottom: 1px solid #eef2f7;
    }

    .module-tab {
      padding: .7rem 1rem;
      border: 1px solid transparent;
      border-radius: 10px;
      background: #f3f4f6;
      color: #374151;
      font-weight: 600;
      cursor: pointer;
    }

    .module-tab.active {
      background: #efe7ff;
      color: #6d28d9;
      border-color: #ddd6fe;
    }

    .module-tab:disabled {
      opacity: .6;
      cursor: not-allowed;
    }

    .searchbox {
      display: flex;
      gap: .5rem;
      align-items: center;
      width: 100%;
      max-width: 520px;
    }

    .searchbox input {
      width: 100%;
    }

    .table-wrap {
      overflow-x: auto;
    }

    .form-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 1rem;
    }

    .field {
      display: flex;
      flex-direction: column;
      gap: .4rem;
    }

    .field label {
      font-weight: 700;
      color: #374151;
    }

    .field input,
    .field textarea {
      width: 100%;
    }

    .full-width {
      grid-column: 1 / -1;
    }

    .help {
      color: #6b7280;
      font-size: .85rem;
    }

    .p-error {
      color: #b42318;
      font-size: .85rem;
    }

    .error-box {
      padding: .85rem;
      margin-bottom: 1rem;
      border-radius: 10px;
      background: #fdecec;
      color: #991b1b;
    }

    .empty-msg {
      text-align: center;
      padding: 1.5rem;
      color: #6b7280;
    }

    .actions-right {
      justify-content: flex-end;
    }

    :host ::ng-deep .snouty-table th,
    :host ::ng-deep .snouty-table td {
      background: #fff;
      color: #111827;
      border-bottom: 1px solid #eef2f7;
    }

    :host ::ng-deep .snouty-table .p-paginator {
      background: #fff;
      justify-content: center;
    }

    .step-guide { padding: 1rem; margin: 1rem 0; border: 1px solid #dbeafe; background: #f0f7ff; border-radius: 12px; color: #1e3a5f; }
    .step-guide p { margin: .4rem 0 0; }
    .success-box { padding: .75rem; margin-bottom: 1rem; border-radius: 10px; background: #ecfdf5; color: #166534; }
    .field-note { line-height: 1.4; color: #475569; }
    .module-tab { text-align: left; }
    @media (max-width: 640px) {
      .form-grid {
        grid-template-columns: 1fr;
      }

      .snouty-bg {
        padding: 1rem .5rem;
      }

      .module-tab {
        flex: 1;
      }
    }
  `]
})
export class SnoutyVacunasPage implements OnInit {

  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthService);
  private readonly destroyRef = inject(DestroyRef);

  private readonly api =
    environment.apiUrl.replace(/\/+$/, '');

  private readonly endpoints: Record<Recurso, string> = {
    vacunas: 'vacunas',
    esquemas: 'esquemas-vacunacion',
    detalles: 'detalles-esquema',
    asignaciones: 'esquemas-mascota',
    historial: 'historiales-vacunacion',
    mascotas: 'mascotas',
    especies: 'especies'
  };

  readonly modulos = (
    Object.keys(CONFIG) as Modulo[]
  ).map(id => ({
    id,
    etiqueta: CONFIG[id].etiqueta,
    icono: CONFIG[id].icono
  }));

  readonly form =
    new FormRecord<FormControl<Valor>>({});

  private readonly datos =
    new Map<Recurso, Registro[]>();

  modulo: Modulo = 'vacunas';

  filas: Registro[] = [];
  filasFiltradas: Registro[] = [];

  opcionesCampos: Record<
    string,
    { id: number; nombre: string }[]
  > = {};

  loading = false;
  saving = false;
  loaded = false;

  dialogVisible = false;
  readOnlyMode = false;

  editingId: number | null = null;

  archivo: File | null = null;

  search = '';
  loadError = '';
  formError = '';
  notice = '';

  comprobanteDisponible = false;

  get isAdmin(): boolean {
    return this.auth.hasRole(['ADMIN']);
  }

  get canRead(): boolean {
    return this.auth.hasRole([
      'ADMIN',
      'TUTOR',
      'ADOPTANTE'
    ]);
  }

  get busy(): boolean {
    return this.loading || this.saving;
  }

  get config(): ModuloConfig {
    return CONFIG[this.modulo];
  }

  get dialogTitle(): string {
    if (this.readOnlyMode) {
      return this.isAdmin ? `Consultar - ${this.config.etiqueta}` : 'Detalle de vacunación';
    }

    return this.editingId === null
      ? `Nuevo registro - ${this.config.etiqueta}`
      : `Editar registro - ${this.config.etiqueta}`;
  }

  get maxFecha(): string {
    const fecha = new Date();

    return new Date(
      fecha.getTime() -
      fecha.getTimezoneOffset() * 60000
    ).toISOString().slice(0, 10);
  }

  ngOnInit(): void {
    if (!this.isAdmin) this.modulo = 'historial';
    this.loadData();
  }

  private endpoint(recurso: Recurso): string {
    return `${this.api}/${this.endpoints[recurso]}/`;
  }

  private registros(recurso: Recurso): Registro[] {
    return this.datos.get(recurso) ?? [];
  }

  private validId(value: unknown): value is number {
    return typeof value === 'number' &&
      Number.isSafeInteger(value) &&
      value > 0;
  }

  private getAll(
    recurso: Recurso
  ): Observable<Registro[]> {

    const base = new URL(this.endpoint(recurso));
    const visitados = new Set<string>();

    const leer = (url: string): Observable<Registro[]> => {

      const parsed = new URL(url, base);

      if (
        parsed.origin !== base.origin ||
        parsed.pathname !== base.pathname ||
        parsed.username ||
        parsed.password ||
        visitados.has(parsed.href) ||
        visitados.size >= 10000
      ) {
        throw new Error('Paginación inválida.');
      }

      visitados.add(parsed.href);

      return this.http
        .get<Registro[] | ApiPage<Registro>>(parsed.href)
        .pipe(
          switchMap((response: Registro[] | ApiPage<Registro>) => {

            if (Array.isArray(response)) {
              return of(response);
            }

            if (
              !response ||
              !Array.isArray(response.results) ||
              (
                response.next !== null &&
                typeof response.next !== 'string'
              )
            ) {
              throw new Error('Respuesta inválida.');
            }

            return response.next
              ? leer(response.next).pipe(
                  map(resto => [
                    ...response.results,
                    ...resto
                  ])
                )
              : of(response.results);
          })
        );
    };

    return leer(base.href);
  }

  loadData(): void {

    if (
      !this.canRead ||
      this.busy ||
      this.dialogVisible
    ) {
      return;
    }

    this.loading = true;
    this.loaded = false;
    this.loadError = '';

    this.filas = [];
    this.filasFiltradas = [];
    this.datos.clear();

    if (!this.isAdmin) this.modulo = 'historial';

    const recursos = [
      ...new Set<Recurso>([
        this.modulo,
        ...this.config.dependencias
      ])
    ].filter(
      recurso => recurso !== 'especies' || this.isAdmin
    );

    const requests = recursos.map(recurso =>
      this.getAll(recurso).pipe(
        map(rows => ({ recurso, rows }))
      )
    );

    forkJoin(requests)
      .pipe(
        takeUntilDestroyed(this.destroyRef),
        finalize(() => {
          this.loading = false;
        })
      )
      .subscribe({

        next: resultados => {

          if (!this.canRead) return;

          for (const { recurso, rows } of resultados) {

            if (
              rows.some(
                row => !row || !this.validId(row.id)
              )
            ) {

              this.datos.clear();

              this.loadError =
                'La API devolvió registros inválidos.';

              return;
            }

            this.datos.set(recurso, rows);
          }

          this.filas = this.registros(this.modulo);
          this.filterRows(this.search);

          this.loaded = true;
        },

        error: (error: unknown) => {

          this.datos.clear();

          this.loadError = this.httpError(
            error,
            'No se pudieron consultar los registros.'
          );
        }
      });
  }

  changeModulo(modulo: Modulo): void {

    if (
      !this.isAdmin ||
      this.busy ||
      this.dialogVisible ||
      modulo === this.modulo
    ) {
      return;
    }

    this.notice = '';
    this.modulo = modulo;
    this.search = '';

    this.loadData();
  }

  filterRows(query: string): void {

    this.search = query;

    const text = query.trim().toLowerCase();

    this.filasFiltradas = !text
      ? this.filas
      : this.filas.filter(row =>
          String(row.id).includes(text) ||

          this.columnasTabla.some(campo =>
            this.displayValue(row, campo)
              .toLowerCase()
              .includes(text)
          )
        );
  }

  get columnasHistorial(): Campo[] {
    return CONFIG.historial.campos.filter(campo =>
      campo.clave === 'mascota' || campo.clave === 'vacuna' ||
      campo.clave === 'fecha_aplicacion' || campo.clave === 'observacion'
    );
  }

  get columnasTabla(): Campo[] {
    return this.isAdmin ? this.config.campos : this.columnasHistorial;
  }

  displayValue(
    row: Partial<Registro> | Record<string, Valor>,
    campo: Campo
  ): string {

    const value = row[campo.clave];

    if (campo.clave === 'vacuna' && 'vacuna_nombre' in row && row.vacuna_nombre) {
      return String(row.vacuna_nombre);
    }

    if (
      value === null ||
      value === undefined ||
      value === ''
    ) {
      return '-';
    }

    if (campo.origen && this.validId(value)) {
      return this.label(campo.origen, value);
    }

    return String(value);
  }

  private label(
    recurso: Recurso,
    id: number
  ): string {

    const row = this.registros(recurso).find(
      r => r.id === id
    );

    if (!row) {
      return `#${id}`;
    }

    if (recurso === 'asignaciones') {

      return `${
        this.label(
          'esquemas',
          row.esquema_vacunacion ?? 0
        )
      } - ${row.fecha_inicio ?? ''}`;
    }

    if (recurso === 'detalles') {

      return `${
        this.label(
          'vacunas',
          row.vacuna ?? 0
        )
      } - Dosis ${row.nro_dosis ?? 0}`;
    }

    return row.nombre ?? `#${id}`;
  }

  private controlValue(clave: CampoClave): Valor {
    return this.form.controls[clave]?.value ?? null;
  }

  private opciones(campo: Campo): {
    id: number;
    nombre: string;
  }[] {

    const origen = campo.origen;

    if (!origen) return [];

    let rows = this.registros(origen);

    if (
      campo.clave === 'esquema_vacunacion' &&
      this.modulo === 'asignaciones'
    ) {

      const mascota = this.registros('mascotas').find(
        m => m.id === this.controlValue('mascota')
      );

      rows = mascota ? this.planesCompatibles(mascota).filter(esquema =>
        this.cantidadDosis(esquema.id) > 0
      ) : [];
    }

    if (campo.clave === 'esquema_mascota') {

      rows = rows.filter(
        row =>
          row.mascota === this.controlValue('mascota')
      );
    }

    if (campo.clave === 'detalle_esquema') {

      const asignacion = this.registros('asignaciones').find(
        row =>
          row.id === this.controlValue('esquema_mascota')
      );

      rows = rows.filter(row =>

        asignacion &&

        row.esquema_vacunacion ===
          asignacion.esquema_vacunacion &&

        row.vacuna === this.controlValue('vacuna')
      );
    }

    return rows.map(row => ({
      id: row.id,
      nombre: this.modulo === 'asignaciones' && origen === 'esquemas'
        ? `${this.label(origen, row.id)} (${this.cantidadDosis(row.id)} dosis programadas)`
        : this.label(origen, row.id)
    }));
  }

  readonly instrucciones: Record<Modulo, string> = {
    vacunas: 'Registra una vez el nombre de cada vacuna. Aquí no se registra ninguna aplicación.',
    esquemas: 'Crea un plan reutilizable para una especie. Después configura sus dosis programadas.',
    detalles: 'Registra cada dosis prevista, aunque ninguna mascota haya sido vacunada todavía. El número indica el orden de la dosis, no la cantidad aplicada.',
    asignaciones: 'Selecciona una mascota y un plan compatible que tenga al menos una dosis programada. No se requieren vacunas aplicadas previamente.',
    historial: 'Registra únicamente vacunas realmente aplicadas. Puedes vincular una dosis de un plan o registrar una aplicación sin plan.'
  };

  get pasoActual(): number { return this.modulos.findIndex(m => m.id === this.modulo); }

  get accionNueva(): string {
    return { vacunas: 'Agregar vacuna', esquemas: 'Crear plan', detalles: 'Programar dosis', asignaciones: 'Asignar plan', historial: 'Registrar aplicación' }[this.modulo];
  }

  private cantidadDosis(id: number): number {
    return this.registros('detalles').filter(d => Number(d.esquema_vacunacion) === id).length;
  }

  private planesCompatibles(mascota: Registro): Registro[] {
    const especie = Number(mascota.especie_id);
    if (!this.validId(especie)) return [];
    return this.registros('esquemas').filter(e => Number(e.especie) === especie);
  }

  get especieMascota(): string {
    const m = this.registros('mascotas').find(r => r.id === this.controlValue('mascota'));
    return m ? m.especie_nombre || this.label('especies', m.especie_id ?? 0) : '';
  }

  ayudaCampo(campo: Campo): string {
    if (this.modulo === 'asignaciones' && campo.clave === 'esquema_vacunacion') {
      const m = this.registros('mascotas').find(r => r.id === this.controlValue('mascota'));
      if (!m) return 'Selecciona primero una mascota.';
      if (!this.validId(Number(m.especie_id))) return 'La API no informa una especie válida para esta mascota. Revisa su raza y especie.';
      const compatibles = this.planesCompatibles(m);
      if (!compatibles.length) return 'No hay planes para esta especie. Cierra el formulario y crea uno en el paso 2.';
      if (!compatibles.some(e => this.cantidadDosis(e.id) > 0)) return 'Los planes compatibles aún no tienen dosis programadas. Cierra el formulario y agrega una en el paso 3. No necesitas vacunar a la mascota.';
      return 'Selecciona un plan con dosis programadas. No es necesario que se hayan aplicado.';
    }
    if (this.modulo === 'detalles') {
      if (campo.clave === 'nro_dosis') return 'Ejemplo: 1 para la primera dosis, 2 para la segunda.';
      if (campo.clave === 'edad_min_sem') return 'Edad mínima prevista de la mascota, expresada en semanas.';
      if (campo.clave === 'intervalo_min_dias') return 'Días mínimos desde la dosis anterior de la misma vacuna. Para la primera dosis, normalmente 0.';
    }
    if (campo.clave === 'fecha_fin') return 'Déjala vacía si el plan continúa abierto.';
    if (campo.clave === 'esquema_mascota') return 'Opcional. Selecciona un plan de esta mascota si la aplicación corresponde a uno.';
    if (campo.clave === 'detalle_esquema') return 'Si corresponde, selecciona la dosis del plan para la vacuna elegida.';
    if (campo.clave === 'fecha_aplicacion') return 'Fecha real en que se aplicó la vacuna, no una fecha prevista.';
    if (campo.origen && !this.opcionesCampos[campo.clave]?.length) return 'No hay opciones disponibles. Revisa los registros del paso anterior.';
    return '';
  }

  private actualizarOpciones(): void {

    this.opcionesCampos = {};

    for (const campo of this.config.campos) {

      if (campo.tipo === 'select') {

        this.opcionesCampos[campo.clave] =
          this.opciones(campo);
      }
    }
  }

  private crearFormulario(row?: Registro): void {

    this.form.enable({ emitEvent: false });

    for (const clave of Object.keys(this.form.controls)) {
      this.form.removeControl(clave);
    }

    for (const campo of this.config.campos) {

      const validators: ValidatorFn[] = [];

      if (campo.requerido) {
        validators.push(Validators.required);
      }

      if (campo.tipo === 'text') {

        validators.push(
          Validators.pattern(/\S/),
          Validators.maxLength(campo.maxLength ?? 100)
        );
      }

      if (campo.tipo === 'number') {

        validators.push(
          Validators.min(campo.min ?? 0),
          Validators.max(campo.max ?? 32767),
          Validators.pattern(/^\d+$/)
        );
      }

      let value: Valor = row?.[campo.clave] ?? null;

      if (!row) {

        if (campo.tipo === 'number') {

          value = campo.min ?? 0;

        } else if (
          campo.tipo === 'date' &&
          campo.requerido
        ) {

          value = this.maxFecha;

        } else if (
          campo.tipo === 'text' ||
          campo.tipo === 'textarea'
        ) {

          value = '';
        }
      }

      const control = new FormControl<Valor>(
        value,
        validators
      );

      if (
        this.readOnlyMode ||
        (row && campo.inmutable)
      ) {

        control.disable({ emitEvent: false });
      }

      this.form.addControl(campo.clave, control);
    }

    this.archivo = null;
    this.formError = '';
    this.comprobanteDisponible = !!row?.url;

    this.actualizarOpciones();
  }

  openNew(): void {

    if (
      !this.isAdmin ||
      !this.loaded ||
      this.busy ||
      this.dialogVisible
    ) {
      return;
    }

    this.editingId = null;
    this.readOnlyMode = false;

    this.crearFormulario();

    this.dialogVisible = true;
  }

  openRecord(
    row: Registro,
    readOnly: boolean
  ): void {

    if (
      !this.canRead ||
      (!readOnly && !this.isAdmin) ||
      !this.loaded ||
      this.busy ||
      this.dialogVisible ||
      !this.validId(row.id)
    ) {
      return;
    }

    const registro = this.filas.find(
      r => r.id === row.id
    );

    if (!registro) return;

    this.editingId = registro.id;
    this.readOnlyMode = readOnly;

    this.crearFormulario(registro);

    this.dialogVisible = true;
  }

  closeDialog(): void {

    if (this.saving) return;

    this.dialogVisible = false;
    this.editingId = null;
    this.archivo = null;
    this.formError = '';
    this.comprobanteDisponible = false;
  }

  onFieldChange(clave: CampoClave): void {

    if (this.readOnlyMode || this.saving) {
      return;
    }

    const limpiar = (field: CampoClave): void => {
      this.form.controls[field]?.setValue(null);
    };

    if (clave === 'mascota') {

      limpiar('esquema_vacunacion');
      limpiar('esquema_mascota');
      limpiar('detalle_esquema');
    }

    if (
      clave === 'vacuna' ||
      clave === 'esquema_mascota'
    ) {

      limpiar('detalle_esquema');
    }

    this.actualizarOpciones();
  }

  onFileSelected(event: Event): void {

    if (
      !this.isAdmin ||
      this.readOnlyMode ||
      this.busy ||
      this.modulo !== 'historial'
    ) {
      return;
    }

    const input = event.target;

    if (!(input instanceof HTMLInputElement)) {
      return;
    }

    this.archivo = null;

    const file = input.files?.[0];

    if (!file) return;

    const tipos = [
      'image/jpeg',
      'image/png',
      'image/webp',
      'application/pdf'
    ];

    if (
      !tipos.includes(file.type) ||
      file.size <= 0 ||
      file.size > 5 * 1024 * 1024
    ) {

      input.value = '';

      this.formError =
        'Selecciona JPG, PNG, WebP o PDF de máximo 5 MB.';

      return;
    }

    this.formError = '';
    this.archivo = file;
  }

  private validDate(value: Valor): value is string {

    if (
      typeof value !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}$/.test(value)
    ) {
      return false;
    }

    const date = new Date(`${value}T00:00:00Z`);

    return Number.isFinite(date.getTime()) &&
      date.toISOString().slice(0, 10) === value;
  }

  private validateForm(): string {

    const raw = this.form.getRawValue();

    for (const campo of this.config.campos) {

      const value = raw[campo.clave];

      if (
        value === null ||
        value === undefined ||
        value === ''
      ) {

        if (campo.requerido) {
          return `${campo.etiqueta} es obligatorio.`;
        }

        continue;
      }

      if (campo.tipo === 'select') {

        if (
          !this.validId(value) ||

          !this.opcionesCampos[campo.clave]?.some(
            opcion => opcion.id === value
          )
        ) {

          return `${campo.etiqueta} no es válido.`;
        }
      }

      if (
        campo.tipo === 'number' &&

        (
          typeof value !== 'number' ||
          !Number.isSafeInteger(value) ||
          value < (campo.min ?? 0) ||
          value > (campo.max ?? 32767)
        )
      ) {

        return `${campo.etiqueta} contiene un número inválido.`;
      }

      if (
        campo.tipo === 'date' &&
        !this.validDate(value)
      ) {

        return `${campo.etiqueta} contiene una fecha inválida.`;
      }
    }

    const inicio = raw['fecha_inicio'];
    const fin = raw['fecha_fin'];
    const aplicacion = raw['fecha_aplicacion'];

    if (
      this.validDate(inicio) &&
      this.validDate(fin) &&
      fin < inicio
    ) {

      return 'La fecha final no puede ser anterior al inicio.';
    }

    if (
      this.validDate(aplicacion) &&
      aplicacion > this.maxFecha
    ) {

      return 'La fecha de aplicación no puede ser futura.';
    }

    return '';
  }

  private buildPayload():
    Record<string, Valor> | FormData {

    const raw = this.form.getRawValue();

    const payload: Record<string, Valor> = {};

    for (const campo of this.config.campos) {

      const control = this.form.controls[campo.clave];

      if (
        this.editingId !== null &&
        control.disabled
      ) {
        continue;
      }

      let value = raw[campo.clave] ?? null;

      if (typeof value === 'string') {

        value = value.trim();

        if (campo.tipo === 'text') {
          value = value.replace(/\s+/g, ' ');
        }

        if (!value && !campo.requerido) {
          value = null;
        }
      }

      payload[campo.clave] = value;
    }

    if (
      this.modulo !== 'historial' ||
      !this.archivo
    ) {

      return payload;
    }

    const data = new FormData();

    for (const [key, value] of Object.entries(payload)) {

      data.append(
        key,
        value === null ? '' : String(value)
      );
    }

    data.append(
      'archivo',
      this.archivo,
      this.archivo.name
    );

    return data;
  }

  save(): void {

    if (
      !this.isAdmin ||
      !this.loaded ||
      this.busy ||
      this.readOnlyMode ||
      !this.dialogVisible
    ) {
      return;
    }

    this.formError = '';

    const nombre = this.form.controls['nombre'];

    if (typeof nombre?.value === 'string') {

      nombre.setValue(
        nombre.value.trim().replace(/\s+/g, ' ')
      );
    }

    this.form.markAllAsTouched();

    if (this.form.invalid) {

      this.formError =
        'Revisa los campos del formulario.';

      return;
    }

    const validationError = this.validateForm();

    if (validationError) {

      this.formError = validationError;

      return;
    }

    const id = this.editingId;

    if (
      id !== null &&

      (
        !this.validId(id) ||
        !this.filas.some(row => row.id === id)
      )
    ) {

      this.formError =
        'El registro no está disponible.';

      return;
    }

    const payload = this.buildPayload();

    const endpoint = this.endpoint(this.modulo);

    const disabledControls = Object.keys(
      this.form.controls
    ).filter(
      key => this.form.controls[key].disabled
    );

    this.saving = true;

    this.form.disable({ emitEvent: false });

    const request$: Observable<unknown> =
      id === null

        ? this.http.post(endpoint, payload)

        : this.http.patch(
            `${endpoint}${id}/`,
            payload
          );

    request$
      .pipe(
        takeUntilDestroyed(this.destroyRef),

        finalize(() => {

          this.saving = false;

          this.form.enable({ emitEvent: false });

          disabledControls.forEach(key =>
            this.form.controls[key]?.disable({
              emitEvent: false
            })
          );
        })
      )
      .subscribe({

        next: () => {

          this.saving = false;
          this.dialogVisible = false;
          this.archivo = null;
          this.editingId = null;

          this.notice = 'Registro guardado correctamente.';

          this.loadData();
        },

        error: (error: unknown) => {

          this.formError = this.httpError(
            error,
            'No se pudo guardar el registro.'
          );
        }
      });
  }

  fieldError(clave: CampoClave): string {

    const control = this.form.controls[clave];

    if (
      !control?.touched ||
      !control.invalid
    ) {
      return '';
    }

    if (control.hasError('required')) {
      return 'Campo obligatorio.';
    }

    if (control.hasError('maxlength')) {
      return 'Supera la longitud permitida.';
    }

    if (
      control.hasError('min') ||
      control.hasError('max')
    ) {

      return 'Valor fuera del rango permitido.';
    }

    return 'Introduce un valor válido.';
  }

  private httpError(
    error: unknown,
    fallback: string
  ): string {

    if (!(error instanceof HttpErrorResponse)) {
      return fallback;
    }

    switch (error.status) {

      case 0:
        return 'No se pudo conectar con el servidor.';

      case 400:
        return 'Los datos no cumplen las reglas del servidor. Verifica las relaciones, fechas y posibles duplicados.';

      case 401:
        return 'Tu sesión ha expirado. Inicia sesión nuevamente.';

      case 403:
        return 'No tienes autorización para esta operación.';

      case 404:
        return 'El recurso solicitado no está disponible.';

      case 409:
        return 'Existe un conflicto con otro registro.';

      case 413:
        return 'El archivo supera el tamaño permitido.';

      case 429:
        return 'Demasiadas solicitudes. Intenta nuevamente más tarde.';

      default:
        return error.status >= 500
          ? 'Ocurrió un error interno en el servidor.'
          : fallback;
    }
  }
}