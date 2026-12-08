import type { FastifyInstance } from 'fastify';
import type { Transaction } from 'kysely';
import { cerrarSesionesDeUsuario } from '../../auth/sesiones.js';
import type { Sesion } from '../../auth/sesiones.js';
import type { BD } from '../../db/tipos.js';
import { ruta } from '../../http/ruta.js';
import {
  consultaEmpresas,
  cuerpoBaja,
  cuerpoCambioEmpresa,
  paramsEmpresa,
  respuestaBaja,
  respuestaEmpresa,
  respuestaListaEmpresas,
} from './esquemas.js';
import { cambiarEmpresa, ejecutarAccion, listarEmpresas, prepararAccion, type AccionBaja, type ResultadoAccion } from './servicio.js';

export function registrarRutasEmpresas(app: FastifyInstance): void {
  const { cifrador, firmador, redis } = app.deps;
  const actor = (s: Sesion): { usuarioId: string; empresaId: string | null } => ({ usuarioId: s.usuarioId, empresaId: s.empresaId });

  // Lo que cada rol ve lo decide la seguridad por fila (la empresa, solo la suya); el servicio
  // descifra los datos personales únicamente para el jefe y la propia empresa.
  ruta(app, {
    metodo: 'GET',
    url: '/empresas',
    capacidad: 'sesion',
    consulta: consultaEmpresas,
    respuesta: respuestaListaEmpresas,
    manejar: (req, trx) => {
      const s = req.sesion as Sesion;
      return listarEmpresas(trx as Transaction<BD>, cifrador, { rol: s.rol, empresaId: s.empresaId }, req.query, req.log);
    },
  });

  ruta(app, {
    metodo: 'PATCH',
    url: '/empresas/:id',
    capacidad: 'editCompanies',
    apartado: () => null,
    params: paramsEmpresa,
    cuerpo: cuerpoCambioEmpresa,
    respuesta: respuestaEmpresa,
    manejar: (req, trx) => cambiarEmpresa(trx as Transaction<BD>, cifrador, actor(req.sesion as Sesion), req.params.id, req.body, req.id, req.log),
  });

  // POST /bajas y POST /reactivaciones comparten ruta para los cuatro tipos, pero solo la empresa
  // se firma: confirmarSi pide el segundo factor (y bloquear, antes de gastar el código) únicamente
  // cuando el tipo es 'empresa'. El resto de los tipos pasa por la misma validación dentro de manejar.
  const declarar = (accion: AccionBaja, url: string): void => {
    ruta(app, {
      metodo: 'POST',
      url,
      // La capacidad depende del tipo y, en cuota, sustancia y asignación, del apartado del objeto
      // (que solo se conoce con la base): la revisa prepararAccion con can().
      capacidad: 'sesion',
      confirmacionTotp: true,
      confirmarSi: (req) => req.body.tipo === 'empresa',
      cuerpo: cuerpoBaja,
      respuesta: respuestaBaja,
      bloquear: async (req, trx) => {
        await prepararAccion(trx, { accion, tipo: req.body.tipo, id: req.body.id, motivo: req.body.motivo, rol: (req.sesion as Sesion).rol });
      },
      manejar: (req, trx) => {
        const s = req.sesion as Sesion;
        return ejecutarAccion(trx as Transaction<BD>, firmador, {
          accion,
          tipo: req.body.tipo,
          id: req.body.id,
          motivo: req.body.motivo,
          rol: s.rol,
          usuarioId: s.usuarioId,
          idPeticion: req.id,
          confirmadoMfaEn: req.confirmadoMfaEn ?? null,
        });
      },
      // Ya confirmada la base: se cierran las sesiones abiertas de la empresa. Si Redis falla, el
      // usuario quedó inactivo y ruta() rechaza su siguiente petición (la huella cambió).
      despues: async (req, resultado) => {
        const r = resultado as ResultadoAccion;
        for (const usuarioId of r.usuariosASacar) {
          await cerrarSesionesDeUsuario(redis, usuarioId).catch((error: unknown) => {
            req.log.warn({ err: error, usuarioId }, 'No se pudieron cerrar las sesiones de la empresa dada de baja');
          });
        }
        return r;
      },
    });
  };
  declarar('baja', '/bajas');
  declarar('reactivacion', '/reactivaciones');
}
