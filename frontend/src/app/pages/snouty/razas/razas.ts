import {
  Component,
  DestroyRef,
  OnInit,
  ViewChild,
  inject
} from '@angular/core';

import { CommonModule } from '@angular/common';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';

import {
  FormBuilder,
  ReactiveFormsModule,
  Validators
} from '@angular/forms';

import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { forkJoin, finalize } from 'rxjs';

import { Table, TableModule } from 'primeng/table';
import { ButtonModule } from 'primeng/button';
import { InputTextModule } from 'primeng/inputtext';
import { DialogModule } from 'primeng/dialog';
import { SelectModule } from 'primeng/select';
import { ToastModule } from 'primeng/toast';
import { TagModule } from 'primeng/tag';
import { TooltipModule } from 'primeng/tooltip';
import { ProgressSpinnerModule } from 'primeng/progressspinner';
import { MessageService } from 'primeng/api';

import type { Especie } from '../../../models/snouty.models';

type RazaApi = { id: number; especie_id: number; nombre: string };
import { AuthService } from '../../auth/services/auth.service';
import { environment } from '../../../../environments/environment';

@Component({
  selector: 'app-snouty-razas',
  standalone: true,

  imports: [
    CommonModule,
    ReactiveFormsModule,
    TableModule,
    ButtonModule,
    InputTextModule,
    DialogModule,
    SelectModule,
    ToastModule,
    TagModule,
    TooltipModule,
    ProgressSpinnerModule
  ],

  providers: [MessageService],

  templateUrl: './razas.html',

  styles: [
    `
      .snouty-bg {
        min-height: calc(100vh - 2rem);
        padding: 2rem 1rem;
        position: relative;
        overflow: hidden;
        background: #f6f7fb;
        border-radius: 18px;
      }

      .snouty-bg::before {
        content: '';
        position: absolute;
        inset: 0;
        background: linear-gradient(135deg, rgba(16,185,129,.08), rgba(59,130,246,.06));
        pointer-events: none;
      }

      .snouty-content {
        position: relative;
        z-index: 1;
        display: flex;
        justify-content: center;
      }

      .glass-card {
        width: min(1100px, 100%);
        background: #ffffff !important;
        border: 1px solid #eef2f7 !important;
        border-radius: 18px !important;
        box-shadow: 0 14px 40px rgba(16,24,40,.10) !important;
        padding: 1.1rem !important;
      }

      .header-row {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        flex-wrap: wrap;
        gap: 1rem;
        margin-bottom: .75rem;
      }

      .title-block h2 {
        margin: 0;
        font-weight: 800;
        letter-spacing: .2px;
        color: #111827;
        font-size: 1.25rem;
      }

      .title-block small {
        display: block;
        margin-top: .25rem;
        color: #6b7280;
        font-size: .92rem;
      }

      .search-row {
        display: flex;
        gap: .75rem;
        flex-wrap: wrap;
        align-items: center;
        margin: .5rem 0 1rem;
      }

      .muted {
        color: #6b7280;
      }

      .help-error {
        color: #b42318;
        font-weight: 600;
      }

      .error-box {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: .75rem;
        padding: .75rem;
        margin-bottom: 1rem;
        border-radius: 12px;
        background: #fdecec;
        color: #7a1f1f;
      }

      .table-wrap {
        width: 100%;
        overflow-x: auto;
      }

      :host ::ng-deep .snouty-table .p-datatable,
      :host ::ng-deep .snouty-table .p-datatable-wrapper,
      :host ::ng-deep .snouty-table .p-datatable-table,
      :host ::ng-deep .snouty-table .p-datatable-header {
        background: #ffffff !important;
      }

      :host ::ng-deep .snouty-table .p-datatable-header {
        border: 0 !important;
      }

      :host ::ng-deep .snouty-table .p-datatable-thead > tr > th {
        background: #ffffff !important;
        color: #374151 !important;
        font-weight: 800 !important;
        border: 0 !important;
        border-bottom: 1px solid #eef2f7 !important;
        padding: .95rem .9rem !important;
      }

      :host ::ng-deep .snouty-table .p-datatable-tbody > tr {
        background: #ffffff !important;
      }

      :host ::ng-deep .snouty-table .p-datatable-tbody > tr > td {
        background: #ffffff !important;
        color: #111827 !important;
        border: 0 !important;
        border-bottom: 1px solid #f1f5f9 !important;
        padding: .9rem !important;
      }

      :host ::ng-deep .snouty-table .p-datatable-tbody > tr:hover,
      :host ::ng-deep .snouty-table .p-datatable-tbody > tr:hover > td {
        background: #fafafa !important;
      }

      :host ::ng-deep .snouty-table .p-paginator {
        background: #ffffff !important;
        border: 0 !important;
        padding-top: 1rem !important;
        justify-content: center !important;
      }

      :host ::ng-deep .snouty-table .p-paginator .p-paginator-page.p-highlight {
        background: #efe7ff !important;
        color: #6d28d9 !important;
        border: 0 !important;
        border-radius: 999px !important;
      }

      :host ::ng-deep .white-dialog .p-dialog-header,
      :host ::ng-deep .white-dialog .p-dialog-content,
      :host ::ng-deep .white-dialog .p-dialog-footer {
        background: #ffffff !important;
        color: #111827 !important;
        border: 0 !important;
      }

      :host ::ng-deep .white-dialog .p-dialog-header {
        border-bottom: 1px solid #eef2f7 !important;
      }

      :host ::ng-deep .white-dialog .p-dialog-footer {
        border-top: 1px solid #eef2f7 !important;
      }

      :host ::ng-deep input.p-inputtext {
        background: #ffffff !important;
      }

      :host ::ng-deep .snouty-select.p-select {
        width: 100%;
        background: #ffffff !important;
        border-radius: 12px;
      }

      .dialog-grid {
        display: grid;
        gap: 1rem;
      }

      .field-col {
        display: flex;
        flex-direction: column;
        gap: .35rem;
      }

      .field-col label {
        font-weight: 800;
        color: #111827;
      }

      .center {
        text-align: center;
      }

      .spinner-row {
        display: grid;
        place-items: center;
        padding: 1.25rem 0;
      }

      .actions-right {
        display: flex;
        justify-content: flex-end;
        gap: .5rem;
      }

      .row-actions {
        display: flex;
        justify-content: center;
        gap: .35rem;
      }
    `
  ]
})
export class SnoutyRazasPage implements OnInit {

