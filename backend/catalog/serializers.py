"""Serializers para models_snouty_consolidado.py. Las vistas deben filtrar objetos y
aplicar permisos también en GET/DELETE y acciones personalizadas.
"""
from decimal import Decimal, InvalidOperation
import logging

from PIL import Image, UnidentifiedImageError
from botocore.exceptions import BotoCoreError, ClientError
from django.contrib.auth import get_user_model
from django.contrib.auth.password_validation import validate_password
from django.core.exceptions import ValidationError as ModelValidationError
from django.db import IntegrityError, transaction
from django.db.models import Q
from django.utils import timezone
from rest_framework import serializers
from rest_framework.exceptions import PermissionDenied, NotAuthenticated, APIException

from .models import (
    Administrador, PerfilTutor, PerfilAdoptante, Especie, Raza, Mascota,
    FotoMascota, CartillaMedica, HistorialMedico, Vacuna, EsquemaVacunacion,
    DetalleEsquema, EsquemaMascota, HistorialVacunacion, SolicitudAdopcion,
    SeguimientoConfig, SeguimientoSolicitud, Notificacion, Valoracion,
    upload_private_file, signed_url, normalized_text,
)

from .utils_seguimiento import next_followup

UserModel = get_user_model()
logger = logging.getLogger(__name__)
MAX_FILE = 5 * 1024 * 1024
MAX_PIXELS = 20_000_000
FREQUENCIES = {'QUINCENAL': 15, 'MENSUAL': 30, 'TRIMESTRAL': 90}


class StorageUnavailable(APIException):
    status_code = 503
    default_detail = 'No se pudo completar la operación de almacenamiento. Intente nuevamente.'
    default_code = 'storage_unavailable'


def _get_user(request):
    return getattr(request, 'user', None)


def _get_rol(request):
    user = _get_user(request)
    return getattr(user, 'rol', '') if user and user.is_authenticated and user.is_active else ''


def _require_auth(request):
    user = _get_user(request)
    if not user or not user.is_authenticated or not user.is_active:
        raise NotAuthenticated('Autenticación requerida.')
    return user


def require_role(serializer, *roles):
    user = _require_auth(serializer.context.get('request'))
    if user.rol not in roles:
        raise PermissionDenied('No tiene permiso para esta operación.')
    return user


def _require_tutor_profile(user):
    try:
        return user.perfil_tutor
    except PerfilTutor.DoesNotExist as exc:
        raise PermissionDenied('El usuario no tiene perfil de tutor.') from exc


def _require_adoptante_profile(user):
    try:
        return user.perfil_adoptante
    except PerfilAdoptante.DoesNotExist as exc:
        raise PermissionDenied('El usuario no tiene perfil de adoptante.') from exc


def _mascota_is_from_tutor(mascota, user):
    return bool(mascota and user and mascota.perfil_tutor.user_id == user.pk)


def _cartilla_is_from_tutor(cartilla, user):
    return _mascota_is_from_tutor(cartilla.mascota, user)


def _solicitud_is_from_tutor(solicitud, user):
    return _mascota_is_from_tutor(solicitud.mascota, user)


def _solicitud_is_from_adoptante(solicitud, user):
    return solicitud.perfil_adoptante.user_id == user.pk


def can_read_mascota(request, mascota):
    role = _get_rol(request)
    if role == 'ADMIN':
        return True
    if role == 'TUTOR':
        return _mascota_is_from_tutor(mascota, request.user)
    if role == 'ADOPTANTE':
        return mascota.estado == 'DISPONIBLE' or mascota.solicitudes.filter(
            perfil_adoptante__user_id=request.user.pk, estado='APROBADA').exists()
    return False


def can_read_solicitud(request, solicitud):
    role = _get_rol(request)
    return role == 'ADMIN' or (role == 'TUTOR' and _solicitud_is_from_tutor(solicitud, request.user)) or (
        role == 'ADOPTANTE' and _solicitud_is_from_adoptante(solicitud, request.user))


def can_read_documents(request, profile):
    role = _get_rol(request)
    if not role:
        return False
    if role == 'ADMIN' or profile.user_id == request.user.pk:
        return True
    return role == 'TUTOR' and profile.solicitudes.filter(mascota__perfil_tutor__user_id=request.user.pk).exists()


def can_read_profile(request, profile):
    role = _get_rol(request)
    return bool(role and (role in ('ADMIN', 'TUTOR') or profile.user_id == request.user.pk))


def can_read_user(request, user):
    role = _get_rol(request)
    return bool(role and (role == 'ADMIN' or request.user.pk == user.pk or
                          (role == 'TUTOR' and user.rol == 'ADOPTANTE')))


def checked_url(reference, allowed):
    if not allowed or not reference:
        return None
    try:
        return signed_url(reference)
    except ModelValidationError:
        # Legacy public URLs must be migrated, never returned as a fallback.
        return None
    except (BotoCoreError, ClientError) as exc:
        logger.warning('No se pudo firmar una referencia S3.')
        raise StorageUnavailable() from exc


def validate_upload(file, *, image_only=False):
    if not 0 < file.size <= MAX_FILE:
        raise serializers.ValidationError('El archivo debe pesar entre 1 byte y 5 MB.')
    try:
        file.seek(0)
        header = file.read(8)
        file.seek(0)
        if not image_only and header.startswith(b'%PDF-'):
            # Validación básica de firma, no equivale a un análisis antimalware.
            return 'application/pdf'
        with Image.open(file) as img:
            formats = {'JPEG': 'image/jpeg', 'PNG': 'image/png', 'WEBP': 'image/webp'}
            mime = formats.get(img.format)
            if not mime or img.width * img.height > MAX_PIXELS:
                raise serializers.ValidationError('Formato de imagen o dimensiones no admitidos.')
            img.verify()
        file.seek(0)
        with Image.open(file) as img:
            img.load()
        return mime
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError) as exc:
        raise serializers.ValidationError('El contenido del archivo no es una imagen admitida.') from exc
    finally:
        file.seek(0)


def upload(file, folder, *, scope_id=None, image_only=False):
    mime = validate_upload(file, image_only=image_only)
    return upload_private_file(file, folder=folder, content_type=mime, scope_id=scope_id)


def model_error(exc):
    return serializers.ValidationError(exc.message_dict if hasattr(exc, 'message_dict') else exc.messages)


class SafeSaveMixin:
    def save(self, **kwargs):
        try:
            with transaction.atomic():
                return super().save(**kwargs)
        except ModelValidationError as exc:
            raise model_error(exc) from exc
        except IntegrityError as exc:
            raise serializers.ValidationError('Conflicto de integridad o registro duplicado.') from exc
        except (BotoCoreError, ClientError) as exc:
            logger.warning('Fallo de almacenamiento durante una operación de escritura.')
            raise StorageUnavailable() from exc


class SafeModelSerializer(SafeSaveMixin, serializers.ModelSerializer):
    pass


class AdminWriteSerializer(SafeModelSerializer):
    def validate(self, attrs):
        require_role(self, 'ADMIN')
        return super().validate(attrs)


class ReadOnlySerializer(SafeModelSerializer):
    def validate(self, attrs):
        raise PermissionDenied('Este recurso solo se consulta mediante esta API.')


