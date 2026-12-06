"""Notificaciones de seguimiento mediante el backend SMTP de Django."""
import logging
from django.conf import settings
from django.core.exceptions import ValidationError
from django.core.mail import send_mail
from django.core.validators import validate_email
from smtplib import SMTPException

logger = logging.getLogger(__name__)


def send_notification(to_email, subject, body):
    recipient = (to_email or '').strip()
    try:
        validate_email(recipient)
        if not settings.EMAIL_HOST_USER or not settings.EMAIL_HOST_PASSWORD:
            logger.error('SMTP no configurado.')
            return False
        return send_mail(subject, body, settings.DEFAULT_FROM_EMAIL,
                         [recipient], fail_silently=False) == 1
    except (ValidationError, ValueError, SMTPException, OSError) as exc:
        logger.warning('Fallo de correo SMTP (%s).', type(exc).__name__)
        return False


def send_email_adoptante_recordatorio(cfg, titulo_extra='Notificación de seguimiento'):
    """Nombre conservado por compatibilidad con tasks.py y views.py."""
    sol = cfg.solicitud
    adoptante = sol.perfil_adoptante.user
    if (sol.estado != 'APROBADA' or not cfg.activo or not cfg.inicio
            or cfg.vencido() or cfg.perfil_tutor_id != sol.mascota.perfil_tutor_id
            or not adoptante.is_active or not cfg.perfil_tutor.user.is_active):
        return False
    nombre = ' '.join(sol.mascota.nombre.split())
    return send_notification(
        adoptante.email,
        f'SNOUTY | Seguimiento: {nombre}',
        f'{titulo_extra}.\n\nIngresa a SNOUTY para enviar una fotografía '
        f'como evidencia del seguimiento de {nombre}.\n\nEquipo SNOUTY',
    )


def send_email_tutor_evidencia(evidencia):
    cfg = evidencia.seguimiento
    sol = cfg.solicitud
    tutor = cfg.perfil_tutor.user
    if (sol.estado != 'APROBADA' or cfg.perfil_tutor_id != sol.mascota.perfil_tutor_id
            or not tutor.is_active):
        return False
    nombre = ' '.join(sol.mascota.nombre.split())
    return send_notification(
        tutor.email,
        f'SNOUTY | Evidencia recibida: {nombre}',
        f'Se registró una evidencia del seguimiento de {nombre}.\n\n'
        'Ingresa a SNOUTY para consultar la fotografía y sus observaciones.\n\nEquipo SNOUTY',
    )
