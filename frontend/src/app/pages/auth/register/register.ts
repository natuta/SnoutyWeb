import { Component, DestroyRef, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { AbstractControl, FormBuilder, ReactiveFormsModule, ValidationErrors, Validators } from '@angular/forms';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Router } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { finalize } from 'rxjs';
import { InputTextModule } from 'primeng/inputtext';
import { ButtonModule } from 'primeng/button';
import { ToastModule } from 'primeng/toast';
import { StepsModule } from 'primeng/steps';
import { MessageService } from 'primeng/api';
import { environment } from '../../../../environments/environment';

type RolRegistro = 'TUTOR' | 'ADOPTANTE';
type SexoRegistro = '' | 'M' | 'F' | 'O';
type ArchivoClave = 'foto_perfil_file' | 'recibo_luz_file' | 'ci_file' | 'domicilio_file' | 'croquis_file';
type Documento = { clave: ArchivoClave; titulo: string; requerido: boolean; soloImagen: boolean };
const IMAGENES = ['image/jpeg', 'image/png', 'image/webp'];
const MAX_BYTES = 5 * 1024 * 1024;
const DOCUMENTOS: readonly Documento[] = [
  { clave: 'foto_perfil_file', titulo: 'Foto de perfil', requerido: true, soloImagen: true },
  { clave: 'recibo_luz_file', titulo: 'Recibo de luz', requerido: true, soloImagen: false },
  { clave: 'ci_file', titulo: 'Documento de identidad', requerido: true, soloImagen: false },
  { clave: 'domicilio_file', titulo: 'Fotografía del domicilio', requerido: true, soloImagen: false },
  { clave: 'croquis_file', titulo: 'Croquis del domicilio', requerido: true, soloImagen: false }
];
function hoyBolivia(): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/La_Paz', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
function fechaNacimientoValida(control: AbstractControl): ValidationErrors | null {
  const value: unknown = control.value;
  if (value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value < '0001-01-01' || value > hoyBolivia()) return { fecha: true };
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? null : { fecha: true };
}
function contrasenasCoinciden(control: AbstractControl): ValidationErrors | null {
  return control.get('password')?.value === control.get('confirmPassword')?.value ? null : { contrasenas: true };
}

