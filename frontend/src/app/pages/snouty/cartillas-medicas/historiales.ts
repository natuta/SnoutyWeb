import { CommonModule } from '@angular/common';
import { Component, DestroyRef, OnInit, inject } from '@angular/core';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { finalize, map, Subscription } from 'rxjs';
import { TableModule } from 'primeng/table';
import { ButtonModule } from 'primeng/button';
import { DialogModule } from 'primeng/dialog';
import { InputTextModule } from 'primeng/inputtext';
import { environment } from '../../../../environments/environment';
import type { HistorialMedico } from '../../../models/snouty.models';

type HistorialApi = { id: number; cartilla_id: number; aws_s3_file: string | null };
type HistorialResumen = Pick<HistorialMedico, 'id' | 'cartilla'> & { disponible: boolean };

@Component({
    selector: 'app-snouty-historiales',
    standalone: true,
    imports: [CommonModule, TableModule, ButtonModule, DialogModule, InputTextModule],
    template: `
      <section class="history-shell">
        <header class="hero">
          <div class="hero-icon"><i class="pi pi-book" aria-hidden="true"></i></div>
          <div class="hero-copy">
            <h2>Historiales médicos</h2>
            <p>Consulta los documentos históricos de las cartillas médicas.</p>
          </div>
          <button pButton type="button" icon="pi pi-refresh" label="Actualizar"
            [disabled]="loading" (click)="loadHistoriales()"></button>
        </header>
        <div class="summary"><i class="pi pi-info-circle" aria-hidden="true"></i>
          <span>Los historiales se generan automáticamente al registrar o actualizar una cartilla médica. Su consulta es de solo lectura.</span>
        </div>
        <div class="history-card">
          <div class="toolbar">
            <div><strong>Documentos registrados</strong><small class="muted block">{{ historiales.length }} historiales</small></div>
            <div class="search"><i class="pi pi-search" aria-hidden="true"></i>
              <input #search pInputText type="search" placeholder="Buscar ID o cartilla" aria-label="Buscar ID o cartilla"
                [value]="query" (input)="filter(search.value)" />
            </div>
          </div>
          <p *ngIf="error" class="error" role="alert">{{ error }}</p>
          <p-table [value]="filtrados" [loading]="loading" [paginator]="true" [rows]="10"
            [rowsPerPageOptions]="[10,20,50]" dataKey="id" [scrollable]="true" [tableStyle]="{'min-width':'40rem'}">
            <ng-template pTemplate="header"><tr><th>ID</th><th>Cartilla médica</th><th>Documento</th><th>Acciones</th></tr></ng-template>
            <ng-template pTemplate="body" let-row><tr>
              <td><strong>#{{ row.id }}</strong></td>
              <td><i class="pi pi-file mr-2" aria-hidden="true"></i>#{{ row.cartilla }}</td>
              <td><span class="status" [class.available]="row.disponible">{{ row.disponible ? 'Disponible' : 'Sin documento disponible' }}</span></td>
              <td><button pButton type="button" icon="pi pi-eye" label="Consultar" [text]="true" [disabled]="loading" (click)="view(row)"></button></td>
            </tr></ng-template>
            <ng-template pTemplate="emptymessage"><tr><td colspan="4" class="empty">
              {{ loading ? 'Cargando historiales…' : error ? 'No se pudo cargar el listado.' : query ? 'No hay coincidencias.' : 'No hay historiales registrados.' }}
            </td></tr></ng-template>
          </p-table>
        </div>
      </section>
      <p-dialog [(visible)]="dialogVisible" [modal]="true" [draggable]="false" [resizable]="false"
        [style]="{width:'560px',maxWidth:'94vw'}" header="Historial médico" (onHide)="closeDialog()">
        <div *ngIf="selected as item" class="detail">
          <div class="document-icon"><i class="pi pi-file" aria-hidden="true"></i></div>
          <h3>Documento histórico #{{ item.id }}</h3>
          <p class="muted">Archivo JSON · Solo lectura</p>
          <div class="meta"><div><small>Historial</small><strong>#{{ item.id }}</strong></div><div><small>Cartilla médica</small><strong>#{{ item.cartilla }}</strong></div></div>
          <p *ngIf="detailLoading" role="status"><i class="pi pi-spin pi-spinner mr-2"></i>Consultando documento…</p>
          <p *ngIf="detailError" class="error" role="alert">{{ detailError }}</p>
          <button pButton type="button" icon="pi pi-external-link" label="Abrir historial" [disabled]="detailLoading || !item.disponible" (click)="openDocument()"></button>
          <small class="muted"><i class="pi pi-lock" aria-hidden="true"></i> Acceso temporal. El enlace se genera automáticamente al abrir el documento.</small>
        </div>
        <ng-template pTemplate="footer"><button pButton type="button" label="Cerrar" [text]="true" (click)="closeDialog()"></button></ng-template>
      </p-dialog>
    `,
    styles: [`
      .history-shell {max-width:1200px;margin:auto;display:grid;gap:1rem;padding:.5rem;}
      .hero {display:flex;align-items:center;gap:1rem;flex-wrap:wrap;padding:1.4rem;border:1px solid var(--surface-border,#e2e8f0);border-radius:18px;background:var(--surface-card,#fff);}
      .hero-icon,.document-icon {display:grid;place-items:center;background:#e8f5f0;color:#047857;border-radius:14px;width:54px;height:54px;font-size:1.5rem;flex-shrink:0;}
      .hero-copy {flex:1;min-width:180px;} h2,h3,p {margin:0;} .hero-copy p {margin-top:.35rem;color:var(--text-color-secondary,#64748b);}
      .summary {display:flex;gap:.75rem;align-items:center;padding:.9rem 1rem;border-radius:12px;background:var(--surface-card,#fff);border:1px solid var(--surface-border,#e2e8f0);color:var(--text-color-secondary,#64748b);font-size:.9rem;}
      .history-card {border:1px solid var(--surface-border,#e2e8f0);border-radius:18px;background:var(--surface-card,#fff);overflow:hidden;padding:1rem;}
      .toolbar {display:flex;justify-content:space-between;align-items:center;gap:1rem;flex-wrap:wrap;margin-bottom:1rem;}
      .search {display:flex;align-items:center;gap:.6rem;max-width:100%;} .search input {width: min(280px,65vw);}
      .muted {color:var(--text-color-secondary,#64748b);} .block {display:block;margin-top:.3rem;}
      .status {display:inline-block;padding:.35rem .65rem;border-radius:8px;background:var(--surface-100,#f1f5f9);font-size:.8rem;}
      .status.available {background:#e8f5f0;color:#047857;}
      .empty {text-align:center;padding:2rem;color:var(--text-color-secondary,#64748b);}
      .detail {display:flex;flex-direction:column;align-items:center;text-align:center;gap:.85rem;}
      .document-icon {width:72px;height:72px;font-size:2rem;}
      .meta {display:grid;grid-template-columns:1fr 1fr;gap:.75rem;width:100%;}
      .meta div {display:grid;gap:.35rem;text-align:left;padding:1rem;border:1px solid var(--surface-border,#e2e8f0);border-radius:12px;}
      .meta small {color:var(--text-color-secondary,#64748b);}
      .error {padding:.8rem;border-radius:10px;background:#fef2f2;color:#991b1b;margin:.5rem 0;overflow-wrap:anywhere;}
      @media(max-width:640px){.history-shell{padding:0}.hero,.history-card{padding:1rem}.hero-copy{min-width:130px}}
    `]
})
export class SnoutyHistorialesPage implements OnInit {
    private readonly http = inject(HttpClient);
    private readonly destroyRef = inject(DestroyRef);
    private readonly baseUrl = `${environment.apiUrl.replace(/\/+$/, '')}/historiales-medicos/`;
    private detailRequest?: Subscription;
    private pendingWindow: Window | null = null;
    historiales: HistorialResumen[] = [];
    filtrados: HistorialResumen[] = [];
    selected: HistorialResumen | null = null;
    dialogVisible = false;
    loading = false;
    detailLoading = false;
    error = '';
    detailError = '';
    query = '';

