"""Pruebas locales aisladas: SQLite en memoria y correo sin conexión externa."""
import os

# Valores exclusivos para pruebas; nunca utilizar este módulo en producción.
for key, value in {
    'DJANGO_SECRET_KEY': 'test-only-snouty-key-not-for-production-0123456789',
    'DB_NAME': 'test', 'DB_USER': 'test', 'DB_PASSWORD': 'test',
    'DB_HOST': 'localhost', 'DB_PORT': '3306',
    'EMAIL_HOST_USER': 'test@example.com', 'EMAIL_HOST_PASSWORD': 'test-only',
}.items():
    os.environ.setdefault(key, value)

from .settings import *  # noqa: F403 — herencia explícita de configuración de pruebas.

DATABASES = {'default': {'ENGINE': 'django.db.backends.sqlite3', 'NAME': ':memory:'}}
EMAIL_BACKEND = 'django.core.mail.backends.locmem.EmailBackend'
DEFAULT_FROM_EMAIL = 'test@example.com'
EMAIL_HOST_USER = 'test@example.com'
EMAIL_HOST_PASSWORD = 'test-only'
PASSWORD_HASHERS = ['django.contrib.auth.hashers.PBKDF2PasswordHasher']
SECURE_SSL_REDIRECT = False
SECURE_HSTS_SECONDS = 0
ALLOWED_HOSTS = ['testserver', 'localhost']
STORAGES = {
    'default': {'BACKEND': 'django.core.files.storage.InMemoryStorage'},
    'staticfiles': {'BACKEND': 'django.contrib.staticfiles.storage.StaticFilesStorage'},
}