def age_years(birth):
    if not birth:
        return None
    today = timezone.localdate()
    return today.year - birth.year - ((today.month, today.day) < (birth.month, birth.day))


class CompatibleDateTimeField(serializers.DateTimeField):
    """Acepta YYYY-MM-DD del frontend anterior; usa medianoche local."""
    def to_internal_value(self, value):
        if isinstance(value, str) and len(value) == 10:
            value += 'T00:00:00'
        return super().to_internal_value(value)


class FrequencyField(serializers.ChoiceField):
    def __init__(self, **kwargs):
        super().__init__(choices=list(FREQUENCIES.values()), **kwargs)

    def to_internal_value(self, data):
        if isinstance(data, str):
            data = FREQUENCIES.get(data.upper(), data)
        return super().to_internal_value(data)


class RegistroUsuarioSerializer(SafeSaveMixin, serializers.Serializer):
    email = serializers.EmailField(max_length=254)
    password = serializers.CharField(write_only=True, min_length=8, max_length=128, trim_whitespace=False)
    rol = serializers.ChoiceField(choices=['TUTOR', 'ADOPTANTE'])
    nombres = serializers.CharField(max_length=100)
    apellidos = serializers.CharField(max_length=100)
    telefono = serializers.CharField(max_length=20)
    foto_perfil_file = serializers.FileField(write_only=True)
    nit = serializers.CharField(max_length=200, required=False, allow_blank=True)
    ci = serializers.CharField(max_length=20, required=False)
    tiene_patio = serializers.BooleanField(required=False)
    ocupacion = serializers.CharField(max_length=100, required=False, allow_blank=True)
    direccion = serializers.CharField(max_length=255, required=False, allow_blank=True)
    fecha_nacimiento = serializers.DateField(required=False, allow_null=True)
    sexo = serializers.ChoiceField(choices=['M', 'F', 'O'], required=False, allow_null=True)
    ci_file = serializers.FileField(required=False, write_only=True)
    recibo_luz_file = serializers.FileField(required=False, write_only=True)
    domicilio_file = serializers.FileField(required=False, write_only=True)
    croquis_file = serializers.FileField(required=False, write_only=True)
    # Campos antiguos: no descartar documentos ni inventar fechas de nacimiento.
    garante_file = serializers.FileField(required=False, write_only=True)
    fachada_file = serializers.FileField(required=False, write_only=True)
    edad = serializers.IntegerField(required=False, allow_null=True, min_value=0, max_value=120, write_only=True)

    def validate(self, attrs):
        attrs['email'] = attrs['email'].strip().lower()
        if UserModel.objects.filter(email__iexact=attrs['email']).exists():
            raise serializers.ValidationError({'email': 'El correo ya está registrado.'})
        candidate = UserModel(email=attrs['email'], nombres=attrs['nombres'], apellidos=attrs['apellidos'])
        try:
            validate_password(attrs['password'], candidate)
        except ModelValidationError as exc:
            raise serializers.ValidationError({'password': exc.messages}) from exc
        validate_upload(attrs['foto_perfil_file'], image_only=True)
        if attrs.get('garante_file') or attrs.get('fachada_file'):
            raise serializers.ValidationError('El modelo vigente no tiene campos para garante ni fachada. No se descartarán estos documentos.')
        if attrs['rol'] == 'ADOPTANTE':
            ci = normalized_text(attrs.get('ci')).replace(' ', '').upper()
            if not ci:
                raise serializers.ValidationError({'ci': 'CI obligatorio.'})
            if PerfilAdoptante.objects.filter(ci=ci).exists():
                raise serializers.ValidationError({'ci': 'CI ya registrado.'})
            attrs['ci'] = ci
            errors = {}
            for key in ('ocupacion', 'direccion'):
                value = normalized_text(attrs.get(key))
                if not value:
                    errors[key] = 'Este campo es obligatorio.'
                else:
                    attrs[key] = value
            if 'tiene_patio' not in self.initial_data or attrs.get('tiene_patio') is None:
                errors['tiene_patio'] = 'Seleccione Sí o No.'
            birth = attrs.get('fecha_nacimiento')
            if not birth:
                errors['fecha_nacimiento'] = 'La fecha de nacimiento es obligatoria.'
            elif birth > timezone.localdate():
                errors['fecha_nacimiento'] = 'Fecha futura no permitida.'
            if attrs.get('edad') is not None and (not birth or age_years(birth) != attrs['edad']):
                errors['fecha_nacimiento'] = 'Indique la fecha de nacimiento real, coherente con la edad.'
            if not attrs.get('sexo'):
                errors['sexo'] = 'Seleccione el sexo.'
            for key in ('ci_file', 'recibo_luz_file', 'domicilio_file', 'croquis_file'):
                if not attrs.get(key):
                    errors[key] = 'Este documento es obligatorio.'
                else:
                    try:
                        validate_upload(attrs[key])
                    except serializers.ValidationError as exc:
                        errors[key] = exc.detail
            if errors:
                raise serializers.ValidationError(errors)
        elif any(attrs.get(k) for k in ('ci_file','recibo_luz_file','domicilio_file','croquis_file','ci')):
            raise serializers.ValidationError('Los documentos de adoptante no corresponden a un tutor.')
        return attrs

    def create(self, data):
        reference = upload(data.pop('foto_perfil_file'), 'perfiles', image_only=True)
        user = UserModel.objects.create_user(**{k: data[k] for k in ('email','password','rol','nombres','apellidos','telefono')}, foto_perfil_s3=reference)
        if user.rol == 'TUTOR':
            PerfilTutor.objects.create(user=user, nit=data.get('nit',''))
        else:
            profile = {k: data[k] for k in ('ci','tiene_patio','ocupacion','direccion','fecha_nacimiento','sexo') if k in data}
            for name, field in {'ci_file':'foto_ci_s3','recibo_luz_file':'foto_recibo_luz_s3','domicilio_file':'foto_domicilio_s3','croquis_file':'foto_croquis_s3'}.items():
                if data.get(name):
                    profile[field] = upload(data[name], 'adoptantes')
            PerfilAdoptante.objects.create(user=user, **profile)
        return user

    def to_representation(self, user):
        # El registro público no devuelve documentos sensibles ni referencias internas.
        return {k: getattr(user,k) for k in ('id','email','rol','nombres','apellidos','telefono','is_active')}


