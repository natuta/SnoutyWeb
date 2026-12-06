"""Controladores de autenticación JWT y recuperación nativa de Django."""
import logging
from urllib.parse import urlencode

from django.conf import settings
from django.contrib.auth import get_user_model
from django.contrib.auth.forms import PasswordResetForm, SetPasswordForm
from django.contrib.auth.tokens import default_token_generator
from django.db import transaction
from django.utils.encoding import force_bytes, force_str
from django.utils.crypto import constant_time_compare
from django.utils.decorators import method_decorator
from django.views.decorators.cache import never_cache
from django.utils.http import urlsafe_base64_encode, urlsafe_base64_decode
from rest_framework import serializers, status
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.throttling import ScopedRateThrottle
from rest_framework.views import APIView
from rest_framework_simplejwt.serializers import TokenObtainPairSerializer, TokenRefreshSerializer
from rest_framework_simplejwt.settings import api_settings
from rest_framework_simplejwt.tokens import RefreshToken
from rest_framework_simplejwt.utils import get_md5_hash_password
from rest_framework_simplejwt.exceptions import InvalidToken
from rest_framework_simplejwt.views import TokenObtainPairView, TokenRefreshView
from rest_framework_simplejwt.token_blacklist.models import OutstandingToken, BlacklistedToken


from .emails import send_notification
from .models import signed_url

User = get_user_model()
logger = logging.getLogger(__name__)


class SnoutyTokenObtainPairSerializer(TokenObtainPairSerializer):
    def validate(self, attrs):
        attrs[self.username_field] = attrs[self.username_field].strip().lower()
        data = super().validate(attrs)
        try:
            photo = signed_url(self.user.foto_perfil_s3)
        except Exception:
            logger.warning('No se pudo firmar la foto del usuario id=%s.', self.user.pk)
            photo = None
        data['user'] = {
            'id': self.user.pk, 'email': self.user.email, 'rol': self.user.rol,
            'nombres': self.user.nombres, 'apellidos': self.user.apellidos,
            'foto_perfil_url': photo, 'foto_perfil_s3': photo,
        }
        return data


@method_decorator(never_cache, name="dispatch")
class SnoutyTokenObtainPairView(TokenObtainPairView):
    serializer_class = SnoutyTokenObtainPairSerializer
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = 'login'


class SnoutyTokenRefreshSerializer(TokenRefreshSerializer):
    def validate(self, attrs):
        # La rotación y el cambio de contraseña se serializan por usuario.
        token = RefreshToken(attrs['refresh'])
        with transaction.atomic():
            user = User.objects.select_for_update().filter(
                **{api_settings.USER_ID_FIELD: token.get(api_settings.USER_ID_CLAIM)},
                is_active=True,
            ).first()
            claim = token.get(api_settings.REVOKE_TOKEN_CLAIM)
            if user is None or not isinstance(claim, str) or not constant_time_compare(
                claim, get_md5_hash_password(user.password)
            ):
                raise InvalidToken('Token inválido o revocado.')
            # El padre vuelve a validar blacklist tras obtener el bloqueo.
            return super().validate(attrs)


@method_decorator(never_cache, name="dispatch")
class SnoutyTokenRefreshView(TokenRefreshView):
    serializer_class = SnoutyTokenRefreshSerializer
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = 'token_refresh'


class ResetRequestSerializer(serializers.Serializer):
    email = serializers.EmailField(max_length=254)


class ResetConfirmSerializer(serializers.Serializer):
    uid = serializers.CharField(max_length=128)
    token = serializers.CharField(max_length=128)
    new_password = serializers.CharField(max_length=256, trim_whitespace=False, write_only=True)
    confirm_password = serializers.CharField(max_length=256, trim_whitespace=False, write_only=True)


@method_decorator(never_cache, name="dispatch")
class PublicAuthView(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]
    throttle_classes = [ScopedRateThrottle]

    @staticmethod
    def result(data, code=status.HTTP_200_OK):
        return Response(data, status=code, headers={'Cache-Control': 'no-store'})


class PasswordResetRequestView(PublicAuthView):
    throttle_scope = 'password_reset'

    def post(self, request):
        serializer = ResetRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        email = serializer.validated_data['email'].strip().lower()
        # Django filtra cuentas activas y con contraseña utilizable.
        for user in PasswordResetForm().get_users(email):
            uid = urlsafe_base64_encode(force_bytes(user.pk))
            token = default_token_generator.make_token(user)
            link = settings.SNOUTY_PASSWORD_RESET_URL + '?' + urlencode({'uid': uid, 'token': token})
            send_notification(
                user.email,
                'SNOUTY | Recuperación de contraseña',
                'Solicitaste cambiar tu contraseña. Abre este enlace en los próximos 30 minutos:\n\n'
                + link + '\n\nSi no solicitaste el cambio, ignora este mensaje.',
            )
        # Respuesta uniforme incluso si no existe una cuenta o SMTP falla.
        return self.result({'detail': 'Si existe una cuenta habilitada, se procesará la solicitud de recuperación.'})


class PasswordResetConfirmView(PublicAuthView):
    throttle_scope = 'password_reset_confirm'

    def post(self, request):
        serializer = ResetConfirmSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        invalid = {'detail': 'El enlace es inválido o ha vencido.'}
        try:
            pk = int(force_str(urlsafe_base64_decode(data['uid'])))
            if not 0 < pk < 2**63:
                raise ValueError
        except (ValueError, TypeError, OverflowError, UnicodeError):
            return self.result(invalid, 400)
        with transaction.atomic():
            # Mismo orden de bloqueo que Usuario.save(), evita invertir los locks.
            list(User.objects.select_for_update().filter(rol='ADMIN').order_by('pk').values_list('pk', flat=True))
            user = User.objects.select_for_update().filter(pk=pk, is_active=True).first()
            if user is None or not user.has_usable_password() or not default_token_generator.check_token(user, data['token']):
                return self.result(invalid, 400)
            form = SetPasswordForm(user, {'new_password1': data['new_password'], 'new_password2': data['confirm_password']})
            if not form.is_valid():
                return self.result({'detail': 'Contraseña inválida.', 'errors': form.errors.get_json_data()}, 400)
            form.save()
            # Invalida los refresh existentes; CHECK_REVOKE_TOKEN protege access tokens.
            for token in OutstandingToken.objects.filter(user=user).iterator():
                BlacklistedToken.objects.get_or_create(token=token)
        return self.result({'detail': 'Contraseña actualizada. Inicia sesión nuevamente.'})