    ngOnInit(): void {
        this.destroyRef.onDestroy(() => this.cancelDetail());
        this.loadHistoriales();
    }
    private adaptar(data: HistorialApi): HistorialResumen {
        return { id: data.id, cartilla: data.cartilla_id, disponible: !!this.safeDocumentUrl(data.aws_s3_file) };
    }
    filter(value: string): void {
        this.query = value;
        const q = value.trim().replace(/^#/, '');
        this.filtrados = this.historiales.filter(r => String(r.id).includes(q) || String(r.cartilla).includes(q));
    }
    loadHistoriales(): void {
        if (this.loading) return;
        this.closeDialog();
        this.error = ''; this.loading = true; this.historiales = []; this.filter(this.query);
        this.http.get<HistorialApi[]>(this.baseUrl).pipe(
            map((rows: HistorialApi[]) => rows.map(r => this.adaptar(r))),
            takeUntilDestroyed(this.destroyRef), finalize(() => this.loading = false)
        ).subscribe({
            next: rows => { this.historiales = rows; this.filter(this.query); },
            error: (err: unknown) => { this.error = this.errorMessage(err); }
        });
    }
    view(row: HistorialResumen): void {
        const known = this.historiales.find(r => r.id === row.id && r.cartilla === row.cartilla);
        if (!known || !Number.isSafeInteger(row.id) || row.id <= 0 || this.loading) return;
        this.cancelDetail(); this.selected = known; this.dialogVisible = true; this.detailError = '';
        this.requestDocument(known, false);
    }
    openDocument(): void {
        if (!this.selected || !this.dialogVisible || this.detailLoading) return;
        // Abrir durante el gesto del usuario evita el bloqueo de ventanas emergentes.
        const tab = window.open('about:blank', '_blank');
        if (!tab) { this.detailError = 'Permite las ventanas emergentes para abrir el historial.'; return; }
        tab.opener = null;
        this.pendingWindow = tab;
        this.requestDocument(this.selected, true);
    }
    private requestDocument(row: HistorialResumen, open: boolean): void {
        this.detailLoading = true; this.detailError = '';
        this.detailRequest = this.http.get<HistorialApi>(`${this.baseUrl}${row.id}/`).pipe(
            takeUntilDestroyed(this.destroyRef), finalize(() => { this.detailLoading = false; })
        ).subscribe({
            next: (data: HistorialApi) => {
                if (!this.dialogVisible || this.selected?.id !== row.id) { this.closePendingWindow(); return; }
                if (data.id !== row.id || data.cartilla_id !== row.cartilla) {
                    this.detailError = 'Respuesta inesperada del servidor.'; this.closePendingWindow(); return;
                }
                const url = this.safeDocumentUrl(data.aws_s3_file);
                this.selected = this.adaptar(data);
                this.historiales = this.historiales.map(r => r.id === row.id ? this.adaptar(data) : r);
                this.filter(this.query);
                if (!url) { this.detailError = 'El documento no está disponible.'; this.closePendingWindow(); return; }
                if (open) {
                    const tab = this.pendingWindow; this.pendingWindow = null;
                    if (tab && !tab.closed) {
                        // Navegar mediante un enlace sin referente; nunca modificar la URL firmada.
                        try {
                            const link = tab.document.createElement('a');
                            link.href = url; link.rel = 'noreferrer noopener'; link.referrerPolicy = 'no-referrer';
                            tab.document.body.appendChild(link); link.click();
                        } catch {
                            tab.close(); this.detailError = 'No se pudo abrir el documento. Intenta nuevamente.';
                        }
                    }
                }
            },
            error: (err: unknown) => { this.detailError = this.errorMessage(err); this.closePendingWindow(); }
        });
    }
    private closePendingWindow(): void { this.pendingWindow?.close(); this.pendingWindow = null; }
    private cancelDetail(): void { this.detailRequest?.unsubscribe(); this.detailRequest = undefined; this.closePendingWindow(); this.detailLoading = false; }
    closeDialog(): void { this.cancelDetail(); this.dialogVisible = false; this.selected = null; this.detailError = ''; }
    private safeDocumentUrl(value: unknown): string | null {
        if (typeof value !== 'string' || !value) return null;
        try {
            const url = new URL(value);
            const s3Host = /^(?:[a-z0-9.-]+\.)?s3(?:[.-][a-z0-9-]+)*\.amazonaws\.com$/i;
            return url.protocol === 'https:' && !url.username && !url.password && !url.port && s3Host.test(url.hostname) ? value : null;
        } catch { return null; }
    }
    private errorMessage(error: unknown): string {
        if (error instanceof HttpErrorResponse) {
            if (error.status === 401) return 'Tu sesión no es válida o ha vencido.';
            if (error.status === 403) return 'No tienes permiso para consultar este historial.';
            if (error.status === 404) return 'El historial no está disponible.';
            if (error.status === 0) return 'No se pudo conectar con el servidor.';
            if (error.status === 429) return 'Demasiadas solicitudes. Intenta más tarde.';
        }
        return 'No se pudo consultar el historial. Intenta nuevamente.';
    }
}