class UsuarioSerializer(SafeModelSerializer):
    foto_perfil_file = serializers.FileField(write_only=True, required=False)
    foto_perfil_s3 = serializers.SerializerMethodField()
    nit = serializers.CharField(source='perfil_tutor.nit', read_only=True, default=None)
    class Meta:
        model = UserModel
        fields = ('id','email','rol','nombres','apellidos','telefono','foto_perfil_s3','foto_perfil_file','is_active','is_staff','date_joined','nit')
        read_only_fields = ('id','rol','is_staff','date_joined')

    def get_foto_perfil_s3(self, obj):
        request = self.context.get('request')
        role = _get_rol(request)
        return checked_url(obj.foto_perfil_s3, bool(role and (role == 'ADMIN' or request.user.pk == obj.pk)))

    def validate(self, attrs):
        user = require_role(self, 'ADMIN','TUTOR','ADOPTANTE')
        if self.instance is None:
            raise PermissionDenied('Utilice el registro autorizado de usuarios.')
        owner = self.instance.pk == user.pk
        if not owner and user.rol != 'ADMIN':
            raise PermissionDenied('Solo puede editar su cuenta.')
        if 'foto_perfil_file' in attrs and not owner:
            raise PermissionDenied('Solo el propietario puede cambiar su foto.')
        if 'is_active' in attrs and user.rol != 'ADMIN':
            raise PermissionDenied('Solo el administrador puede cambiar el estado de la cuenta.')
        if any(k in self.initial_data for k in ('rol','is_staff','is_superuser','password','groups','user_permissions')):
            raise PermissionDenied('No se permite modificar credenciales o privilegios mediante este recurso.')
        if not owner and set(attrs) - {'is_active'}:
            raise PermissionDenied('El administrador solo puede activar o desactivar cuentas ajenas.')
        if 'email' in attrs:
            attrs['email'] = attrs['email'].strip().lower()
        return attrs

    def update(self, instance, data):
        if 'is_active' in data:
            # Bloquear administradores en orden estable antes de contar los activos.
            admins = list(UserModel.objects.select_for_update().filter(rol='ADMIN').order_by('pk'))
            instance = UserModel.objects.select_for_update().get(pk=instance.pk)
            if instance.rol == 'ADMIN' and instance.is_active and not data['is_active'] and sum(u.is_active for u in admins) <= 1:
                raise serializers.ValidationError('No se puede desactivar al último administrador activo.')
        else:
            instance = UserModel.objects.select_for_update().get(pk=instance.pk)
        file = data.pop('foto_perfil_file', None)
        if file:
            data['foto_perfil_s3'] = upload(file, 'perfiles', image_only=True)
        return super().update(instance, data)

    def to_representation(self, instance):
        request = self.context.get('request')
        if not can_read_user(request, instance):
            raise PermissionDenied('Usuario no autorizado.')
        data = super().to_representation(instance)
        role = _get_rol(request)
        if role != 'ADMIN' and request.user.pk != instance.pk:
            for key in ('is_staff','nit','date_joined'):
                data.pop(key, None)
        try:
            profile = instance.perfil_adoptante
        except PerfilAdoptante.DoesNotExist:
            return data
        if can_read_profile(request, profile):
            data.update({k:getattr(profile,k) for k in ('tiene_patio','ocupacion','fecha_nacimiento','sexo')})
            data['edad'] = age_years(profile.fecha_nacimiento)
            if can_read_documents(request, profile):
                data.update(ci=profile.ci, direccion=profile.direccion)
                for key in ('foto_ci_s3','foto_recibo_luz_s3','foto_domicilio_s3','foto_croquis_s3'):
                    data[key] = checked_url(getattr(profile,key), True)
        return data


class EspecieSerializer(AdminWriteSerializer):
    class Meta:
        model = Especie
        fields = ('id','nombre')

    def validate_nombre(self, value):
        return normalized_text(value)


    def to_representation(self, instance):
        require_role(self, 'ADMIN')
        return super().to_representation(instance)



class RazaSerializer(AdminWriteSerializer):
    especie_id = serializers.PrimaryKeyRelatedField(source='especie', queryset=Especie.objects.all())
    class Meta:
        model = Raza
        fields = ('id','especie_id','nombre')

    def validate_nombre(self, value):
        return normalized_text(value)


    def to_representation(self, instance):
        require_role(self, 'ADMIN')
        return super().to_representation(instance)



class FotoMascotaSerializer(SafeModelSerializer):
    mascota_id = serializers.PrimaryKeyRelatedField(source='mascota', queryset=Mascota.objects.all())
    imagen = serializers.FileField(write_only=True, required=False)
    imagen_url = serializers.SerializerMethodField()
    s3_url = serializers.SerializerMethodField()
    fecha = CompatibleDateTimeField(required=False)
    class Meta:
        model = FotoMascota
        fields = ('id','mascota_id','imagen','s3_url','imagen_url','fecha')

    def get_imagen_url(self, obj):
        return checked_url(obj.s3_url, can_read_mascota(self.context.get('request'), obj.mascota))

    def get_s3_url(self, obj):
        return None  # Alias completado en to_representation.

    def to_representation(self, instance):
        if not can_read_mascota(self.context.get('request'), instance.mascota):
            raise PermissionDenied('Fotografía no autorizada.')
        data = super().to_representation(instance)
        data['s3_url'] = data['imagen_url']
        return data

    def validate(self, attrs):
        user = require_role(self, 'TUTOR')
        pet = attrs.get('mascota', getattr(self.instance,'mascota',None))
        if not _mascota_is_from_tutor(pet,user):
            raise PermissionDenied('La mascota no pertenece al tutor.')
        if self.instance and pet.pk != self.instance.mascota_id:
            raise serializers.ValidationError('No se puede cambiar la mascota de una foto.')
        if not self.instance and not attrs.get('imagen'):
            raise serializers.ValidationError({'imagen':'La imagen es obligatoria.'})
        return attrs

    def _with_upload(self, data, pet):
        file = data.pop('imagen',None)
        if file:
            data['s3_url'] = upload(file,'fotos_mascota',scope_id=pet.pk,image_only=True)
        return data

    def create(self,data):
        pet = Mascota.objects.select_for_update().get(pk=data['mascota'].pk)
        if not _mascota_is_from_tutor(pet, require_role(self, 'TUTOR')):
            raise PermissionDenied('Mascota ajena.')
        data['mascota'] = pet
        return super().create(self._with_upload(data,pet))

    def update(self,instance,data):
        pet = Mascota.objects.select_for_update().get(pk=instance.mascota_id)
        instance = FotoMascota.objects.select_for_update().get(pk=instance.pk)
        if not _mascota_is_from_tutor(pet, require_role(self, 'TUTOR')):
            raise PermissionDenied('Mascota ajena.')
        return super().update(instance,self._with_upload(data,pet))


