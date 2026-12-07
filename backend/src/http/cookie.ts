import type { FastifyReply } from 'fastify';

export const NOMBRE_COOKIE_SESION = '__Host-utoh_sesion';

// Cookie de sesión del navegador (sin Max-Age): el servidor es quien impone los 30 min de
// inactividad y las 8 h absolutas. Sin Domain, como exige el prefijo __Host-.
const OPCIONES = { path: '/', httpOnly: true, secure: true, sameSite: 'strict' } as const;

export function fijarCookieSesion(reply: FastifyReply, token: string): void {
  void reply.setCookie(NOMBRE_COOKIE_SESION, token, OPCIONES);
}

export function borrarCookieSesion(reply: FastifyReply): void {
  void reply.clearCookie(NOMBRE_COOKIE_SESION, OPCIONES);
}
