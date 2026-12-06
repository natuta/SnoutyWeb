"""Permisos SNOUTY. Usar con modelos y serializers consolidados.
Los listados deben aplicar scope_queryset; los POST deben usar serializers autorizados.
"""
from django.core.exceptions import ObjectDoesNotExist
from django.db.models import Q
from rest_framework import permissions
from . import models as m

SAFE = permissions.SAFE_METHODS
ROLES = {'ADMIN', 'TUTOR', 'ADOPTANTE'}


def role(user):
    if not user or not user.is_authenticated or not user.is_active:
        return ''
    value = getattr(user, 'rol', '')
    return value if value in ROLES else ''


def is_admin(user):
    return role(user) == 'ADMIN'


def _profile(user, name):
    try:
        return getattr(user, name)
    except (ObjectDoesNotExist, AttributeError):
        return None


def is_tutor(user):
    return role(user) == 'TUTOR' and _profile(user, 'perfil_tutor') is not None


def is_adoptante(user):
    return role(user) == 'ADOPTANTE' and _profile(user, 'perfil_adoptante') is not None


def pet_scope(user):
    if is_admin(user):
        return m.Mascota.objects.all()
    if is_tutor(user):
        return m.Mascota.objects.filter(perfil_tutor__user_id=user.pk)
    if is_adoptante(user):
        approved = m.SolicitudAdopcion.objects.filter(perfil_adoptante__user_id=user.pk, estado='APROBADA').values('mascota_id')
        return m.Mascota.objects.filter(Q(estado='DISPONIBLE') | Q(pk__in=approved))
    return m.Mascota.objects.none()


def request_scope(user):
    qs = m.SolicitudAdopcion.objects.all()
    if is_admin(user):
        return qs
    if is_tutor(user):
        return qs.filter(mascota__perfil_tutor__user_id=user.pk)
    if is_adoptante(user):
        return qs.filter(perfil_adoptante__user_id=user.pk)
    return qs.none()


def scope_queryset(qs, user):
    """Filtra ANTES de paginar, buscar, exportar o serializar. Modelo desconocido: denegar."""
    model = qs.model
    r = role(user)
    if not r:
        return qs.none()
    if model is m.Notificacion:
        return qs.filter(usuario_id=user.pk)
    if model is m.Valoracion:
        if is_admin(user):
            return qs
        return qs.filter(usuario__rol='ADOPTANTE') if is_tutor(user) else qs.none()
    if model is m.Usuario:
        if is_admin(user):
            return qs
        if is_tutor(user):
            return qs.filter(Q(pk=user.pk) | Q(rol='ADOPTANTE'))
        return qs.filter(pk=user.pk)
    if model in (m.Administrador, m.PerfilTutor, m.PerfilAdoptante):
        if is_admin(user):
            return qs
        if model is m.PerfilAdoptante and is_tutor(user):
            return qs
        return qs.filter(user_id=user.pk)
    if model in (m.Especie, m.Raza):
        return qs if is_admin(user) else qs.none()
    if model is m.Mascota:
        return qs.filter(pk__in=pet_scope(user).values('pk'))
    pet_paths = {m.FotoMascota:'mascota_id', m.CartillaMedica:'mascota_id',
                 m.HistorialMedico:'cartilla__mascota_id', m.EsquemaMascota:'mascota_id',
                 m.HistorialVacunacion:'mascota_id'}
    if model in pet_paths:
        return qs.filter(**{pet_paths[model]+'__in':pet_scope(user).values('pk')})
    if model is m.SolicitudAdopcion:
        return qs.filter(pk__in=request_scope(user).values('pk'))
    if model in (m.SeguimientoConfig, m.SeguimientoSolicitud):
        path = 'solicitud_id' if model is m.SeguimientoConfig else 'seguimiento__solicitud_id'
        return qs.filter(**{path+'__in':request_scope(user).values('pk')})
    if model in (m.Vacuna, m.EsquemaVacunacion, m.DetalleEsquema):
        if is_admin(user):
            return qs
        pets = pet_scope(user)
        schemes = m.EsquemaMascota.objects.filter(mascota_id__in=pets.values('pk')).values('esquema_vacunacion_id')
        if model is m.EsquemaVacunacion:
            return qs.filter(pk__in=schemes)
        if model is m.DetalleEsquema:
            return qs.filter(esquema_vacunacion_id__in=schemes)
        applied = m.HistorialVacunacion.objects.filter(mascota_id__in=pets.values('pk')).values('vacuna_id')
        planned = m.DetalleEsquema.objects.filter(esquema_vacunacion_id__in=schemes).values('vacuna_id')
        return qs.filter(Q(pk__in=applied) | Q(pk__in=planned))
    return qs.none()


