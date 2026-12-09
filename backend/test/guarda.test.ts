import { describe, expect, it } from 'vitest';
import { asegurarSuperLocal } from './global.js';

describe('asegurarSuperLocal', () => {
  it.each([
    'postgres://super:x@127.0.0.1:5433/postgres',
    'postgres://super:x@localhost:5433/postgres',
    'postgres://super:x@[::1]:5433/postgres',
  ])('acepta %s', (url) => {
    expect(() => asegurarSuperLocal(url)).not.toThrow();
  });

  it.each([
    'postgres://super:x@127.0.0.1:5432/postgres?host=db.ejemplo.com',
    'postgres://super:x@127.0.0.1:5432/postgres?hostaddr=10.0.0.1',
    'postgres://super:x@db.ejemplo.com:5432/postgres',
  ])('rechaza %s', (url) => {
    expect(() => asegurarSuperLocal(url)).toThrow(/127\.0\.0\.1/);
  });
});
