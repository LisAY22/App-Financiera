import "server-only";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";

/** Clave de comparación: «Ana», «ana» y « ANA » son la misma persona. */
export function personKey(name: string): string {
  return name.trim().toLowerCase();
}

/**
 * Devuelve el id de cada nombre, creando a las personas que todavía no existen.
 *
 * El resultado está indexado por `personKey(nombre)`. La comparación ignora
 * mayúsculas y espacios para no terminar con «Ana» y «ana» como dos personas
 * con deudas separadas.
 *
 * Dos peticiones simultáneas pueden intentar crear a la misma persona: el
 * índice único `(user_id, name)` hace que una gane, `onConflictDoNothing`
 * absorbe a la otra, y la segunda lectura recupera el id que sí quedó en la
 * base. Nunca se devuelve un id que no se haya insertado de verdad —eso haría
 * fallar la llave foránea del gasto o la deuda que lo usa.
 */
export async function ensurePeople(
  userId: string,
  names: string[],
): Promise<Map<string, string>> {
  const wanted = new Map<string, string>();
  for (const name of names) {
    const trimmed = name.trim();
    if (trimmed && !wanted.has(personKey(trimmed))) wanted.set(personKey(trimmed), trimmed);
  }

  const ids = new Map<string, string>();
  if (wanted.size === 0) return ids;

  const existing = await db
    .select({ id: people.id, name: people.name })
    .from(people)
    .where(eq(people.userId, userId));
  for (const person of existing) {
    const key = personKey(person.name);
    if (wanted.has(key) && !ids.has(key)) ids.set(key, person.id);
  }

  const missing = [...wanted].filter(([key]) => !ids.has(key)).map(([, name]) => name);
  if (missing.length === 0) return ids;

  const created = await db
    .insert(people)
    .values(missing.map((name) => ({ userId, name })))
    .onConflictDoNothing()
    .returning({ id: people.id, name: people.name });
  for (const person of created) ids.set(personKey(person.name), person.id);

  const raced = missing.filter((name) => !ids.has(personKey(name)));
  if (raced.length) {
    const found = await db
      .select({ id: people.id, name: people.name })
      .from(people)
      .where(and(eq(people.userId, userId), inArray(people.name, raced)));
    for (const person of found) ids.set(personKey(person.name), person.id);
  }

  return ids;
}

/** Atajo para un solo nombre. Lanza si no se pudo crear ni encontrar. */
export async function ensurePerson(userId: string, name: string): Promise<string> {
  const id = (await ensurePeople(userId, [name])).get(personKey(name));
  if (!id) throw new Error(`No se pudo registrar a "${name.trim()}"`);
  return id;
}
