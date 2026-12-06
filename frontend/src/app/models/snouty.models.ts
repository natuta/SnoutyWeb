// src/app/pages/snouty/snouty.models.ts
// Entidades de dominio basadas exclusivamente en models.py de Django.
// Las relaciones se representan mediante identificadores numéricos.
// No define el contrato JSON de los serializers ni los DTO de escritura.

export type ISODate = string;
export type ISODateTime = string;
export type DecimalValue = string;
export type UserRole = 'ADMIN' | 'TUTOR' | 'ADOPTANTE';
export type SexoMascota = 'M' | 'F';
export type SexoAdoptante = 'M' | 'F' | 'O';
export type EstadoMascota = 'DISPONIBLE' | 'RESERVADO' | 'INACTIVO';
export type ActitudClinica = 'ASTENICO' | 'APOPLETICO' | 'LINFATICO';
export type CondicionCorporal = 'OBESO' | 'NORMAL' | 'DELGADO' | 'CAQUECTICO';
export type EstadoDeshidratacion = 'NORMAL' | '5' | '6-7' | '8-9' | '10+';
export type EstadoSolicitud = 'PENDIENTE' | 'APROBADA' | 'RECHAZADA';
export type SeguimientoModo = 'MANUAL' | 'AUTO';
export type SeguimientoFrecuencia = 15 | 30 | 90;

// Usuarios
export interface Usuario {
  id: number;
  email: string;
  rol: UserRole;
  nombres: string;
  apellidos: string;
  telefono: string;
  foto_perfil_s3: string;
  is_active: boolean;
  date_joined: ISODateTime;
  is_staff: boolean;
  is_superuser: boolean;
  last_login: ISODateTime | null;
  // La contraseña y las relaciones internas de permisos no se exponen aquí.
}

export interface Administrador {
  id: number;
  user: number;
  nit: string;
}

export interface PerfilTutor {
  id: number;
  user: number;
  nit: string;
}

export interface PerfilAdoptante {
  id: number;
  user: number;
  ci: string;
  tiene_patio: boolean;
  ocupacion: string | null;
  direccion: string | null;
  fecha_nacimiento: ISODate | null;
  sexo: SexoAdoptante | null;
  foto_ci_s3: string;
  foto_recibo_luz_s3: string;
  foto_croquis_s3: string;
  foto_domicilio_s3: string;
}

// Mascotas
export interface Especie {
  id: number;
  nombre: string;
}

export interface Raza {
  id: number;
  especie: number;
  nombre: string;
}

export interface Mascota {
  id: number;
  raza: number;
  perfil_tutor: number;
  administrador: number;
  nombre: string;
  sexo: SexoMascota;
  fecha_nacimiento: ISODate | null;
  estado: EstadoMascota;
  fecha_registro: ISODateTime;
  color: string | null;
  descripcion: string | null;
  ubicacion: string | null;
  tamanio: string | null;
}

export interface FotoMascota {
  id: number;
  mascota: number;
  s3_url: string;
  fecha: ISODateTime;
}

// Historial médico veterinario
export interface CartillaMedica {
  id: number;
  mascota: number;
  esterilizado: boolean;
  enfermedades_anteriores: string | null;
  alergias: string | null;
  condicion_corporal: CondicionCorporal | null;
  estado_deshidratacion: EstadoDeshidratacion | null;
  mucosa_oral_conjuntival: string | null;
  mucosa_intima: string | null;
  actitud: ActitudClinica | null;
  mucosa_rectal: string | null;
  mucosa_ojos: string | null;
  mucosa_nodulos: string | null;
  mucosa_piel: string | null;
  locomocion: string | null;
  peso_kg: DecimalValue | null;
  temperatura_c: DecimalValue | null;
  frec_cardiaca_lpm: number | null;
  frec_respiratoria_rpm: number | null;
  fecha: ISODateTime;
}

export interface HistorialMedico {
  id: number;
  cartilla: number;
  aws_s3_file: string;
}

export interface Vacuna {
  id: number;
  nombre: string;
}

export interface EsquemaVacunacion {
  id: number;
  especie: number;
  nombre: string;
}

export interface DetalleEsquema {
  id: number;
  esquema_vacunacion: number;
  vacuna: number;
  nro_dosis: number;
  edad_min_sem: number;
  intervalo_min_dias: number;
}

export interface EsquemaMascota {
  id: number;
  mascota: number;
  esquema_vacunacion: number;
  fecha_inicio: ISODate;
  fecha_fin: ISODate | null;
}

export interface HistorialVacunacion {
  id: number;
  mascota: number;
  vacuna: number;
  esquema_mascota: number | null;
  detalle_esquema: number | null;
  fecha_aplicacion: ISODate;
  observacion: string | null;
  url: string;
}

// Adopciones
export interface SolicitudAdopcion {
  id: number;
  mascota: number;
  perfil_adoptante: number;
  estado: EstadoSolicitud;
  motivacion: string | null;
  created_at: ISODateTime;
}

// Seguimiento postadopción
export interface SeguimientoConfig {
  id: number;
  solicitud: number;
  perfil_tutor: number;
  activo: boolean;
  modo: SeguimientoModo;
  frecuencia: SeguimientoFrecuencia | null;
  inicio: ISODate | null;
  proximo_envio: ISODateTime | null;
}

export interface SeguimientoSolicitud {
  id: number;
  seguimiento: number;
  s3_url: string;
  fecha: ISODateTime;
  obs: string | null;
}

export interface Notificacion {
  id: number;
  usuario: number;
  solicitud: number | null;
  seguimiento: number | null;
  tipo: string;
  titulo: string;
  cuerpo: string | null;
  creada_en: ISODateTime;
}

export interface Valoracion {
  id: number;
  autor: number;
  usuario: number;
  puntuacion: number;
  comentario: string | null;
  creado_en: ISODateTime;
}