class ScopedQuerysetMixin:
    """Colocar antes del ViewSet base; las acciones personalizadas también deben usarlo."""
    def get_queryset(self):
        return scope_queryset(super().get_queryset(), self.request.user)


class Rule(permissions.BasePermission):
    message = 'Operación no autorizada para este usuario o recurso.'
    read = frozenset()
    write = {}
    actions = {}  # acciones personalizadas autorizadas explícitamente
    model = None

    def has_permission(self, request, view):
        r = role(request.user)
        if self.model not in (m.Usuario, m.Administrador, m.PerfilTutor, m.PerfilAdoptante):
            if r == 'TUTOR' and not is_tutor(request.user):
                return False
            if r == 'ADOPTANTE' and not is_adoptante(request.user):
                return False
        method = request.method
        action = getattr(view, 'action', None)
        if action and action not in {'list','retrieve','create','update','partial_update','destroy','metadata'}:
            return r in self.actions.get((action, method), ())
        return r in (self.read if method in SAFE else self.write.get(method, ()))

    def has_object_permission(self, request, view, obj):
        if not self.has_permission(request, view) or (self.model and not isinstance(obj, self.model)):
            return False
        if not hasattr(obj, '_meta') or obj.pk is None:
            return False
        return scope_queryset(type(obj).objects.filter(pk=obj.pk), request.user).exists()


ALL = frozenset(ROLES)
ADMIN = {'ADMIN'}
TUTOR = {'TUTOR'}
ADOPTANTE = {'ADOPTANTE'}
EDIT_ADMIN = {'POST':ADMIN, 'PUT':ADMIN, 'PATCH':ADMIN}


# Helpers conservados para vistas antiguas. No sustituyen permisos específicos.
class IsAdmin(permissions.BasePermission):
    def has_permission(self, request, view): return is_admin(request.user)


class IsTutor(permissions.BasePermission):
    def has_permission(self, request, view): return is_tutor(request.user)


class IsAdoptante(permissions.BasePermission):
    def has_permission(self, request, view): return is_adoptante(request.user)


class IsTutorOrAdminReadOnly(Rule):
    read = {'TUTOR','ADMIN'}
    # Compatibilidad de importación; usar regla específica para escrituras.


class IsAdoptanteOrAdminReadOnly(Rule):
    read = {'ADOPTANTE','ADMIN'}


class UsuarioPermission(Rule):
    model = m.Usuario
    read = ALL
    write = {'PUT':ALL, 'PATCH':ALL}
    def has_object_permission(self, request, view, obj):
        if not super().has_object_permission(request, view, obj): return False
        if request.method in SAFE: return True
        fields = set(request.data)
        if fields & {'rol','is_staff','is_superuser','password','groups','user_permissions'}: return False
        if 'is_active' in fields and not is_admin(request.user): return False
        if obj.pk == request.user.pk: return True
        return is_admin(request.user) and fields == {'is_active'}


class OwnProfilePermission(Rule):
    owner_role = ''
    def has_permission(self, request, view):
        if request.method in SAFE: return super().has_permission(request, view)
        return request.method in ('POST','PUT','PATCH') and role(request.user) == self.owner_role and getattr(view,'action',None) in (None,'create','update','partial_update')
    def has_object_permission(self, request, view, obj):
        return super().has_object_permission(request, view, obj) and (request.method in SAFE or obj.user_id == request.user.pk)


class AdministradorPermission(OwnProfilePermission):
    model = m.Administrador
    owner_role = 'ADMIN'
    read = ADMIN


class PerfilTutorPermission(OwnProfilePermission):
    model = m.PerfilTutor
    owner_role = 'TUTOR'
    read = {'ADMIN','TUTOR'}


