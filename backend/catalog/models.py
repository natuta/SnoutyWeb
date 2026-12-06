"""SNOUTY — esquema objetivo del diagrama físico, Django 5.1 / MySQL 8.
NO aplicar directamente sobre la BD existente: requiere migración de datos y API.
Los atributos Python conservan nombres previos cuando es posible; db_column
representa los nombres físicos. Los objetos S3 se almacenan privados.
"""
from __future__ import annotations

import json
import hashlib
import unicodedata
import uuid
from datetime import timedelta
from decimal import Decimal

import boto3
from botocore.exceptions import ClientError
from django.conf import settings
from django.contrib.auth.models import AbstractBaseUser, BaseUserManager, PermissionsMixin
from django.core.exceptions import ValidationError
from django.core.validators import MinValueValidator, MaxValueValidator
from django.db import models, router, transaction
from django.db.models import Q, F
from django.utils import timezone


def s3_client():
    return boto3.client('s3', region_name=getattr(settings, 'AWS_S3_REGION_NAME', None),
                        aws_access_key_id=getattr(settings, 'AWS_ACCESS_KEY_ID', None),
                        aws_secret_access_key=getattr(settings, 'AWS_SECRET_ACCESS_KEY', None))


def private_bucket():
    bucket = getattr(settings, 'AWS_STORAGE_BUCKET_NAME', None)
    if not bucket:
        raise ValidationError('Falta configurar AWS_STORAGE_BUCKET_NAME.')
    return bucket


def upload_private_file(file_obj, *, folder, content_type, scope_id=None):
    """Llamar desde serializer/servicio tras autorizar y validar contenido real."""
    allowed_folders = {'perfiles', 'adoptantes', 'fotos_mascota', 'seguimientos', 'vacunacion'}
    allowed_types = {'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp',
                     'application/pdf': '.pdf'}
    if folder not in allowed_folders or content_type not in allowed_types:
        raise ValidationError('Tipo o destino de archivo no permitido.')
    if not 0 < getattr(file_obj, 'size', 0) <= 5 * 1024 * 1024:
        raise ValidationError('El archivo debe pesar entre 1 byte y 5 MB.')
    if folder in {'fotos_mascota', 'seguimientos'}:
        # scope_id: PK de mascota o de configuración de seguimiento.
        if not isinstance(scope_id, int) or isinstance(scope_id, bool) or scope_id <= 0:
            raise ValidationError('Se requiere el identificador del propietario del archivo.')
        digest = hashlib.sha256()
        file_obj.seek(0)
        for chunk in file_obj.chunks():
            digest.update(chunk)
        # Sin extensión: el mismo contenido no depende del nombre o MIME declarado.
        key = f'media/{folder}/{scope_id}/{digest.hexdigest()}'
    else:
        key = f'media/{folder}/{uuid.uuid4().hex}{allowed_types[content_type]}' 
    file_obj.seek(0)
    bucket = private_bucket()
    client = s3_client()
    if folder in {'fotos_mascota', 'seguimientos'}:
        try:
            client.put_object(Bucket=bucket, Key=key, Body=file_obj.read(),
                              ContentType=content_type, ServerSideEncryption='AES256',
                              IfNoneMatch='*')
        except ClientError as exc:
            if exc.response.get('ResponseMetadata', {}).get('HTTPStatusCode') != 412:
                raise
            # Ya existe el mismo contenido en este ámbito; reutilizar referencia.
    else:
        client.upload_fileobj(file_obj, bucket, key,
            ExtraArgs={'ContentType': content_type, 'ServerSideEncryption': 'AES256'})
    return f's3://{bucket}/{key}'


def signed_url(reference):
    """SOLO llamar después de comprobar permisos sobre el objeto solicitado."""
    if not reference:
        return None
    prefix = f's3://{private_bucket()}/'
    if not reference.startswith(prefix):
        raise ValidationError('Referencia S3 no autorizada o pendiente de migración.')
    key = reference[len(prefix):]
    if not key.startswith('media/'):
        raise ValidationError('Clave S3 inválida.')
    return s3_client().generate_presigned_url('get_object',
        Params={'Bucket': private_bucket(), 'Key': key}, ExpiresIn=300)


def validate_reference(value):
    if value and not value.startswith(f's3://{private_bucket()}/media/'):
        raise ValidationError('Se requiere una referencia privada del bucket configurado.')


def ref_field(column='url', **kwargs):
    return models.CharField(max_length=2048, db_column=column,
                            validators=[validate_reference], **kwargs)


def no_future(value):
    day = timezone.localtime(value).date() if hasattr(value, 'hour') and timezone.is_aware(value) else (value.date() if hasattr(value, 'hour') else value)
    if day > timezone.localdate():
        raise ValidationError('La fecha no puede ser futura.')


class GuardedQuerySet(models.QuerySet):
    # Las operaciones masivas omiten save() y sus bloqueos/validaciones.
    def update(self, **kwargs):
        raise ValidationError('Utiliza save() para modificar estos registros.')
    def bulk_update(self, *args, **kwargs):
        raise ValidationError('No se permiten actualizaciones masivas en este modelo.')
    def bulk_create(self, *args, **kwargs):
        raise ValidationError('No se permiten creaciones masivas en este modelo.')


def normalized_text(value):
    return ' '.join(unicodedata.normalize('NFKC', value or '').split())


def lock_scope(instance, parent, field, kwargs):
    """Usar dentro de atomic; impedir reasignación para mantener un único ámbito de bloqueo."""
    using = kwargs['using']
    parent_id = getattr(instance, field + '_id')
    if not parent_id:
        raise ValidationError({field: 'Campo obligatorio.'})
    parent.objects.using(using).select_for_update().get(pk=parent_id)
    if instance.pk and not instance._state.adding:
        old = type(instance).objects.using(using).select_for_update().get(pk=instance.pk)
        if getattr(old, field + '_id') != parent_id:
            raise ValidationError({field: 'No se permite reasignar el registro.'})
    # Prohibir guardados parciales: la validación debe corresponder al estado persistido.
    if kwargs.get('update_fields') is not None:
        raise ValidationError('Guarda el registro completo para validar su integridad.')
    return type(instance).objects.using(using).exclude(pk=instance.pk)


