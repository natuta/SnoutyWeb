import { Component, DestroyRef, OnInit, ViewChild, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { finalize } from 'rxjs/operators';
import { Table, TableModule } from 'primeng/table';
import { ButtonModule } from 'primeng/button';
import { InputTextModule } from 'primeng/inputtext';
import { DialogModule } from 'primeng/dialog';
import { ToastModule } from 'primeng/toast';
import { MessageService } from 'primeng/api';
import { Especie } from '../../../models/snouty.models';
import { AuthService } from '../../auth/services/auth.service';
import { environment } from '../../../../environments/environment';

const API_URL = `${environment.apiUrl}/especies/`;

@Component({
  selector: 'app-snouty-especies',
  standalone: true,
  imports: [CommonModule, ReactiveFormsModule, TableModule, ButtonModule, InputTextModule, DialogModule, ToastModule],
  providers: [MessageService],
  templateUrl: './especies.html',
  styles: [`
      .snouty-page { min-height: calc(100vh - 2rem); padding: 2rem 1rem; background: #f3f5f8; display: flex; justify-content: center; }
      .snouty-card { width: min(1100px, 100%); background: #ffffff; border: 1px solid #eef2f7; border-radius: 18px; box-shadow: 0 14px 40px rgba(16,24,40,.10); padding: 1.25rem; }
      .snouty-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 1rem; margin-bottom: 1rem; }
      .snouty-title { margin: 0; font-size: 1.3rem; font-weight: 900; color: #111827; }
      .snouty-subtitle { margin: 0.25rem 0 0; color: #6b7280; font-size: 0.95rem; }
      :host ::ng-deep .snouty-btn-primary.p-button { border-radius: 12px !important; padding: 0.7rem 1rem !important; font-weight: 800 !important; }
      .snouty-toolbar { display: flex; align-items: center; justify-content: flex-start; margin-bottom: 1rem; }
      .snouty-search { display: flex; align-items: center; gap: 0.6rem; width: 100%; max-width: 360px; padding: 0.6rem 0.75rem; border-radius: 12px; border: 1px solid #e5e7eb; background: #ffffff; }
      .snouty-search i { color: #6b7280; font-size: 1rem; }
      .snouty-search input { border: none !important; outline: none !important; box-shadow: none !important; width: 100%; font-size: 0.95rem; }
      .snouty-search:focus-within { border-color: var(--primary-color, #10b981); }
      .snouty-tablewrap { border-top: 1px solid #eef2f7; padding-top: 0.75rem; }
      .snouty-rowname { display: inline-flex; align-items: center; gap: 0.5rem; }
      .snouty-empty { text-align: center; padding: 1.5rem; color: #6b7280; }
      .actions-cell { text-align: right; }
      .field-col label { font-weight: 800; margin-bottom: 0.35rem; display: inline-block; }
      .footer-actions { display: flex; justify-content: flex-end; gap: 0.5rem; width: 100%; }
      .error-box { display:flex; align-items:center; gap:.5rem; padding:.75rem; border-radius:12px; background:#fdecec; color:#7a1f1f; }
  `],
})
export class SnoutyEspeciesPage implements OnInit {
  @ViewChild('dt') dt?: Table;
  private readonly http = inject(HttpClient);
  private readonly authService = inject(AuthService);
  private readonly messageService = inject(MessageService);
  private readonly destroyRef = inject(DestroyRef);
  readonly form = inject(FormBuilder).nonNullable.group({
    nombre: ['', [Validators.required, Validators.maxLength(100), Validators.pattern(/\S/)]],
  });

  especies: Especie[] = [];
  loading = false;
  saving = false;
  deleting = false;
  dialogVisible = false;
  confirmVisible = false;
  editingId: number | null = null;
  especieToDelete: Especie | null = null;
  formError = '';
  deleteError = '';
  loadError = '';

  get isAdmin(): boolean { return this.authService.hasRole(['ADMIN']); }
  get busy(): boolean { return this.loading || this.saving || this.deleting; }

  ngOnInit(): void { this.loadEspecies(); }

  loadEspecies(): void {
    if (!this.isAdmin) { this.especies = []; return; }
    if (this.busy) return;
    this.loading = true;
    this.loadError = '';
    this.http.get<Especie[]>(API_URL).pipe(
      takeUntilDestroyed(this.destroyRef),
      finalize(() => { this.loading = false; })
    ).subscribe({
      next: data => {
        this.especies = this.isAdmin && Array.isArray(data) ? data : [];
        if (!Array.isArray(data)) this.loadError = 'Formato de respuesta inesperado.';
      },
      error: (err: HttpErrorResponse) => {
        this.especies = [];
        this.loadError = this.httpError(err, 'No se pudo cargar la lista de especies.');
        this.toast('error', 'Error', this.loadError);
      },
    });
  }

  applyGlobalFilter(event: Event): void {
    if (event.target instanceof HTMLInputElement) this.dt?.filterGlobal(event.target.value.trim(), 'contains');
  }

  openNew(): void {
    if (!this.isAdmin || this.busy || this.dialogVisible || this.confirmVisible) return;
    this.editingId = null;
    this.form.reset({ nombre: '' });
    this.formError = '';
    this.dialogVisible = true;
  }

  edit(row: Especie): void {
    if (!this.isAdmin || this.busy || this.dialogVisible || this.confirmVisible || !this.validId(row.id)) return;
    this.editingId = row.id;
    this.form.reset({ nombre: row.nombre });
    this.formError = '';
    this.dialogVisible = true;
  }

  closeDialog(): void {
    if (this.saving) return;
    this.dialogVisible = false;
    this.editingId = null;
    this.formError = '';
    this.form.reset({ nombre: '' });
  }

  save(): void {
    if (!this.isAdmin || this.busy || !this.dialogVisible) return;
    this.formError = '';
    const nombre = this.form.controls.nombre.value.trim().replace(/\s+/g, ' ');
    this.form.controls.nombre.setValue(nombre);
    this.form.markAllAsTouched();
    if (this.form.invalid) { this.formError = 'Revisa el nombre ingresado.'; return; }
    const id = this.editingId;
    if (id !== null && !this.validId(id)) return;
    const payload: Pick<Especie, 'nombre'> = { nombre };
    this.saving = true;
    this.form.disable({ emitEvent: false });
    const request = id === null
      ? this.http.post<Especie>(API_URL, payload)
      : this.http.patch<Especie>(`${API_URL}${id}/`, payload);
    request.pipe(
      takeUntilDestroyed(this.destroyRef),
      finalize(() => { this.saving = false; this.form.enable({ emitEvent: false }); })
    ).subscribe({
      next: saved => {
        if (this.isAdmin) {
          this.especies = [...this.especies.filter(item => item.id !== saved.id), saved]
            .sort((a, b) => a.nombre.localeCompare(b.nombre));
        } else { this.especies = []; }
        this.dialogVisible = false;
        this.editingId = null;
        this.form.reset({ nombre: '' });
        this.toast('success', 'Guardado', id === null ? 'Especie registrada correctamente.' : 'Especie actualizada correctamente.');
      },
      error: (err: HttpErrorResponse) => {
        this.formError = this.httpError(err, err.status === 400 || err.status === 409
          ? 'Verifica que el nombre sea válido y no esté registrado.' : 'No se pudo guardar la especie.');
        this.toast('error', 'Error', this.formError);
      },
    });
  }

  openDeleteConfirm(row: Especie): void {
    if (!this.isAdmin || this.busy || this.dialogVisible || this.confirmVisible || !this.validId(row.id)) return;
    this.especieToDelete = row;
    this.deleteError = '';
    this.confirmVisible = true;
  }

  cancelDelete(): void {
    if (this.deleting) return;
    this.confirmVisible = false;
    this.especieToDelete = null;
    this.deleteError = '';
  }

  confirmDelete(): void {
    const id = this.especieToDelete?.id;
    if (!this.isAdmin || this.busy || !this.confirmVisible || id === undefined || !this.validId(id)) return;
    this.deleting = true;
    this.deleteError = '';
    this.http.delete<void>(`${API_URL}${id}/`).pipe(
      takeUntilDestroyed(this.destroyRef),
      finalize(() => { this.deleting = false; })
    ).subscribe({
      next: () => {
        this.especies = this.isAdmin ? this.especies.filter(item => item.id !== id) : [];
        this.confirmVisible = false;
        this.especieToDelete = null;
        this.toast('success', 'Eliminado', 'Especie eliminada correctamente.');
      },
      error: (err: HttpErrorResponse) => {
        this.deleteError = this.httpError(err, err.status === 400 || err.status === 409
          ? 'No se puede eliminar la especie. Puede tener registros asociados.' : 'No se pudo eliminar la especie.');
        this.toast('error', 'Error', this.deleteError);
      },
    });
  }

  hasError(key: string): boolean {
    const control = this.form.controls.nombre;
    return control.touched && control.hasError(key);
  }

  private validId(id: number): boolean {
    return Number.isSafeInteger(id) && id > 0 && this.especies.some(item => item.id === id);
  }

  private httpError(error: HttpErrorResponse, fallback: string): string {
    switch (error.status) {
      case 0: return 'No se pudo conectar con el servidor.';
      case 401: return 'Tu sesión ha expirado o no es válida.';
      case 403: return 'No tienes autorización para esta operación.';
      case 404: return 'El registro solicitado no está disponible.';
      case 429: return 'Demasiadas solicitudes. Intenta más tarde.';
      default: return error.status >= 500 ? 'Ocurrió un error interno en el servidor.' : fallback;
    }
  }

  private toast(severity: 'success' | 'error', summary: string, detail: string): void {
    this.messageService.add({ severity, summary, detail, life: 3000 });
  }
}
