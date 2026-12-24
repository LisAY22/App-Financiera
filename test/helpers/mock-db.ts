import * as schema from "@/db/schema";
import { createTestDb, type TestDb } from "./db";

/**
 * Sustituto de `@/db` para los tests.
 *
 * Los módulos de la app importan `db` desde "@/db", que exige DATABASE_URL y
 * habla con Neon. Cada archivo de test lo redirige a PGlite así:
 *
 * ```ts
 * vi.mock("@/db", async () => (await import("./helpers/mock-db")).dbModule);
 * const { db } = await installTestDb();
 * ```
 *
 * `vi.mock` se eleva al inicio del archivo, y la fábrica importa este mismo
 * módulo, así que `installTestDb()` y el `db` que ven los módulos de la app
 * comparten estado.
 */

type TestContext = Awaited<ReturnType<typeof createTestDb>>;

let current: TestContext | null = null;

function active(): TestContext {
  if (!current) throw new Error("Llama a installTestDb() en beforeAll antes de usar la base");
  return current;
}

/**
 * `db.batch()` es exclusivo del driver HTTP de Neon. Aquí se emula con una
 * transacción explícita sobre la única conexión de PGlite, de modo que los
 * tests también verifican que las escrituras de un lote entran o fallan
 * juntas.
 */
async function batch(queries: PromiseLike<unknown>[]): Promise<unknown[]> {
  const { client } = active();
  await client.exec("BEGIN");
  try {
    const results: unknown[] = [];
    for (const query of queries) results.push(await query);
    await client.exec("COMMIT");
    return results;
  } catch (error) {
    await client.exec("ROLLBACK");
    throw error;
  }
}

const dbProxy = new Proxy({} as Record<string | symbol, unknown>, {
  get(_target, prop) {
    if (prop === "batch") return batch;
    const target = active().db as unknown as Record<string | symbol, unknown>;
    const value = target[prop];
    return typeof value === "function" ? value.bind(target) : value;
  },
});

export const dbModule = {
  db: dbProxy,
  rawRows: (query: Parameters<TestContext["rawRows"]>[0]) => active().rawRows(query),
  schema,
};

/** Crea una base nueva con todas las migraciones y la deja activa. */
export async function installTestDb(): Promise<TestContext & { db: TestDb }> {
  current = await createTestDb();
  return current;
}