class MascotaSerializer(AdminWriteSerializer):
    especie_id = serializers.IntegerField(read_only=True)
    especie_nombre = serializers.CharField(source='raza.especie.nombre',read_only=True)
    raza_id = serializers.PrimaryKeyRelatedField(source='raza',queryset=Raza.objects.select_related('especie'))
    raza_nombre = serializers.CharField(source='raza.nombre',read_only=True)
    perfil_tutor_id = serializers.IntegerField(read_only=True)
    perfil_tutor_assign_id = serializers.PrimaryKeyRelatedField(source='perfil_tutor',queryset=PerfilTutor.objects.filter(user__is_active=True),write_only=True,required=False)
    administrador_id = serializers.IntegerField(read_only=True)
    edad_meses = serializers.IntegerField(read_only=True)
    activo = serializers.SerializerMethodField()
    tamano_cm = serializers.DecimalField(max_digits=5,decimal_places=2,required=False,allow_null=True, min_value=Decimal('0'),write_only=True)
    fecha_registro = CompatibleDateTimeField(required=False)
    fotos = FotoMascotaSerializer(many=True,read_only=True)
    foto_url = serializers.ReadOnlyField(default=None)
    tutor_nombres = serializers.CharField(source='perfil_tutor.user.nombres',read_only=True)
    tutor_apellidos = serializers.CharField(source='perfil_tutor.user.apellidos',read_only=True)
    class Meta:
        model = Mascota
        fields = ('id','nombre','sexo','fecha_nacimiento','edad_meses','estado','activo','fecha_registro','color','tamanio','tamano_cm','descripcion','ubicacion','especie_id','raza_id','perfil_tutor_id','perfil_tutor_assign_id','administrador_id','foto_url','fotos','tutor_nombres','tutor_apellidos','especie_nombre','raza_nombre')

    def get_activo(self,obj):
        return obj.estado != 'INACTIVO'

    def validate_nombre(self,value):
        value = normalized_text(value)
        if not value:
            raise serializers.ValidationError('El nombre es obligatorio.')
        if Mascota.objects.filter(nombre__iexact=value).exclude(pk=getattr(self.instance,'pk',None)).exists():
            raise serializers.ValidationError('Ya existe una mascota con ese nombre.')
        return value

    def validate(self,attrs):
        user = require_role(self,'ADMIN','TUTOR')
        if user.rol == 'TUTOR':
            if not self.instance or not _mascota_is_from_tutor(self.instance,user):
                raise PermissionDenied('Mascota ajena o registro no autorizado.')
            if set(self.initial_data) - {'estado','activo'}:
                raise PermissionDenied('El tutor únicamente puede desactivar su mascota.')
            if 'activo' in self.initial_data and serializers.BooleanField().run_validation(self.initial_data['activo']):
                raise PermissionDenied('El tutor no puede activar mascotas.')
            if attrs.get('estado','INACTIVO') != 'INACTIVO' or not self.initial_data:
                raise PermissionDenied('Solo se permite desactivar.')
            if 'activo' not in self.initial_data and attrs.get('estado') != 'INACTIVO':
                raise PermissionDenied('Solo se permite desactivar.')
            return {'estado':'INACTIVO'}
        if not self.instance:
            try:
                attrs['administrador'] = user.perfil_admin
            except Administrador.DoesNotExist as exc:
                raise serializers.ValidationError('El administrador debe tener un perfil administrativo.') from exc
            if 'perfil_tutor' not in attrs:
                raise serializers.ValidationError({'perfil_tutor_assign_id':'Seleccione un tutor.'})
        if 'tamano_cm' in attrs:
            cm = attrs.pop('tamano_cm')
            if 'tamanio' in attrs:
                raise serializers.ValidationError('Envíe tamanio o tamano_cm, no ambos.')
            attrs['tamanio'] = str(cm) if cm is not None else None
        raza = attrs.get('raza',getattr(self.instance,'raza',None))
        if self.initial_data.get('especie_id') not in (None,'') and str(self.initial_data['especie_id']) != str(raza.especie_id if raza else ''):
            raise serializers.ValidationError({'especie_id':'La especie debe coincidir con la raza.'})
        if any(self.initial_data.get(k) not in (None,'') for k in ('edad_valor','edad_meses')) and not attrs.get('fecha_nacimiento'):
            raise serializers.ValidationError({'fecha_nacimiento':'Indique la fecha de nacimiento; el nuevo modelo no almacena edades estimadas.'})
        if 'activo' in self.initial_data:
            active = serializers.BooleanField().run_validation(self.initial_data['activo'])
            state = attrs.get('estado',getattr(self.instance,'estado','DISPONIBLE'))
            if not active:
                if 'estado' in attrs and state != 'INACTIVO':
                    raise serializers.ValidationError('Estado y activo son incompatibles.')
                attrs['estado'] = 'INACTIVO'
            elif state == 'INACTIVO':
                raise serializers.ValidationError('Seleccione explícitamente un estado activo.')
        return attrs

    def update(self, instance, data):
        user = require_role(self,'ADMIN','TUTOR')
        instance = Mascota.objects.select_for_update().get(pk=instance.pk)
        if user.rol == 'TUTOR':
            if not _mascota_is_from_tutor(instance,user) or data != {'estado':'INACTIVO'}:
                raise PermissionDenied('Operación no autorizada.')
            if instance.solicitudes.filter(estado__in=['PENDIENTE','APROBADA']).exists():
                raise serializers.ValidationError('La mascota tiene solicitudes pendientes o aprobadas.')
        return super().update(instance,data)

    def to_representation(self,instance):
        if not can_read_mascota(self.context.get('request'),instance):
            raise PermissionDenied('Mascota no disponible para este usuario.')
        data = super().to_representation(instance)
        photos = data.get('fotos', [])
        primary = max(photos, key=lambda f: (f['fecha'], f['id']), default=None)
        data['foto_url'] = primary['imagen_url'] if primary else None
        months = instance.edad_meses
        data['edad_valor'] = months//12 if months is not None and months%12 == 0 else months
        data['edad_unidad'] = 'ANIOS' if months is not None and months%12 == 0 else 'MESES'
        try:
            data['tamano_cm'] = str(Decimal(instance.tamanio)) if instance.tamanio else None
        except InvalidOperation:
            data['tamano_cm'] = None
        return data


class HistorialMedicoSerializer(ReadOnlySerializer):
    aws_s3_file = serializers.SerializerMethodField()
    cartilla_id = serializers.IntegerField(read_only=True)
    class Meta:
        model = HistorialMedico
        fields = ('id','cartilla_id','aws_s3_file')
    def get_aws_s3_file(self,obj):
        return checked_url(obj.aws_s3_file,can_read_mascota(self.context.get('request'),obj.cartilla.mascota))
    def to_representation(self,instance):
        if not can_read_mascota(self.context.get('request'),instance.cartilla.mascota):
            raise PermissionDenied('Historial no autorizado.')
        return super().to_representation(instance)


class CartillaMedicaSerializer(AdminWriteSerializer):
    mascota_id = serializers.PrimaryKeyRelatedField(source='mascota',queryset=Mascota.objects.all())
    historial_medico_id = serializers.IntegerField(source='historial.pk',read_only=True,default=None)
    fecha = CompatibleDateTimeField(required=False)
    class Meta:
        model = CartillaMedica
        fields = ('id','mascota_id','historial_medico_id','esterilizado','enfermedades_anteriores','actitud','alergias','condicion_corporal','peso_kg','estado_deshidratacion','mucosa_oral_conjuntival','mucosa_intima','mucosa_rectal','mucosa_ojos','mucosa_nodulos','mucosa_piel','locomocion','temperatura_c','frec_cardiaca_lpm','frec_respiratoria_rpm','fecha')
    def validate(self,attrs):
        super().validate(attrs)
        if self.instance and 'mascota' in attrs and attrs['mascota'].pk != self.instance.mascota_id:
            raise serializers.ValidationError('No se puede reasignar una cartilla.')
        if 'historial_medico_id' in self.initial_data and self.initial_data['historial_medico_id'] not in (None,'',getattr(getattr(self.instance,'historial',None),'pk',None)):
            raise serializers.ValidationError('El historial se administra automáticamente.')
        return attrs
    def to_representation(self,instance):
        if not can_read_mascota(self.context.get('request'),instance.mascota):
            raise PermissionDenied('Cartilla no autorizada.')
        return super().to_representation(instance)