@Component({
  selector: 'app-register',
  standalone: true,
  imports: [CommonModule, ReactiveFormsModule, InputTextModule, ButtonModule, ToastModule, StepsModule],
  templateUrl: './register.html',
  providers: [MessageService],
  styles: [`
    .auth-bg { min-height:100vh; display:flex; align-items:center; justify-content:center; padding:2rem 1rem; background:linear-gradient(140deg,#123c3b,#245b69 55%,#172c45); }
    .auth-card { width:min(980px,100%); border-radius:18px; background:rgba(255,255,255,.14); border:1px solid rgba(255,255,255,.22); box-shadow:0 18px 50px rgba(0,0,0,.28); overflow:hidden; }
    .auth-card__header { padding:1.25rem 1.25rem .75rem; text-align:center; color:#fff; }
    .auth-card__title { margin:0; font-size:2rem; font-weight:800; }
    .auth-card__subtitle { margin:.35rem 0 0; opacity:.9; }
    .auth-card__body { padding:1rem 1.25rem 1.25rem; }
    fieldset { border:0; padding:0; margin:0; min-width:0; }
    .section { background:rgba(255,255,255,.13); border:1px solid rgba(255,255,255,.22); border-radius:14px; padding:1rem; margin-top:1rem; color:#fff; }
    .section h4 { margin:0 0 .75rem; font-weight:800; }
    .grid-2,.doc-grid { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:.85rem; }
    .doc-grid { margin-top:.75rem; }
    .field { margin-bottom:.6rem; min-width:0; }
    .field label { display:block; font-weight:700; margin-bottom:.35rem; }
    .p-inputtext { width:100%; }
    .hint { font-size:.85rem; opacity:.95; margin:.35rem 0; }
    .p-error { color:#ffd0d0; font-weight:600; display:block; margin-top:.35rem; }
    .role-row { display:flex; gap:.6rem; flex-wrap:wrap; margin:.5rem 0; }
    .role-pill { display:flex!important; align-items:center; gap:.5rem; background:rgba(255,255,255,.14); border:1px solid rgba(255,255,255,.22); padding:.55rem .85rem; border-radius:999px; cursor:pointer; }
    .role-pill.active { outline:2px solid #fff; }
    .doc-card { border:1px solid rgba(255,255,255,.22); border-radius:14px; padding:.85rem; background:rgba(255,255,255,.12); }
    .doc-title { font-weight:800; margin:0 0 .35rem; }
    .doc-body { display:flex; gap:.75rem; align-items:center; margin:.6rem 0; }
    .thumb { width:64px; height:64px; border-radius:12px; display:flex; align-items:center; justify-content:center; overflow:hidden; flex-shrink:0; border:1px dashed rgba(255,255,255,.5); }
    .thumb img { width:100%; height:100%; object-fit:cover; }
    .doc-meta { min-width:0; overflow-wrap:anywhere; }
    .actions,.wizard-actions { display:flex; gap:.5rem; flex-wrap:wrap; justify-content:flex-end; }
    .wizard-actions { justify-content:space-between; margin-top:1rem; }
    .status-error { color:#fff; background:#7f1d1d; padding:.8rem; border-radius:10px; margin-top:1rem; }
    .status-success { color:#fff; background:#14532d; padding:1rem; border-radius:10px; margin-top:1rem; }
    @media(max-width:760px) { .grid-2,.doc-grid { grid-template-columns:1fr; } .auth-card__body { padding:.8rem; } }
  `]
})
export class RegisterComponent {
  private readonly fb = inject(FormBuilder);
  private readonly http = inject(HttpClient);
  private readonly router = inject(Router);
  private readonly msg = inject(MessageService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly endpoint = `${environment.apiUrl.replace(/\/+$/, '')}/registro/`;
  readonly steps = [{ label: 'Cuenta' }, { label: 'Perfil' }, { label: 'Documentos' }];
  readonly form = this.fb.nonNullable.group({
    rol: this.fb.nonNullable.control<RolRegistro | ''>('', [Validators.required, Validators.pattern(/^(TUTOR|ADOPTANTE)$/)]),
    email: ['', [Validators.required, Validators.email, Validators.maxLength(254)]],
    password: ['', [Validators.required, Validators.minLength(10), Validators.maxLength(128)]],
    confirmPassword: ['', Validators.required],
    nombres: ['', [Validators.required, Validators.maxLength(100), Validators.pattern(/\S/)]],
    apellidos: ['', [Validators.required, Validators.maxLength(100), Validators.pattern(/\S/)]],
    telefono: ['', [Validators.required, Validators.maxLength(20), Validators.pattern(/\S/)]],
    nit: ['', Validators.maxLength(200)],
    ci: ['', [Validators.required, Validators.maxLength(20), Validators.pattern(/\S/)]],
    tiene_patio: this.fb.nonNullable.control<'' | 'true' | 'false'>('', [Validators.required, Validators.pattern(/^(true|false)$/)]),
    ocupacion: ['', [Validators.required, Validators.maxLength(100), Validators.pattern(/\S/)]],
    direccion: ['', [Validators.required, Validators.maxLength(255), Validators.pattern(/\S/)]],
    fecha_nacimiento: ['', [Validators.required, fechaNacimientoValida]],
    sexo: this.fb.nonNullable.control<SexoRegistro>('', [Validators.required, Validators.pattern(/^(M|F|O)$/)])
  }, { validators: contrasenasCoinciden });
  private readonly adoptanteCampos = ['ci','tiene_patio','ocupacion','direccion','fecha_nacimiento','sexo'] as const;
  readonly archivos: Record<ArchivoClave, File | null> = { foto_perfil_file: null, recibo_luz_file: null, ci_file: null, domicilio_file: null, croquis_file: null };
  readonly archivoError: Partial<Record<ArchivoClave, string>> = {};
  fotoPreview: string | null = null;
  step = 0;
  loading = false;
  registered = false;
  errorRegistro = '';

  constructor() {
    this.actualizarRol('');
    this.form.controls.rol.valueChanges.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(rol => this.actualizarRol(rol));
    this.destroyRef.onDestroy(() => this.limpiarArchivos());
  }
  get rol(): RolRegistro | '' { return this.form.controls.rol.value; }
  get maxFecha(): string { return hoyBolivia(); }
  get documentos(): readonly Documento[] { return this.rol === 'ADOPTANTE' ? DOCUMENTOS : DOCUMENTOS.filter(d => d.clave === 'foto_perfil_file'); }
  private actualizarRol(rol: RolRegistro | ''): void {
    const c = this.form.controls;
    if (rol === 'TUTOR') c.nit.enable({ emitEvent:false });
    else { c.nit.reset('', { emitEvent:false }); c.nit.disable({ emitEvent:false }); }
    for (const campo of this.adoptanteCampos) {
      const control = c[campo];
      if (rol === 'ADOPTANTE') control.enable({ emitEvent:false });
      else control.disable({ emitEvent:false });
    }
    if (rol !== 'ADOPTANTE') {
      this.form.patchValue({ ci:'', tiene_patio:'', ocupacion:'', direccion:'', fecha_nacimiento:'', sexo:'' }, { emitEvent:false });
      for (const doc of DOCUMENTOS) if (!doc.soloImagen) this.quitarArchivo(doc.clave);
    }
    this.errorRegistro = '';
  }
  isInvalid(name: keyof typeof this.form.controls): boolean {
    const c = this.form.controls[name];
    return c.invalid && (c.touched || c.dirty);
  }
  errorText(name: keyof typeof this.form.controls): string {
    const e = this.form.controls[name].errors;
    if (e?.['required']) return 'Campo obligatorio.';
    if (e?.['email']) return 'Introduce un correo válido.';
    if (e?.['minlength']) return `Mínimo ${e['minlength'].requiredLength} caracteres.`;
    if (e?.['maxlength']) return `Máximo ${e['maxlength'].requiredLength} caracteres.`;
    if (e?.['fecha']) return 'La fecha debe ser válida y no puede ser futura.';
    return 'Revisa este campo.';
  }
  get errorConfirmacion(): boolean { return this.form.controls.confirmPassword.touched && this.form.hasError('contrasenas'); }
  formatos(doc: Documento): string { return doc.soloImagen ? IMAGENES.join(',') : [...IMAGENES,'application/pdf'].join(','); }
  private archivoValido(file: File, doc: Documento): boolean {
    return file.size > 0 && file.size <= MAX_BYTES && (IMAGENES.includes(file.type) || (!doc.soloImagen && file.type === 'application/pdf'));
  }
  onArchivo(doc: Documento, event: Event): void {
    if (this.loading || this.registered || !this.documentos.some(d => d.clave === doc.clave)) return;
    const input = event.target;
    if (!(input instanceof HTMLInputElement)) return;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    this.quitarArchivo(doc.clave);
    if (!this.archivoValido(file, doc)) { this.archivoError[doc.clave] = 'Formato no admitido, archivo vacío o mayor a 5 MB.'; return; }
    this.archivos[doc.clave] = file;
    if (doc.soloImagen) this.fotoPreview = URL.createObjectURL(file);
  }
  quitarArchivo(clave: ArchivoClave): void {
    if (this.loading) return;
    this.archivos[clave] = null;
    delete this.archivoError[clave];
    if (clave === 'foto_perfil_file' && this.fotoPreview) { URL.revokeObjectURL(this.fotoPreview); this.fotoPreview = null; }
  }
  private limpiarArchivos(): void {
    if (this.fotoPreview) URL.revokeObjectURL(this.fotoPreview);
    this.fotoPreview = null;
    for (const doc of DOCUMENTOS) { this.archivos[doc.clave] = null; delete this.archivoError[doc.clave]; }
  }
  private normalizar(): void {
    const v = this.form.getRawValue();
    this.form.patchValue({ email:v.email.trim().toLowerCase(), nombres:v.nombres.trim(), apellidos:v.apellidos.trim(), telefono:v.telefono.trim(), nit:v.nit.trim(), ci:v.ci.replace(/\s+/g,'').toUpperCase(), ocupacion:v.ocupacion.trim(), direccion:v.direccion.trim() }, { emitEvent:false });
  }
  private validarPaso(step: number): boolean {
    this.normalizar();
    const c = this.form.controls;
    if (step === 0) {
      const fields = [c.rol,c.email,c.password,c.confirmPassword];
      fields.forEach(f => f.markAsTouched());
      return fields.every(f => f.valid) && !this.form.hasError('contrasenas');
    }
    if (step === 1) {
      const fields = [c.nombres,c.apellidos,c.telefono,...(this.rol === 'TUTOR' ? [c.nit] : this.adoptanteCampos.map(k => c[k]))];
      fields.forEach(f => f.markAsTouched());
      return fields.every(f => f.valid);
    }
    let valid = true;
    for (const doc of this.documentos) {
      const file = this.archivos[doc.clave];
      if (!file && doc.requerido) { this.archivoError[doc.clave] = 'Adjunta este archivo obligatorio.'; valid = false; }
      else if (file && !this.archivoValido(file, doc)) { this.archivoError[doc.clave] = 'Archivo inválido.'; valid = false; }
    }
    return valid;
  }
  nextStep(): void { if (!this.loading && !this.registered && this.step < 2 && this.validarPaso(this.step)) this.step++; }
  prevStep(): void { if (!this.loading && !this.registered && this.step > 0) this.step--; }
  onSubmitFinal(): void {
    if (this.loading || this.registered || this.step !== 2) return;
    this.errorRegistro = '';
    for (let s=0; s<3; s++) if (!this.validarPaso(s)) { this.step=s; return; }
    if (this.form.invalid) return;
    const v = this.form.getRawValue();
    if (v.rol !== 'TUTOR' && v.rol !== 'ADOPTANTE') return;
    const data = new FormData();
    data.append('rol',v.rol);
    data.append('email',v.email);
    data.append('password',v.password);
    data.append('nombres',v.nombres);
    data.append('apellidos',v.apellidos);
    data.append('telefono',v.telefono);
    if (v.rol === 'TUTOR') { if (v.nit) data.append('nit',v.nit); }
    else {
      data.append('ci',v.ci);
      data.append('tiene_patio',String(v.tiene_patio));
      data.append('ocupacion',v.ocupacion);
      data.append('direccion',v.direccion);
      data.append('fecha_nacimiento',v.fecha_nacimiento);
      data.append('sexo',v.sexo);
    }
    for (const doc of this.documentos) {
      const file = this.archivos[doc.clave];
      if (file) data.append(doc.clave,file,file.name);
    }
    this.loading = true;
    this.http.post<unknown>(this.endpoint,data).pipe(takeUntilDestroyed(this.destroyRef),finalize(() => this.loading=false)).subscribe({
      next: () => {
        this.registered=true;
        this.errorRegistro = '';
        this.form.reset();
        this.limpiarArchivos();
        this.msg.add({ severity:'success',summary:'Registro completado',detail:'Tu cuenta fue creada correctamente.' });
      },
      error: (err: unknown) => this.mostrarError(err)
    });
  }
  private mostrarError(err: unknown): void {
    let mensaje='No se pudo completar el registro. Intenta nuevamente.';
    if (err instanceof HttpErrorResponse) {
      if (err.status===0) mensaje='No se pudo conectar con el servidor.';
      else if (err.status===429) mensaje='Demasiados intentos de registro. Intenta más tarde.';
      else if (err.status===413) mensaje='Los archivos superan el tamaño permitido.';
      else if (err.status===401 || err.status===403) mensaje='El servidor rechazó el acceso al registro.';
      else if (err.status===400) {
        mensaje='Revisa los datos. Puede existir una cuenta o un CI registrado, o una validación del servidor pendiente.';
        const body: unknown=err.error;
        if (body && typeof body==='object' && !Array.isArray(body)) {
          if ('password' in body) { this.step=0; mensaje='Django rechazó la contraseña. Utiliza una contraseña larga, no común, no solo numérica y diferente de tus datos personales.'; }
          else if ('email' in body || 'rol' in body) this.step=0;
          else if (DOCUMENTOS.some(d => d.clave in body)) { this.step=2; mensaje='El servidor rechazó uno de los documentos. Revisa su formato y contenido.'; }
          else if (['nombres','apellidos','telefono','nit','ci','tiene_patio','ocupacion','direccion','fecha_nacimiento','sexo'].some(k => k in body)) this.step=1;
        }
      }
    }
    this.errorRegistro=mensaje;
    this.msg.add({ severity:'error',summary:'Registro no completado',detail:mensaje });
  }
  goToLogin(): void { if (!this.loading) void this.router.navigate(['/auth/login']).catch(() => false); }
}