  @ViewChild('table') table?: Table;

  private readonly http = inject(HttpClient);
  private readonly fb = inject(FormBuilder);
  private readonly authService = inject(AuthService);
  private readonly msg = inject(MessageService);
  private readonly destroyRef = inject(DestroyRef);

  private readonly baseRazas =
    `${environment.apiUrl.replace(/\/+$/, '')}/razas/`;

  private readonly baseEspecies =
    `${environment.apiUrl.replace(/\/+$/, '')}/especies/`;

  readonly MAX_NOMBRE = 100;

  especies: Especie[] = [];
  razas: RazaApi[] = [];

  loading = false;
  saving = false;
  deleting = false;

  dialogVisible = false;
  confirmVisible = false;

  editingId: number | null = null;
  razaToDelete: RazaApi | null = null;

  loadError = '';
  formError = '';
  deleteError = '';

  readonly form = this.fb.group({
    especie: this.fb.control<number | null>(
      null,
      Validators.required
    ),

    nombre: this.fb.nonNullable.control(
      '',
      [
        Validators.required,
        Validators.maxLength(this.MAX_NOMBRE),
        Validators.pattern(/\S/)
      ]
    )
  });

  get isAdmin(): boolean {
    return this.authService.hasRole(['ADMIN']);
  }

  get busy(): boolean {
    return this.loading || this.saving || this.deleting;
  }

  get f() {
    return this.form.controls;
  }

  ngOnInit(): void {
    this.loadData();
  }

  loadData(): void {

    if (!this.isAdmin) {
      this.especies = [];
      this.razas = [];
      return;
    }

    if (this.busy) return;

    this.loading = true;
    this.loadError = '';

    forkJoin({
      especies: this.http.get<Especie[]>(this.baseEspecies),
      razas: this.http.get<RazaApi[]>(this.baseRazas)
    })
      .pipe(
        takeUntilDestroyed(this.destroyRef),
        finalize(() => {
          this.loading = false;
        })
      )
      .subscribe({
        next: ({ especies, razas }) => {

          if (!this.isAdmin) {
            this.especies = [];
            this.razas = [];
            return;
          }

          if (
            !Array.isArray(especies) ||
            !Array.isArray(razas)
          ) {
            this.especies = [];
            this.razas = [];

            this.loadError =
              'La API devolvió un formato inesperado.';

            return;
          }

          this.especies = especies;
          this.razas = razas;
        },

        error: (err: HttpErrorResponse) => {

          this.especies = [];
          this.razas = [];

          this.loadError = this.httpError(
            err,
            'No se pudieron cargar las especies y razas.'
          );

          this.toast('error', 'Error', this.loadError);
        }
      });
  }