class VacunaSerializer(AdminWriteSerializer):
    """Catálogo, no registro de aplicación."""
    class Meta:
        model = Vacuna
        fields = ('id','nombre')
    def validate(self, attrs):
        super().validate(attrs)
        if any(key in self.initial_data for key in ('cartilla_medica_id','tipo','producto','fecha_aplicacion','proxima_dosis','veterinaria')):
            raise serializers.ValidationError('Las aplicaciones se registran mediante HistorialVacunacionSerializer, no en el catálogo.')
        return attrs

    def to_representation(self, instance):
        req = self.context.get('request')
        user = _require_auth(req)
        if user.rol != 'ADMIN':
            pets = Mascota.objects.filter(Q(historiales_vacunacion__vacuna=instance) | Q(esquemas__esquema_vacunacion__detalles__vacuna=instance))
            if user.rol == 'TUTOR':
                pets = pets.filter(perfil_tutor__user_id=user.pk)
            elif user.rol == 'ADOPTANTE':
                pets = pets.filter(Q(estado='DISPONIBLE') | Q(solicitudes__perfil_adoptante__user_id=user.pk, solicitudes__estado='APROBADA'))
            else:
                raise PermissionDenied('Catálogo no autorizado.')
            if not pets.exists():
                raise PermissionDenied('Catálogo no autorizado.')
        return super().to_representation(instance)



class EsquemaVacunacionSerializer(AdminWriteSerializer):
    class Meta:
        model = EsquemaVacunacion
        fields = ('id','especie','nombre')

    def to_representation(self, instance):
        req = self.context.get('request')
        user = _require_auth(req)
        if user.rol != 'ADMIN':
            pets = Mascota.objects.filter(Q(esquemas__esquema_vacunacion=instance))
            if user.rol == 'TUTOR':
                pets = pets.filter(perfil_tutor__user_id=user.pk)
            elif user.rol == 'ADOPTANTE':
                pets = pets.filter(Q(estado='DISPONIBLE') | Q(solicitudes__perfil_adoptante__user_id=user.pk, solicitudes__estado='APROBADA'))
            else:
                raise PermissionDenied('Catálogo no autorizado.')
            if not pets.exists():
                raise PermissionDenied('Catálogo no autorizado.')
        return super().to_representation(instance)



class DetalleEsquemaSerializer(AdminWriteSerializer):
    class Meta:
        model = DetalleEsquema
        fields = ('id','esquema_vacunacion','vacuna','nro_dosis','edad_min_sem','intervalo_min_dias')

    def to_representation(self, instance):
        req = self.context.get('request')
        user = _require_auth(req)
        if user.rol != 'ADMIN':
            pets = Mascota.objects.filter(Q(esquemas__esquema_vacunacion=instance.esquema_vacunacion))
            if user.rol == 'TUTOR':
                pets = pets.filter(perfil_tutor__user_id=user.pk)
            elif user.rol == 'ADOPTANTE':
                pets = pets.filter(Q(estado='DISPONIBLE') | Q(solicitudes__perfil_adoptante__user_id=user.pk, solicitudes__estado='APROBADA'))
            else:
                raise PermissionDenied('Catálogo no autorizado.')
            if not pets.exists():
                raise PermissionDenied('Catálogo no autorizado.')
        return super().to_representation(instance)



class EsquemaMascotaSerializer(AdminWriteSerializer):
    class Meta:
        model = EsquemaMascota
        fields = ('id','mascota','esquema_vacunacion','fecha_inicio','fecha_fin')
    def to_representation(self,instance):
        if not can_read_mascota(self.context.get('request'),instance.mascota):
            raise PermissionDenied('Esquema no autorizado.')
        return super().to_representation(instance)


class HistorialVacunacionSerializer(AdminWriteSerializer):
    archivo = serializers.FileField(write_only=True,required=False)
    url = serializers.SerializerMethodField()
    vacuna_nombre = serializers.CharField(source='vacuna.nombre',read_only=True)
    class Meta:
        model = HistorialVacunacion
        fields = ('id','mascota','vacuna','vacuna_nombre','esquema_mascota','detalle_esquema','fecha_aplicacion','observacion','url','archivo')
    def get_url(self,obj):
        return checked_url(obj.url,can_read_mascota(self.context.get('request'),obj.mascota))
    def create(self,data):
        file = data.pop('archivo',None)
        if file:
            data['url'] = upload(file,'vacunacion')
        return super().create(data)
    def update(self,instance,data):
        file = data.pop('archivo',None)
        if file:
            data['url'] = upload(file,'vacunacion')
        return super().update(instance,data)
    def to_representation(self,instance):
        if not can_read_mascota(self.context.get('request'),instance.mascota):
            raise PermissionDenied('Registro de vacunación no autorizado.')
        return super().to_representation(instance)


class SolicitudAdopcionSerializer(SafeModelSerializer):
    mascota_nombre = serializers.CharField(source='mascota.nombre',read_only=True)
    tutor_email = serializers.EmailField(source='mascota.perfil_tutor.user.email',read_only=True)
    adoptante_email = serializers.EmailField(source='perfil_adoptante.user.email',read_only=True)
    class Meta:
        model = SolicitudAdopcion
        fields = ('id','mascota','perfil_adoptante','estado','motivacion','created_at','mascota_nombre','tutor_email','adoptante_email')
        read_only_fields = ('perfil_adoptante','estado','created_at')
    def validate(self,attrs):
        user = require_role(self,'ADOPTANTE')
        if self.instance:
            raise PermissionDenied('La solicitud no se modifica mediante este recurso.')
        _require_adoptante_profile(user)
        if attrs['mascota'].estado != 'DISPONIBLE':
            raise serializers.ValidationError('La mascota no está disponible.')
        return attrs
    def create(self,data):
        user = require_role(self,'ADOPTANTE')
        pet = Mascota.objects.select_for_update().get(pk=data['mascota'].pk)
        if pet.estado != 'DISPONIBLE':
            raise serializers.ValidationError('La mascota ya no está disponible.')
        data.update(mascota=pet,perfil_adoptante=_require_adoptante_profile(user),estado='PENDIENTE')
        return super().create(data)
    def to_representation(self,instance):
        if not can_read_solicitud(self.context.get('request'),instance):
            raise PermissionDenied('Solicitud no autorizada.')
        data = super().to_representation(instance)
        request = self.context.get('request')
        view = self.context.get('view')
        # Solo en el detalle individual de una solicitud propia del tutor.
        if (_get_rol(request) == 'TUTOR' and getattr(view, 'action', None) == 'retrieve'
                and _solicitud_is_from_tutor(instance, request.user)):
            profile = instance.perfil_adoptante
            user = profile.user
            ratings = list(Valoracion.objects.filter(usuario_id=user.pk, autor__rol='TUTOR')
                           .order_by('-creado_en', '-id').values('id', 'puntuacion', 'comentario', 'creado_en'))
            for rating in ratings:
                rating['creado_en'] = rating['creado_en'].isoformat()
            data['revision_adoptante'] = {
                'nombres': user.nombres, 'apellidos': user.apellidos,
                'email': user.email, 'telefono': user.telefono,
                'edad': age_years(profile.fecha_nacimiento), 'sexo': profile.sexo,
                'ocupacion': profile.ocupacion, 'tiene_patio': profile.tiene_patio,
                'direccion': profile.direccion, 'ci': profile.ci,
                'foto_perfil': checked_url(user.foto_perfil_s3, True),
                'documentos': [
                    {'nombre': label, 'url': checked_url(getattr(profile, field), True)}
                    for label, field in (
                        ('Carnet de identidad', 'foto_ci_s3'),
                        ('Recibo de luz', 'foto_recibo_luz_s3'),
                        ('Fotografía del domicilio', 'foto_domicilio_s3'),
                        ('Croquis', 'foto_croquis_s3'),
                    )
                ],
                'total_valoraciones': len(ratings),
                'promedio': round(sum(r['puntuacion'] for r in ratings) / len(ratings), 2) if ratings else None,
                'valoraciones': ratings,
            }
        return data