class ValidatedModel(models.Model):
    class Meta:
        abstract = True

    def save(self, *args, **kwargs):
        self.full_clean()
        return super().save(*args, **kwargs)


class ImmutableDeleteQuerySet(GuardedQuerySet):
    def delete(self):
        raise ValidationError('No se permite eliminar registros históricos.')


class UsuarioQuerySet(models.QuerySet):
    def delete(self):
        raise ValidationError('Las cuentas solo se desactivan.')
    def update(self, **kwargs):
        if set(kwargs) & {'is_active', 'rol', 'is_staff', 'is_superuser'}:
            raise ValidationError('Utiliza save() para modificar el estado de la cuenta.')
        return super().update(**kwargs)
    def bulk_create(self, *args, **kwargs):
        raise ValidationError('Utiliza el gestor de usuarios para crear cuentas.')
    def bulk_update(self, objs, fields, **kwargs):
        if set(fields) & {'is_active', 'rol', 'is_staff', 'is_superuser'}:
            raise ValidationError('No se permite modificar privilegios en lote.')
        return super().bulk_update(objs, fields, **kwargs)


class UsuarioManager(BaseUserManager.from_queryset(UsuarioQuerySet)):
    def create_user(self, email, password=None, **extra_fields):
        if not email:
            raise ValueError('El correo es obligatorio.')
        user = self.model(email=self.normalize_email(email).strip().lower(), **extra_fields)
        user.set_password(password)
        user.save(using=self._db)
        return user

    def create_superuser(self, email, password=None, **extra_fields):
        extra_fields.setdefault('is_staff', True)
        extra_fields.setdefault('is_superuser', True)
        extra_fields.setdefault('is_active', True)
        extra_fields.setdefault('rol', 'ADMIN')
        if not password or not all(extra_fields.get(k) is True for k in ('is_staff','is_superuser','is_active')) or extra_fields['rol'] != 'ADMIN':
            raise ValueError('El superusuario requiere contraseña, permisos y rol ADMIN.')
        return self.create_user(email, password, **extra_fields)


class Usuario(AbstractBaseUser, PermissionsMixin):
    ROL_CHOICES = [('ADMIN','Administrador'), ('TUTOR','Tutor'), ('ADOPTANTE','Adoptante')]
    id = models.BigAutoField(primary_key=True, db_column='id_usuario')
    email = models.EmailField(max_length=254, unique=True)
    rol = models.CharField(max_length=50, choices=ROL_CHOICES)
    nombres = models.CharField(max_length=100)
    apellidos = models.CharField(max_length=100)
    telefono = models.CharField(max_length=20)
    foto_perfil_s3 = ref_field(blank=True, default='')
    is_active = models.BooleanField(default=True, db_column='es_activo')
    date_joined = models.DateTimeField(auto_now_add=True, db_column='fecha_ingreso')
    password = models.CharField(max_length=255)
    # Campos técnicos necesarios para mantener autenticación/admin de Django.
    is_staff = models.BooleanField(default=False)
    objects = UsuarioManager()
    USERNAME_FIELD = 'email'
    REQUIRED_FIELDS = ['nombres','apellidos','telefono']

    class Meta:
        db_table = 'usuarios'
        constraints = [models.CheckConstraint(condition=Q(rol__in=['ADMIN','TUTOR','ADOPTANTE']), name='usuario_rol_ck')]

    def save(self, *args, **kwargs):
        self.email = self.email.strip().lower()
        using = kwargs.get('using') or router.db_for_write(type(self), instance=self)
        kwargs['using'] = using
        with transaction.atomic(using=using):
            admins = list(type(self).objects.using(using).select_for_update().filter(rol='ADMIN').order_by('pk'))
            if not self._state.adding:
                old = type(self).objects.using(using).select_for_update().get(pk=self.pk)
                if old.rol != self.rol:
                    raise ValidationError('No se permite cambiar el rol de una cuenta.')
                if old.rol == 'ADMIN' and old.is_active and not self.is_active and sum(u.is_active for u in admins) <= 1:
                    raise ValidationError('No se puede desactivar al último administrador activo.')
            self.full_clean()
            return super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        raise ValidationError('Las cuentas solo se desactivan.')

    def __str__(self):
        return self.email


class Administrador(ValidatedModel):
    id = models.BigAutoField(primary_key=True, db_column='id_administrador')
    user = models.OneToOneField(Usuario, models.PROTECT, db_column='id_usuario', related_name='perfil_admin')
    nit = models.CharField(max_length=200, blank=True, default='')
    class Meta:
        db_table = 'administradores'
    def clean(self):
        if self.user_id and self.user.rol != 'ADMIN':
            raise ValidationError({'user':'El usuario debe ser administrador.'})


class PerfilTutor(ValidatedModel):
    id = models.BigAutoField(primary_key=True, db_column='id_tutor')
    user = models.OneToOneField(Usuario, models.PROTECT, db_column='id_usuario', related_name='perfil_tutor')
    nit = models.CharField(max_length=200, blank=True, default='')
    class Meta:
        db_table = 'perfiles_tutor'
    def clean(self):
        if self.user_id and self.user.rol != 'TUTOR':
            raise ValidationError({'user':'El usuario debe ser tutor.'})


