import { Component, DestroyRef, ElementRef, OnInit, ViewChild, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { FormBuilder, ReactiveFormsModule, Validators, AbstractControl, ValidationErrors } from '@angular/forms';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { forkJoin, finalize } from 'rxjs';
import { TableModule } from 'primeng/table';
import { ButtonModule } from 'primeng/button';
import { InputTextModule } from 'primeng/inputtext';
import { DialogModule } from 'primeng/dialog';
import { AutoCompleteModule } from 'primeng/autocomplete';
import { ToastModule } from 'primeng/toast';
import { ProgressSpinnerModule } from 'primeng/progressspinner';
import { MessageService } from 'primeng/api';
import { FotoMascota, Mascota } from '../../../models/snouty.models';
import { AuthService } from '../../auth/services/auth.service';
import { environment } from '../../../../environments/environment';

type MascotaResumen = Pick<Mascota, 'id' | 'nombre'> & {
  especie_nombre?: string; raza_nombre?: string;
};
type FotoApi = Omit<FotoMascota, 'mascota' | 's3_url'> & {
  mascota_id: number; s3_url: string | null; imagen_url: string | null;
};
type FotoVista = Omit<FotoMascota, 's3_url'> & { s3_url: string | null };
type SelectedFile = { file: File; preview: string };
type Listado<T> = T[] | { results: T[]; next?: string | null };

@Component({
  selector: 'app-snouty-fotos-mascota',
  standalone: true,
  imports: [
    CommonModule,
    ReactiveFormsModule,
    TableModule,
    ButtonModule,
    InputTextModule,
    DialogModule,
    AutoCompleteModule,
    ToastModule,
    ProgressSpinnerModule
  ],
  providers: [MessageService],
  templateUrl: './fotos.html',
  styles: [
    `
        .snouty-page {
      min-height: calc(100vh - 2rem);
      display: flex;
      align-items: flex-start;
      justify-content: center;
      padding: 2.25rem 1rem;

      background: #f6f8fb !important;     /* igual que dashboards */
      background-image: none !important; /* quita la foto */
      position: relative;
    }

    /* quita el overlay oscuro */
    .snouty-page::before{
      content: none !important;
    }


    

      .snouty-shell {
        width: min(1100px, 100%);
        position: relative;
        z-index: 1;
      }

      .deny-card {
        padding: 1rem;
        border-radius: 14px;
        background: #ffffff;
        border: 1px solid rgba(255, 255, 255, 0.18);
        backdrop-filter: blur(10px);
        -webkit-backdrop-filter: blur(10px);
        color: #111827;
      }

      .snouty-card {
        background: #ffffff !important;
        background-image: none !important;
        border: 1px solid #eef2f7 !important;
        border-radius: 18px !important;
        box-shadow: 0 14px 40px rgba(16, 24, 40, 0.10) !important;
        padding: 1.1rem !important;
        backdrop-filter: none !important;
        -webkit-backdrop-filter: none !important;
        opacity: 1 !important;
        color: #111827 !important;
      }

      .snouty-card-head {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 1rem;
        margin-bottom: 0.75rem;
      }

      .snouty-card-title h2 {
        margin: 0;
        font-size: 1.25rem;
        font-weight: 800;
        color: #1f2937;
      }

      .snouty-card-sub {
        margin: 0.25rem 0 0;
        font-size: 0.92rem;
        color: #6b7280;
      }

      .muted-dark {
        color: #6b7280;
      }

      :host ::ng-deep .snouty-btn-primary.p-button {
        border-radius: 12px !important;
        padding: 0.7rem 1rem !important;
        font-weight: 700 !important;
        box-shadow: 0 10px 22px rgba(0, 0, 0, 0.08) !important;
      }

      /* Mantener tabla opaca en el tema Sakai. */
      :host ::ng-deep .snouty-table,
      :host ::ng-deep .snouty-table * {
        backdrop-filter: none !important;
        -webkit-backdrop-filter: none !important;
      }

      :host ::ng-deep .snouty-table .p-datatable,
      :host ::ng-deep .snouty-table .p-datatable-wrapper,
      :host ::ng-deep .snouty-table .p-datatable-table,
      :host ::ng-deep .snouty-table .p-datatable-scrollable-wrapper,
      :host ::ng-deep .snouty-table .p-datatable-scrollable-view,
      :host ::ng-deep .snouty-table .p-datatable-header,
      :host ::ng-deep .snouty-table .p-datatable-footer,
      :host ::ng-deep .snouty-table .p-datatable-loading-overlay {
        background: #ffffff !important;
        background-image: none !important;
        opacity: 1 !important;
      }

      :host ::ng-deep .snouty-table .p-datatable-thead > tr > th {
        background: #ffffff !important;
        color: #374151 !important;
        font-weight: 800 !important;
        border: 0 !important;
        border-bottom: 1px solid #eef2f7 !important;
        padding: 0.95rem 0.9rem !important;
      }

      :host ::ng-deep .snouty-table .p-datatable-tbody > tr,
      :host ::ng-deep .snouty-table .p-datatable-tbody > tr.p-row-odd,
      :host ::ng-deep .snouty-table .p-datatable-tbody > tr.p-row-even {
        background: #ffffff !important;
        opacity: 1 !important;
      }

      :host ::ng-deep .snouty-table .p-datatable-tbody > tr > td {
        background: #ffffff !important;
        color: #111827 !important;
        border: 0 !important;
        border-bottom: 1px solid #f1f5f9 !important;
        padding: 0.9rem 0.9rem !important;
      }

      :host ::ng-deep .snouty-table .p-datatable-tbody > tr:hover,
      :host ::ng-deep .snouty-table .p-datatable-tbody > tr:hover > td {
        background: #fafafa !important;
      }

      :host ::ng-deep .snouty-table .p-paginator,
      :host ::ng-deep .snouty-table .p-paginator-bottom,
      :host ::ng-deep .snouty-table .p-paginator-top {
        background: #ffffff !important;
        border: 0 !important;
        padding-top: 1rem !important;
        justify-content: center !important;
        opacity: 1 !important;
      }

      :host ::ng-deep .snouty-table .p-paginator .p-paginator-page,
      :host ::ng-deep .snouty-table .p-paginator .p-paginator-next,
      :host ::ng-deep .snouty-table .p-paginator .p-paginator-prev,
      :host ::ng-deep .snouty-table .p-paginator .p-paginator-first,
      :host ::ng-deep .snouty-table .p-paginator .p-paginator-last {
        border-radius: 999px !important;
        margin: 0 0.15rem !important;
      }

      :host ::ng-deep .snouty-table .p-paginator .p-paginator-page.p-highlight {
        background: #efe7ff !important;
        color: #6d28d9 !important;
        border: 0 !important;
      }

      .actions-cell {
        text-align: right;
      }

      .empty-msg {
        text-align: center;
        padding: 1.25rem;
        color: #6b7280;
      }

      :host ::ng-deep .snouty-toast-center {
        width: min(520px, 92vw);
      }

      .centered {
        text-align: center;
      }

      .dialog-wrap {
        max-width: 520px;
        width: 100%;
        margin: 0 auto;
      }

      .step-row {
        display: grid;
        grid-template-columns: 1fr;
        gap: 1rem;
      }

      .step-chip {
        display: inline-flex;
        align-items: center;
        gap: 0.5rem;
        font-weight: 700;
        padding: 0.35rem 0.7rem;
        border-radius: 999px;
        background: rgba(0, 0, 0, 0.08);
      }

      .field label {
        font-weight: 700;
        margin-bottom: 0.35rem;
        display: inline-block;
      }

      .hint {
        font-size: 0.85rem;
        opacity: 0.85;
      }

      .p-error {
        font-size: 0.85rem;
      }

      .thumb-grid {
        margin-top: 0.5rem;
        display: flex;
        flex-wrap: wrap;
        gap: 0.75rem;
      }

      .thumb {
        width: 92px;
        text-align: center;
      }

      .thumb-box {
        border-radius: 10px;
        padding: 5px;
        border: 1px solid rgba(0, 0, 0, 0.08);
        background: rgba(255, 255, 255, 0.65);
        box-shadow: 0 2px 10px rgba(0, 0, 0, 0.12);
      }

      .thumb img {
        width: 100%;
        height: 70px;
        object-fit: cover;
        border-radius: 8px;
      }

      .file-name {
        font-size: 0.72rem;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        margin-top: 0.25rem;
      }

      .muted {
        color: #6b7280;
      }
      .photo-thumb {
        width: 112px; height: 84px; padding: 0; overflow: hidden;
        border: 1px solid #e5e7eb; border-radius: 10px;
        background: #f1f5f9; display: inline-grid; place-items: center;
        cursor: pointer;
      }
      .photo-thumb img { width: 112px; height: 84px; object-fit: cover; display: block; }
      .photo-viewer { width: 100%; height: min(52vh, 420px); background: #f1f5f9;
        border-radius: 12px; display: grid; place-items: center; overflow: hidden; }
      .photo-viewer img { width: 100%; height: 100%; object-fit: contain; min-height: 0; }
      .url-field { width: 100%; font-size: .85rem; }
      .photo-actions { display: flex; flex-wrap: wrap; gap: .5rem; margin-top: .75rem; }
      .snouty-card-head { flex-wrap: wrap; }
      .thumb-box { overflow: hidden; }
      .thumb img { display: block; }
    `
  ]
})
export class SnoutyFotosMascotaPage implements OnInit {
  private readonly http = inject(HttpClient);
  private readonly fb = inject(FormBuilder);
  private readonly auth = inject(AuthService);
  private readonly msg = inject(MessageService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly baseFotos = `${environment.apiUrl.replace(/\/+$/, '')}/fotos-mascota/`;
  private readonly baseMascotas = `${environment.apiUrl.replace(/\/+$/, '')}/mascotas/`;
  private readonly baseUpload = `${this.baseFotos}upload/`;
  @ViewChild('fileInput') fileInput?: ElementRef<HTMLInputElement>;

  fotos: FotoVista[] = [];
  mascotas: MascotaResumen[] = [];
  mascotasFiltradas: MascotaResumen[] = [];
  selectedFiles: SelectedFile[] = [];
  readonly MAX_FILES = 10;
  readonly MAX_FILE_MB = 5;
  private readonly allowedTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);
  loading = false;
  saving = false;
  deleting = false;
  viewing = false;
  loadError = '';
  dialogVisible = false;
  confirmVisible = false;
  previewVisible = false;
  previewUrl: string | null = null;
  previewId: number | null = null;
  previewFailed = false;
  readonly failedImages = new Set<number>();
  private readonly thumbnailRetries = new Set<number>();
  private listVersion = 0;
  private previewVersion = 0;
  private previewRetried = false;
  showFilesError = false;
  fotoToDelete: FotoVista | null = null;
  editingId: number | null = null;
  private editingMascotaId: number | null = null;

  readonly form = this.fb.group({
    mascota: this.fb.control<MascotaResumen | null>(null, Validators.required),
    fecha: this.fb.nonNullable.control(this.localDateTime(), [Validators.required, this.validateDate]),
  });

  get canRead(): boolean { return this.auth.hasRole(['ADMIN', 'TUTOR', 'ADOPTANTE']); }
  get canAdd(): boolean { return this.auth.hasRole(['TUTOR']); }
  get canDelete(): boolean { return this.canAdd; }
  get busy(): boolean { return this.loading || this.saving || this.deleting || this.viewing; }
  get maxFiles(): number { return this.editingId === null ? this.MAX_FILES : 1; }
  get mascotaCtrl() { return this.form.controls.mascota; }
  get fechaCtrl() { return this.form.controls.fecha; }

  ngOnInit(): void {
    this.destroyRef.onDestroy(() => this.resetFileSelection());
    this.loadData();
  }

  private localDateTime(value = new Date()): string {
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}T${pad(value.getHours())}:${pad(value.getMinutes())}:${pad(value.getSeconds())}`;
  }

  private validateDate(control: AbstractControl): ValidationErrors | null {
    if (!control.value) return null;
    const time = new Date(control.value).getTime();
    if (!Number.isFinite(time)) return { invalidDate: true };
    return time > Date.now() ? { futureDate: true } : null;
  }

  private rows<T>(response: Listado<T>): T[] {
    if (Array.isArray(response)) return response;
    if (Array.isArray(response?.results) && !response.next) return response.results;
    throw new Error('Formato de listado no admitido o paginación incompleta.');
  }

  private mapFoto(row: FotoApi): FotoVista {
    return { id: row.id, mascota: row.mascota_id, fecha: row.fecha, s3_url: this.safeS3Url(row.imagen_url) ? row.imagen_url : this.safeS3Url(row.s3_url) ? row.s3_url : null };
  }

  loadData(): void {
    if (!this.canRead || this.loading) return;
    this.loading = true;
    this.loadError = '';
    this.listVersion++;
    this.thumbnailRetries.clear();
    this.failedImages.clear();
    forkJoin({
      mascotas: this.http.get<Listado<MascotaResumen>>(this.baseMascotas),
      fotos: this.http.get<Listado<FotoApi>>(this.baseFotos),
    }).pipe(takeUntilDestroyed(this.destroyRef), finalize(() => this.loading = false))
      .subscribe({
        next: ({ mascotas, fotos }) => {
          try {
            if (!this.canRead) { this.clearData(); return; }
            this.mascotas = this.rows(mascotas);
            this.mascotasFiltradas = [...this.mascotas];
            const ids = new Set(this.mascotas.map(m => m.id));
            this.fotos = this.rows(fotos).map(f => this.mapFoto(f)).filter(f => ids.has(f.mascota));
          } catch {
            this.clearData();
            this.loadError = 'La API devolvió un listado inesperado o incompleto.';
          }
        },
        error: (err: HttpErrorResponse) => {
          this.clearData();
          this.loadError = this.errorMessage(err, 'No se pudieron cargar las fotografías.');
        },
      });
  }

  private clearData(): void {
    this.listVersion++; this.thumbnailRetries.clear();
    this.fotos = []; this.mascotas = []; this.mascotasFiltradas = []; this.failedImages.clear(); this.closePreview();
  }

  filtrarMascotas(event: { query: string }): void {
    const q = event.query.trim().toLowerCase();
    this.mascotasFiltradas = this.mascotas.filter(m => m.nombre.toLowerCase().includes(q));
  }

  nombreMascota(id: number): string {
    return this.mascotas.find(m => m.id === id)?.nombre ?? `Mascota #${id}`;
  }

  private validId(id: number): boolean { return Number.isSafeInteger(id) && id > 0; }
  private ownRow(row: FotoVista): boolean {
    return this.canAdd && this.validId(row.id) && this.fotos.some(f => f.id === row.id && f.mascota === row.mascota)
      && this.mascotas.some(m => m.id === row.mascota);
  }

  openNew(): void {
    if (!this.canAdd || this.busy || this.confirmVisible) return;
    this.resetFileSelection();
    this.editingId = null;
    this.editingMascotaId = null;
    this.form.enable();
    this.form.reset({ mascota: this.mascotas.length === 1 ? this.mascotas[0] : null, fecha: this.localDateTime() });
    this.mascotasFiltradas = [...this.mascotas];
    this.dialogVisible = true;
  }

  edit(row: FotoVista): void {
    if (!this.ownRow(row) || this.busy || this.confirmVisible) return;
    const mascota = this.mascotas.find(m => m.id === row.mascota);
    const fecha = new Date(row.fecha);
    if (!mascota || !Number.isFinite(fecha.getTime())) return;
    this.resetFileSelection();
    this.editingId = row.id;
    this.editingMascotaId = row.mascota;
    this.form.enable();
    this.form.reset({ mascota, fecha: this.localDateTime(fecha) });
    this.mascotaCtrl.disable();
    this.dialogVisible = true;
  }

  closeDialog(): void {
    if (this.saving) return;
    this.dialogVisible = false;
    this.resetFileSelection();
  }

  pickFiles(): void {
    if (this.canAdd && !this.busy) this.fileInput?.nativeElement.click();
  }

  private resetFileSelection(): void {
    this.selectedFiles.forEach(sf => URL.revokeObjectURL(sf.preview));
    this.selectedFiles = [];
    this.showFilesError = false;
    if (this.fileInput) this.fileInput.nativeElement.value = '';
  }

  private validFile(file: File): boolean {
    return this.allowedTypes.has(file.type) && file.size > 0 && file.size <= this.MAX_FILE_MB * 1024 * 1024;
  }

  onFilesSelected(event: Event): void {
    const input = event.target;
    if (!(input instanceof HTMLInputElement)) return;
    const files = Array.from(input.files ?? []);
    input.value = '';
    if (!this.canAdd || this.busy || !this.dialogVisible) return;
    for (const file of files) {
      if (this.selectedFiles.length >= this.maxFiles) {
        this.toast('warn', `Máximo ${this.maxFiles} imagen(es).`); break;
      }
      if (!this.validFile(file)) { this.toast('warn', 'Solo JPG, PNG o WebP de hasta 5 MB.'); continue; }
      if (this.selectedFiles.some(sf => sf.file.name === file.name && sf.file.size === file.size && sf.file.lastModified === file.lastModified)) continue;
      this.selectedFiles.push({ file, preview: URL.createObjectURL(file) });
    }
    this.showFilesError = this.editingId === null && !this.selectedFiles.length;
  }

  removeFile(index: number): void {
    if (this.busy || !this.canAdd || !this.selectedFiles[index]) return;
    URL.revokeObjectURL(this.selectedFiles[index].preview);
    this.selectedFiles.splice(index, 1);
  }

  clearSelectedFiles(): void { if (!this.busy && this.canAdd) this.resetFileSelection(); }

  save(): void {
    if (!this.canAdd || this.busy || !this.dialogVisible) return;
    this.fechaCtrl.updateValueAndValidity();
    this.form.markAllAsTouched();
    const { mascota, fecha } = this.form.getRawValue();
    const id = mascota?.id;
    if (this.form.invalid || id == null || !this.validId(id) || !this.mascotas.some(m => m.id === id)) {
      this.toast('warn', 'Selecciona una mascota válida y revisa la fecha.'); return;
    }
    const editing = this.editingId !== null;
    if (editing && (id !== this.editingMascotaId || !this.fotos.some(f => f.id === this.editingId && f.mascota === id))) return;
    this.showFilesError = !editing && !this.selectedFiles.length;
    if (this.showFilesError || this.selectedFiles.length > this.maxFiles || this.selectedFiles.some(sf => !this.validFile(sf.file))) {
      this.toast('warn', 'Revisa las imágenes seleccionadas.'); return;
    }
    const body = new FormData();
    body.append('fecha', new Date(fecha).toISOString());
    if (editing) {
      const file = this.selectedFiles[0]?.file;
      if (file) body.append('imagen', file, file.name);
    } else {
      body.append('mascota_id', String(id));
      this.selectedFiles.forEach(sf => body.append('files', sf.file, sf.file.name));
    }
    this.saving = true;
    this.form.disable();
    const request = editing ? this.http.patch<unknown>(`${this.baseFotos}${this.editingId}/`, body) : this.http.post<unknown>(this.baseUpload, body);
    request.pipe(takeUntilDestroyed(this.destroyRef), finalize(() => {
      this.saving = false; this.form.enable(); if (editing) this.mascotaCtrl.disable();
    })).subscribe({
      next: () => {
        this.dialogVisible = false;
        this.resetFileSelection();
        this.toast('success', editing ? 'Fotografía actualizada.' : 'Fotografías registradas.');
        this.loadData();
      },
      error: (err: HttpErrorResponse) => this.toast('error', this.errorMessage(err, 'No se pudo guardar. Revisa los archivos y la fecha.')),
    });
  }

  openDeleteConfirm(row: FotoVista): void {
    if (!this.ownRow(row) || this.busy || this.dialogVisible) return;
    this.fotoToDelete = row; this.confirmVisible = true;
  }
  cancelDelete(): void {
    if (this.deleting) return;
    this.confirmVisible = false; this.fotoToDelete = null;
  }
  confirmDelete(): void {
    const row = this.fotoToDelete;
    if (!row || !this.confirmVisible || !this.ownRow(row) || this.busy) return;
    this.deleting = true;
    this.http.delete<void>(`${this.baseFotos}${row.id}/`).pipe(takeUntilDestroyed(this.destroyRef), finalize(() => this.deleting = false)).subscribe({
      next: () => {
        this.confirmVisible = false; this.fotoToDelete = null;
        this.toast('success', 'Fotografía eliminada.'); this.loadData();
      },
      error: (err: HttpErrorResponse) => this.toast('error', this.errorMessage(err, 'No se pudo eliminar la fotografía.')),
    });
  }

  view(row: FotoVista): void {
    if (!this.canRead || this.busy || !this.validId(row.id) || !this.fotos.some(f => f.id === row.id && f.mascota === row.mascota)) return;
    this.previewVersion++;
    this.previewId = row.id;
    this.previewRetried = false;
    this.previewVisible = true;
    this.requestPreview(row);
  }

  private requestPreview(row: FotoVista): void {
    const version = this.previewVersion;
    const session = this.auth.getCurrentUser()?.id;
    this.viewing = true;
    this.previewUrl = null;
    this.previewFailed = false;
    this.http.get<FotoApi>(`${this.baseFotos}${row.id}/`)
      .pipe(takeUntilDestroyed(this.destroyRef), finalize(() => {
        if (version === this.previewVersion) this.viewing = false;
      })).subscribe({
        next: (photo: FotoApi) => {
          if (version !== this.previewVersion || !this.previewVisible || !this.canRead || this.auth.getCurrentUser()?.id !== session) return;
          const fresh = this.mapFoto(photo);
          if (fresh.id !== row.id || fresh.mascota !== row.mascota || !fresh.s3_url) {
            this.previewFailed = true; return;
          }
          this.previewUrl = fresh.s3_url;
          this.failedImages.delete(row.id);
          this.fotos = this.fotos.map(f => f.id === row.id ? { ...f, s3_url: fresh.s3_url } : f);
        },
        error: (err: HttpErrorResponse) => {
          if (version !== this.previewVersion || !this.previewVisible) return;
          this.previewFailed = true;
          this.toast('error', this.errorMessage(err, 'No se pudo consultar la fotografía.'));
        }
      });
  }

  previewImageFailed(url: string): void {
    if (!this.canRead || !this.previewVisible || this.viewing || this.previewUrl !== url) return;
    const row = this.fotos.find(f => f.id === this.previewId);
    if (!row || this.previewRetried) {
      this.previewFailed = true;
      this.previewUrl = null;
      return;
    }
    this.previewRetried = true;
    this.requestPreview(row);
  }
  private safeS3Url(value: unknown): boolean {
    if (typeof value !== 'string' || !value) return false;
    try {
      const u = new URL(value);
      return u.protocol === 'https:' && !u.username && !u.password && !u.port
        && /^(?:[a-z0-9.-]+\.)?s3(?:[.-][a-z0-9-]+)*\.amazonaws\.com$/.test(u.hostname);
    } catch { return false; }
  }
  thumbnailFailed(id: number, failedUrl: string | null): void {
    const row = this.fotos.find(f => f.id === id);
    if (!this.canRead || this.loading || !row || !this.validId(id) || row.s3_url !== failedUrl || this.failedImages.has(id)) return;
    this.failedImages.add(id);
    if (this.thumbnailRetries.has(id)) return;
    this.thumbnailRetries.add(id);
    const version = this.listVersion;
    const session = this.auth.getCurrentUser()?.id;
    this.http.get<FotoApi>(`${this.baseFotos}${id}/`)
      .pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
        next: (photo: FotoApi) => {
          if (version !== this.listVersion || !this.canRead || this.auth.getCurrentUser()?.id !== session) return;
          const current = this.fotos.find(f => f.id === id);
          if (!current || current.s3_url !== failedUrl) return;
          const fresh = this.mapFoto(photo);
          if (fresh.id !== id || fresh.mascota !== row.mascota || !fresh.s3_url || fresh.s3_url === failedUrl) return;
          this.fotos = this.fotos.map(f => f.id === id ? { ...f, s3_url: fresh.s3_url } : f);
          this.failedImages.delete(id);
        },
        error: () => { /* Se conserva el icono alternativo. */ }
      });
  }
  async copyPreviewUrl(): Promise<void> {
    const url = this.previewUrl;
    if (!this.canRead || !this.previewVisible || !url || !this.safeS3Url(url)) return;
    try {
      await navigator.clipboard.writeText(url);
      this.toast('success', 'URL temporal copiada.');
    } catch {
      this.toast('warn', 'No se pudo copiar automáticamente. Selecciona la URL y cópiala manualmente.');
    }
  }
  closePreview(): void {
    this.previewVersion++;
    this.viewing = false;
    this.previewVisible = false; this.previewUrl = null;
    this.previewId = null; this.previewFailed = false; this.previewRetried = false;
  }
  fechaErrorMessage(): string {
    if (this.fechaCtrl.hasError('required')) return 'La fecha es obligatoria.';
    if (this.fechaCtrl.hasError('futureDate')) return 'La fecha no puede ser futura.';
    return 'Fecha inválida.';
  }
  private errorMessage(error: HttpErrorResponse, fallback: string): string {
    switch (error.status) {
      case 0: return 'No se pudo conectar con el servidor.';
      case 401: return 'La sesión ha expirado o no es válida.';
      case 403: return 'No tienes autorización para esta operación.';
      case 404: return 'El registro ya no está disponible.';
      case 413: return 'Los archivos superan el tamaño permitido.';
      case 429: return 'Demasiadas solicitudes. Intenta más tarde.';
      default: return error.status >= 500 ? 'Error del servidor. Intenta más tarde.' : fallback;
    }
  }
  private toast(severity: 'success' | 'warn' | 'error', detail: string): void {
    this.msg.add({ severity, summary: severity === 'success' ? 'Éxito' : severity === 'warn' ? 'Aviso' : 'Error', detail });
  }
}
