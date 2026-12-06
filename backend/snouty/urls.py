"""Rutas principales de SNOUTY."""
from django.conf import settings
from django.contrib import admin
from django.http import JsonResponse
from django.urls import include, path
from django.views.decorators.cache import never_cache
from django.views.decorators.http import require_safe
from rest_framework.routers import SimpleRouter

from catalog import views
from catalog.api_auth import (SnoutyTokenObtainPairView, SnoutyTokenRefreshView,
    PasswordResetRequestView, PasswordResetConfirmView)

router = SimpleRouter()

router.register('registro', views.RegistroUsuarioViewSet, basename='registro')
router.register('usuarios', views.UsuarioViewSet, basename='usuarios')
router.register('administradores', views.AdministradorViewSet, basename='administrador')
router.register('especies', views.EspecieViewSet, basename='especie')
router.register('razas', views.RazaViewSet, basename='raza')
router.register('mascotas', views.MascotaViewSet, basename='mascota')
router.register('fotos-mascota', views.FotoMascotaViewSet, basename='foto_mascota')
router.register('historiales-medicos', views.HistorialMedicoViewSet, basename='historial_medico')
router.register('cartillas-medicas', views.CartillaMedicaViewSet, basename='cartilla_medica')
router.register('vacunas', views.VacunaViewSet, basename='vacuna')
router.register('esquemas-vacunacion', views.EsquemaVacunacionViewSet, basename='esquema_vacunacion')
router.register('detalles-esquema', views.DetalleEsquemaViewSet, basename='detalle_esquema')
router.register('esquemas-mascota', views.EsquemaMascotaViewSet, basename='esquema_mascota')
router.register('historiales-vacunacion', views.HistorialVacunacionViewSet, basename='historial_vacunacion')
router.register('buscador', views.BuscadorViewSet, basename='buscador')
router.register('admin/stats', views.AdminStatsViewSet, basename='admin-stats')
router.register('solicitudes-adopcion', views.SolicitudAdopcionViewSet, basename='solicitud_adopcion')
router.register('notificaciones', views.NotificacionViewSet, basename='notificacion')
router.register('valoraciones', views.ValoracionViewSet, basename='valoracion')
router.register('perfiles-tutor', views.PerfilTutorViewSet, basename='perfiles-tutor')
router.register('perfiles-adoptante', views.PerfilAdoptanteViewSet, basename='perfiles-adoptante')
router.register('tutor/seguimientos/solicitudes', views.TutorSolicitudSeguimientoViewSet, basename='tutor-solicitudes-seguimiento')
router.register('seguimiento-config', views.SeguimientoConfigViewSet, basename='seguimiento-config')
router.register('adoptante/seguimientos/configs', views.AdoptanteSeguimientosViewSet, basename='adoptante-configs')
router.register('seguimientos/evidencias', views.EvidenciasViewSet, basename='seguimientos-evidencias')


@never_cache
@require_safe
def home(request):
    return JsonResponse({'status': 'ok', 'message': 'SNOUTY'})


urlpatterns = [
    path('api/token/', SnoutyTokenObtainPairView.as_view(), name='token_obtain_pair'),
    path('api/auth/password-reset/', PasswordResetRequestView.as_view(), name='password_reset'),
    path('api/auth/password-reset-confirm/', PasswordResetConfirmView.as_view(), name='password_reset_confirm'),
    path('api/token/refresh/', SnoutyTokenRefreshView.as_view(), name='token_refresh'),
    # Antes del router: evita que upload se interprete como PK de una foto.
    path('api/fotos-mascota/upload/', views.FotoMascotaUploadView.as_view(), name='fotos-mascota-upload'),
    path('api/interno/notificaciones/', views.NotificacionesAutomaticasView.as_view(), name='notificaciones-automaticas'),
    path('api/', include(router.urls)),
    path('', home, name='home'),
]

# El panel nativo queda deshabilitado salvo habilitación explícita.
if getattr(settings, 'SNOUTY_ENABLE_DJANGO_ADMIN', False):
    urlpatterns.insert(0, path('admin/', admin.site.urls))
