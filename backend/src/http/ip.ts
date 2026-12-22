import { createHmac } from 'node:crypto';
import { isIPv4, isIPv6 } from 'node:net';

/** Expande una IPv6 válida a sus 8 grupos de 16 bits (sin zona ni IPv4 incrustada al final). */
function gruposIpv6(ip: string): number[] | null {
  let texto = ip.split('%')[0] ?? '';
  // Una IPv4 incrustada al final (::ffff:1.2.3.4, 64:ff9b::1.2.3.4) se pasa a dos grupos.
  const ultimo = texto.lastIndexOf(':');
  const cola = texto.slice(ultimo + 1);
  if (isIPv4(cola)) {
    const o = cola.split('.').map(Number) as [number, number, number, number];
    texto = `${texto.slice(0, ultimo + 1)}${((o[0] << 8) | o[1]).toString(16)}:${((o[2] << 8) | o[3]).toString(16)}`;
  }
  const [izq = '', der] = texto.split('::');
  const a = izq === '' ? [] : izq.split(':');
  const b = der === undefined || der === '' ? [] : der.split(':');
  const faltan = der === undefined ? 0 : 8 - a.length - b.length;
  const grupos = [...a, ...Array.from({ length: faltan }, () => '0'), ...b].map((g) => Number.parseInt(g, 16));
  return grupos.length === 8 && grupos.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff) ? grupos : null;
}

/**
 * La parte de la IP que identifica a un cliente para los límites por IP: una IPv4 tal cual (también si
 * llega como IPv4 mapeada, ::ffff:a.b.c.d) y una IPv6 por su /64, que es lo que suele recibir un hogar o
 * un teléfono: sin esto, cada dirección del mismo /64 tendría su propio contador.
 */
export function ipParaLimite(ip: string): string {
  if (isIPv4(ip)) return ip;
  if (!isIPv6(ip)) return ip;
  const grupos = gruposIpv6(ip);
  if (grupos === null) return ip;
  const mapeada = grupos.slice(0, 5).every((g) => g === 0) && grupos[5] === 0xffff;
  if (mapeada) {
    const [g6 = 0, g7 = 0] = grupos.slice(6);
    return [g6 >> 8, g6 & 0xff, g7 >> 8, g7 & 0xff].join('.');
  }
  return `${grupos.slice(0, 4).map((g) => g.toString(16)).join(':')}::/64`;
}

/** HMAC-SHA256 hex de un texto con el secreto de IP de la configuración. */
export function hmacIp(secreto: Buffer, texto: string): string {
  return createHmac('sha256', secreto).update(texto).digest('hex');
}
