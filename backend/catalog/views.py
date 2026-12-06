"""API SNOUTY: usar con models, serializers y permissions consolidados."""
import logging
import secrets
from datetime import datetime, time, timedelta

from django.conf import settings
from django.contrib.auth import get_user_model
from django.core.exceptions import ValidationError as ModelValidationError
from django.db import IntegrityError, OperationalError, transaction
from django.db.models import Avg, Count, Max, Q
from django.db.models.deletion import ProtectedError
from django.utils import timezone
from rest_framework import filters, mixins, permissions, serializers, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.pagination import PageNumberPagination
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.response import Response
from rest_framework.views import APIView
from rest_framework.throttling import SimpleRateThrottle

from . import models as m
from . import permissions as p
from . import serializers as s
from .emails import send_email_adoptante_recordatorio

logger = logging.getLogger(__name__)
User = get_user_model()


def positive_param(request, name, default=None, maximum=2**63-1):
    raw = request.query_params.get(name)
    if raw is None:
        return default
    try:
        return serializers.IntegerField(min_value=1, max_value=maximum).run_validation(raw)
    except ValidationError as exc:
        raise ValidationError({name: exc.detail}) from exc


class OptionalPagination(PageNumberPagination):
    page_size = 50
    page_size_query_param = 'page_size'
    max_page_size = 100

    def paginate_queryset(self, queryset, request, view=None):
        if 'page' not in request.query_params and 'page_size' not in request.query_params:
            return None
        return super().paginate_queryset(queryset, request, view)


class BaseViewSet(p.ScopedQuerysetMixin, viewsets.ModelViewSet):
    pagination_class = OptionalPagination
    permission_classes = [p.IsAdmin]
    filter_backends = [filters.SearchFilter, filters.OrderingFilter]
    ordering_fields = ('id',)
    parser_classes = (JSONParser, MultiPartParser, FormParser)
    query_filters = {}

    def get_queryset(self):
        qs = super().get_queryset()
        for param, field in self.query_filters.items():
            value = positive_param(self.request, param)
            if value is not None:
                qs = qs.filter(**{field: value})
        return qs

    def perform_destroy(self, instance):
        try:
            with transaction.atomic():
                instance.delete()
        except (ProtectedError, IntegrityError, ModelValidationError) as exc:
            raise ValidationError('No se puede eliminar un registro protegido o con dependencias.') from exc


class RegistroThrottle(SimpleRateThrottle):
    scope = 'registro'
    rate = '5/min'

    def get_cache_key(self, request, view):
        return self.cache_format % {'scope': self.scope, 'ident': self.get_ident(request)}


class RegistroUsuarioViewSet(mixins.CreateModelMixin, viewsets.GenericViewSet):
    queryset = User.objects.none()
    serializer_class = s.RegistroUsuarioSerializer
    permission_classes = [permissions.AllowAny]
    parser_classes = (MultiPartParser, FormParser)
    throttle_classes = [RegistroThrottle]


class UsuarioViewSet(BaseViewSet):
    queryset = User.objects.select_related('perfil_tutor').order_by('-id')
    serializer_class = s.UsuarioSerializer
    permission_classes = [p.UsuarioPermission]
    http_method_names = ['get', 'put', 'patch', 'head', 'options']
    search_fields = ('email', 'nombres', 'apellidos', 'telefono')
    ordering_fields = ('id', 'email', 'rol', 'is_active', 'date_joined')


class EspecieViewSet(BaseViewSet):
    queryset = m.Especie.objects.order_by('nombre', 'id')
    serializer_class = s.EspecieSerializer
    permission_classes = [p.EspeciePermission]
    search_fields = ('nombre',)
    ordering_fields = ('id', 'nombre')


class RazaViewSet(BaseViewSet):
    queryset = m.Raza.objects.select_related('especie').order_by('nombre', 'id')
    serializer_class = s.RazaSerializer
    permission_classes = [p.RazaPermission]
    search_fields = ('nombre', 'especie__nombre')
    ordering_fields = ('id', 'nombre', 'especie__nombre')
    query_filters = {'especie_id': 'especie_id'}