  applyGlobalFilter(event: Event): void {

    const target = event.target;

    if (target instanceof HTMLInputElement) {
      this.table?.filterGlobal(
        target.value.trim(),
        'contains'
      );
    }
  }

  nombreEspecie(id: number): string {

    return this.especies.find(
      especie => especie.id === id
    )?.nombre ?? `Especie #${id}`;
  }

  openNew(): void {

    if (
      !this.isAdmin ||
      this.busy ||
      this.dialogVisible ||
      this.confirmVisible ||
      this.loadError ||
      !this.especies.length
    ) {
      return;
    }

    this.editingId = null;
    this.formError = '';

    this.form.reset({
      especie: null,
      nombre: ''
    });

    this.dialogVisible = true;
  }

  edit(row: RazaApi): void {

    if (
      !this.isAdmin ||
      this.busy ||
      this.dialogVisible ||
      this.confirmVisible ||
      !this.validId(row.id)
    ) {
      return;
    }

    const registro = this.razas.find(
      raza => raza.id === row.id
    );

    if (!registro) return;

    if (
      !this.especies.some(
        especie => especie.id === registro.especie_id
      )
    ) {
      this.toast(
        'warn',
        'Atención',
        'La especie asociada no está disponible.'
      );

      return;
    }

    this.editingId = registro.id;
    this.formError = '';

    this.form.reset({
      especie: registro.especie_id,
      nombre: registro.nombre
    });

    this.dialogVisible = true;
  }

  closeDialog(): void {

    if (this.saving) return;

    this.dialogVisible = false;
    this.editingId = null;
    this.formError = '';

    this.form.reset({
      especie: null,
      nombre: ''
    });
  }

  save(): void {

    if (
      !this.isAdmin ||
      this.busy ||
      !this.dialogVisible
    ) {
      return;
    }

    this.formError = '';

    const nombre = this.f.nombre.value
      .trim()
      .replace(/\s+/g, ' ');

    this.f.nombre.setValue(nombre);
    this.form.markAllAsTouched();

    if (this.form.invalid) {
      this.formError =
        'Completa correctamente los campos obligatorios.';

      return;
    }

    const especie = this.f.especie.value;

    if (
      especie === null ||
      !this.validId(especie) ||
      !this.especies.some(e => e.id === especie)
    ) {
      this.formError = 'Selecciona una especie válida.';
      return;
    }

    const id = this.editingId;

    if (
      id !== null &&
      (
        !this.validId(id) ||
        !this.razas.some(raza => raza.id === id)
      )
    ) {
      this.formError =
        'La raza seleccionada no está disponible.';

      return;
    }

    const payload: Pick<RazaApi, 'especie_id' | 'nombre'> = {
      especie_id: especie,
      nombre
    };

    const nombreNormalizado = nombre.toLocaleLowerCase();

    const existe = this.razas.some(raza =>
      raza.id !== id &&
      raza.especie_id === especie &&
      raza.nombre.trim().toLocaleLowerCase() === nombreNormalizado
    );

    if (existe) {

      this.formError =
        'Ya existe una raza con ese nombre para esta especie.';

      return;
    }

    this.saving = true;
    this.form.disable({ emitEvent: false });

    const request$ = id === null
      ? this.http.post<RazaApi>(this.baseRazas, payload)
      : this.http.patch<RazaApi>(
          `${this.baseRazas}${id}/`,
          payload
        );

    request$
      .pipe(
        takeUntilDestroyed(this.destroyRef),
        finalize(() => {
          this.saving = false;
          this.form.enable({ emitEvent: false });
        })
      )
      .subscribe({
        next: () => {

          this.dialogVisible = false;
          this.editingId = null;

          this.form.reset({
            especie: null,
            nombre: ''
          });

          this.toast(
            'success',
            id === null ? 'Registrada' : 'Actualizada',
            id === null
              ? 'La raza se registró correctamente.'
              : 'La raza se actualizó correctamente.'
          );

          this.saving = false;
          this.loadData();
        },

        error: (err: HttpErrorResponse) => {

          this.formError = this.httpError(
            err,
            err.status === 400 || err.status === 409
              ? 'Verifica los datos y que la raza no esté duplicada.'
              : 'No se pudo guardar la raza.'
          );

          this.toast(
            'error',
            'Error',
            this.formError
          );
        }
      });
  }