class SolicitudTutorEstadoSerializer(SafeModelSerializer):
    estado = serializers.ChoiceField(choices=['APROBADA','RECHAZADA'])
    class Meta:
        model = SolicitudAdopcion
        fields = ('estado',)
    def validate(self,attrs):
        user = require_role(self,'TUTOR')
        if not self.instance or not _solicitud_is_from_tutor(self.instance,user):
            raise PermissionDenied('Solicitud ajena.')
        if self.instance.estado != 'PENDIENTE':
            raise serializers.ValidationError('Solo puede resolver solicitudes pendientes.')
        return attrs
    def update(self,instance,data):
        # El orden de bloqueo coincide con models.py: mascota, solicitud.
        pet = Mascota.objects.select_for_update().get(pk=instance.mascota_id)
        instance = SolicitudAdopcion.objects.select_for_update().get(pk=instance.pk)
        if instance.estado != 'PENDIENTE' or not _solicitud_is_from_tutor(instance,require_role(self,'TUTOR')):
            raise serializers.ValidationError('La solicitud ya fue resuelta o no está autorizada.')
        if data['estado'] == 'APROBADA':
            if pet.estado != 'DISPONIBLE':
                raise serializers.ValidationError('La mascota no está disponible.')
        instance.estado = data['estado']
        instance.save()
        return instance


class NotificacionSerializer(ReadOnlySerializer):
    class Meta:
        model = Notificacion
        fields = ('id','usuario','solicitud','seguimiento','tipo','titulo','cuerpo','creada_en')
    def to_representation(self,instance):
        user = _require_auth(self.context.get('request'))
        if user.pk != instance.usuario_id:
            raise PermissionDenied('Notificación ajena.')
        return super().to_representation(instance)


class ValoracionSerializer(SafeModelSerializer):
    autor_id = serializers.IntegerField(read_only=True)
    usuario_id = serializers.IntegerField(read_only=True)
    autor_email = serializers.EmailField(source='autor.email',read_only=True)
    usuario_email = serializers.EmailField(source='usuario.email',read_only=True)
    class Meta:
        model = Valoracion
        fields = ('id','autor_id','autor_email','usuario','usuario_id','usuario_email','puntuacion','comentario','creado_en')
        read_only_fields = ('creado_en',)
    def validate(self,attrs):
        user = require_role(self,'TUTOR')
        target = attrs.get('usuario',getattr(self.instance,'usuario',None))
        if not target or not target.is_active or target.pk == user.pk:
            raise serializers.ValidationError('Usuario evaluado inválido.')
        if (user.rol,target.rol) not in {('TUTOR','ADOPTANTE')}:
            raise PermissionDenied('Combinación de roles no autorizada.')
        if self.instance and (self.instance.autor_id != user.pk or target.pk != self.instance.usuario_id):
            raise PermissionDenied('No puede modificar esa valoración.')
        if user.rol == 'TUTOR' and not SolicitudAdopcion.objects.filter(mascota__perfil_tutor__user_id=user.pk,perfil_adoptante__user_id=target.pk,estado='APROBADA').exists():
            raise PermissionDenied('Solo puede valorar adoptantes vinculados a una adopción aprobada.')
        return attrs
    def create(self,data):
        data['autor'] = require_role(self,'TUTOR')
        return super().create(data)
    def to_representation(self,instance):
        user = _require_auth(self.context.get('request'))
        if user.rol not in ('ADMIN','TUTOR') or (user.rol == 'TUTOR' and instance.usuario.rol != 'ADOPTANTE'):
            raise PermissionDenied('Valoración no autorizada.')
        data = super().to_representation(instance)
        if user.rol == 'TUTOR' and instance.autor_id != user.pk:
            data.pop('autor_email', None)
        return data


class SeguimientoConfigSerializer(SafeModelSerializer):
    frecuencia = FrequencyField(required=False,allow_null=True)
    fecha_fin = serializers.DateField(read_only=True)
    estado_seguimiento = serializers.SerializerMethodField()
    mascota_nombre = serializers.CharField(source='solicitud.mascota.nombre',read_only=True)
    adoptante_email = serializers.EmailField(source='solicitud.perfil_adoptante.user.email',read_only=True)
    tutor_email = serializers.EmailField(source='solicitud.mascota.perfil_tutor.user.email',read_only=True)
    estado_solicitud = serializers.CharField(source='solicitud.estado',read_only=True)
    class Meta:
        model = SeguimientoConfig
        fields = ('id','solicitud','activo','modo','frecuencia','inicio','proximo_envio','mascota_nombre','adoptante_email','tutor_email','estado_solicitud','fecha_fin','estado_seguimiento')
        read_only_fields = ('inicio','proximo_envio')
    def validate(self,attrs):
        user = require_role(self,'TUTOR')
        sol = attrs.get('solicitud',getattr(self.instance,'solicitud',None))
        if not sol or not _solicitud_is_from_tutor(sol,user):
            raise PermissionDenied('Solicitud ajena.')
        if self.instance and sol.pk != self.instance.solicitud_id:
            raise serializers.ValidationError('No se puede cambiar la solicitud.')
        if sol.estado != 'APROBADA':
            raise serializers.ValidationError('La solicitud debe estar aprobada.')
        mode = attrs.get('modo',getattr(self.instance,'modo','MANUAL'))
        freq = attrs.get('frecuencia',getattr(self.instance,'frecuencia',None))
        if self.instance and self.instance.vencido():
            raise serializers.ValidationError('El seguimiento ya finalizó.')
        if mode == 'AUTO' and freq not in FREQUENCIES.values():
            raise serializers.ValidationError({'frecuencia':'Obligatoria en modo automático.'})
        if mode == 'MANUAL':
            if attrs.get('frecuencia') is not None:
                raise serializers.ValidationError({'frecuencia':'El modo manual no admite frecuencia.'})
            attrs['frecuencia'] = None
        if 'inicio' in self.initial_data or 'proximo_envio' in self.initial_data:
            raise serializers.ValidationError('Las fechas se gestionan mediante las acciones del sistema.')
        return attrs
    def create(self,data):
        data['perfil_tutor'] = _require_tutor_profile(require_role(self,'TUTOR'))
        return super().create(data)
    def update(self, instance, data):
        instance = SeguimientoConfig.objects.select_for_update().get(pk=instance.pk)
        user = require_role(self,'TUTOR')
        if not _solicitud_is_from_tutor(instance.solicitud,user) or instance.vencido():
            raise PermissionDenied('Seguimiento ajeno o finalizado.')
        changed = any(getattr(instance,k) != v for k,v in data.items() if k in ('modo','frecuencia','activo'))
        for k,v in data.items():
            setattr(instance,k,v)
        if changed:
            instance.proximo_envio = next_followup(instance)
        instance.save()
        return instance

    def get_estado_seguimiento(self, obj):
        if obj.vencido(): return 'FINALIZADO'
        if not obj.inicio: return 'CONFIGURADO'
        return 'EN_CURSO' if obj.activo else 'SUSPENDIDO'

    def to_representation(self,instance):
        if not can_read_solicitud(self.context.get('request'),instance.solicitud):
            raise PermissionDenied('Seguimiento no autorizado.')
        return super().to_representation(instance)