class MascotaViewSet(BaseViewSet):
    queryset = m.Mascota.objects.select_related('raza__especie', 'perfil_tutor__user').prefetch_related('fotos').order_by('-id')
    serializer_class = s.MascotaSerializer
    permission_classes = [p.MascotaPermission]
    search_fields = ('nombre', 'descripcion', 'raza__nombre', 'raza__especie__nombre')
    ordering_fields = ('id', 'nombre', 'fecha_registro', 'estado')
    query_filters = {'raza_id': 'raza_id', 'especie_id': 'raza__especie_id'}


class FotoMascotaViewSet(BaseViewSet):
    queryset = m.FotoMascota.objects.select_related('mascota__perfil_tutor').order_by('-fecha', '-id')
    serializer_class = s.FotoMascotaSerializer
    permission_classes = [p.FotoMascotaPermission]
    query_filters = {'mascota_id': 'mascota_id'}

    def perform_destroy(self, instance):
        # Mantener el objeto S3: su limpieza requiere verificar referencias y retención.
        with transaction.atomic():
            pet = m.Mascota.objects.select_for_update().get(pk=instance.mascota_id)
            if pet.perfil_tutor_id != self.request.user.perfil_tutor.pk:
                raise PermissionDenied('Mascota ajena.')
            super().perform_destroy(instance)


class FotoMascotaUploadView(APIView):
    permission_classes = [p.IsTutor]
    parser_classes = (MultiPartParser, FormParser)

    def post(self, request):
        files = request.FILES.getlist('files')
        if not 1 <= len(files) <= 10:
            raise ValidationError({'files': 'Envíe entre 1 y 10 fotografías.'})
        payload = []
        for file in files:
            item = {'mascota_id': request.data.get('mascota_id'), 'imagen': file}
            if request.data.get('fecha'):
                item['fecha'] = request.data['fecha']
            payload.append(item)
        # Guardar cada hijo con SafeSaveMixin; la transacción agrupa las filas MySQL.
        with transaction.atomic():
            photos = [s.FotoMascotaSerializer(data=item, context={'request': request}) for item in payload]
            for child in photos:
                child.is_valid(raise_exception=True)
            for child in photos:
                child.save()
            data = [child.data for child in photos]
        return Response({'detail': 'Fotografías registradas.', 'mascota_id': data[0]['mascota_id'],
                         'fecha': data[0]['fecha'], 'urls': [item['imagen_url'] for item in data]}, status=201)


class HistorialMedicoViewSet(BaseViewSet):
    queryset = m.HistorialMedico.objects.select_related('cartilla__mascota__perfil_tutor').order_by('-id')
    serializer_class = s.HistorialMedicoSerializer
    permission_classes = [p.HistorialMedicoPermission]
    http_method_names = ['get', 'head', 'options']
    query_filters = {'mascota_id': 'cartilla__mascota_id', 'cartilla_medica_id': 'cartilla_id'}


class CartillaMedicaViewSet(BaseViewSet):
    queryset = m.CartillaMedica.objects.select_related('mascota__perfil_tutor', 'historial').order_by('-id')
    serializer_class = s.CartillaMedicaSerializer
    permission_classes = [p.CartillaMedicaPermission]
    query_filters = {'mascota_id': 'mascota_id'}


class VacunaViewSet(BaseViewSet):
    queryset = m.Vacuna.objects.order_by('nombre', 'id')
    serializer_class = s.VacunaSerializer
    permission_classes = [p.VacunaPermission]
    search_fields = ('nombre',)


class EsquemaVacunacionViewSet(BaseViewSet):
    queryset = m.EsquemaVacunacion.objects.select_related('especie').order_by('id')
    serializer_class = s.EsquemaVacunacionSerializer
    permission_classes = [p.EsquemaVacunacionPermission]
    search_fields = ('nombre',)
    query_filters = {'especie_id': 'especie_id'}


class DetalleEsquemaViewSet(BaseViewSet):
    queryset = m.DetalleEsquema.objects.select_related('esquema_vacunacion', 'vacuna').order_by('id')
    serializer_class = s.DetalleEsquemaSerializer
    permission_classes = [p.DetalleEsquemaPermission]
    query_filters = {'esquema_vacunacion_id': 'esquema_vacunacion_id'}


class EsquemaMascotaViewSet(BaseViewSet):
    queryset = m.EsquemaMascota.objects.select_related('mascota__perfil_tutor', 'esquema_vacunacion').order_by('-id')
    serializer_class = s.EsquemaMascotaSerializer
    permission_classes = [p.EsquemaMascotaPermission]
    query_filters = {'mascota_id': 'mascota_id'}


