import type { Pool } from 'pg';

const CORREO_INDIVIDUAL = /^[a-z0-9_+%'-]+(?:\.[a-z0-9_+%'-]+)*@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

export default class SolicitudesSegundoNivelDestinatariosService {
  constructor(private readonly db: Pick<Pool, 'query'>) {}

  async obtenerCorreosDestinatarios(): Promise<string[]> {
    const { rows } = await this.db.query<{ correo: string }>(`
      SELECT correo
      FROM public.solicitud_segundo_nivel_destinatario
      WHERE activo = true
        AND btrim(correo) <> ''
      ORDER BY id
    `);
    const correos = new Set<string>();
    let invalidos = 0;
    for (const fila of rows) {
      const correo = fila.correo.trim().toLowerCase();
      if (/[\p{Cc}\p{Cf}]/u.test(fila.correo) || !CORREO_INDIVIDUAL.test(correo)) {
        invalidos++;
        continue;
      }
      correos.add(correo);
    }
    if (invalidos) {
      console.warn('Solicitudes V2: destinatarios omitidos por configuración de correo inválida.', { invalidos });
    }
    return [...correos];
  }
}
