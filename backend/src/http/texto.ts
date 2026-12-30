import { z } from 'zod';

/** La base no guarda el carácter nulo ni un sustituto suelto (medio emoji), que además rompería una firma. */
export const guardable = (t: string): boolean => !t.includes('\0') && !/\p{Cs}/u.test(t);

/** Texto que llega en un cuerpo: tamaño máximo y solo lo que la base puede guardar. */
export const texto = (max: number) => z.string().max(max).refine(guardable);
