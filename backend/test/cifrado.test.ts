import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { crearCifrador } from '../src/cripto/cifrado.js';

const CTX = 'empresas.correo.123';

describe('cifrado por columna', () => {
  const cifrador = crearCifrador(randomBytes(32));

  it('ida y vuelta con acentos y emojis', () => {
    const claro = 'Ñandú — corazón ✓ 🧊 José';
    expect(cifrador.descifrar(cifrador.cifrar(claro, CTX), CTX)).toBe(claro);
  });

  it('ida y vuelta con cadena vacía', () => {
    expect(cifrador.descifrar(cifrador.cifrar('', CTX), CTX)).toBe('');
  });

  it('el mismo texto cifrado dos veces da resultados distintos', () => {
    expect(cifrador.cifrar('hola', CTX)).not.toBe(cifrador.cifrar('hola', CTX));
  });

  it('usa el formato v1.iv.tag.datos', () => {
    const partes = cifrador.cifrar('hola', CTX).split('.');
    expect(partes).toHaveLength(4);
    expect(partes[0]).toBe('v1');
    expect(Buffer.from(partes[1]!, 'base64url')).toHaveLength(12);
    expect(Buffer.from(partes[2]!, 'base64url')).toHaveLength(16);
  });

  it('descifrar con otro contexto lanza error', () => {
    const c = cifrador.cifrar('hola', CTX);
    expect(() => cifrador.descifrar(c, 'empresas.correo.124')).toThrow();
    expect(() => cifrador.descifrar(c, 'empresas.telefono.123')).toThrow();
  });

  it('cambiar un byte de datos lanza error', () => {
    const [v, iv, tag, datos] = cifrador.cifrar('hola mundo', CTX).split('.');
    const buf = Buffer.from(datos!, 'base64url');
    buf[0] = buf[0]! ^ 1;
    expect(() => cifrador.descifrar([v, iv, tag, buf.toString('base64url')].join('.'), CTX)).toThrow();
  });

  it('una etiqueta truncada se rechaza', () => {
    const [v, iv, tag, datos] = cifrador.cifrar('hola mundo', CTX).split('.');
    const corta = Buffer.from(tag!, 'base64url').subarray(0, 4).toString('base64url');
    expect(() => cifrador.descifrar([v, iv, corta, datos].join('.'), CTX)).toThrow();
  });

  it('iv o etiqueta alterados con la longitud correcta lanzan error', () => {
    const [v, iv, tag, datos] = cifrador.cifrar('hola mundo', CTX).split('.');
    const alterar = (b64: string) => {
      const b = Buffer.from(b64, 'base64url');
      b[0] = b[0]! ^ 1;
      return b.toString('base64url');
    };
    expect(() => cifrador.descifrar([v, alterar(iv!), tag, datos].join('.'), CTX)).toThrow();
    expect(() => cifrador.descifrar([v, iv, alterar(tag!), datos].join('.'), CTX)).toThrow();
  });

  it('partes con caracteres fuera de base64url se rechazan', () => {
    const [v, iv, tag, datos] = cifrador.cifrar('hola', CTX).split('.');
    expect(() => cifrador.descifrar([v, iv, tag, `${datos}+/=`].join('.'), CTX)).toThrow('Formato de cifrado inválido');
    expect(() => cifrador.descifrar([v, '', tag, datos].join('.'), CTX)).toThrow('Formato de cifrado inválido');
  });

  it('una llave de 31 bytes lanza error al crear', () => {
    expect(() => crearCifrador(randomBytes(31))).toThrow();
  });

  it('el prefijo v2 lanza versión no soportada', () => {
    const c = cifrador.cifrar('hola', CTX).replace(/^v1/, 'v2');
    expect(() => cifrador.descifrar(c, CTX)).toThrow('versión no soportada');
  });

  it('el texto cifrado no contiene el claro', () => {
    const claro = 'texto-muy-secreto-12345';
    const c = cifrador.cifrar(claro, CTX);
    expect(c).not.toContain(claro);
    expect(Buffer.from(c.split('.')[3]!, 'base64url').toString('utf8')).not.toContain(claro);
  });

  it('archivos: ida y vuelta, 29 bytes de encabezado, y sin el claro a la vista', () => {
    const archivo = Buffer.concat([Buffer.from('%PDF-1.7 '), randomBytes(1000)]);
    const c = cifrador.cifrarBytes(archivo, CTX);
    expect(c).toHaveLength(archivo.length + 29);
    expect(c.includes('%PDF')).toBe(false);
    expect(cifrador.descifrarBytes(c, CTX).equals(archivo)).toBe(true);
    expect(cifrador.cifrarBytes(archivo, CTX).equals(c)).toBe(false);
    expect(cifrador.descifrarBytes(cifrador.cifrarBytes(Buffer.alloc(0), CTX), CTX)).toHaveLength(0);
  });

  it('archivos: otro contexto, un byte alterado, uno recortado u otra versión se rechazan', () => {
    const c = cifrador.cifrarBytes(Buffer.from('contenido'), CTX);
    expect(() => cifrador.descifrarBytes(c, 'adjuntos.contenido.2')).toThrow('No se pudo descifrar');
    for (const n of [1, 13, 29, c.length - 1]) {
      const alterado = Buffer.from(c);
      alterado.writeUInt8(alterado.readUInt8(n) ^ 1, n);
      expect(() => cifrador.descifrarBytes(alterado, CTX), String(n)).toThrow('No se pudo descifrar');
    }
    expect(() => cifrador.descifrarBytes(c.subarray(0, c.length - 1), CTX)).toThrow('No se pudo descifrar');
    expect(() => cifrador.descifrarBytes(c.subarray(0, 28), CTX)).toThrow('Formato de cifrado inválido');
    expect(() => cifrador.descifrarBytes(Buffer.concat([Buffer.from([2]), c.subarray(1)]), CTX)).toThrow('versión no soportada');
  });

  it('los errores no filtran el claro ni la llave', () => {
    const llave = randomBytes(32);
    const ci = crearCifrador(llave);
    const c = ci.cifrar('secreto-visible', CTX);
    try {
      ci.descifrar(c, 'otro.contexto.1');
      expect.unreachable();
    } catch (e) {
      const m = (e as Error).message;
      expect(m).not.toContain('secreto-visible');
      expect(m).not.toContain(llave.toString('hex'));
      expect(m).not.toContain(llave.toString('base64'));
    }
  });
});