class HistorialVacunacionViewSet(BaseViewSet):
    queryset = m.HistorialVacunacion.objects.select_related('mascota__perfil_tutor', 'vacuna', 'esquema_mascota', 'detalle_esquema').order_by('-fecha_aplicacion', '-id')
    serializer_class = s.HistorialVacunacionSerializer
    permission_classes = [p.HistorialVacunacionPermission]
    query_filters = {'mascota_id': 'mascota_id', 'cartilla_medica_id': 'mascota__cartilla__id'}


class SolicitudAdopcionViewSet(BaseViewSet):
    queryset = m.SolicitudAdopcion.objects.select_related('mascota__perfil_tutor__user', 'perfil_adoptante__user').order_by('-created_at', '-id')
    serializer_class = s.SolicitudAdopcionSerializer
    permission_classes = [p.SolicitudAdopcionPermission]
    query_filters = {'mascota_id': 'mascota_id'}
    http_method_names = ['get', 'post', 'put', 'patch', 'head', 'options']

    def get_serializer_class(self):
        if self.action in ('update', 'partial_update'):
            return s.SolicitudTutorEstadoSerializer
        return super().get_serializer_class()


class TutorSolicitudSeguimientoViewSet(SolicitudAdopcionViewSet):
    http_method_names = ['get', 'head', 'options']
    permission_classes = [p.IsTutorOrAdminReadOnly]
    queryset = SolicitudAdopcionViewSet.queryset.filter(estado='APROBADA')


class NotificacionViewSet(BaseViewSet):
    queryset = m.Notificacion.objects.order_by('-creada_en', '-id')
    serializer_class = s.NotificacionSerializer
    permission_classes = [p.NotificacionPermission]
    http_method_names = ['get', 'head', 'options']


class ValoracionViewSet(BaseViewSet):
    queryset = m.Valoracion.objects.select_related('autor', 'usuario').order_by('-creado_en', '-id')
    serializer_class = s.ValoracionSerializer
    permission_classes = [p.ValoracionPermission]
    query_filters = {'usuario': 'usuario_id'}
    http_method_names = ['get', 'post', 'put', 'patch', 'head', 'options']

    @action(detail=False, methods=['get'])
    def ranking(self, request):
        return Response(list(self.get_queryset().order_by().values('usuario').annotate(
            promedio_puntuacion=Avg('puntuacion'), total_valoraciones=Count('id')
        ).order_by('-promedio_puntuacion', 'usuario')))


