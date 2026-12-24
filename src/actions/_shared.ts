import "server-only";
import { revalidatePath } from "next/cache";
import type { z } from "zod";
import type { BatchItem } from "drizzle-orm/batch";

/**
 * `db.batch()` exige una tupla no vacía. Este alias evita repetir el mismo
 * cast en cada acción cuando el número de escrituras depende de los datos
 * (por ejemplo, un gasto que puede llevar cuotas o no).
 */
export type Batch = [BatchItem<"pg">, ...BatchItem<"pg">[]];

export function asBatch(queries: BatchItem<"pg">[]): Batch {
  return queries as Batch;
}

export type FieldErrors = Record<string, string[]>;

export type ActionResult<T = undefined> =
  | { ok: true; data: T }
  | { ok: false; error: string; fieldErrors?: FieldErrors };

export function ok(): ActionResult<undefined>;
export function ok<T>(data: T): ActionResult<T>;
export function ok<T>(data?: T): ActionResult<T | undefined> {
  return { ok: true, data };
}

export function fail(error: string, fieldErrors?: FieldErrors): ActionResult<never> {
  return { ok: false, error, fieldErrors };
}

/** Convierte los errores de Zod al formato plano que consumen los formularios. */
export function fromZod(error: z.ZodError): ActionResult<never> {
  const fieldErrors: FieldErrors = {};
  for (const issue of error.issues) {
    const key = issue.path.join(".") || "_form";
    (fieldErrors[key] ??= []).push(issue.message);
  }
  const first = error.issues[0]?.message ?? "Revisa los datos";
  return { ok: false, error: first, fieldErrors };
}

/**
 * El driver HTTP de Neon no tiene transacciones interactivas: no se puede leer
 * un id generado y usarlo en la siguiente escritura dentro de la misma
 * transacción. Por eso los ids se generan aquí, en JS, y las escrituras
 * relacionadas se mandan juntas con `db.batch()`, que sí es atómico.
 *
 * Es lo que garantiza que un gasto y sus cuotas entren o fallen juntos: un
 * gasto sin sus cuotas mostraría un monto neto equivocado en el análisis.
 */
export function newId(): string {
  return crypto.randomUUID();
}

/** Normaliza campos de texto opcionales: "" y solo espacios se guardan como NULL. */
export function nullIfEmpty(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

/**
 * Cualquier escritura cambia saldos, análisis y deudas a la vez, porque todo se
 * deriva de las mismas tablas. Revalidar por separado dejaría vistas viejas, así
 * que todas las acciones revalidan el layout completo.
 */
export function revalidateAll(): void {
  revalidatePath("/", "layout");
}

/**
 * ¿El error (o alguno de sus `cause`) menciona `needle`?
 *
 * Drizzle envuelve el error del driver, y el nombre de la restricción violada
 * puede venir en `message`, en `constraint` o en el error interno. Revisar solo
 * el nivel de arriba hace que la traducción falle en silencio según el driver.
 */
export function errorMentions(error: unknown, needle: string): boolean {
  for (let e: unknown = error, depth = 0; e && depth < 4; depth++) {
    const err = e as { message?: unknown; constraint?: unknown; cause?: unknown };
    if (typeof err.message === "string" && err.message.includes(needle)) return true;
    if (typeof err.constraint === "string" && err.constraint.includes(needle)) return true;
    if (typeof e === "string" && e.includes(needle)) return true;
    e = err.cause;
  }
  return false;
}

/**
 * Traduce un error de base de datos a un mensaje para el formulario.
 *
 * `known` mapea el nombre de una restricción a su mensaje. Si ninguna coincide
 * se devuelve `fallback`. Un error que se escapa de una Server Action tumba la
 * página entera («This page couldn't load»), así que se registra en el log y se
 * devuelve siempre como `fail(...)`.
 */
export function failFromDb(
  scope: string,
  error: unknown,
  known: Record<string, string>,
  fallback: string,
): ActionResult<never> {
  for (const [constraint, message] of Object.entries(known)) {
    if (errorMentions(error, constraint)) return fail(message);
  }
  console.error(scope, error);
  return fail(fallback);
}