class PerfilAdoptante(ValidatedModel):
    id = models.BigAutoField(primary_key=True, db_column='id_adoptante')
    user = models.OneToOneField(Usuario, models.PROTECT, db_column='id_usuario', related_name='perfil_adoptante')
    ci = models.CharField(max_length=20, db_column='CI', unique=True)
    tiene_patio = models.BooleanField(default=False)
    ocupacion = models.CharField(max_length=100, null=True, blank=True)
    direccion = models.CharField(max_length=255, null=True, blank=True)
    fecha_nacimiento = models.DateField(null=True, blank=True, validators=[no_future])
    sexo = models.CharField(max_length=20, choices=[('M','Masculino'),('F','Femenino'),('O','Otro')], null=True, blank=True)
    # Se interpreta url como referencia del documento CI; ver guía de migración.
    foto_ci_s3 = ref_field(blank=True, default='')
    foto_recibo_luz_s3 = ref_field('recibo_luz', blank=True, default='')
    foto_croquis_s3 = ref_field('foto_croquis', blank=True, default='')
    foto_domicilio_s3 = ref_field('foto_domicilio', blank=True, default='')
    class Meta:
        db_table = 'perfiles_adoptante'
    objects = GuardedQuerySet.as_manager()
    def save(self, *args, **kwargs):
        self.ci = normalized_text(self.ci).replace(' ', '').upper()
        if kwargs.get('update_fields') is not None:
            kwargs['update_fields'] = set(kwargs['update_fields']) | {'ci'}
        return super().save(*args, **kwargs)
    def clean(self):
        if self.user_id and self.user.rol != 'ADOPTANTE':
            raise ValidationError({'user':'El usuario debe ser adoptante.'})


class Especie(ValidatedModel):
    id = models.BigAutoField(primary_key=True, db_column='id_especie')
    nombre = models.CharField(max_length=100, unique=True)
    class Meta:
        db_table = 'especies'
    def __str__(self): return self.nombre


class Raza(ValidatedModel):
    id = models.BigAutoField(primary_key=True, db_column='id_raza')
    especie = models.ForeignKey(Especie, models.PROTECT, db_column='id_especie', related_name='razas')
    nombre = models.CharField(max_length=100)
    class Meta:
        db_table = 'razas'
        constraints = [models.UniqueConstraint(fields=['especie','nombre'], name='raza_especie_nombre_uq')]
    def __str__(self): return self.nombre


class Mascota(ValidatedModel):
    SEXO_CHOICES = [('M','Macho'),('F','Hembra')]
    ESTADO_CHOICES = [('DISPONIBLE','Disponible'),('RESERVADO','Reservado'),('INACTIVO','Inactivo')]
    id = models.BigAutoField(primary_key=True, db_column='id_mascota')
    raza = models.ForeignKey(Raza, models.PROTECT, db_column='id_raza', related_name='mascotas')
    perfil_tutor = models.ForeignKey(PerfilTutor, models.PROTECT, db_column='id_tutor', related_name='mascotas')
    administrador = models.ForeignKey(Administrador, models.PROTECT, db_column='id_administrador', related_name='mascotas_registradas')
    nombre = models.CharField(max_length=100, unique=True)
    sexo = models.CharField(max_length=20, choices=SEXO_CHOICES)
    fecha_nacimiento = models.DateField(null=True, blank=True, validators=[no_future])
    estado = models.CharField(max_length=50, choices=ESTADO_CHOICES, default='DISPONIBLE')
    fecha_registro = models.DateTimeField(default=timezone.now, validators=[no_future])
    color = models.CharField(max_length=50, null=True, blank=True)
    descripcion = models.TextField(null=True, blank=True)
    ubicacion = models.CharField(max_length=255, db_column='direccion', null=True, blank=True)
    tamanio = models.CharField(max_length=50, null=True, blank=True)
    class Meta:
        db_table = 'mascotas'
        indexes = [models.Index(fields=['estado','raza'], name='mascota_estado_raza_ix')]
        constraints = [models.CheckConstraint(condition=Q(sexo__in=['M','F']), name='mascota_sexo_ck'),
                       models.CheckConstraint(condition=Q(estado__in=['DISPONIBLE','RESERVADO','INACTIVO']), name='mascota_estado_ck')]
    @property
    def especie(self): return self.raza.especie
    @property
    def especie_id(self): return self.raza.especie_id
    @property
    def edad_meses(self):
        if not self.fecha_nacimiento: return None
        hoy = timezone.localdate()
        f = self.fecha_nacimiento
        return max(0,(hoy.year-f.year)*12+hoy.month-f.month-(hoy.day<f.day))
    objects = GuardedQuerySet.as_manager()
    def save(self, *args, **kwargs):
        self.nombre = normalized_text(self.nombre)
        if kwargs.get('update_fields') is not None:
            kwargs['update_fields'] = set(kwargs['update_fields']) | {'nombre'}
        using = kwargs.get('using') or router.db_for_write(type(self), instance=self)
        kwargs['using'] = using
        with transaction.atomic(using=using):
            if not self._state.adding:
                old = type(self).objects.using(using).select_for_update().get(pk=self.pk)
                if self.estado == 'INACTIVO' and old.estado != 'INACTIVO' and self.solicitudes.filter(estado__in=['PENDIENTE','APROBADA']).exists():
                    raise ValidationError('No se puede desactivar una mascota con solicitudes pendientes o aprobadas.')
                if self.perfil_tutor_id != old.perfil_tutor_id and self.solicitudes.exists():
                    raise ValidationError('No se puede reasignar una mascota con historial de adopción.')
                if self.estado == 'DISPONIBLE' and self.solicitudes.filter(estado='APROBADA').exists():
                    raise ValidationError('Una mascota adoptada no puede volver a estar disponible.')
            return super().save(*args, **kwargs)
    def clean(self):
        if not self.nombre:
            raise ValidationError({'nombre': 'El nombre es obligatorio.'})
        if type(self).objects.filter(nombre__iexact=self.nombre).exclude(pk=self.pk).exists():
            raise ValidationError({'nombre': 'Ya existe una mascota con ese nombre.'})
        if self.fecha_nacimiento and self.fecha_registro and self.fecha_nacimiento > self.fecha_registro.date():
            raise ValidationError({'fecha_nacimiento':'No puede ser posterior al registro.'})
    def __str__(self): return self.nombre