class SeguimientoInicioSerializer(SafeModelSerializer):
    """Usar en la acción iniciar de la vista, con instance y context=request."""
    class Meta:
        model = SeguimientoConfig
        fields = ('id',)

    def validate(self, attrs):
        user = require_role(self,'TUTOR')
        if not self.instance or not _solicitud_is_from_tutor(self.instance.solicitud,user):
            raise PermissionDenied('Seguimiento ajeno.')
        if self.instance.inicio or self.instance.solicitud.estado != 'APROBADA':
            raise serializers.ValidationError('No se puede iniciar nuevamente o sin aprobación.')
        return attrs

    def update(self, instance, data):
        cfg = SeguimientoConfig.objects.select_for_update().get(pk=instance.pk)
        if cfg.inicio or cfg.solicitud.estado != 'APROBADA' or not _solicitud_is_from_tutor(cfg.solicitud,require_role(self,'TUTOR')):
            raise serializers.ValidationError('No se puede iniciar este seguimiento.')
        cfg.inicio = timezone.localdate()
        cfg.activo = True
        cfg.proximo_envio = next_followup(cfg, cfg.inicio)
        cfg.save()
        return cfg


class SeguimientoSolicitudSerializer(SafeModelSerializer):
    solicitud = serializers.PrimaryKeyRelatedField(queryset=SolicitudAdopcion.objects.all(),write_only=True,required=False)
    seguimiento = serializers.PrimaryKeyRelatedField(queryset=SeguimientoConfig.objects.all(),required=False)
    imagen = serializers.FileField(write_only=True,required=False)
    imagen_url = serializers.SerializerMethodField()
    s3_url = serializers.SerializerMethodField()
    fecha = serializers.DateTimeField(read_only=True)
    class Meta:
        model = SeguimientoSolicitud
        fields = ('id','solicitud','seguimiento','fecha','obs','imagen','imagen_url','s3_url')
    def get_imagen_url(self,obj):
        return checked_url(obj.s3_url,can_read_solicitud(self.context.get('request'),obj.seguimiento.solicitud))
    def get_s3_url(self,obj):
        return None  # Alias completado en to_representation.
    def validate(self,attrs):
        user = require_role(self,'ADOPTANTE')
        if self.instance is not None:
            raise PermissionDenied('Las evidencias enviadas no se modifican.')
        sol = attrs.pop('solicitud',None)
        cfg = attrs.get('seguimiento',getattr(self.instance,'seguimiento',None))
        if sol:
            try:
                candidate = sol.seguimiento_config
            except SeguimientoConfig.DoesNotExist as exc:
                raise serializers.ValidationError('Seguimiento no configurado.') from exc
            if cfg and cfg.pk != candidate.pk:
                raise serializers.ValidationError('Solicitud y seguimiento no coinciden.')
            cfg = candidate
        if not cfg or not _solicitud_is_from_adoptante(cfg.solicitud,user):
            raise PermissionDenied('Seguimiento ajeno.')
        if self.instance and cfg.pk != self.instance.seguimiento_id:
            raise serializers.ValidationError('No se puede reasignar una evidencia.')
        if cfg.solicitud.estado != 'APROBADA' or not cfg.activo or not cfg.inicio or cfg.vencido():
            raise serializers.ValidationError('El seguimiento debe estar iniciado, aprobado y activo.')
        if not self.instance and not attrs.get('imagen'):
            raise serializers.ValidationError({'imagen':'La evidencia es obligatoria.'})
        attrs['seguimiento'] = cfg
        return attrs
    def _upload(self,data,cfg):
        file = data.pop('imagen',None)
        if file:
            data['s3_url'] = upload(file,'seguimientos',scope_id=cfg.pk,image_only=True)
        return data
    def create(self,data):
        user = require_role(self,'ADOPTANTE')
        cfg = SeguimientoConfig.objects.select_for_update().get(pk=data['seguimiento'].pk)
        if not _solicitud_is_from_adoptante(cfg.solicitud,user) or cfg.solicitud.estado != 'APROBADA' or not cfg.activo or not cfg.inicio or cfg.vencido():
            raise PermissionDenied('Seguimiento no autorizado o finalizado.')
        data['seguimiento'] = cfg
        return super().create(self._upload(data,cfg))
    def update(self,instance,data):
        raise PermissionDenied('Las evidencias enviadas no se modifican.')
    def to_representation(self,instance):
        if not can_read_solicitud(self.context.get('request'),instance.seguimiento.solicitud):
            raise PermissionDenied('Evidencia no autorizada.')
        data = super().to_representation(instance)
        data['solicitud'] = instance.seguimiento.solicitud_id
        data['s3_url'] = data['imagen_url']
        return data


def profile_user(user, *, include_email=False):
    data = {'id':user.pk,'perfil_usuario':{'nombres':user.nombres,'apellidos':user.apellidos}}
    if include_email:
        data.update(email=user.email,username=user.email.split('@')[0])
    return data


class PerfilTutorListSerializer(ReadOnlySerializer):
    user = serializers.SerializerMethodField()
    class Meta:
        model = PerfilTutor
        fields = ('id','nit','user')
    def get_user(self,obj):
        req = self.context.get('request')
        return profile_user(obj.user,include_email=bool(_get_rol(req)=='ADMIN' or (_get_rol(req) and req.user.pk==obj.user_id)))
    def to_representation(self,instance):
        req = self.context.get('request')
        user = _require_auth(req)
        if user.rol != 'ADMIN' and user.pk != instance.user_id:
            raise PermissionDenied('Perfil de tutor ajeno.')
        data = super().to_representation(instance)
        if _get_rol(req) != 'ADMIN' and not (_get_rol(req) and req.user.pk==instance.user_id):
            data.pop('nit',None)
        return data


