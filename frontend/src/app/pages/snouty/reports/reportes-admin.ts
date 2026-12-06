import {
  Component,
  OnInit,
  DestroyRef,
  inject
} from '@angular/core';

import { CommonModule } from '@angular/common';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';

import {
  Observable,
  forkJoin,
  finalize,
  switchMap,
  map,
  of
} from 'rxjs';

import { ButtonModule } from 'primeng/button';
import { ChartModule } from 'primeng/chart';
import { TableModule } from 'primeng/table';
import { ToastModule } from 'primeng/toast';
import { ProgressBarModule } from 'primeng/progressbar';
import { MessageService } from 'primeng/api';

import type {
  ChartData,
  ChartOptions
} from 'chart.js';

// Contratos de lectura específicos del API de reportes.
interface Mascota {
  id: number;
  nombre: string;
  sexo: 'M' | 'F';
  estado: 'DISPONIBLE' | 'RESERVADO' | 'INACTIVO';
  raza_id: number;
  especie_id: number;
}
interface Especie { id: number; nombre: string; }
interface Raza { id: number; nombre: string; especie_id: number; }
interface SolicitudAdopcion {
  id: number;
  mascota: number;
  estado: 'PENDIENTE' | 'APROBADA' | 'RECHAZADA';
}
interface SeguimientoConfig {
  id: number;
  solicitud: number;
  activo: boolean;
  modo: 'AUTO' | 'MANUAL';
  frecuencia: number | null;
  inicio: string | null;
  estado_seguimiento: 'CONFIGURADO' | 'EN_CURSO' | 'SUSPENDIDO' | 'FINALIZADO';
}
interface SeguimientoSolicitud {
  id: number;
  seguimiento: number;
  solicitud: number;
  fecha: string;
}

import { AuthService } from '../../auth/services/auth.service';
import { environment } from '../../../../environments/environment';

interface ApiPage<T> {
  count: number;
  next: string | null;
  results: T[];
}

interface ReporteFila {
  concepto: string;
  cantidad: number;
}

interface Reporte {
  id: string;
  titulo: string;
  descripcion: string;
  filas: ReporteFila[];
  chart: ChartData<'bar'>;
}

interface Indicador {
  titulo: string;
  valor: number;
  icono: string;
  color: string;
  descripcion: string;
}

interface SeguimientoDetalle {
  id: number;
  solicitud: number;
  mascota: string;
  modo: string;
  frecuencia: string;
  evidencias: number;
  ultimoEnvio: string | null;
  estado: string;
}

