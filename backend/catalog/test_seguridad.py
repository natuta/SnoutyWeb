"""Pruebas funcionales para ejecutar con snouty.test_settings y migraciones existentes."""
from urllib.parse import parse_qs, urlsplit

from django.contrib.auth import get_user_model
from django.core import mail
from django.core.cache import cache
from django.test import TestCase
from rest_framework.test import APIClient

from .emails import send_notification


class AuthSecurityTests(TestCase):
    def setUp(self):
        cache.clear()
        self.client = APIClient()
        self.user = get_user_model().objects.create_user(
            email='adoptante@example.com', password='Original-Password-456!',
            rol='ADOPTANTE', nombres='Prueba', apellidos='Seguridad', telefono='70000000',
        )

    def test_reset_and_revoke_tokens(self):
        login = self.client.post('/api/token/', {
            'email': self.user.email, 'password': 'Original-Password-456!',
        }, format='json')
        self.assertEqual(login.status_code, 200)
        refresh = login.data['refresh']
        response = self.client.post('/api/auth/password-reset/', {'email': self.user.email}, format='json')
        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(mail.outbox), 1)
        link = next(line for line in mail.outbox[0].body.splitlines() if line.startswith('https://') or line.startswith('http://'))
        params = parse_qs(urlsplit(link).query)
        data = {'uid': params['uid'][0], 'token': params['token'][0],
                'new_password': 'Different-Password-789!', 'confirm_password': 'Different-Password-789!'}
        self.assertEqual(self.client.post('/api/auth/password-reset-confirm/', data, format='json').status_code, 200)
        self.user.refresh_from_db()
        self.assertTrue(self.user.check_password(data['new_password']))
        self.assertEqual(self.client.post('/api/auth/password-reset-confirm/', data, format='json').status_code, 400)
        self.assertEqual(self.client.post('/api/token/refresh/', {'refresh': refresh}, format='json').status_code, 401)
        self.client.credentials(HTTP_AUTHORIZATION='Bearer ' + login.data['access'])
        self.assertEqual(self.client.get('/api/usuarios/').status_code, 401)

    def test_generic_recovery_response(self):
        known = self.client.post('/api/auth/password-reset/', {'email': self.user.email}, format='json')
        unknown = self.client.post('/api/auth/password-reset/', {'email': 'unknown@example.com'}, format='json')
        self.assertEqual(known.status_code, 200)
        self.assertEqual(known.data, unknown.data)
        self.assertEqual(len(mail.outbox), 1)

    def test_invalid_email_rejected(self):
        self.assertFalse(send_notification('bad\naddress', 'Prueba', 'Mensaje'))
        self.assertEqual(len(mail.outbox), 0)

    def test_cron_rejects_without_secret(self):
        response = self.client.post('/api/interno/notificaciones/', secure=True)
        self.assertEqual(response.status_code, 403)