class PerfilAdoptanteListSerializer(ReadOnlySerializer):
    user = serializers.SerializerMethodField()
    foto_factura_s3 = serializers.SerializerMethodField()
    class Meta:
        model = PerfilAdoptante
        fields = ('id','ci','tiene_patio','ocupacion','direccion','fecha_nacimiento','sexo','foto_factura_s3','user')
    def get_user(self,obj):
        return profile_user(obj.user,include_email=can_read_profile(self.context.get('request'),obj))
    def get_foto_factura_s3(self,obj):
        return checked_url(obj.foto_recibo_luz_s3,can_read_documents(self.context.get('request'),obj))
    def to_representation(self,instance):
        if not can_read_profile(self.context.get('request'),instance):
            raise PermissionDenied('Perfil no autorizado.')
        data = super().to_representation(instance)
        if not can_read_documents(self.context.get('request'),instance):
            for key in ('ci','direccion','foto_factura_s3'):
                data.pop(key,None)
        return data


class AdministradorSerializer(SafeModelSerializer):
    class Meta:
        model = Administrador
        fields = ('id','nit')

    def validate(self,attrs):
        user = require_role(self,'ADMIN')
        if self.instance and self.instance.user_id != user.pk:
            raise PermissionDenied('Perfil ajeno.')
        return attrs

    def create(self,data):
        user = UserModel.objects.select_for_update().get(pk=require_role(self,'ADMIN').pk)
        if Administrador.objects.filter(user=user).exists():
            raise serializers.ValidationError('Ya existe un perfil.')
        return super().create(dict(data,user=user))

    def to_representation(self,instance):
        require_role(self,'ADMIN')
        return super().to_representation(instance)


class PerfilTutorSerializer(SafeModelSerializer):
    class Meta:
        model = PerfilTutor
        fields = ('id','nit')

    def validate(self, attrs):
        user = require_role(self,'TUTOR')
        if self.instance and self.instance.user_id != user.pk:
            raise PermissionDenied('Perfil ajeno.')
        return attrs

    def create(self,data):
        user = UserModel.objects.select_for_update().get(pk=require_role(self,'TUTOR').pk)
        if PerfilTutor.objects.filter(user=user).exists():
            raise serializers.ValidationError('Ya existe un perfil.')
        return super().create(dict(data,user=user))

    def to_representation(self,instance):
        user = require_role(self,'TUTOR','ADMIN')
        if user.rol != 'ADMIN' and user.pk != instance.user_id:
            raise PermissionDenied('Perfil ajeno.')
        return super().to_representation(instance)


class PerfilAdoptanteSerializer(SafeModelSerializer):
    ci_file = serializers.FileField(write_only=True,required=False)
    recibo_luz_file = serializers.FileField(write_only=True,required=False)
    domicilio_file = serializers.FileField(write_only=True,required=False)
    croquis_file = serializers.FileField(write_only=True,required=False)
    class Meta:
        model = PerfilAdoptante
        fields = ('id','ci','tiene_patio','ocupacion','direccion','fecha_nacimiento','sexo','ci_file','recibo_luz_file','domicilio_file','croquis_file')

    def validate(self,attrs):
        user = require_role(self,'ADOPTANTE')
        if self.instance and self.instance.user_id != user.pk:
            raise PermissionDenied('Perfil ajeno.')
        if 'ci' in attrs:
            attrs['ci'] = normalized_text(attrs['ci']).replace(' ','').upper()
        errors = {}
        for key in ('ci', 'ocupacion', 'direccion', 'fecha_nacimiento', 'sexo'):
            value = attrs.get(key, getattr(self.instance, key, None))
            if not value or (isinstance(value, str) and not value.strip()):
                errors[key] = 'Este campo es obligatorio.'
        if self.instance is None and ('tiene_patio' not in self.initial_data or attrs.get('tiene_patio') is None):
            errors['tiene_patio'] = 'Seleccione Sí o No.'
        for key, field in {'ci_file':'foto_ci_s3', 'recibo_luz_file':'foto_recibo_luz_s3', 'domicilio_file':'foto_domicilio_s3', 'croquis_file':'foto_croquis_s3'}.items():
            if attrs.get(key):
                try:
                    validate_upload(attrs[key])
                except serializers.ValidationError as exc:
                    errors[key] = exc.detail
            elif not getattr(self.instance, field, None):
                errors[key] = 'Este documento es obligatorio.'
        if not user.foto_perfil_s3:
            errors['foto_perfil_file'] = 'Complete primero su fotografía de perfil.'
        if errors:
            raise serializers.ValidationError(errors)
        return attrs

    def _files(self,data):
        for name,field in {'ci_file':'foto_ci_s3','recibo_luz_file':'foto_recibo_luz_s3','domicilio_file':'foto_domicilio_s3','croquis_file':'foto_croquis_s3'}.items():
            file = data.pop(name,None)
            if file: data[field] = upload(file,'adoptantes')
        return data

    def create(self,data):
        user = UserModel.objects.select_for_update().get(pk=require_role(self,'ADOPTANTE').pk)
        if PerfilAdoptante.objects.filter(user=user).exists():
            raise serializers.ValidationError('Ya existe un perfil.')
        return super().create(self._files(dict(data,user=user)))

    def update(self,instance,data):
        return super().update(instance,self._files(data))

    def to_representation(self,instance):
        request = self.context.get('request')
        if not can_read_profile(request,instance):
            raise PermissionDenied('Perfil ajeno.')
        data = super().to_representation(instance)
        if can_read_documents(request,instance):
            for key in ('foto_ci_s3','foto_recibo_luz_s3','foto_domicilio_s3','foto_croquis_s3'):
                data[key] = checked_url(getattr(instance,key),True)
        else:
            data.pop('ci',None)
            data.pop('direccion',None)
        return data


class MascotasTopRazaSerializer(serializers.Serializer):
    especie__nombre = serializers.CharField()
    raza__nombre = serializers.CharField(allow_null=True)
    total = serializers.IntegerField()


class SolicitudesPorTutorSerializer(serializers.Serializer):
    mascota__perfil_tutor_id = serializers.IntegerField()
    mascota__perfil_tutor__user__email = serializers.EmailField()
    mascota__perfil_tutor__user__nombres = serializers.CharField()
    mascota__perfil_tutor__user__apellidos = serializers.CharField()
    total = serializers.IntegerField()
    aprobadas = serializers.IntegerField()
    rechazadas = serializers.IntegerField()
    pendientes = serializers.IntegerField()
    tasa_aprobacion = serializers.FloatField()
    tasa_rechazo = serializers.FloatField()


class SeguimientoCumplimientoResumenSerializer(serializers.Serializer):
    al_dia = serializers.IntegerField()
    atrasados = serializers.IntegerField()
    sin_frecuencia = serializers.IntegerField()


class SeguimientoCumplimientoDetalleSerializer(serializers.Serializer):
    solicitud_id = serializers.IntegerField()
    mascota = serializers.CharField()
    tutor = serializers.CharField()
    adoptante = serializers.CharField()
    frecuencia = serializers.CharField(allow_null=True)
    ultimo_envio = serializers.CharField(allow_null=True)
    estado = serializers.ChoiceField(choices=['AL_DIA','ATRASADO'])


class SeguimientoCumplimientoResponseSerializer(serializers.Serializer):
    resumen = SeguimientoCumplimientoResumenSerializer()
    detalle = SeguimientoCumplimientoDetalleSerializer(many=True)