class FotoMascota(ValidatedModel):
    id = models.BigAutoField(primary_key=True, db_column='id_foto')
    mascota = models.ForeignKey(Mascota, models.PROTECT, db_column='id_mascota', related_name='fotos')
    s3_url = ref_field()
    fecha = models.DateTimeField(default=timezone.now, validators=[no_future])
    class Meta:
        db_table = 'fotos_mascota'
        indexes = [models.Index(fields=['mascota','fecha'], name='foto_mascota_fecha_ix')]
    objects = GuardedQuerySet.as_manager()

    def save(self, *args, **kwargs):
        using = kwargs.get('using') or router.db_for_write(type(self), instance=self)
        kwargs['using'] = using
        with transaction.atomic(using=using):
            peers = lock_scope(self, Mascota, 'mascota', kwargs)
            if peers.filter(mascota_id=self.mascota_id, s3_url=self.s3_url).exists():
                raise ValidationError('Esta fotografía ya está registrada para la mascota.')
            return super().save(*args, **kwargs)



class CartillaQuerySet(models.QuerySet):
    def update(self, **kwargs):
        raise ValidationError('Actualiza la cartilla con save() para conservar el historial.')
    def bulk_update(self, *args, **kwargs):
        raise ValidationError('No se permite actualizar cartillas en lote.')
    def bulk_create(self, *args, **kwargs):
        raise ValidationError('No se permite crear cartillas en lote.')


class CartillaMedica(ValidatedModel):
    objects = CartillaQuerySet.as_manager()
    ACTITUD_CHOICES = [('ASTENICO','Asténico'),('APOPLETICO','Apoplético'),('LINFATICO','Linfático')]
    CONDICION_CHOICES = [(x,x.title()) for x in ('OBESO','NORMAL','DELGADO','CAQUECTICO')]
    DESHIDRATACION_CHOICES = [(x,x) for x in ('NORMAL','5','6-7','10+','8-9')]
    id = models.BigAutoField(primary_key=True, db_column='id_cartilla')
    mascota = models.OneToOneField(Mascota, models.PROTECT, db_column='id_mascota', related_name='cartilla')
    esterilizado = models.BooleanField(default=False)
    enfermedades_anteriores = models.TextField(db_column='enfermedades_ant', null=True, blank=True)
    alergias = models.TextField(null=True, blank=True)
    condicion_corporal = models.CharField(max_length=50, choices=CONDICION_CHOICES, null=True, blank=True)
    estado_deshidratacion = models.CharField(max_length=50, choices=DESHIDRATACION_CHOICES, null=True, blank=True)
    mucosa_oral_conjuntival = models.CharField(max_length=50, db_column='mucosa_oral', null=True, blank=True)
    mucosa_intima = models.CharField(max_length=50, null=True, blank=True)
    actitud = models.CharField(max_length=50, choices=ACTITUD_CHOICES, null=True, blank=True)
    mucosa_rectal = models.CharField(max_length=50, null=True, blank=True)
    mucosa_ojos = models.CharField(max_length=50, null=True, blank=True)
    mucosa_nodulos = models.CharField(max_length=50, null=True, blank=True)
    mucosa_piel = models.CharField(max_length=50, null=True, blank=True)
    locomocion = models.CharField(max_length=50, null=True, blank=True)
    peso_kg = models.DecimalField(max_digits=5, decimal_places=2, db_column='peso', null=True, blank=True, validators=[MinValueValidator(Decimal('0'))])
    temperatura_c = models.DecimalField(max_digits=4, decimal_places=1, null=True, blank=True)
    frec_cardiaca_lpm = models.PositiveSmallIntegerField(null=True, blank=True)
    frec_respiratoria_rpm = models.PositiveSmallIntegerField(null=True, blank=True)
    fecha = models.DateTimeField(db_column='fecha_reg', default=timezone.now, validators=[no_future])
    class Meta:
        db_table = 'cartillas_medicas'
        constraints = [models.CheckConstraint(condition=Q(peso_kg__gte=0)|Q(peso_kg__isnull=True), name='cartilla_peso_ck')]

    def _snapshot(self):
        result = {}
        for field in self._meta.concrete_fields:
            value = getattr(self, field.attname)
            if hasattr(value,'isoformat'): value = value.isoformat()
            elif isinstance(value,Decimal): value = str(value)
            result[field.column] = value
        return result

    def save(self, *args, **kwargs):
        """Una cartilla, un historial y una clave S3 estable por mascota."""
        using = kwargs.get('using') or router.db_for_write(type(self), instance=self)
        kwargs['using'] = using
        if kwargs.get('update_fields') is not None and not kwargs['update_fields']:
            return
        # El bloqueo serializa las escrituras que usan este método.
        with transaction.atomic(using=using):
            Mascota.objects.using(using).select_for_update().get(pk=self.mascota_id)
            previous = None
            if self.pk:
                previous = type(self).objects.using(using).select_for_update().filter(pk=self.pk).first()
                if previous and previous.mascota_id != self.mascota_id:
                    raise ValidationError('No se puede cambiar la mascota de una cartilla.')
            super().save(*args, **kwargs)
            self.refresh_from_db(using=using)
            current = self._snapshot()
            if previous and self.fecha < previous.fecha:
                raise ValidationError({'fecha': 'La fecha no puede ser anterior a la última evaluación.'})
            historial = HistorialMedico.objects.using(using).filter(cartilla_id=self.pk).first()
            if previous and historial is None:
                raise ValidationError('La cartilla no tiene historial. Debe recuperarse o migrarse antes de editarla.')
            bucket = private_bucket()
            client = s3_client()
            if historial is None:
                # Clave estable durante toda la vida del historial. UUID evita
                # reutilizar objetos huérfanos tras una creación revertida.
                key = f'media/historiales_medicos/mascota_{self.mascota_id}/historial_{uuid.uuid4().hex}.json'
                historial = HistorialMedico.objects.using(using).create(
                    cartilla=self, aws_s3_file=f's3://{bucket}/{key}')
                document = {
                    'id_historial': historial.pk,
                    'id_cartilla': self.pk,
                    'id_mascota': self.mascota_id,
                    'versiones': [],
                }
                condition = {'IfNoneMatch': '*'}
            else:
                prefix = f's3://{bucket}/media/historiales_medicos/'
                if not historial.aws_s3_file.startswith(prefix):
                    raise ValidationError('Referencia histórica inválida o pendiente de migración.')
                key = historial.aws_s3_file[len(f's3://{bucket}/'):]
                # Nunca sustituir un historial vacío ante un fallo de lectura.
                response = client.get_object(Bucket=bucket, Key=key)
                stream = response['Body']
                try:
                    document = json.loads(stream.read().decode('utf-8'))
                finally:
                    stream.close()
                _validate_history_document(document, historial.pk, self.pk, self.mascota_id)
                if not previous or document['versiones'][-1]['cartilla'] != previous._snapshot():
                    raise ValidationError('El historial y MySQL no coinciden. Requiere recuperación antes de continuar.')
                if current == previous._snapshot():
                    return  # No generar versiones idénticas.
                condition = {'IfMatch': response['ETag']}
            document['versiones'].append({
                'version': len(document['versiones']) + 1,
                'fecha_version': timezone.now().isoformat(),
                'accion': 'ACTUALIZADA' if previous else 'CREADA',
                'cartilla': current,
            })
            # Escritura condicional: si cambió el objeto desde la lectura,
            # S3 rechaza la operación. No se ignoran errores de AWS.
            try:
                client.put_object(Bucket=bucket, Key=key,
                    Body=json.dumps(document, ensure_ascii=False, allow_nan=False).encode('utf-8'),
                    ContentType='application/json', ServerSideEncryption='AES256',
                    **condition)
            except ClientError as exc:
                if exc.response.get('ResponseMetadata', {}).get('HTTPStatusCode') in (409, 412):
                    raise ValidationError('El historial cambió simultáneamente. Revisa la operación antes de reintentar.') from exc
                raise
            # MySQL y S3 no comparten una transacción distribuida. Si el commit
            # falla después del PUT, recuperar con S3 Versioning y conciliación.


