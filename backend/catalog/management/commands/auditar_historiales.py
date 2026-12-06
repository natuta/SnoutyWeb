"""Auditoría de solo lectura de las cartillas y sus historiales S3."""
import json

from django.core.management.base import BaseCommand, CommandError

from catalog.models import CartillaMedica, private_bucket, s3_client, _validate_history_document


class Command(BaseCommand):
    help = 'Detecta historiales ausentes o divergentes; no modifica MySQL ni S3.'

    def handle(self, *args, **options):
        bucket = private_bucket()
        prefix = f's3://{bucket}/media/historiales_medicos/'
        client = s3_client()
        checked = errors = 0
        try:
            for cartilla in CartillaMedica.objects.select_related('historial').iterator(chunk_size=100):
                checked += 1
                try:
                    history = cartilla.historial
                    if not history.aws_s3_file.startswith(prefix):
                        raise ValueError('Referencia inválida')
                    key = history.aws_s3_file[len(f's3://{bucket}/'):]
                    stream = client.get_object(Bucket=bucket, Key=key)['Body']
                    try:
                        document = json.loads(stream.read().decode('utf-8'))
                    finally:
                        stream.close()
                    _validate_history_document(document, history.pk, cartilla.pk, cartilla.mascota_id)
                    if document['versiones'][-1]['cartilla'] != cartilla._snapshot():
                        raise ValueError('Estado divergente')
                except Exception as exc:
                    errors += 1
                    self.stderr.write(f'Cartilla id={cartilla.pk}: revisar ({type(exc).__name__})')
        finally:
            client.close()
        self.stdout.write(f'Cartillas revisadas: {checked}; incidencias: {errors}')
        if errors:
            raise CommandError('Se detectaron incidencias; revisar antes de restaurar versiones.')
