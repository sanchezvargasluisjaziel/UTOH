import { z, type ZodType } from 'zod';
import type { DefRutaRegistrada } from './ruta.js';
import { PREFIJO_API } from './ruta.js';

type EsquemaJson = Record<string, unknown>;

function aJson(esquema: ZodType, io: 'input' | 'output'): EsquemaJson {
  const json = { ...(z.toJSONSchema(esquema, { io, unrepresentable: 'any' }) as EsquemaJson) };
  delete json['$schema'];
  return json;
}

function parametros(esquema: ZodType, donde: 'path' | 'query') {
  const json = aJson(esquema, 'input');
  const propiedades = (json['properties'] ?? {}) as Record<string, EsquemaJson>;
  const requeridos = new Set((json['required'] ?? []) as string[]);
  return Object.entries(propiedades).map(([name, schema]) => ({
    name,
    in: donde,
    required: donde === 'path' || requeridos.has(name),
    schema,
  }));
}

/** Documento OpenAPI 3.1 armado con los esquemas Zod de cada ruta registrada. */
export function construirOpenApi(rutas: readonly DefRutaRegistrada[]): EsquemaJson {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const def of rutas) {
    const url = `${PREFIJO_API}${def.url}`.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
    const parametrosOp = [...(def.params ? parametros(def.params, 'path') : []), ...(def.consulta ? parametros(def.consulta, 'query') : [])];
    const operacion: Record<string, unknown> = {
      parameters: parametrosOp,
      responses: {
        '200': {
          description: 'Respuesta correcta.',
          content: def.binaria
            ? { [def.binaria]: { schema: { type: 'string', format: 'binary' } } }
            : { 'application/json': { schema: aJson(def.respuesta, 'output') } },
        },
      },
    };
    if (typeof def.capacidad === 'string') operacion['x-capacidad'] = def.capacidad;
    if (def.cuerpo) {
      operacion['requestBody'] = { required: true, content: { 'application/json': { schema: aJson(def.cuerpo, 'input') } } };
    }
    if (def.cuerpoBinario) {
      operacion['requestBody'] = {
        required: true,
        content: Object.fromEntries(def.cuerpoBinario.map((mime) => [mime, { schema: { type: 'string', format: 'binary' } }])),
      };
    }
    // eslint-disable-next-line security/detect-object-injection -- url sale de las definiciones de ruta, no de la petición
    (paths[url] ??= {})[def.metodo.toLowerCase()] = operacion;
  }
  return {
    openapi: '3.1.0',
    info: { title: 'API de UTOH Control Importaciones', version: '1.0.0' },
    paths,
  };
}
