"""Notificar al tutor únicamente tras confirmar una evidencia nueva."""
import logging

from django.db import transaction
from django.db.models.signals import post_save
from django.dispatch import receiver

from .emails import send_email_tutor_evidencia
from .models import SeguimientoSolicitud

logger = logging.getLogger(__name__)


def _notificar_evidencia(pk, using):
    try:
        evidencia = SeguimientoSolicitud.objects.using(using).select_related(
            'seguimiento__solicitud__mascota', 'seguimiento__perfil_tutor__user'
        ).get(pk=pk)
        if send_email_tutor_evidencia(evidencia) is not True:
            logger.warning('SMTP no confirmó la notificación de evidencia id=%s.', pk)
    except Exception as exc:
        # El registro ya fue confirmado; un fallo de correo no invalida la evidencia.
        logger.error('Fallo de notificación de evidencia id=%s (%s).', pk, type(exc).__name__)


@receiver(post_save, sender=SeguimientoSolicitud, dispatch_uid='snouty.evidencia.smtp')
def notificar_evidencia_creada(sender, instance, created, raw, using, **kwargs):
    if created and not raw:
        pk = instance.pk
        transaction.on_commit(lambda: _notificar_evidencia(pk, using), using=using)