class SeguimientoConfigViewSet(BaseViewSet):
    queryset = m.SeguimientoConfig.objects.select_related('solicitud__mascota__perfil_tutor__user', 'solicitud__perfil_adoptante__user', 'perfil_tutor').order_by('-id')
    serializer_class = s.SeguimientoConfigSerializer
    permission_classes = [p.SeguimientoConfigPermission]
    query_filters = {'solicitud': 'solicitud_id'}
    http_method_names = ['get', 'post', 'put', 'patch', 'head', 'options']

    def get_serializer_class(self):
        return s.SeguimientoInicioSerializer if self.action == 'iniciar' else super().get_serializer_class()

    @action(detail=True, methods=['post'], url_path='iniciar')
    def iniciar(self, request, pk=None):
        serializer = self.get_serializer(self.get_object(), data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        cfg = serializer.save()
        sent = email_result(send_email_adoptante_recordatorio, cfg, titulo_extra='Seguimiento iniciado')
        return Response({'detail': 'Seguimiento iniciado.', 'correo_enviado': sent,
                         'config': s.SeguimientoConfigSerializer(cfg, context=self.get_serializer_context()).data})

    @action(detail=True, methods=['post'], url_path='recordatorio-manual')
    def recordatorio_manual(self, request, pk=None):
        with transaction.atomic():
            cfg = m.SeguimientoConfig.objects.select_for_update().get(pk=self.get_object().pk)
            self.check_object_permissions(request, cfg)
            if not cfg.activo or not cfg.inicio or cfg.vencido() or cfg.solicitud.estado != 'APROBADA':
                raise ValidationError('El seguimiento no está vigente.')
            if not cfg.solicitud.perfil_adoptante.user.is_active:
                raise ValidationError('El adoptante está desactivado.')
            # Una solicitud manual diaria por configuración; evita duplicar correo por reintentos.
            day = timezone.localdate()
            start = timezone.make_aware(datetime.combine(day, time.min))
            end = timezone.make_aware(datetime.combine(day + timedelta(days=1), time.min))
            if m.Notificacion.objects.filter(seguimiento=cfg, tipo='RECORDATORIO_MANUAL',
                                            creada_en__gte=start, creada_en__lt=end).exists():
                raise ValidationError('Ya se envió una notificación manual hoy.')
            sent = email_result(send_email_adoptante_recordatorio, cfg, titulo_extra='Solicitud de evidencias')
            if sent:
                m.Notificacion.objects.create(usuario_id=cfg.solicitud.perfil_adoptante.user_id,
                    seguimiento=cfg, solicitud=cfg.solicitud, tipo='RECORDATORIO_MANUAL',
                    titulo='Solicitud de evidencias', cuerpo='Notificación aceptada por SMTP.')
        return Response({'detail': 'Notificación aceptada por SMTP.' if sent else 'SMTP no confirmó el envío.',
                         'correo_enviado': sent}, status=200 if sent else 502)


class AdoptanteSeguimientosViewSet(SeguimientoConfigViewSet):
    http_method_names = ['get', 'head', 'options']
    permission_classes = [p.IsAdoptanteOrAdminReadOnly]


class EvidenciasViewSet(BaseViewSet):
    queryset = m.SeguimientoSolicitud.objects.select_related('seguimiento__solicitud__mascota__perfil_tutor__user', 'seguimiento__solicitud__perfil_adoptante__user').order_by('-fecha', '-id')
    serializer_class = s.SeguimientoSolicitudSerializer
    permission_classes = [p.SeguimientoSolicitudPermission]
    http_method_names = ['get', 'post', 'head', 'options']
    query_filters = {'solicitud': 'seguimiento__solicitud_id', 'seguimiento': 'seguimiento_id'}

def email_result(sender, *args, **kwargs):
    try:
        return sender(*args, **kwargs) is True
    except Exception as exc:
        logger.error('Fallo del servicio de correo de seguimiento (%s).', type(exc).__name__)
        return False


class BuscadorViewSet(MascotaViewSet):
    http_method_names = ['get', 'head', 'options']

    def list(self, request, *args, **kwargs):
        q = request.query_params.get('q', '').strip()
        if len(q) > 100:
            raise ValidationError({'q': 'Máximo 100 caracteres.'})
        qs = self.get_queryset()
        if q:
            qs = qs.filter(Q(nombre__icontains=q) | Q(descripcion__icontains=q) |
                           Q(raza__nombre__icontains=q) | Q(raza__especie__nombre__icontains=q))
        return Response(self.get_serializer(qs[:50], many=True).data)


class AdministradorViewSet(BaseViewSet):
    queryset = m.Administrador.objects.select_related('user').order_by('id')
    serializer_class = s.AdministradorSerializer
    permission_classes = [p.AdministradorPermission]


class PerfilTutorViewSet(BaseViewSet):
    queryset = m.PerfilTutor.objects.select_related('user').order_by('-id')
    permission_classes = [p.PerfilTutorPermission]

    def get_serializer_class(self):
        return s.PerfilTutorListSerializer if self.action in ('list', 'retrieve') else s.PerfilTutorSerializer


class PerfilAdoptanteViewSet(BaseViewSet):
    queryset = m.PerfilAdoptante.objects.select_related('user').order_by('-id')
    permission_classes = [p.PerfilAdoptantePermission]
    search_fields = ('user__nombres', 'user__apellidos', 'user__email')

    def get_serializer_class(self):
        return s.PerfilAdoptanteListSerializer if self.action in ('list', 'buscar') else s.PerfilAdoptanteSerializer

    @action(detail=False, methods=['get'])
    def buscar(self, request):
        return self.list(request)


class AdminStatsViewSet(viewsets.ViewSet):
    permission_classes = [p.ReportePermission]

    @action(detail=False, methods=['get'], url_path='mascotas-disponibles-top-razas')
    def mascotas_disponibles_top_razas(self, request):
        top = positive_param(request, 'top', 10, 100)
        rows = m.Mascota.objects.filter(estado='DISPONIBLE', cartilla__isnull=False).order_by().values(
            'raza__especie__nombre', 'raza__nombre').annotate(total=Count('id')).order_by('-total', 'raza__nombre')[:top]
        data = [{'especie__nombre': r['raza__especie__nombre'], 'raza__nombre': r['raza__nombre'], 'total': r['total']} for r in rows]
        return Response(s.MascotasTopRazaSerializer(data, many=True).data)

    @action(detail=False, methods=['get'], url_path='solicitudes-por-tutor')
    def solicitudes_por_tutor(self, request):
        rows = m.SolicitudAdopcion.objects.order_by().values('mascota__perfil_tutor_id',
            'mascota__perfil_tutor__user__email', 'mascota__perfil_tutor__user__nombres',
            'mascota__perfil_tutor__user__apellidos').annotate(total=Count('id'),
            aprobadas=Count('id', filter=Q(estado='APROBADA')), rechazadas=Count('id', filter=Q(estado='RECHAZADA')),
            pendientes=Count('id', filter=Q(estado='PENDIENTE'))).order_by('-total')
        data = []
        for row in rows:
            row['tasa_aprobacion'] = row['aprobadas']/row['total']
            row['tasa_rechazo'] = row['rechazadas']/row['total']
            data.append(row)
        return Response(s.SolicitudesPorTutorSerializer(data, many=True).data)

    @action(detail=False, methods=['get'], url_path='seguimientos-cumplimiento')
    def seguimientos_cumplimiento(self, request):
        today = timezone.localdate()
        configs = SeguimientoConfigViewSet.queryset.filter(activo=True, inicio__gt=today-timedelta(days=365), inicio__lte=today,
            solicitud__estado='APROBADA').annotate(ultima_evidencia=Max('evidencias__fecha'))
        summary = {'al_dia': 0, 'atrasados': 0, 'sin_frecuencia': 0}
        detail = []
        for cfg in configs:
            if cfg.modo != 'AUTO' or cfg.frecuencia not in (15, 30, 90):
                summary['sin_frecuencia'] += 1
                continue
            last = timezone.localtime(cfg.ultima_evidencia).date() if cfg.ultima_evidencia else None
            due = (last or cfg.inicio) + timedelta(days=cfg.frecuencia)
            ok = today <= due
            summary['al_dia' if ok else 'atrasados'] += 1
            sol = cfg.solicitud
            tutor, adoptante = sol.mascota.perfil_tutor.user, sol.perfil_adoptante.user
            detail.append({'solicitud_id': sol.pk, 'mascota': sol.mascota.nombre,
                'tutor': f'{tutor.nombres} {tutor.apellidos}', 'adoptante': f'{adoptante.nombres} {adoptante.apellidos}',
                'frecuencia': {15:'QUINCENAL',30:'MENSUAL',90:'TRIMESTRAL'}[cfg.frecuencia],
                'ultimo_envio': last.isoformat() if last else None, 'estado': 'AL_DIA' if ok else 'ATRASADO'})
        return Response(s.SeguimientoCumplimientoResponseSerializer({'resumen': summary, 'detalle': detail}).data)


class NotificacionesAutomaticasView(APIView):
    """Entrada exclusiva del programador externo; no utiliza JWT de usuarios."""
    authentication_classes = ()
    permission_classes = ()
    parser_classes = ()
    http_method_names = ['post']

    def post(self, request):
        expected = getattr(settings, 'SNOUTY_CRON_TOKEN', '')
        supplied = request.headers.get('Authorization', '')
        if (not request.is_secure() or not isinstance(expected, str)
                or len(expected) < 64 or len(supplied) > 256
                or not secrets.compare_digest(supplied.encode('utf-8'),
                                               ('Bearer ' + expected).encode('utf-8'))):
            return Response({'detail': 'No autorizado.'}, status=403,
                            headers={'Cache-Control': 'no-store'})
        from .tasks import enviar_notificaciones_seguimiento
        try:
            result = enviar_notificaciones_seguimiento()
        except OperationalError:
            return Response({'detail': 'Servicio temporalmente no disponible.'},
                            status=503, headers={'Cache-Control': 'no-store'})
        return Response(result, status=503 if result['fallidos'] else 200,
                        headers={'Cache-Control': 'no-store'})