@Component({
  selector: 'app-reportes-admin',
  standalone: true,

  imports: [
    CommonModule,
    ButtonModule,
    ChartModule,
    TableModule,
    ToastModule,
    ProgressBarModule
  ],

  templateUrl: './reportes-admin.html',

  providers: [MessageService],

  styles: [`
    .report-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 1rem;
    }

    .report-title {
      font-size: 1.25rem;
      font-weight: 700;
    }

    .report-subtitle {
      color: var(--text-color-secondary, #64748b);
      font-size: .875rem;
      margin-top: .35rem;
    }

    .report-card {
      height: 100%;
      margin-bottom: 0;
    }

    .kpi-value {
      font-size: 2rem;
      font-weight: 700;
      line-height: 1.2;
    }

    .kpi-icon {
      display: flex;
      justify-content: center;
      align-items: center;
      width: 3rem;
      height: 3rem;
      border-radius: 12px;
      flex-shrink: 0;
    }

    .report-chart {
      margin-top: 1rem;
      margin-bottom: 1rem;
    }

    .report-error {
      padding: 1rem;
      border-radius: 12px;
      background: #fdecec;
      color: #991b1b;
    }

    .report-empty {
      padding: 1.5rem;
      text-align: center;
      color: #64748b;
    }

    .report-note {
      padding: .85rem;
      border-radius: 10px;
      background: var(--surface-ground, #f8fafc);
      font-size: .85rem;
      line-height: 1.5;
    }

    .estado-pill {
      display: inline-block;
      border-radius: 999px;
      padding: .35rem .7rem;
      font-size: .75rem;
      font-weight: 600;
    }

    .estado-ok {
      background: #dcfce7;
      color: #166534;
    }

    .estado-warning {
      background: #fef3c7;
      color: #92400e;
    }

    .estado-neutral {
      background: #f1f5f9;
      color: #475569;
    }

    @media (max-width: 640px) {
      .report-header {
        align-items: flex-start;
      }

      .report-header button {
        width: 100%;
      }
    }
  `]
})
export class ReportesAdminPage implements OnInit {

  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthService);
  private readonly msg = inject(MessageService);
  private readonly destroyRef = inject(DestroyRef);

  private readonly apiUrl =
    environment.apiUrl.replace(/\/+$/, '');

  private readonly endpoints = {
    mascotas: `${this.apiUrl}/mascotas/`,
    especies: `${this.apiUrl}/especies/`,
    razas: `${this.apiUrl}/razas/`,
    solicitudes: `${this.apiUrl}/solicitudes-adopcion/`,
    seguimientos: `${this.apiUrl}/seguimiento-config/`,
    evidencias: `${this.apiUrl}/seguimientos/evidencias/`
  };

  private readonly colores = [
    '#10b981',
    '#3b82f6',
    '#8b5cf6',
    '#f59e0b',
    '#ef4444',
    '#06b6d4',
    '#64748b'
  ];

  loading = false;
  exporting = false;
  loaded = false;

  loadError = '';

  fechaActualizacion: Date | null = null;

  indicadores: Indicador[] = [];
  reportes: Reporte[] = [];

  seguimientoDetalle: SeguimientoDetalle[] = [];

  readonly chartOptions: ChartOptions<'bar'> = {
    responsive: true,
    maintainAspectRatio: false,

    plugins: {
      legend: {
        display: false
      }
    },

    scales: {
      x: {
        ticks: {
          autoSkip: false
        }
      },
      y: {
        beginAtZero: true,
        ticks: {
          precision: 0
        }
      }
    }
  };

  get isAdmin(): boolean {
    return this.auth.hasRole(['ADMIN']);
  }

  get busy(): boolean {
    return this.loading || this.exporting;
  }

  ngOnInit(): void {
    this.refresh();
  }

  // Consulta listas completas, incluyendo paginación DRF.

  private getAll<T>(
    endpoint: string
  ): Observable<T[]> {

    const base = new URL(endpoint);
    const visited = new Set<string>();

    const readPage = (
      url: string
    ): Observable<T[]> => {

      const parsed = new URL(url, base);

      // Evita enviar peticiones autenticadas
      // a dominios o rutas no autorizadas.

      if (
        parsed.origin !== base.origin ||
        parsed.pathname !== base.pathname ||
        parsed.username ||
        parsed.password
      ) {
        throw new Error('URL de paginación no autorizada.');
      }

      if (
        visited.has(parsed.href) ||
        visited.size >= 10000
      ) {
        throw new Error('Paginación inválida.');
      }

      visited.add(parsed.href);

      return this.http
        .get<T[] | ApiPage<T>>(parsed.href)
        .pipe(
          switchMap(response => {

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
              throw new Error(
                'Formato de respuesta inesperado.'
              );
            }

            const rows = response.results;

            if (!response.next) {
              return of(rows);
            }

            return readPage(response.next).pipe(
              map(nextRows => [
                ...rows,
                ...nextRows
              ])
            );
          })
        );
    };

    return readPage(endpoint);
  }

  refresh(): void {

    if (!this.isAdmin || this.busy) {
      return;
    }

    this.loading = true;
    this.loaded = false;
    this.loadError = '';

    this.indicadores = [];
    this.reportes = [];
    this.seguimientoDetalle = [];
    this.fechaActualizacion = null;

    forkJoin({
      mascotas: this.getAll<Mascota>(
        this.endpoints.mascotas
      ),

      especies: this.getAll<Especie>(
        this.endpoints.especies
      ),

      razas: this.getAll<Raza>(
        this.endpoints.razas
      ),

      solicitudes: this.getAll<SolicitudAdopcion>(
        this.endpoints.solicitudes
      ),

      seguimientos: this.getAll<SeguimientoConfig>(
        this.endpoints.seguimientos
      ),

      evidencias: this.getAll<SeguimientoSolicitud>(
        this.endpoints.evidencias
      )
    })
      .pipe(
        takeUntilDestroyed(this.destroyRef),

        finalize(() => {
          this.loading = false;
        })
      )
      .subscribe({

        next: data => {

          if (!this.isAdmin) {
            return;
          }

          try {

            this.generarReportes(
              data.mascotas,
              data.especies,
              data.razas,
              data.solicitudes,
              data.seguimientos,
              data.evidencias
            );

            this.fechaActualizacion = new Date();
            this.loaded = true;

          } catch (error: unknown) {

            // No registrar respuestas completas ni URLs firmadas.
            console.error('[SNOUTY] Error de consistencia:', error instanceof Error ? error.message : 'Error desconocido');
            this.indicadores = [];
            this.reportes = [];
            this.seguimientoDetalle = [];

            this.loadError =
              'Los datos recibidos no permiten generar reportes consistentes. ' +
              (error instanceof Error ? error.message : 'Revisa la consola.');

            this.toast(
              'error',
              'Datos inconsistentes',
              this.loadError
            );
          }
        },

        error: (error: HttpErrorResponse) => {

          this.loaded = false;

          this.loadError = this.httpError(error);

          this.toast(
            'error',
            'Error de consulta',
            this.loadError
          );
        }
      });
  }

  private generarReportes(
    mascotas: Mascota[],
    especies: Especie[],
    razas: Raza[],
    solicitudes: SolicitudAdopcion[],
    seguimientos: SeguimientoConfig[],
    evidencias: SeguimientoSolicitud[]
  ): void {

    // Identificadores únicos para evitar conteos dobles.

    mascotas = this.uniqueRows(mascotas);
    especies = this.uniqueRows(especies);
    razas = this.uniqueRows(razas);
    solicitudes = this.uniqueRows(solicitudes);
    seguimientos = this.uniqueRows(seguimientos);
    evidencias = this.uniqueRows(evidencias);

    const mascotasMap = new Map(
      mascotas.map(m => [m.id, m])
    );

    const especiesMap = new Map(
      especies.map(e => [e.id, e.nombre])
    );

    const razasMap = new Map(
      razas.map(r => [r.id, r])
    );

    const solicitudesMap = new Map(
      solicitudes.map(s => [s.id, s])
    );

    const seguimientoMap = new Map(
      seguimientos.map(s => [s.id, s])
    );

    // Validación de datos utilizados en los cálculos.

    for (const mascota of mascotas) {

      if (
        !['DISPONIBLE', 'RESERVADO', 'INACTIVO']
          .includes(mascota.estado) ||

        !['M', 'F'].includes(mascota.sexo) ||

        !razasMap.has(mascota.raza_id) ||
        razasMap.get(mascota.raza_id)?.especie_id !== mascota.especie_id
      ) {
        throw new Error(`Mascota #${mascota.id}: estado, sexo o relación raza/especie inválidos.`);
      }
    }

    for (const raza of razas) {

      if (!especiesMap.has(raza.especie_id)) {
        throw new Error(`Raza #${raza.id}: especie inexistente.`);
      }
    }

    for (const solicitud of solicitudes) {

      if (
        !['PENDIENTE', 'APROBADA', 'RECHAZADA']
          .includes(solicitud.estado) ||

        !mascotasMap.has(solicitud.mascota)
      ) {
        throw new Error(`Solicitud #${solicitud.id}: estado o mascota inválidos.`);
      }
    }

    const configuracionesPorSolicitud =
      new Set<number>();

    for (const seguimiento of seguimientos) {

      if (
        !solicitudesMap.has(seguimiento.solicitud) ||

        solicitudesMap.get(seguimiento.solicitud)
          ?.estado !== 'APROBADA' ||

        configuracionesPorSolicitud.has(
          seguimiento.solicitud
        ) ||

        !['AUTO', 'MANUAL'].includes(
          seguimiento.modo
        )
      ) {
        throw new Error(`Seguimiento #${seguimiento.id}: solicitud, modo o configuración duplicada inválidos.`);
      }

      configuracionesPorSolicitud.add(
        seguimiento.solicitud
      );
    }

    // 1. Inventario de mascotas.

    const disponibles = mascotas.filter(
      m => m.estado === 'DISPONIBLE'
    ).length;

    const reservadas = mascotas.filter(
      m => m.estado === 'RESERVADO'
    ).length;

    const inactivas = mascotas.filter(
      m => m.estado === 'INACTIVO'
    ).length;

    // 2. Clasificación por sexo.

    const machos = mascotas.filter(
      m => m.sexo === 'M'
    ).length;

    const hembras = mascotas.filter(
      m => m.sexo === 'F'
    ).length;

    // 3. Clasificación por especie y raza.

    const especiesCount = new Map<number, number>();
    const razasCount = new Map<number, number>();

    let perros = 0;
    let gatos = 0;

    for (const mascota of mascotas) {

      const raza = razasMap.get(mascota.raza_id)!;

      const especieNombre =
        especiesMap.get(raza.especie_id)!;

      especiesCount.set(
        raza.especie_id,
        (especiesCount.get(raza.especie_id) ?? 0) + 1
      );

      razasCount.set(
        raza.id,
        (razasCount.get(raza.id) ?? 0) + 1
      );

      const nombre =
        this.normalizarTexto(especieNombre);

      if (
        [
          'perro',
          'perros',
          'canino',
          'caninos',
          'canina',
          'caninas',
          'canis familiaris',
          'canis lupus familiaris'
        ].includes(nombre)
      ) {
        perros++;
      }

      if (
        [
          'gato',
          'gatos',
          'felino',
          'felinos',
          'felina',
          'felinas',
          'felis catus'
        ].includes(nombre)
      ) {
        gatos++;
      }
    }

    const otrasEspecies =
      mascotas.length - perros - gatos;

    const filasEspecies = especies.map(e => ({
      concepto: e.nombre,
      cantidad: especiesCount.get(e.id) ?? 0
    }));

    filasEspecies.sort(
      (a, b) => b.cantidad - a.cantidad
    );

    const filasRazas = razas.map(r => ({
      concepto:
        `${especiesMap.get(r.especie_id)} - ${r.nombre}`,

      cantidad: razasCount.get(r.id) ?? 0
    }));

    filasRazas.sort(
      (a, b) => b.cantidad - a.cantidad
    );

    // 4. Solicitudes de adopción.

    const aprobadas = solicitudes.filter(
      s => s.estado === 'APROBADA'
    );

    const rechazadas = solicitudes.filter(
      s => s.estado === 'RECHAZADA'
    ).length;

    const pendientes = solicitudes.filter(
      s => s.estado === 'PENDIENTE'
    ).length;

    const mascotasAdoptadas = new Set(
      aprobadas.map(s => s.mascota)
    ).size;

    const resueltas =
      aprobadas.length + rechazadas;

    const tasaAprobacion = resueltas
      ? Number(
          (
            aprobadas.length / resueltas * 100
          ).toFixed(1)
        )
      : 0;

    // 5. Seguimientos postadopción.

    const iniciados = seguimientos.filter(
      s => !!s.inicio
    );

    const activos = iniciados.filter(
      s => s.activo && s.estado_seguimiento !== 'FINALIZADO'
    );

    const sinIniciar =
      seguimientos.length - iniciados.length;

    const sinConfiguracion = aprobadas.filter(
      s => !configuracionesPorSolicitud.has(s.id)
    ).length;

    const automaticos = seguimientos.filter(
      s => s.modo === 'AUTO'
    ).length;

    const manuales = seguimientos.filter(
      s => s.modo === 'MANUAL'
    ).length;

    // 6. Evidencias enviadas.

    const evidenciasPorSeguimiento =
      new Map<number, number>();

    const ultimoEnvio =
      new Map<number, string>();

    for (const evidencia of evidencias) {

      if (
        !seguimientoMap.has(evidencia.seguimiento) ||
        seguimientoMap.get(evidencia.seguimiento)?.solicitud !== evidencia.solicitud
      ) {
        throw new Error(
          `Evidencia #${evidencia.id}: seguimiento o solicitud inconsistente.`
        );
      }

      const fecha = Date.parse(evidencia.fecha);

      if (!Number.isFinite(fecha)) {
        throw new Error(
          `Evidencia #${evidencia.id}: fecha inválida.`
        );
      }

      const id = evidencia.seguimiento;

      evidenciasPorSeguimiento.set(
        id,
        (evidenciasPorSeguimiento.get(id) ?? 0) + 1
      );

      const ultima = ultimoEnvio.get(id);

      if (
        !ultima ||
        fecha > Date.parse(ultima)
      ) {
        ultimoEnvio.set(
          id,
          evidencia.fecha
        );
      }
    }

    const conEvidencias = iniciados.filter(
      s => (
        evidenciasPorSeguimiento.get(s.id) ?? 0
      ) > 0
    ).length;

    const sinEvidencias = iniciados.filter(
      s => !evidenciasPorSeguimiento.has(s.id)
    ).length;

    const activosSinEvidencias = activos.filter(
      s => !evidenciasPorSeguimiento.has(s.id)
    ).length;

    // Detalle de seguimiento sin datos personales
    // ni enlaces privados de AWS S3.

    this.seguimientoDetalle = seguimientos.map(s => {

      const solicitud =
        solicitudesMap.get(s.solicitud)!;

      const mascota =
        mascotasMap.get(solicitud.mascota)!;

      const cantidad =
        evidenciasPorSeguimiento.get(s.id) ?? 0;

      let estado = 'SIN INICIAR';

      if (s.inicio) {
        estado = cantidad > 0
          ? 'CON EVIDENCIAS'
          : 'SIN EVIDENCIAS';
      }

      return {
        id: s.id,
        solicitud: s.solicitud,
        mascota: mascota.nombre,
        modo: s.modo,
        frecuencia: s.frecuencia
          ? `${s.frecuencia} días`
          : 'Manual',

        evidencias: cantidad,

        ultimoEnvio:
          ultimoEnvio.get(s.id) ?? null,

        estado
      };
    });

    // Indicadores principales.

    this.indicadores = [

      {
        titulo: 'Mascotas registradas',
        valor: mascotas.length,
        icono: 'pi-heart',
        color: '#10b981',
        descripcion: 'Total del inventario'
      },

      {
        titulo: 'Disponibles',
        valor: disponibles,
        icono: 'pi-check-circle',
        color: '#3b82f6',
        descripcion: 'Disponibles para adopción'
      },

      {
        titulo: 'Mascotas con adopción aprobada',
        valor: mascotasAdoptadas,
        icono: 'pi-home',
        color: '#8b5cf6',
        descripcion: 'Mascotas distintas'
      },

      {
        titulo: 'Solicitudes rechazadas',
        valor: rechazadas,
        icono: 'pi-times-circle',
        color: '#ef4444',
        descripcion: 'Solicitudes de adopción'
      },

      {
        titulo: 'Perros',
        valor: perros,
        icono: 'pi-heart-fill',
        color: '#f59e0b',
        descripcion: 'Especies caninas reconocidas'
      },

      {
        titulo: 'Gatos',
        valor: gatos,
        icono: 'pi-heart-fill',
        color: '#06b6d4',
        descripcion: 'Especies felinas reconocidas'
      },

      {
        titulo: 'Evidencias enviadas',
        valor: evidencias.length,
        icono: 'pi-images',
        color: '#10b981',
        descripcion: 'Registros de evidencia'
      },

      {
        titulo: 'Seguimientos sin evidencias',
        valor: sinEvidencias,
        icono: 'pi-clock',
        color: '#f59e0b',
        descripcion: 'Seguimientos ya iniciados'
      }
    ];

    // Reportes independientes.

    this.reportes = [

      this.crearReporte(
        'inventario',
        'Inventario de mascotas',
        'Cantidad de mascotas registradas según su estado actual.',
        [
          {
            concepto: 'Disponibles',
            cantidad: disponibles
          },
          {
            concepto: 'Reservadas',
            cantidad: reservadas
          },
          {
            concepto: 'Inactivas',
            cantidad: inactivas
          }
        ]
      ),

      this.crearReporte(
        'sexo',
        'Mascotas por sexo',
        'Distribución de todas las mascotas registradas.',
        [
          {
            concepto: 'Machos',
            cantidad: machos
          },
          {
            concepto: 'Hembras',
            cantidad: hembras
          }
        ]
      ),

      this.crearReporte(
        'perros-gatos',
        'Perros, gatos y otras especies',
        'Clasificación según los nombres del catálogo de especies.',
        [
          {
            concepto: 'Perros',
            cantidad: perros
          },
          {
            concepto: 'Gatos',
            cantidad: gatos
          },
          {
            concepto: 'Otras especies',
            cantidad: otrasEspecies
          }
        ]
      ),

      this.crearReporte(
        'especies',
        'Mascotas por especie',
        'Cantidad real de mascotas por cada especie registrada.',
        filasEspecies
      ),

      this.crearReporte(
        'razas',
        'Mascotas por raza',
        'Cantidad real de mascotas por especie y raza.',
        filasRazas
      ),

      this.crearReporte(
        'adopciones',
        'Solicitudes de adopción',
        `Tasa de aprobación sobre solicitudes resueltas: ${
          resueltas ? tasaAprobacion + '%' : 'No aplicable'
        }.`,
        [
          {
            concepto: 'Aprobadas',
            cantidad: aprobadas.length
          },
          {
            concepto: 'Rechazadas',
            cantidad: rechazadas
          },
          {
            concepto: 'Pendientes',
            cantidad: pendientes
          }
        ]
      ),

      this.crearReporte(
        'mascotas-adoptadas',
        'Mascotas con adopción aprobada',
        'Cuenta mascotas distintas con solicitud aprobada. No certifica la entrega física.',
        [
          {
            concepto: 'Mascotas con adopción aprobada',
            cantidad: mascotasAdoptadas
          }
        ]
      ),

      this.crearReporte(
        'seguimientos',
        'Seguimientos postadopción',
        'Estado de las configuraciones de seguimiento y solicitudes aprobadas.',
        [
          {
            concepto: 'Configurados',
            cantidad: seguimientos.length
          },
          {
            concepto: 'Iniciados',
            cantidad: iniciados.length
          },
          {
            concepto: 'Iniciados y activos',
            cantidad: activos.length
          },
          {
            concepto: 'Sin iniciar',
            cantidad: sinIniciar
          },
          {
            concepto: 'Aprobadas sin configuración',
            cantidad: sinConfiguracion
          },
          {
            concepto: 'Automáticos',
            cantidad: automaticos
          },
          {
            concepto: 'Manuales',
            cantidad: manuales
          }
        ]
      ),

      this.crearReporte(
        'evidencias',
        'Evidencias de seguimiento',
        'Evidencias registradas y seguimientos iniciados con o sin envíos. Los grupos activos son subconjuntos.',
        [
          {
            concepto: 'Evidencias enviadas',
            cantidad: evidencias.length
          },
          {
            concepto: 'Seguimientos con evidencias',
            cantidad: conEvidencias
          },
          {
            concepto: 'Seguimientos sin evidencias',
            cantidad: sinEvidencias
          },
          {
            concepto: 'Activos sin evidencias',
            cantidad: activosSinEvidencias
          }
        ]
      )
    ];
  }

  private crearReporte(
    id: string,
    titulo: string,
    descripcion: string,
    filas: ReporteFila[]
  ): Reporte {

    return {

      id,
      titulo,
      descripcion,
      filas,

      chart: {
        labels: filas.map(
          fila => fila.concepto
        ),

        datasets: [
          {
            label: 'Cantidad',

            data: filas.map(
              fila => fila.cantidad
            ),

            backgroundColor: filas.map(
              (_, index) =>
                this.colores[
                  index % this.colores.length
                ]
            ),

            borderRadius: 5,

            maxBarThickness: 65
          }
        ]
      }
    };
  }

  private uniqueRows<T extends { id: number }>(
    rows: T[]
  ): T[] {

    const map = new Map<number, T>();

    for (const row of rows) {

      if (
        !Number.isSafeInteger(row.id) ||
        row.id <= 0
      ) {
        throw new Error(
          'Identificador inválido.'
        );
      }

      map.set(row.id, row);
    }

    return [...map.values()];
  }

  private normalizarTexto(value: string): string {

    return value
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim()
      .replace(/\s+/g, ' ')
      .toLowerCase();
  }

  estadoClass(estado: string): string {

    switch (estado) {

      case 'CON EVIDENCIAS':
        return 'estado-ok';

      case 'SIN EVIDENCIAS':
        return 'estado-warning';

      default:
        return 'estado-neutral';
    }
  }

  // Exportación de un reporte o todos los reportes.

  async exportPdf(reporteId?: string): Promise<void> {

    if (
      !this.isAdmin ||
      !this.loaded ||
      this.busy ||
      !this.fechaActualizacion
    ) {
      return;
    }

    const seleccionados = reporteId

      ? this.reportes.filter(
          reporte => reporte.id === reporteId
        )

      : [...this.reportes];

    if (!seleccionados.length) {
      return;
    }

    this.exporting = true;

    try {

      const { default: jsPDF } = await import('jspdf');

      if (
        !this.isAdmin ||
        this.destroyRef.destroyed
      ) {
        return;
      }

      const pdf = new jsPDF({
        orientation: 'portrait',
        unit: 'mm',
        format: 'a4'
      });

      const pageWidth =
        pdf.internal.pageSize.getWidth();

      const pageHeight =
        pdf.internal.pageSize.getHeight();

      const margin = 15;

      const contentWidth =
        pageWidth - margin * 2;

      const dateText =
        this.fechaActualizacion.toLocaleString(
          'es-BO',
          {
            timeZone: 'America/La_Paz'
          }
        );

      const tituloDocumento =
        reporteId
          ? seleccionados[0].titulo
          : 'Reporte estadístico general';

      pdf.setProperties({
        title: `SNOUTY - ${tituloDocumento}`,
        subject: 'Estadísticas del sistema de adopción',
        author: 'SNOUTY',
        creator: 'SNOUTY'
      });

      let y = 0;

      const encabezado = (): void => {

        pdf.setFillColor(16, 185, 129);

        pdf.rect(
          0,
          0,
          pageWidth,
          27,
          'F'
        );

        pdf.setTextColor(255, 255, 255);

        pdf.setFont('helvetica', 'bold');
        pdf.setFontSize(21);

        pdf.text(
          'SNOUTY',
          margin,
          12
        );

        pdf.setFont('helvetica', 'normal');
        pdf.setFontSize(9);

        pdf.text(
          'Sistema de adopción responsable',
          margin,
          19
        );

        pdf.setTextColor(55, 65, 81);
        pdf.setFontSize(9);

        pdf.text(
          `Datos consultados: ${dateText}`,
          margin,
          35
        );

        y = 44;
      };

      const nuevaPagina = (): void => {
        pdf.addPage();
        encabezado();
      };

      const verificarEspacio = (
        altura: number
      ): void => {

        if (
          y + altura >
          pageHeight - 20
        ) {
          nuevaPagina();
        }
      };

      encabezado();

      for (const reporte of seleccionados) {

        verificarEspacio(35);

        pdf.setFont('helvetica', 'bold');
        pdf.setFontSize(14);
        pdf.setTextColor(17, 24, 39);

        const titulo = pdf.splitTextToSize(
          reporte.titulo,
          contentWidth
        ) as string[];

        pdf.text(titulo, margin, y);

        y += titulo.length * 6 + 2;

        pdf.setFont('helvetica', 'normal');
        pdf.setFontSize(10);
        pdf.setTextColor(75, 85, 99);

        const descripcion = pdf.splitTextToSize(
          reporte.descripcion,
          contentWidth
        ) as string[];

        pdf.text(
          descripcion,
          margin,
          y
        );

        y += descripcion.length * 5 + 5;

        const cabeceraTabla = (): void => {

          pdf.setFillColor(31, 41, 55);

          pdf.rect(
            margin,
            y,
            contentWidth,
            9,
            'F'
          );

          pdf.setTextColor(255, 255, 255);
          pdf.setFont('helvetica', 'bold');
          pdf.setFontSize(10);

          pdf.text(
            'Indicador',
            margin + 3,
            y + 6
          );

          pdf.text(
            'Cantidad',
            pageWidth - margin - 3,
            y + 6,
            { align: 'right' }
          );

          y += 9;
        };

        verificarEspacio(18);
        cabeceraTabla();

        for (
          let i = 0;
          i < reporte.filas.length;
          i++
        ) {

          const fila = reporte.filas[i];

          pdf.setFont('helvetica', 'normal');
          pdf.setFontSize(10);

          const texto = pdf.splitTextToSize(
            fila.concepto,
            contentWidth - 42
          ) as string[];

          const altura = Math.max(
            10,
            texto.length * 5 + 4
          );

          if (
            y + altura >
            pageHeight - 20
          ) {
            nuevaPagina();
            cabeceraTabla();
          }

          if (i % 2 === 0) {

            pdf.setFillColor(248, 250, 252);

            pdf.rect(
              margin,
              y,
              contentWidth,
              altura,
              'F'
            );
          }

          pdf.setTextColor(31, 41, 55);
          pdf.setFont('helvetica', 'normal');

          pdf.text(
            texto,
            margin + 3,
            y + 5
          );

          pdf.setFont('helvetica', 'bold');

          pdf.text(
            String(fila.cantidad),
            pageWidth - margin - 3,
            y + 6,
            { align: 'right' }
          );

          y += altura;
        }

        if (!reporte.filas.length) {

          verificarEspacio(12);

          pdf.setFont('helvetica', 'normal');
          pdf.setTextColor(100, 116, 139);

          pdf.text(
            'No hay registros.',
            margin + 3,
            y + 6
          );

          y += 12;
        }

        // Gráfico vectorial dentro del PDF.
        // Se genera con los mismos datos de la tabla.

        y += 8;

        const filasGrafico = reporte.filas;

        const max = Math.max(
          1,
          ...filasGrafico.map(
            fila => fila.cantidad
          )
        );

        verificarEspacio(20);

        pdf.setFont('helvetica', 'bold');
        pdf.setFontSize(11);

        pdf.text(
          'Distribución estadística',
          margin,
          y
        );

        y += 7;

        for (const fila of filasGrafico) {

          pdf.setFont('helvetica', 'normal');
          pdf.setFontSize(9);

          const etiqueta = pdf.splitTextToSize(
            `${fila.concepto}: ${fila.cantidad}`,
            contentWidth
          ) as string[];

          verificarEspacio(
            etiqueta.length * 4 + 10
          );

          pdf.setTextColor(55, 65, 81);

          pdf.text(
            etiqueta,
            margin,
            y
          );

          y += etiqueta.length * 4;

          pdf.setFillColor(226, 232, 240);

          pdf.roundedRect(
            margin,
            y,
            contentWidth,
            4,
            1,
            1,
            'F'
          );

          const ancho =
            fila.cantidad / max * contentWidth;

          if (ancho > 0) {

            pdf.setFillColor(16, 185, 129);

            pdf.rect(
              margin,
              y,
              ancho,
              4,
              'F'
            );
          }

          y += 11;
        }

        y += 10;
      }

      // Nota metodológica.

      verificarEspacio(35);

      pdf.setFont('helvetica', 'bold');
      pdf.setFontSize(10);

      pdf.text(
        'Observaciones',
        margin,
        y
      );

      y += 6;

      pdf.setFont('helvetica', 'normal');
      pdf.setFontSize(9);

      const nota = pdf.splitTextToSize(
        'Reporte elaborado a partir de los registros consultados en SNOUTY. Una adopción aprobada no certifica la entrega física. Los seguimientos sin evidencias representan configuraciones iniciadas sin registros de envío, no el número histórico de entregas incumplidas.',
        contentWidth
      ) as string[];

      pdf.text(
        nota,
        margin,
        y
      );

      // Numeración de páginas.

      const totalPaginas =
        (pdf.internal.pages.length - 1);

      for (
        let pagina = 1;
        pagina <= totalPaginas;
        pagina++
      ) {

        pdf.setPage(pagina);

        pdf.setDrawColor(226, 232, 240);

        pdf.line(
          margin,
          pageHeight - 15,
          pageWidth - margin,
          pageHeight - 15
        );

        pdf.setFont('helvetica', 'normal');
        pdf.setFontSize(8);
        pdf.setTextColor(100, 116, 139);

        pdf.text(
          'SNOUTY | Uso administrativo',
          margin,
          pageHeight - 9
        );

        pdf.text(
          `Página ${pagina} de ${totalPaginas}`,
          pageWidth - margin,
          pageHeight - 9,
          { align: 'right' }
        );
      }

      const fecha =
        new Date().toISOString().slice(0, 10);

      if (
        !this.isAdmin ||
        this.destroyRef.destroyed
      ) {
        return;
      }

      pdf.save(
        `snouty-${reporteId ?? 'reporte-general'}-${fecha}.pdf`
      );

      this.toast(
        'success',
        'Reporte generado',
        'El archivo PDF fue generado correctamente.'
      );

    } catch {

      this.toast(
        'error',
        'Error',
        'No se pudo generar el archivo PDF.'
      );

    } finally {

      this.exporting = false;
    }
  }

  // PDF independiente del detalle de seguimiento.

  async exportSeguimientoDetalle(): Promise<void> {

    if (
      !this.isAdmin ||
      !this.loaded ||
      this.busy ||
      !this.fechaActualizacion
    ) {
      return;
    }

    this.exporting = true;

    try {

      const { default: jsPDF } = await import('jspdf');

      if (
        !this.isAdmin ||
        this.destroyRef.destroyed
      ) {
        return;
      }

      const pdf = new jsPDF({
        orientation: 'landscape',
        unit: 'mm',
        format: 'a4'
      });

      const width =
        pdf.internal.pageSize.getWidth();

      const height =
        pdf.internal.pageSize.getHeight();

      const margin = 12;

      let y = 0;

      const encabezado = (): void => {

        pdf.setFillColor(16, 185, 129);
        pdf.rect(0, 0, width, 25, 'F');

        pdf.setTextColor(255, 255, 255);
        pdf.setFont('helvetica', 'bold');
        pdf.setFontSize(18);

        pdf.text(
          'SNOUTY - Detalle de seguimientos',
          margin,
          15
        );

        pdf.setTextColor(55, 65, 81);
        pdf.setFontSize(9);

        pdf.text(
          `Datos consultados: ${
            this.fechaActualizacion!.toLocaleString('es-BO')
          }`,
          margin,
          32
        );

        y = 39;

        pdf.setFillColor(31, 41, 55);
        pdf.rect(
          margin,
          y,
          width - margin * 2,
          9,
          'F'
        );

        pdf.setTextColor(255, 255, 255);

        pdf.text('ID', 14, y + 6);
        pdf.text('Mascota', 35, y + 6);
        pdf.text('Modo', 100, y + 6);
        pdf.text('Frecuencia', 126, y + 6);
        pdf.text('Evidencias', 160, y + 6);
        pdf.text('Último envío', 185, y + 6);
        pdf.text('Estado', 233, y + 6);

        y += 9;
      };

      encabezado();

      for (
        const fila of this.seguimientoDetalle
      ) {

        const nombre = pdf.splitTextToSize(
          fila.mascota,
          60
        ) as string[];

        const estado = pdf.splitTextToSize(
          fila.estado,
          48
        ) as string[];

        const rowHeight = Math.max(
          10,
          nombre.length * 4 + 4,
          estado.length * 4 + 4
        );

        if (
          y + rowHeight >
          height - 15
        ) {
          pdf.addPage();
          encabezado();
        }

        pdf.setFont('helvetica', 'normal');
        pdf.setFontSize(9);
        pdf.setTextColor(31, 41, 55);

        pdf.text(
          String(fila.id),
          14,
          y + 5
        );

        pdf.text(
          nombre,
          35,
          y + 5
        );

        pdf.text(
          fila.modo,
          100,
          y + 5
        );

        pdf.text(
          fila.frecuencia,
          126,
          y + 5
        );

        pdf.text(
          String(fila.evidencias),
          160,
          y + 5
        );

        pdf.text(
          fila.ultimoEnvio
            ? new Date(
                fila.ultimoEnvio
              ).toLocaleDateString('es-BO')
            : 'Sin envío',
          185,
          y + 5
        );

        pdf.text(
          estado,
          233,
          y + 5
        );

        pdf.setDrawColor(226, 232, 240);

        pdf.line(
          margin,
          y + rowHeight,
          width - margin,
          y + rowHeight
        );

        y += rowHeight;
      }

      if (!this.seguimientoDetalle.length) {

        pdf.setTextColor(31, 41, 55);

        pdf.text(
          'No hay seguimientos registrados.',
          margin,
          y + 8
        );
      }

      const pages = (pdf.internal.pages.length - 1);

      for (let i = 1; i <= pages; i++) {

        pdf.setPage(i);
        pdf.setFontSize(8);
        pdf.setTextColor(100, 116, 139);

        pdf.text(
          `SNOUTY | Página ${i} de ${pages}`,
          width - margin,
          height - 7,
          { align: 'right' }
        );
      }

      if (
        !this.isAdmin ||
        this.destroyRef.destroyed
      ) {
        return;
      }

      pdf.save(
        'snouty-detalle-seguimientos.pdf'
      );

      this.toast(
        'success',
        'Reporte generado',
        'Detalle de seguimientos exportado.'
      );

    } catch {

      this.toast(
        'error',
        'Error',
        'No se pudo generar el detalle en PDF.'
      );

    } finally {

      this.exporting = false;
    }
  }

  private httpError(
    error: HttpErrorResponse
  ): string {

    switch (error.status) {

      case 0:
        return 'No se pudo conectar con el servidor.';

      case 401:
        return 'Tu sesión ha expirado. Inicia sesión nuevamente.';

      case 403:
        return 'No tienes autorización para consultar estos reportes.';

      case 404:
        return 'Uno de los endpoints de reportes no está disponible.';

      case 429:
        return 'Demasiadas solicitudes. Intenta nuevamente más tarde.';

      default:
        return 'No se pudieron consultar todos los registros. Los reportes no se generaron.';
    }
  }

  private toast(
    severity: 'success' | 'error' | 'warn' | 'info',
    summary: string,
    detail: string
  ): void {

    this.msg.add({
      severity,
      summary,
      detail,
      life: 4000
    });
  }
}