def _validate_history_document(document, historial_id, cartilla_id, mascota_id):
    if not isinstance(document, dict) or any(document.get(k) != v for k, v in (
        ('id_historial', historial_id), ('id_cartilla', cartilla_id), ('id_mascota', mascota_id)
    )):
        raise ValidationError('El JSON no corresponde al historial de esta mascota.')
    versions = document.get('versiones')
    if not isinstance(versions, list) or not versions:
        raise ValidationError('El historial no contiene versiones válidas.')
    for number, version in enumerate(versions, 1):
        if (not isinstance(version, dict) or version.get('version') != number
                or not isinstance(version.get('cartilla'), dict)
                or version['cartilla'].get('id_cartilla') != cartilla_id
                or version['cartilla'].get('id_mascota') != mascota_id
                or not isinstance(version.get('fecha_version'), str)):
            raise ValidationError('El historial contiene una versión inválida.')


class HistorialQuerySet(models.QuerySet):
    def update(self, **kwargs):
        raise ValidationError('No se permite modificar la referencia histórica.')
    def delete(self):
        raise ValidationError('No se permite eliminar el historial.')
    def bulk_update(self, *args, **kwargs):
        raise ValidationError('No se permite modificar historiales en lote.')
    def bulk_create(self, *args, **kwargs):
        raise ValidationError('El historial se crea al guardar la cartilla.')


class HistorialMedico(ValidatedModel):
    objects = HistorialQuerySet.as_manager()
    id = models.BigAutoField(primary_key=True, db_column='id_historial')
    cartilla = models.OneToOneField(CartillaMedica, models.PROTECT, db_column='id_cartilla', related_name='historial')
    aws_s3_file = ref_field()
    class Meta:
        db_table = 'historiales_medicos'
        ordering = ['id']
    def save(self, *args, **kwargs):
        if not self._state.adding:
            raise ValidationError('La referencia permanente del historial no se modifica.')
        return super().save(*args, **kwargs)
    def delete(self, *args, **kwargs):
        raise ValidationError('No se permite eliminar el historial.')


class Vacuna(ValidatedModel):
    id = models.BigAutoField(primary_key=True, db_column='id_vacuna')
    nombre = models.CharField(max_length=100, unique=True)
    class Meta:
        db_table = 'vacunas'
    def __str__(self): return self.nombre


class EsquemaVacunacion(ValidatedModel):
    id = models.BigAutoField(primary_key=True, db_column='id_esquema_vacunacion')
    especie = models.ForeignKey(Especie, models.PROTECT, db_column='id_especie', related_name='esquemas_vacunacion')
    nombre = models.CharField(max_length=100)
    class Meta:
        db_table = 'esquemas_vacunacion'
        constraints = [models.UniqueConstraint(fields=['especie','nombre'], name='esquema_especie_nombre_uq')]


class DetalleEsquema(ValidatedModel):
    id = models.BigAutoField(primary_key=True, db_column='id_detalle_esquema')
    esquema_vacunacion = models.ForeignKey(EsquemaVacunacion, models.PROTECT, db_column='id_esquema_vacunacion', related_name='detalles')
    vacuna = models.ForeignKey(Vacuna, models.PROTECT, db_column='id_vacuna', related_name='detalles_esquema')
    nro_dosis = models.PositiveSmallIntegerField(validators=[MinValueValidator(1)])
    edad_min_sem = models.PositiveSmallIntegerField(default=0)
    intervalo_min_dias = models.PositiveSmallIntegerField(default=0)
    class Meta:
        db_table = 'detalles_esquema'
        constraints = [models.CheckConstraint(condition=Q(nro_dosis__gte=1), name='detalle_dosis_ck'),
                       models.UniqueConstraint(fields=['esquema_vacunacion','vacuna'], name='detalle_esquema_vacuna_uq')]


