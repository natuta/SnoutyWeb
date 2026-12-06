import { Component, DestroyRef, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { FormBuilder, Validators, ReactiveFormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { finalize } from 'rxjs';
import { InputTextModule } from 'primeng/inputtext';
import { ButtonModule } from 'primeng/button';
import { AuthService } from '../services/auth.service';

@Component({
  selector: 'app-login',
  standalone: true,
  templateUrl: './login.html',
  imports: [CommonModule, ReactiveFormsModule, RouterModule, InputTextModule, ButtonModule]
})
export class LoginComponent {
  private readonly fb = inject(FormBuilder);
  private readonly authService = inject(AuthService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly destroyRef = inject(DestroyRef);

  loading = false;
  error: string | null = null;
  sessionExpired = false;

  readonly form = this.fb.nonNullable.group({
    email: ['', [Validators.required, Validators.email, Validators.maxLength(254)]],
    password: ['', [Validators.required, Validators.maxLength(128)]]
  });

  private readonly rutasPorRol = {
    ADMIN: '/reportes',
    TUTOR: '/snouty/mascotas',
    ADOPTANTE: '/mascotas-disponibles'
  } as const;

  constructor() {
    this.route.queryParamMap.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(params => {
      this.sessionExpired = params.get('expired') === '1';
    });
  }

  get f() { return this.form.controls; }

  onSubmit(): void {
    if (this.loading) return;
    this.error = null;
    this.sessionExpired = false;
    this.f.email.setValue(this.f.email.value.trim().toLowerCase());
    if (this.form.invalid) { this.form.markAllAsTouched(); return; }
    const { email, password } = this.form.getRawValue();
    this.loading = true;
    this.form.disable({ emitEvent: false });

    // AuthService.login() ya limpia la sesión anterior.
    this.authService.login(email, password).pipe(
      takeUntilDestroyed(this.destroyRef),
      finalize(() => { this.loading = false; this.form.enable({ emitEvent: false }); })
    ).subscribe({
      next: user => {
        const rol = user.rol;
        if (rol !== 'ADMIN' && rol !== 'TUTOR' && rol !== 'ADOPTANTE') {
          this.authService.clearSession();
          this.f.password.reset();
          this.error = 'Tu cuenta no tiene un rol autorizado.';
          return;
        }
        this.f.password.reset();
        const generation = this.authService.getSessionGeneration();
        const navigationFailed = () => {
          if (this.authService.getSessionGeneration() !== generation) return;
          this.authService.clearSession();
          this.error = 'No se pudo acceder al sistema.';
        };
        void this.router.navigate([this.rutasPorRol[rol]], { replaceUrl: true })
          .then(navegado => { if (!navegado) navigationFailed(); })
          .catch(navigationFailed);
      },
      error: (err: unknown) => {
        this.f.password.reset();
        this.error = this.obtenerError(err);
      }
    });
  }

  private obtenerError(err: unknown): string {
    if (err instanceof HttpErrorResponse) {
      switch (err.status) {
        case 0: return 'No se pudo conectar con el servidor.';
        case 400:
        case 401:
        case 403: return 'Correo o contraseña incorrectos, o cuenta no disponible.';
        case 429: return 'Demasiados intentos. Intenta nuevamente más tarde.';
        default: if (err.status >= 500) return 'El servidor no está disponible temporalmente.';
      }
    }
    return 'No se pudo iniciar sesión. Verifica tus credenciales.';
  }
}
