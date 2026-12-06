"""Configuración de SNOUTY: Django, MySQL, S3 privado y GitHub Actions."""

import os
from datetime import timedelta
from pathlib import Path

from dotenv import load_dotenv


# ============================================================
# CONFIGURACIÓN GENERAL
# ============================================================

BASE_DIR = Path(__file__).resolve().parent.parent

load_dotenv(BASE_DIR / '.env')

ON_RENDER = bool(os.getenv('RENDER'))

DEBUG = not ON_RENDER and os.getenv('DJANGO_DEBUG', '0') == '1'

SECRET_KEY = os.environ['DJANGO_SECRET_KEY']

ALLOWED_HOSTS = [
    host.strip()
    for host in os.getenv(
        'DJANGO_ALLOWED_HOSTS',
        'snoutyweb.onrender.com'
        if ON_RENDER
        else '127.0.0.1,localhost,snoutyweb.onrender.com',
    ).split(',')
    if host.strip()
]

SNOUTY_ENABLE_DJANGO_ADMIN = (
    os.getenv('SNOUTY_ENABLE_DJANGO_ADMIN', '0') == '1'
)

SNOUTY_CRON_TOKEN = os.getenv('SNOUTY_CRON_TOKEN', '')


# ============================================================
# APLICACIONES
# ============================================================

INSTALLED_APPS = [
    'django.contrib.admin',
    'django.contrib.auth',
    'django.contrib.contenttypes',
    'django.contrib.sessions',
    'django.contrib.messages',
    'django.contrib.staticfiles',

    'corsheaders',
    'rest_framework',
    'rest_framework_simplejwt.token_blacklist',

    'catalog.apps.CatalogConfig',
]

AUTH_USER_MODEL = 'catalog.Usuario'

DEFAULT_AUTO_FIELD = 'django.db.models.BigAutoField'


# ============================================================
# MIDDLEWARE
# ============================================================

MIDDLEWARE = [
    'django.middleware.security.SecurityMiddleware',
    'corsheaders.middleware.CorsMiddleware',
    'whitenoise.middleware.WhiteNoiseMiddleware',

    'django.contrib.sessions.middleware.SessionMiddleware',
    'django.middleware.common.CommonMiddleware',
    'django.middleware.csrf.CsrfViewMiddleware',
    'django.contrib.auth.middleware.AuthenticationMiddleware',
    'django.contrib.messages.middleware.MessageMiddleware',
    'django.middleware.clickjacking.XFrameOptionsMiddleware',
]

ROOT_URLCONF = 'snouty.urls'

WSGI_APPLICATION = 'snouty.wsgi.application'


# ============================================================
# PLANTILLAS
# ============================================================

TEMPLATES = [
    {
        'BACKEND': 'django.template.backends.django.DjangoTemplates',

        'DIRS': [
            BASE_DIR / 'templates'
        ],

        'APP_DIRS': True,

        'OPTIONS': {
            'context_processors': [
                'django.template.context_processors.request',
                'django.contrib.auth.context_processors.auth',
                'django.contrib.messages.context_processors.messages',
            ],
        },
    },
]


# ============================================================
# BASE DE DATOS MYSQL / AIVEN
# TLS CON COMPROBACIÓN DE IDENTIDAD DEL SERVIDOR
# ============================================================

DATABASES = {
    'default': {
        'ENGINE': 'django.db.backends.mysql',

        'NAME': os.environ['DB_NAME'],
        'USER': os.environ['DB_USER'],
        'PASSWORD': os.environ['DB_PASSWORD'],
        'HOST': os.environ['DB_HOST'],
        'PORT': os.environ['DB_PORT'],

        'CONN_MAX_AGE': 60,
        'CONN_HEALTH_CHECKS': True,

        'OPTIONS': {
            'charset': 'utf8mb4',

            'ssl': {
                'ca': os.getenv(
                    'DB_SSL_CA',
                    str(BASE_DIR / 'certs' / 'ca.pem')
                ),
            },

            'ssl_mode': 'VERIFY_IDENTITY',
            'connect_timeout': 10,
        },
    },
}


# ============================================================
# VALIDACIÓN DE CONTRASEÑAS
# ============================================================

AUTH_PASSWORD_VALIDATORS = [
    {
        'NAME': (
            'django.contrib.auth.password_validation.'
            'UserAttributeSimilarityValidator'
        ),
    },
    {
        'NAME': (
            'django.contrib.auth.password_validation.'
            'MinimumLengthValidator'
        ),

        'OPTIONS': {
            'min_length': 10,
        },
    },
    {
        'NAME': (
            'django.contrib.auth.password_validation.'
            'CommonPasswordValidator'
        ),
    },
    {
        'NAME': (
            'django.contrib.auth.password_validation.'
            'NumericPasswordValidator'
        ),
    },
]


# ============================================================
# INTERNACIONALIZACIÓN
# ============================================================

LANGUAGE_CODE = 'es'

TIME_ZONE = 'America/La_Paz'

USE_I18N = True

USE_TZ = True


# ============================================================
# ARCHIVOS ESTÁTICOS
# ============================================================

STATIC_URL = '/static/'

STATIC_ROOT = BASE_DIR / 'staticfiles'

STORAGES = {
    'default': {
        'BACKEND': (
            'django.core.files.storage.FileSystemStorage'
        ),
    },

    'staticfiles': {
        'BACKEND': (
            'whitenoise.storage.'
            'CompressedManifestStaticFilesStorage'
        ),
    },
}

MEDIA_ROOT = BASE_DIR / 'media'

MEDIA_URL = '/media/'