  openDeleteConfirm(row: RazaApi): void {

    if (
      !this.isAdmin ||
      this.busy ||
      this.dialogVisible ||
      this.confirmVisible ||
      !this.validId(row.id)
    ) {
      return;
    }

    const registro = this.razas.find(
      raza => raza.id === row.id
    );

    if (!registro) return;

    this.razaToDelete = registro;
    this.deleteError = '';
    this.confirmVisible = true;
  }

  cancelDelete(): void {

    if (this.deleting) return;

    this.confirmVisible = false;
    this.razaToDelete = null;
    this.deleteError = '';
  }

  confirmDelete(): void {

    const id = this.razaToDelete?.id;

    if (
      !this.isAdmin ||
      this.busy ||
      !this.confirmVisible ||
      id === undefined ||
      !this.validId(id) ||
      !this.razas.some(raza => raza.id === id)
    ) {
      return;
    }

    this.deleting = true;
    this.deleteError = '';

    this.http
      .delete<void>(`${this.baseRazas}${id}/`)
      .pipe(
        takeUntilDestroyed(this.destroyRef),
        finalize(() => {
          this.deleting = false;
        })
      )
      .subscribe({
        next: () => {

          this.confirmVisible = false;
          this.razaToDelete = null;

          this.toast(
            'success',
            'Eliminada',
            'La raza fue eliminada correctamente.'
          );

          this.deleting = false;
          this.loadData();
        },

        error: (err: HttpErrorResponse) => {

          this.deleteError = this.httpError(
            err,
            err.status === 400 || err.status === 409
              ? 'No se pudo eliminar la raza. Puede tener registros asociados.'
              : 'No se pudo eliminar la raza.'
          );

          this.toast(
            'error',
            'Error',
            this.deleteError
          );
        }
      });
  }

  especieError(): string {

    if (this.f.especie.hasError('required')) {
      return 'La especie es obligatoria.';
    }

    return 'Selecciona una especie válida.';
  }

  nombreError(): string {

    const control = this.f.nombre;

    if (
      control.hasError('required') ||
      control.hasError('pattern')
    ) {
      return 'El nombre es obligatorio.';
    }

    if (control.hasError('maxlength')) {
      return `Máximo ${this.MAX_NOMBRE} caracteres.`;
    }

    return 'Nombre inválido.';
  }

  private validId(id: unknown): id is number {

    return typeof id === 'number' &&
      Number.isSafeInteger(id) &&
      id > 0;
  }

  private httpError(
    error: HttpErrorResponse,
    fallback: string
  ): string {

    switch (error.status) {

      case 0:
        return 'No se pudo conectar con el servidor.';

      case 401:
        return 'Tu sesión ha expirado. Inicia sesión nuevamente.';

      case 403:
        return 'No tienes autorización para esta operación.';

      case 400: {
        const body: unknown = error.error;
        if (body && typeof body === 'object' && !Array.isArray(body)) {
          const fields = body as Record<string, unknown>;
          for (const key of ['especie_id', 'nombre', 'non_field_errors', 'detail']) {
            const value = fields[key];
            const message = Array.isArray(value) ? value[0] : value;
            if (typeof message === 'string' && message.trim()) {
              return message.slice(0, 300);
            }
          }
        }
        return fallback;
      }

      case 404:
        return 'El registro solicitado no está disponible.';

      case 429:
        return 'Demasiadas solicitudes. Intenta nuevamente más tarde.';

      default:
        return error.status >= 500
          ? 'Ocurrió un error interno en el servidor.'
          : fallback;
    }
  }

  private toast(
    severity: 'success' | 'warn' | 'error' | 'info',
    summary: string,
    detail: string
  ): void {

    this.msg.add({
      severity,
      summary,
      detail,
      life: 3500
    });
  }
}