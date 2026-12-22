import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import type { Redis } from 'ioredis';
import { sql, type Kysely } from 'kysely';
import type { BD } from '../db/tipos.js';
import { contar } from './contador.js';
import { hmacIp, ipParaLimite } from './ip.js';
import { PREFIJO_API } from './ruta.js';

/** Los eventos que acepta utoh.registrar_evento_seguridad (0023). */
export type EventoSeguridad = 'bloqueo_entrada' | 'accesos_rechazados';

/** Tope de eventos de seguridad en la bitácora por hora, para que nadie la llene desde fuera. */
export const MAX_EVENTOS_POR_HORA = 60;
export const LLAVE_TOPE_EVENTOS = 'utoh:eventos_seguridad';
/** Respuestas 401/403 de una misma conexión (IPv6 por su /64) que dejan un evento en 10 minutos. */
export const RECHAZOS_PARA_EVENTO = 20;
const VENTANA_RECHAZOS_S = 600;

export interface DepsEvento {
  db: Kysely<BD>;
  redis: Redis;
  log: FastifyBaseLogger;
}

/**
 * Agrega un evento de seguridad (sin sesión) a la bitácora. Nunca hace fallar la petición: si Redis
 * o la base fallan, o ya se llegó al tope de la hora, solo queda en el registro.
 */
export async function registrarEventoSeguridad(
  deps: DepsEvento,
  evento: EventoSeguridad,
  detalle: Record<string, unknown>,
  idPeticion: string,
  ipHmac: string,
): Promise<void> {
  try {
    const { n } = await contar(deps.redis, LLAVE_TOPE_EVENTOS, 3600);
    if (n > MAX_EVENTOS_POR_HORA) {
      deps.log.warn({ evento: 'evento_seguridad_omitido', tipo: evento, ...detalle }, 'Evento de seguridad sin bitácora: se llegó al tope de la hora');
      return;
    }
    await sql`select utoh.registrar_evento_seguridad(${evento}, ${JSON.stringify(detalle)}::jsonb, ${idPeticion}, ${ipHmac})`.execute(deps.db);
  } catch (err) {
    deps.log.error({ err, evento: 'evento_seguridad_fallido', tipo: evento }, 'No se pudo registrar el evento de seguridad');
  }
}

// El 401 de la entrada ya lo cuenta su limitador, y el frontend pregunta por la sesión al cargar
// (un 401 ahí es lo normal sin sesión).
const EXCLUIDAS = new Set([`POST ${PREFIJO_API}/auth/entrar`, `GET ${PREFIJO_API}/auth/yo`]);

/**
 * Cuenta las respuestas 401 y 403 de /api/v1 por conexión y, al llegar a RECHAZOS_PARA_EVENTO en la
 * ventana, deja un solo evento en la bitácora (el siguiente, en la ventana siguiente).
 */
export function vigilarRechazos(app: FastifyInstance): void {
  app.addHook('onResponse', async (req, reply) => {
    const estado = reply.statusCode;
    if ((estado !== 401 && estado !== 403) || !req.url.startsWith(`${PREFIJO_API}/`)) return;
    const ruta = req.routeOptions.url ?? '';
    if (EXCLUIDAS.has(`${req.method} ${ruta}`)) return;
    const { db, redis, config } = app.deps;
    try {
      const { n } = await contar(redis, `utoh:rechazos_ip:${hmacIp(config.hmacIpSecreto, ipParaLimite(req.ip))}`, VENTANA_RECHAZOS_S);
      if (n !== RECHAZOS_PARA_EVENTO) return;
      await registrarEventoSeguridad(
        { db, redis, log: req.log },
        'accesos_rechazados',
        { rechazos: n, ventanaS: VENTANA_RECHAZOS_S, ultimo: { metodo: req.method, ruta, estado } },
        req.id,
        hmacIp(config.hmacIpSecreto, req.ip),
      );
    } catch (err) {
      req.log.error({ err, evento: 'conteo_rechazos_fallido' }, 'No se pudo contar el rechazo');
    }
  });
}