class EsquemaMascota(ValidatedModel):
    id = models.BigAutoField(primary_key=True, db_column='id_esquema_mascota')
    mascota = models.ForeignKey(Mascota, models.PROTECT, db_column='id_mascota', related_name='esquemas')
    esquema_vacunacion = models.ForeignKey(EsquemaVacunacion, models.PROTECT, db_column='id_esquema_vacunacion', related_name='asignaciones')
    fecha_inicio = models.DateField()
    fecha_fin = models.DateField(null=True, blank=True)
    class Meta:
        db_table = 'esquemas_mascota'
        constraints = [models.CheckConstraint(condition=Q(fecha_fin__isnull=True)|Q(fecha_fin__gte=F('fecha_inicio')), name='esq_mascota_fechas_ck'), models.UniqueConstraint(fields=['mascota','esquema_vacunacion','fecha_inicio'], name='esq_mascota_inicio_uq')]
    def clean(self):
        if self.mascota_id and self.esquema_vacunacion_id:
            if self.mascota.especie_id != self.esquema_vacunacion.especie_id:
                raise ValidationError('El esquema debe corresponder a la especie de la mascota.')
            if not self.esquema_vacunacion.detalles.exists():
                raise ValidationError('El esquema debe tener al menos un detalle antes de asignarse.')
    objects = GuardedQuerySet.as_manager()

    def save(self, *args, **kwargs):
        using = kwargs.get('using') or router.db_for_write(type(self), instance=self)
        kwargs['using'] = using
        with transaction.atomic(using=using):
            peers = lock_scope(self, Mascota, 'mascota', kwargs)
            overlapping = peers.filter(mascota_id=self.mascota_id,
                esquema_vacunacion_id=self.esquema_vacunacion_id)
            if self.fecha_inicio:
                overlapping = overlapping.filter(Q(fecha_fin__isnull=True) | Q(fecha_fin__gte=self.fecha_inicio))
                if self.fecha_fin:
                    overlapping = overlapping.filter(fecha_inicio__lte=self.fecha_fin)
                if overlapping.exists():
                    raise ValidationError('Ya existe una asignación de este esquema en el periodo indicado.')
            return super().save(*args, **kwargs)



class HistorialVacunacion(ValidatedModel):
    id = models.BigAutoField(primary_key=True, db_column='id_historial_vacunacion')
    mascota = models.ForeignKey(Mascota, models.PROTECT, db_column='id_mascota', related_name='historiales_vacunacion')
    vacuna = models.ForeignKey(Vacuna, models.PROTECT, db_column='id_vacuna', related_name='aplicaciones')
    esquema_mascota = models.ForeignKey(EsquemaMascota, models.PROTECT, db_column='id_esquema_mascota', null=True, blank=True, related_name='aplicaciones')
    detalle_esquema = models.ForeignKey(DetalleEsquema, models.PROTECT, db_column='id_detalle_esquema', null=True, blank=True, related_name='aplicaciones')
    fecha_aplicacion = models.DateField(db_column='fecha_aplica', validators=[no_future])
    observacion = models.TextField(null=True, blank=True)
    url = ref_field(blank=True, default='')
    class Meta:
        db_table = 'historiales_vacunacion'
        indexes = [models.Index(fields=['mascota','fecha_aplicacion'], name='hist_vac_masc_fecha_ix')]
        constraints = [models.UniqueConstraint(fields=['mascota','vacuna','fecha_aplicacion'], name='hist_vac_masc_vac_fecha_uq')]
    def clean(self):
        if self.esquema_mascota_id:
            e = self.esquema_mascota
            if e.mascota_id != self.mascota_id:
                raise ValidationError('El esquema pertenece a otra mascota.')
            if self.fecha_aplicacion and (self.fecha_aplicacion < e.fecha_inicio or (e.fecha_fin and self.fecha_aplicacion > e.fecha_fin)):
                raise ValidationError('La aplicación está fuera de las fechas del esquema.')
        if self.detalle_esquema_id:
            d = self.detalle_esquema
            if not self.esquema_mascota_id or d.esquema_vacunacion_id != self.esquema_mascota.esquema_vacunacion_id or d.vacuna_id != self.vacuna_id:
                raise ValidationError('El detalle, vacuna y esquema asignado deben coincidir.')
    objects = GuardedQuerySet.as_manager()

    def save(self, *args, **kwargs):
        using = kwargs.get('using') or router.db_for_write(type(self), instance=self)
        kwargs['using'] = using
        with transaction.atomic(using=using):
            peers = lock_scope(self, Mascota, 'mascota', kwargs)
            if peers.filter(mascota_id=self.mascota_id, vacuna_id=self.vacuna_id,
                            fecha_aplicacion=self.fecha_aplicacion).exists():
                raise ValidationError('Ya existe una aplicación de esta vacuna para la mascota en esa fecha.')
            return super().save(*args, **kwargs)