class PerfilAdoptantePermission(OwnProfilePermission):
    model = m.PerfilAdoptante
    owner_role = 'ADOPTANTE'
    read = ALL
    actions = {('buscar','GET'):{'ADMIN','TUTOR'}}


class EspeciePermission(Rule):
    model = m.Especie
    read = ADMIN
    write = {**EDIT_ADMIN,'DELETE':ADMIN}


class RazaPermission(EspeciePermission):
    model = m.Raza


class MascotaPermission(Rule):
    model = m.Mascota
    read = ALL
    write = {'POST':ADMIN,'PUT':{'ADMIN','TUTOR'},'PATCH':{'ADMIN','TUTOR'},'DELETE':ADMIN}
    actions = {('buscar','GET'):ALL}
    def has_object_permission(self, request, view, obj):
        if not super().has_object_permission(request, view, obj): return False
        if request.method in SAFE or is_admin(request.user): return True
        # El serializer verifica estado, propiedad y procesos activos nuevamente.
        data = request.data
        return is_tutor(request.user) and bool(data) and set(data) <= {'estado','activo'} and ('estado' not in data or data['estado']=='INACTIVO') and ('activo' not in data or str(data['activo']).lower() in ('false','0'))


class FotoMascotaPermission(Rule):
    model = m.FotoMascota
    read = ALL
    write = {method:TUTOR for method in ('POST','PUT','PATCH','DELETE')}


class CartillaMedicaPermission(Rule):
    model = m.CartillaMedica
    read = ALL
    write = EDIT_ADMIN


class HistorialMedicoPermission(Rule):
    model = m.HistorialMedico
    read = ALL


class VacunaPermission(CartillaMedicaPermission):
    model = m.Vacuna


class EsquemaVacunacionPermission(CartillaMedicaPermission):
    model = m.EsquemaVacunacion


class DetalleEsquemaPermission(CartillaMedicaPermission):
    model = m.DetalleEsquema


class EsquemaMascotaPermission(CartillaMedicaPermission):
    model = m.EsquemaMascota


class HistorialVacunacionPermission(CartillaMedicaPermission):
    model = m.HistorialVacunacion


class SolicitudAdopcionPermission(Rule):
    model = m.SolicitudAdopcion
    read = ALL
    write = {'POST':ADOPTANTE,'PUT':TUTOR,'PATCH':TUTOR}
    actions = {(a,method):TUTOR for a in ('aprobar','rechazar','cambiar_estado') for method in ('POST','PATCH')}
    def has_object_permission(self, request, view, obj):
        return super().has_object_permission(request, view, obj) and (request.method in SAFE or (is_tutor(request.user) and obj.estado=='PENDIENTE'))


class SeguimientoConfigPermission(Rule):
    model = m.SeguimientoConfig
    read = ALL
    write = {'POST':TUTOR,'PUT':TUTOR,'PATCH':TUTOR}
    actions = {('iniciar','POST'):TUTOR, ('recordatorio_manual','POST'):TUTOR}
    def has_object_permission(self, request, view, obj):
        return super().has_object_permission(request, view, obj) and (request.method in SAFE or (is_tutor(request.user) and not obj.vencido()))


class SeguimientoSolicitudPermission(Rule):
    model = m.SeguimientoSolicitud
    read = ALL
    write = {'POST':ADOPTANTE}


class NotificacionPermission(Rule):
    model = m.Notificacion
    read = ALL


class ValoracionPermission(Rule):
    actions = {('ranking','GET'):{'ADMIN','TUTOR'}}
    model = m.Valoracion
    read = {'ADMIN','TUTOR'}
    write = {'POST':TUTOR,'PUT':TUTOR,'PATCH':TUTOR}
    def has_object_permission(self, request, view, obj):
        return super().has_object_permission(request, view, obj) and (request.method in SAFE or obj.autor_id == request.user.pk)


class ReportePermission(permissions.BasePermission):
    """Reportes de solo consulta; generación PDF mediante GET."""
    def has_permission(self, request, view):
        return is_admin(request.user) and request.method in SAFE


EvidenciaPermission = SeguimientoSolicitudPermission
SeguimientoPermission = SeguimientoConfigPermission
ReportesPermission = ReportePermission
IsAdminUser = IsAdmin
