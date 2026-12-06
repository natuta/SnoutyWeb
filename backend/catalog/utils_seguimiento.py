"""Fecha del siguiente envío de una notificación por correo."""
from datetime import datetime, time, timedelta
from django.utils import timezone


def next_followup(cfg, anchor=None):
    if not cfg.inicio or not cfg.activo or cfg.modo != 'AUTO' or cfg.vencido():
        return None
    if type(cfg.frecuencia) is not int or cfg.frecuencia not in (15, 30, 90):
        raise ValueError('Frecuencia de notificación inválida.')
    day = (anchor or timezone.localdate()) + timedelta(days=cfg.frecuencia)
    if day >= cfg.fecha_fin():
        return None
    return timezone.make_aware(datetime.combine(day, time.min), timezone.get_current_timezone())