class SolicitudAdopcion(ValidatedModel):
    ESTADO_CHOICES = [(x,x.title()) for x in ('PENDIENTE','APROBADA','RECHAZADA')]
    id = models.BigAutoField(primary_key=True, db_column='id_solicitud')
    mascota = models.ForeignKey(Mascota, models.PROTECT, db_column='id_mascota', related_name='solicitudes')
    perfil_adoptante = models.ForeignKey(PerfilAdoptante, models.PROTECT, db_column='id_adoptante', related_name='solicitudes')
    estado = models.CharField(max_length=50, choices=ESTADO_CHOICES, default='PENDIENTE')
    motivacion = models.TextField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True, db_column='fecha')
    class Meta:
        db_table = 'solicitudes_adopcion'
        indexes = [models.Index(fields=['mascota','estado'], name='sol_masc_estado_ix')]
        constraints = [models.CheckConstraint(condition=Q(estado__in=['PENDIENTE','APROBADA','RECHAZADA']), name='sol_estado_ck')]
    objects = ImmutableDeleteQuerySet.as_manager()
    def save(self, *args, **kwargs):
        using = kwargs.get('using') or router.db_for_write(type(self), instance=self)
        kwargs['using'] = using
        with transaction.atomic(using=using):
            peers = lock_scope(self, Mascota, 'mascota', kwargs)
            pet = Mascota.objects.using(using).get(pk=self.mascota_id)
            if self._state.adding:
                if self.estado != 'PENDIENTE' or pet.estado != 'DISPONIBLE':
                    raise ValidationError('Las solicitudes nuevas deben estar pendientes y la mascota disponible.')
                if not self.perfil_adoptante.user.is_active:
                    raise ValidationError('El adoptante debe estar activo.')
            else:
                old = type(self).objects.using(using).get(pk=self.pk)
                if old.perfil_adoptante_id != self.perfil_adoptante_id or old.motivacion != self.motivacion:
                    raise ValidationError('No se modifica el contenido de una solicitud registrada.')
                if old.estado != 'PENDIENTE' and old.estado != self.estado:
                    raise ValidationError('Una solicitud resuelta no cambia de estado.')
                if old.estado == 'PENDIENTE' and self.estado == 'APROBADA' and pet.estado != 'DISPONIBLE':
                    raise ValidationError('La mascota no está disponible.')
            if self.estado == 'PENDIENTE' and peers.filter(mascota_id=self.mascota_id,
                    perfil_adoptante_id=self.perfil_adoptante_id, estado='PENDIENTE').exists():
                raise ValidationError('Ya existe una solicitud pendiente para esta mascota y adoptante.')
            if self.estado == 'APROBADA' and type(self).objects.using(using).filter(mascota_id=self.mascota_id, estado='APROBADA').exclude(pk=self.pk).exists():
                raise ValidationError('Ya existe una solicitud aprobada para esta mascota.')
            result = super().save(*args, **kwargs)
            if self.estado == 'APROBADA' and pet.estado == 'DISPONIBLE':
                pet.estado = 'RESERVADO'
                pet.save(using=using)
            return result

    def delete(self, *args, **kwargs):
        raise ValidationError('No se eliminan solicitudes de adopción.')


class SeguimientoConfig(ValidatedModel):
    MODO_CHOICES = [('MANUAL','Manual'),('AUTO','Automático')]
    # Unidad elegida: días. Los valores 30/90 son intervalos, no meses calendario.
    FRECUENCIA_CHOICES = [(15,'Quincenal'),(30,'Mensual'),(90,'Trimestral')]
    id = models.BigAutoField(primary_key=True, db_column='id_seguimiento')
    solicitud = models.OneToOneField(SolicitudAdopcion, models.PROTECT, db_column='id_solicitud', related_name='seguimiento_config')
    perfil_tutor = models.ForeignKey(PerfilTutor, models.PROTECT, db_column='id_tutor', related_name='seguimientos_config')
    activo = models.BooleanField(default=True)
    modo = models.CharField(max_length=50, choices=MODO_CHOICES, default='MANUAL')
    frecuencia = models.PositiveSmallIntegerField(choices=FRECUENCIA_CHOICES, null=True, blank=True)
    inicio = models.DateField(null=True, blank=True)
    proximo_envio = models.DateTimeField(null=True, blank=True)
    class Meta:
        db_table = 'seguimientos_config'
        indexes = [models.Index(fields=['activo','modo','proximo_envio'], name='seg_envio_ix')]
        constraints = [models.CheckConstraint(condition=(Q(modo='MANUAL', frecuencia__isnull=True, proximo_envio__isnull=True)|Q(modo='AUTO', frecuencia__in=[15,30,90], frecuencia__isnull=False)), name='seg_modo_frec_ck')]
    def clean(self):
        if self.solicitud_id:
            if self.solicitud.estado != 'APROBADA':
                raise ValidationError('La solicitud debe estar aprobada.')
            if self.perfil_tutor_id != self.solicitud.mascota.perfil_tutor_id:
                raise ValidationError('El tutor debe ser responsable de la mascota.')
    objects = ImmutableDeleteQuerySet.as_manager()

    def save(self, *args, **kwargs):
        using = kwargs.get('using') or router.db_for_write(type(self), instance=self)
        kwargs['using'] = using
        with transaction.atomic(using=using):
            if not self._state.adding:
                old = type(self).objects.using(using).select_for_update().get(pk=self.pk)
                if (old.solicitud_id, old.perfil_tutor_id) != (self.solicitud_id, self.perfil_tutor_id):
                    raise ValidationError('No se puede reasignar el seguimiento.')
                if old.inicio and old.inicio != self.inicio:
                    raise ValidationError('La fecha de inicio es inmutable.')
            if self.inicio and self.inicio > timezone.localdate():
                raise ValidationError('El inicio no puede ser futuro.')
            if self.vencido():
                self.activo = False
            if self.modo == 'MANUAL':
                self.frecuencia = None
            if self.modo == 'MANUAL' or not self.activo or not self.inicio:
                self.proximo_envio = None
            if self.proximo_envio and self.fecha_fin():
                day = timezone.localtime(self.proximo_envio).date() if timezone.is_aware(self.proximo_envio) else self.proximo_envio.date()
                if day >= self.fecha_fin():
                    self.proximo_envio = None
                elif day < self.inicio:
                    raise ValidationError('El recordatorio no puede ser anterior al inicio.')
            if kwargs.get('update_fields') is not None:
                raise ValidationError('Guarda el seguimiento completo.')
            return super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        raise ValidationError('No se elimina el seguimiento histórico.')

    def fecha_fin(self): return self.inicio + timedelta(days=365) if self.inicio else None
    def vencido(self): return bool(self.fecha_fin() and timezone.localdate() >= self.fecha_fin())


