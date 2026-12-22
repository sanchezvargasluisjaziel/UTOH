import { describe, expect, it } from 'vitest';
import { ipParaLimite } from '../src/http/ip.js';

describe('ipParaLimite', () => {
  it('deja igual una IPv4 y quita el prefijo de una IPv4 mapeada', () => {
    expect(ipParaLimite('203.0.113.7')).toBe('203.0.113.7');
    expect(ipParaLimite('::ffff:203.0.113.7')).toBe('203.0.113.7');
    expect(ipParaLimite('::ffff:cb00:7107')).toBe('203.0.113.7');
  });

  it('agrupa una IPv6 por su /64, se escriba como se escriba', () => {
    const esperada = '2001:db8:0:1::/64';
    for (const ip of ['2001:db8:0:1::1', '2001:db8:0:1:ffff:ffff:ffff:ffff', '2001:0DB8:0000:0001:0:0:0:9', '2001:db8:0:1:aaaa:bbbb:cccc:dddd', '2001:db8:0:1::5%eth0']) {
      expect(ipParaLimite(ip), ip).toBe(esperada);
    }
    expect(ipParaLimite('2001:db8:0:2::1')).toBe('2001:db8:0:2::/64');
    expect(ipParaLimite('::1')).toBe('0:0:0:0::/64');
    expect(ipParaLimite('fe80::1')).toBe('fe80:0:0:0::/64');
  });

  it('lo que no es una IP se deja igual', () => {
    expect(ipParaLimite('')).toBe('');
    expect(ipParaLimite('no-es-ip')).toBe('no-es-ip');
  });
});
