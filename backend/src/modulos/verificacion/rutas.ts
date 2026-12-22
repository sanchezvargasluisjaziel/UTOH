import type { FastifyInstance } from 'fastify';
import { idDeLlave } from '../../firma/resoluciones.js';
import { hmacIp, ipParaLimite } from '../../http/ip.js';
import { ruta } from '../../http/ruta.js';
import { paramsVerificacion, respuestaLlavePublica, respuestaVerificacion } from './esquemas.js';
import { contarVerificacionPorIp, verificarComprobante } from './servicio.js';

// Rutas públicas a propósito: quien escanea el QR de un comprobante no tiene cuenta. Solo exponen lo
// que el comprobante ya muestra (ver esquemas.ts) y la llave pública con la que se verifica la firma.
export function registrarRutasVerificacion(app: FastifyInstance): void {
  const { db, redis, firmador, config } = app.deps;

  ruta(app, {
    metodo: 'GET',
    url: '/verificar/:codigo',
    capacidad: 'publica',
    params: paramsVerificacion,
    respuesta: respuestaVerificacion,
    manejar: async (req, _trx, reply) => {
      // Se fija antes de cualquier error posible: también el 404 y el 429 salen sin caché.
      reply.header('cache-control', 'no-store');
      // Una IPv6 cuenta por su /64.
      await contarVerificacionPorIp(redis, hmacIp(config.hmacIpSecreto, ipParaLimite(req.ip)));
      return verificarComprobante(db, req.params.codigo);
    },
  });

  ruta(app, {
    metodo: 'GET',
    url: '/llave-publica',
    capacidad: 'publica',
    respuesta: respuestaLlavePublica,
    manejar: () => {
      const pem = firmador.llavePublicaPem();
      return Promise.resolve({ pem, idLlave: idDeLlave(pem) });
    },
  });
}