class SeguimientoSolicitud(ValidatedModel):
    id = models.BigAutoField(primary_key=True, db_column='id_evidencia')
    seguimiento = models.ForeignKey(SeguimientoConfig, models.PROTECT, db_column='id_seguimiento', related_name='evidencias')
    s3_url = ref_field()
    fecha = models.DateTimeField(default=timezone.now, db_column='fecha_reg', validators=[no_future])
    obs = models.TextField(db_column='observacion', null=True, blank=True)
    class Meta:
        db_table = 'seguimientos_solicitud'
        indexes = [models.Index(fields=['seguimiento','fecha'], name='evidencia_seg_fecha_ix')]
    def clean(self):
        if self.seguimiento_id:
            s = self.seguimiento
            if s.solicitud.estado != 'APROBADA' or not s.activo or not s.inicio or s.vencido():
                raise ValidationError('El seguimiento debe estar aprobado, iniciado y activo.')
            if self.fecha and self.fecha.date() < s.inicio:
                raise ValidationError('La evidencia no puede ser anterior al inicio.')
    objects = ImmutableDeleteQuerySet.as_manager()

    def delete(self, *args, **kwargs):
        raise ValidationError('No se eliminan evidencias registradas.')

    def save(self, *args, **kwargs):
        if not self._state.adding:
            raise ValidationError('Las evidencias registradas son inmutables.')
        using = kwargs.get('using') or router.db_for_write(type(self), instance=self)
        kwargs['using'] = using
        with transaction.atomic(using=using):
            peers = lock_scope(self, SeguimientoConfig, 'seguimiento', kwargs)
            if peers.filter(seguimiento_id=self.seguimiento_id, s3_url=self.s3_url).exists():
                raise ValidationError('Esta evidencia ya está registrada para el seguimiento.')
            return super().save(*args, **kwargs)



class Notificacion(ValidatedModel):
    id = models.BigAutoField(primary_key=True, db_column='id_notificacion')
    usuario = models.ForeignKey(Usuario, models.PROTECT, db_column='id_usuario', related_name='notificaciones')
    solicitud = models.ForeignKey(SolicitudAdopcion, models.PROTECT, db_column='id_solicitud', null=True, blank=True, related_name='notificaciones')
    seguimiento = models.ForeignKey(SeguimientoConfig, models.PROTECT, db_column='id_seguimiento', null=True, blank=True, related_name='notificaciones')
    tipo = models.CharField(max_length=50)
    titulo = models.CharField(max_length=150)
    cuerpo = models.TextField(null=True, blank=True)
    creada_en = models.DateTimeField(auto_now_add=True, db_column='fecha')
    class Meta:
        db_table = 'notificaciones'
        indexes = [models.Index(fields=['usuario','creada_en'], name='notif_usuario_fecha_ix')]
    def clean(self):
        if self.solicitud_id and self.seguimiento_id and self.seguimiento.solicitud_id != self.solicitud_id:
            raise ValidationError('La notificación debe referirse a la misma solicitud.')
    objects = GuardedQuerySet.as_manager()

    def save(self, *args, **kwargs):
        using = kwargs.get('using') or router.db_for_write(type(self), instance=self)
        kwargs['using'] = using
        with transaction.atomic(using=using):
            peers = lock_scope(self, Usuario, 'usuario', kwargs)
            # Mismo destinatario, contexto, tipo y contenido el mismo día local.
            # Recordatorios de días posteriores siguen permitidos.
            day = timezone.localdate()
            candidates = peers.filter(usuario_id=self.usuario_id,
                solicitud_id=self.solicitud_id, seguimiento_id=self.seguimiento_id,
                tipo=self.tipo, titulo=self.titulo, creada_en__date=day)
            if candidates.filter(cuerpo=self.cuerpo).exists():
                raise ValidationError('Esta notificación ya fue registrada hoy.')
            return super().save(*args, **kwargs)



class Valoracion(ValidatedModel):
    id = models.BigAutoField(primary_key=True, db_column='id_valoracion')
    autor = models.ForeignKey(Usuario, models.PROTECT, db_column='id_usuario', related_name='valoraciones_emitidas')
    usuario = models.ForeignKey(Usuario, models.PROTECT, db_column='id_usuario_evaluado', related_name='valoraciones_recibidas')
    puntuacion = models.PositiveSmallIntegerField(validators=[MinValueValidator(1),MaxValueValidator(5)])
    comentario = models.TextField(null=True, blank=True)
    creado_en = models.DateTimeField(auto_now_add=True, db_column='fecha_registro')
    class Meta:
        db_table = 'valoraciones'
        constraints = [models.UniqueConstraint(fields=['autor','usuario'], name='valoracion_autor_usuario_uq'),
                       models.CheckConstraint(condition=Q(puntuacion__gte=1,puntuacion__lte=5), name='valoracion_puntos_ck'),
                       models.CheckConstraint(condition=~Q(autor=F('usuario')), name='valoracion_distintos_ck')]
    def clean(self):
        if self.autor_id and self.usuario_id:
            if (self.autor.rol,self.usuario.rol) not in {('TUTOR','ADOPTANTE')}:
                raise ValidationError('Solo el tutor puede valorar a un adoptante.')
            if not SolicitudAdopcion.objects.filter(mascota__perfil_tutor__user_id=self.autor_id, perfil_adoptante__user_id=self.usuario_id, estado='APROBADA').exists():
                raise ValidationError('Debe existir una adopción aprobada entre el tutor y el adoptante.')

    objects = ImmutableDeleteQuerySet.as_manager()

    def save(self, *args, **kwargs):
        using = kwargs.get('using') or router.db_for_write(type(self), instance=self)
        kwargs['using'] = using
        with transaction.atomic(using=using):
            if not self._state.adding:
                old = type(self).objects.using(using).select_for_update().get(pk=self.pk)
                if (old.autor_id, old.usuario_id) != (self.autor_id, self.usuario_id):
                    raise ValidationError('No se puede reasignar una valoración.')
            return super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        raise ValidationError('No se eliminan valoraciones.')
