import "server-only";
import { sql } from "drizzle-orm";
import { db } from "@/db";

/**
 * Valores de enum que se agregaron después del esquema inicial, con la
 * sentencia idempotente que los crea (las mismas de las migraciones 0001 y
 * 0002).
 *
 * Si el código se despliega antes de aplicar la migración, Postgres rechaza
 * cualquier escritura con esos valores («invalid input value for enum») y la
 * acción revienta la página entera. Con esta lista la app se repara sola la
 * primera vez que lo necesita.
 */
const LATE_ENUM_VALUES = [
  sql.raw(`ALTER TYPE "public"."account_type" ADD VALUE IF NOT EXISTS 'emergency'`),
  sql.raw(`ALTER TYPE "public"."compounding" ADD VALUE IF NOT EXISTS 'simple'`),
  sql.raw(
    `ALTER TYPE "public"."compounding" ADD VALUE IF NOT EXISTS 'semiannual' BEFORE 'annual'`,
  ),
];

export async function ensureEnumValues(): Promise<void> {
  // Cada sentencia va sola: `ALTER TYPE ... ADD VALUE` no puede usarse en la
  // misma transacción que agrega el valor, y el driver HTTP de Neon ya manda
  // cada consulta en su propia transacción.
  for (const statement of LATE_ENUM_VALUES) {
    await db.execute(statement);
  }
}

/** Código de Postgres para «invalid input value for enum …» (invalid_text_representation). */
export function isMissingEnumValue(error: unknown): boolean {
  // Drizzle envuelve el error del driver en `cause`; se revisan ambos niveles.
  for (let e: unknown = error, depth = 0; e && depth < 3; depth++) {
    const err = e as { code?: string; message?: string; cause?: unknown };
    if (err.code === "22P02" && /enum/i.test(err.message ?? "")) return true;
    if (/invalid input value for enum/i.test(err.message ?? "")) return true;
    e = err.cause;
  }
  return false;
}

/**
 * Ejecuta `write` y, si la base rechaza un valor de enum que todavía no tiene,
 * agrega los valores tardíos y reintenta una sola vez.
 *
 * Cualquier otro error —o un segundo fallo tras la reparación— se propaga tal
 * cual para que la acción lo traduzca a un mensaje.
 */
export async function withEnumRepair<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (!isMissingEnumValue(error)) throw error;
    await ensureEnumValues();
    return write();
  }
}