# ============================================================
# AWS S3 - ALMACENAMIENTO PRIVADO
# Los documentos se gestionan mediante boto3 en models.py.
# ============================================================

AWS_ACCESS_KEY_ID = os.getenv('AWS_ACCESS_KEY_ID')

AWS_SECRET_ACCESS_KEY = os.getenv('AWS_SECRET_ACCESS_KEY')

AWS_STORAGE_BUCKET_NAME = os.getenv('AWS_STORAGE_BUCKET_NAME')

AWS_S3_REGION_NAME = os.getenv(
    'AWS_S3_REGION_NAME',
    'us-west-1'
)


# ============================================================
# CONTROL DE CARGA DE ARCHIVOS
# ============================================================

# Los archivos grandes pasan a almacenamiento temporal,
# evitando el consumo ilimitado de memoria.

FILE_UPLOAD_MAX_MEMORY_SIZE = 2 * 1024 * 1024

DATA_UPLOAD_MAX_MEMORY_SIZE = 2 * 1024 * 1024

DATA_UPLOAD_MAX_NUMBER_FILES = 10


# ============================================================
# CORS Y CSRF - ANGULAR
# ============================================================

CORS_ALLOWED_ORIGINS = [
    'https://snouty-frontend.onrender.com',
]

# Los orígenes locales solo se habilitan en desarrollo.

if DEBUG:
    CORS_ALLOWED_ORIGINS += [
        'http://localhost:4200',
        'http://127.0.0.1:4200',
    ]

CORS_ALLOW_ALL_ORIGINS = False

CORS_ALLOW_CREDENTIALS = False

CSRF_TRUSTED_ORIGINS = [
    'https://snoutyweb.onrender.com',
    *CORS_ALLOWED_ORIGINS,
]


# ============================================================
# DJANGO REST FRAMEWORK
# ============================================================

REST_FRAMEWORK = {

    'DEFAULT_AUTHENTICATION_CLASSES': (
        'rest_framework_simplejwt.authentication.JWTAuthentication',
    ),

    'DEFAULT_PERMISSION_CLASSES': (
        'rest_framework.permissions.IsAuthenticated',
    ),

    'DEFAULT_RENDERER_CLASSES': (
        'rest_framework.renderers.JSONRenderer',
    ),

    'DEFAULT_PARSER_CLASSES': (
        'rest_framework.parsers.JSONParser',
        'rest_framework.parsers.MultiPartParser',
        'rest_framework.parsers.FormParser',
    ),

    'DEFAULT_THROTTLE_RATES': {
        'login': '5/min',

        'registro': '5/hour',

        'password_reset': '5/hour',

        'password_reset_confirm': '5/hour',

        'token_refresh': '30/min',

        'anon': '100/hour',

        'user': '1000/hour',
    },
}


# ============================================================
# AUTENTICACIÓN JWT
# ============================================================

SIMPLE_JWT = {

    'ACCESS_TOKEN_LIFETIME': timedelta(minutes=30),

    'REFRESH_TOKEN_LIFETIME': timedelta(days=7),

    'ROTATE_REFRESH_TOKENS': True,

    'BLACKLIST_AFTER_ROTATION': True,

    'AUTH_HEADER_TYPES': ('Bearer',),
}


# ============================================================
# SEGURIDAD EN PRODUCCIÓN - RENDER
# ============================================================

# Render termina TLS en su proxy.
# No confiar en este encabezado en otros entornos.

if ON_RENDER:

    SECURE_PROXY_SSL_HEADER = (
        'HTTP_X_FORWARDED_PROTO',
        'https'
    )

    SECURE_SSL_REDIRECT = True

    SESSION_COOKIE_SECURE = True

    CSRF_COOKIE_SECURE = True

    SECURE_HSTS_SECONDS = 3600


# ============================================================
# SEGURIDAD GENERAL
# ============================================================

SESSION_COOKIE_HTTPONLY = True

SESSION_COOKIE_SAMESITE = 'Lax'

CSRF_COOKIE_SAMESITE = 'Lax'

SECURE_CONTENT_TYPE_NOSNIFF = True

SECURE_REFERRER_POLICY = 'same-origin'

X_FRAME_OPTIONS = 'DENY'


# ============================================================
# SMTP - ENVÍO DE CORREOS ELECTRÓNICOS
# ============================================================

EMAIL_BACKEND = (
    'django.core.mail.backends.smtp.EmailBackend'
)

EMAIL_HOST = 'smtp.gmail.com'

EMAIL_PORT = 587

EMAIL_USE_TLS = True

EMAIL_USE_SSL = False

EMAIL_TIMEOUT = 20

EMAIL_HOST_USER = os.getenv(
    'EMAIL_HOST_USER',
    ''
)

EMAIL_HOST_PASSWORD = os.getenv(
    'EMAIL_HOST_PASSWORD',
    ''
)

DEFAULT_FROM_EMAIL = EMAIL_HOST_USER


# ============================================================
# RECUPERACIÓN DE CONTRASEÑA - SNOUTY
# ============================================================

# Tiempo de vigencia del token: 30 minutos.

PASSWORD_RESET_TIMEOUT = 1800

# URL del frontend para establecer una nueva contraseña.
# Diferencia automáticamente desarrollo y producción.

SNOUTY_PASSWORD_RESET_URL = os.getenv(
    'SNOUTY_PASSWORD_RESET_URL',
    (
        'https://snouty-frontend.onrender.com/auth/reset-password'
        if ON_RENDER
        else 'http://localhost:4200/auth/reset-password'
    )
)