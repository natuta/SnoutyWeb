import { CommonModule } from '@angular/common';
import { Component, DestroyRef, inject } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, RouterModule } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { finalize } from 'rxjs';
import { InputTextModule } from 'primeng/inputtext';
import { ButtonModule } from 'primeng/button';
import { AuthService } from '../services/auth.service';

@Component({
  selector: 'app-forgot-password',
  standalone: true,
  templateUrl: './forgot-password.html',
  imports: [CommonModule, ReactiveFormsModule, RouterModule, InputTextModule, ButtonModule],
  styles: [`
    .auth-bg { min-height:100vh; display:flex; align-items:center; justify-content:center; padding:1.5rem; position:relative; isolation:isolate; background:#34483e; }
    .auth-bg::after { content:''; position:absolute; inset:0; z-index:-1; background:rgba(0,0,0,.18); }
    .backdrop { position:absolute; inset:0; width:100%; height:100%; object-fit:cover; z-index:-2; }
    .auth-card { width:100%; max-width:420px; padding:2rem; border-radius:18px; background:rgba(0,0,0,.20); backdrop-filter:blur(10px); -webkit-backdrop-filter:blur(10px); border:1px solid rgba(255,255,255,.25); box-shadow:0 10px 35px rgba(0,0,0,.25); text-align:center; color:white; }
    .key-icon { width:3rem; height:3rem; margin:0 auto 1rem; display:grid; place-items:center; border-radius:50%; background:rgba(255,255,255,.2); border:1px solid rgba(255,255,255,.25); }
    h2 { font-size:1.5rem; font-weight:700; margin:0; }
    .subtitle { color:rgba(255,255,255,.85); font-size:.875rem; margin:.75rem 0 1.5rem; }
    .field { text-align:left; margin-bottom:1rem; }
    label { display:block; font-size:.875rem; font-weight:500; }
    input { width:100%; margin-top:.25rem; background:rgba(255,255,255,.9); }
    .error { color:#ffd0d0; display:block; margin-top:.4rem; font-size:.875rem; }
    .success { color:#b6ffb6; font-size:.875rem; margin:.75rem 0; }
    .links { margin-top:1rem; font-size:.875rem; }
    .links a { color:#ffd86b; }
  `]
})
export class ForgotPasswordComponent {
  private readonly fb = inject(FormBuilder);
  private readonly auth = inject(AuthService);
  private readonly route = inject(ActivatedRoute);
  private readonly destroyRef = inject(DestroyRef);

  private readonly uid = this.route.snapshot.queryParamMap.get('uid') ?? '';
  private readonly token = this.route.snapshot.queryParamMap.get('token') ?? '';
  readonly resetMode = this.route.snapshot.routeConfig?.path === 'reset-password';
  readonly validLink = /^[A-Za-z0-9_-]{1,128}$/.test(this.uid) && /^[A-Za-z0-9_-]{1,128}$/.test(this.token);
  loading = false;
  completed = false;
  error = '';
  message = '';

  readonly form = this.fb.nonNullable.group({
    email: ['', [Validators.required, Validators.email, Validators.maxLength(254)]]
  });
  readonly resetForm = this.fb.nonNullable.group({
    password: ['', [Validators.required, Validators.minLength(10), Validators.maxLength(128)]],
    confirmation: ['', [Validators.required, Validators.maxLength(128)]]
  });

  onSubmit(): void {
    if (this.loading || this.completed || this.resetMode) return;
    this.error = ''; this.message = '';
    const control = this.form.controls.email;
    control.setValue(control.value.trim().toLowerCase());
    if (this.form.invalid) { this.form.markAllAsTouched(); return; }
    this.loading = true;
    this.form.disable();
    this.auth.requestPasswordReset(control.value).pipe(
      takeUntilDestroyed(this.destroyRef),
      finalize(() => { this.loading = false; this.form.enable(); })
    ).subscribe({
      next: () => {
        this.completed = true;
        this.form.reset();
        this.message = 'Si existe una cuenta habilitada con ese correo, se procesará la recuperación. Revisa tu bandeja de entrada y correo no deseado.';
      },
      error: (err: unknown) => { this.error = this.errorText(err, false); }
    });
  }

  onConfirm(): void {
    if (!this.resetMode || !this.validLink || this.loading || this.completed) return;
    this.error = ''; this.message = '';
    this.resetForm.markAllAsTouched();
    const { password, confirmation } = this.resetForm.getRawValue();
    if (this.resetForm.invalid) return;
    if (password !== confirmation) { this.error = 'Las contraseñas no coinciden.'; return; }
    this.loading = true;
    this.resetForm.disable();
    this.auth.confirmPasswordReset(this.uid, this.token, password, confirmation).pipe(
      takeUntilDestroyed(this.destroyRef),
      finalize(() => { this.loading = false; this.resetForm.enable(); })
    ).subscribe({
      next: () => {
        this.completed = true;
        this.resetForm.reset();
        this.message = 'Contraseña actualizada correctamente. Ya puedes iniciar sesión.';
      },
      error: (err: unknown) => { this.error = this.errorText(err, true); }
    });
  }

  private errorText(err: unknown, confirm: boolean): string {
    if (err instanceof HttpErrorResponse) {
      if (err.status === 0) return 'No se pudo conectar con el servidor.';
      if (err.status === 429) return 'Demasiados intentos. Intenta nuevamente más tarde.';
      if (err.status === 400 && confirm) return 'El enlace puede haber vencido o la contraseña no cumple las reglas de seguridad. Revisa los datos o solicita un nuevo enlace.';
      if (err.status >= 500) return 'El servidor no está disponible temporalmente.';
    }
    return 'No se pudo completar la operación. Intenta nuevamente.';
  }
}
