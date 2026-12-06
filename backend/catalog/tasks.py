"""Notificaciones SMTP y cierre de seguimientos. Ejecutar mediante el endpoint protegido de GitHub Actions."""
import logging
from datetime import timedelta

from django.db import OperationalError, transaction
from django.utils import timezone

from .emails import send_email_adoptante_recordatorio
from .models import SeguimientoConfig
from .utils_seguimiento import next_followup

logger = logging.getLogger(__name__)
BATCH_SIZE = 100


def _ids(queryset):
    # Paginación por clave: memoria acotada y cada registro se intenta una vez.
    last = 0
    while True:
        ids = list(queryset.filter(pk__gt=last).order_by('pk').values_list('pk', flat=True)[:BATCH_SIZE])
        if not ids:
            return
        yield from ids
        last = ids[-1]


def _close_expired(pk):
    with transaction.atomic():
        cfg = SeguimientoConfig.objects.select_for_update(skip_locked=True).filter(pk=pk, activo=True).first()
        if cfg is None or not cfg.vencido():
            return False
        cfg.activo = False
        cfg.proximo_envio = None
        cfg.save()
        return True


def _send_due(pk):
    with transaction.atomic():
        # Bloqueo de una sola configuración; no bloquear todo el lote durante SMTP.
        cfg = SeguimientoConfig.objects.select_for_update(skip_locked=True).filter(pk=pk).first()
        now = timezone.now()
        today = timezone.localdate(now)
        if cfg is None or not cfg.activo or cfg.modo != 'AUTO' or not cfg.inicio:
            return 'omitidos'
        if cfg.vencido():
            cfg.activo = False
            cfg.proximo_envio = None
            cfg.save()
            return 'cerrados'
        if not cfg.proximo_envio or cfg.proximo_envio > now:
            return 'omitidos'
        cfg = SeguimientoConfig.objects.select_related(
            'solicitud__mascota', 'solicitud__perfil_adoptante__user',
            'perfil_tutor__user',
        ).get(pk=cfg.pk)
        sol = cfg.solicitud
        if sol.estado != 'APROBADA' or cfg.perfil_tutor_id != sol.mascota.perfil_tutor_id:
            return 'omitidos'
        adoptante = sol.perfil_adoptante.user
        if not adoptante.is_active or not adoptante.email or not cfg.perfil_tutor.user.is_active:
            return 'omitidos'
        # Calcular antes de enviar: una frecuencia inválida no produce correos.
        following = next_followup(cfg, today)
        if send_email_adoptante_recordatorio(cfg, titulo_extra='Notificación de seguimiento') is not True:
            return 'fallidos'
        cfg.proximo_envio = following
        cfg.save()  # El modelo consolidado prohíbe update_fields.
        return 'enviados'


def enviar_notificaciones_seguimiento():
    now = timezone.now()
    today = timezone.localdate(now)
    result = dict(cerrados=0, enviados=0, omitidos=0, fallidos=0)
    try:
        expired = SeguimientoConfig.objects.filter(activo=True, inicio__lte=today - timedelta(days=365))
        for pk in _ids(expired):
            try:
                result['cerrados'] += int(_close_expired(pk))
            except OperationalError:
                raise
            except Exception:
                result['fallidos'] += 1
                logger.error('No se pudo cerrar seguimiento id=%s', pk)
        due = SeguimientoConfig.objects.filter(
            activo=True, modo='AUTO', inicio__isnull=False,
            inicio__gt=today - timedelta(days=365), proximo_envio__lte=now,
            solicitud__estado='APROBADA',
        )
        for pk in _ids(due):
            try:
                outcome = _send_due(pk)
                result[outcome] += 1
            except OperationalError:
                raise
            except Exception:
                result['fallidos'] += 1
                # No registrar destinatarios, tokens ni mensajes de proveedores.
                logger.error('No se pudo procesar notificación id=%s', pk)
    except OperationalError:
        logger.error('Error de base de datos durante el procesamiento de seguimientos.')
        raise
    logger.info('Resultado de seguimientos: %s', result)
    return result
