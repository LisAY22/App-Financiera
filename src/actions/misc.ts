"use server";

import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  categories,
  people,
  transactions,
  transactionSplits,
  userSettings,
} from "@/db/schema";
import { requireUserId } from "@/auth";
import {
  categorySchema,
  personSchema,
  settingsSchema,
  settleSplitSchema,
} from "@/lib/validation/schemas";
import { findOwnershipProblem, OWNERSHIP_MESSAGES } from "@/lib/queries/ownership";
import { fail, failFromDb, fromZod, newId, ok, revalidateAll, type ActionResult } from "./_shared";

const SPLIT_NOT_YOURS = "Esa cuota no existe o no es tuya";

/* ------------------------------------------------------------------ *
 * Categorías
 * ------------------------------------------------------------------ */

export async function saveCategory(input: unknown): Promise<ActionResult<{ id: string }>> {
  const userId = await requireUserId();

  const parsed = categorySchema.safeParse(input);
  if (!parsed.success) return fromZod(parsed.error);
  const data = parsed.data;

  const values = {
    userId,
    name: data.name,
    kind: data.kind,
    color: data.color ?? null,
    icon: data.icon ?? null,
  };

  try {
    if (data.id) {
      const updated = await db
        .update(categories)
        .set(values)
        .where(and(eq(categories.id, data.id), eq(categories.userId, userId)))
        .returning({ id: categories.id });
      if (updated.length === 0) return fail("Esa categoría no existe o no es tuya");
      revalidateAll();
      return ok({ id: data.id });
    }

    const id = newId();
    await db.insert(categories).values({ ...values, id });
    revalidateAll();
    return ok({ id });
  } catch (error) {
    const kind = data.kind === "income" ? "ingreso" : "egreso";
    return failFromDb(
      "saveCategory",
      error,
      { categories_user_name_kind_idx: `Ya tienes una categoría de ${kind} llamada "${data.name}"` },
      "No se pudo guardar la categoría. Intenta de nuevo.",
    );
  }
}

/**
 * Archiva si la categoría ya tiene movimientos, borra si no.
 *
 * Borrar una categoría en uso reescribiría el pasado: los gastos de meses
 * anteriores quedarían sin clasificar y el análisis histórico cambiaría solo.
 */
export async function deleteCategory(id: string): Promise<ActionResult> {
  const userId = await requireUserId();

  const [{ count }] = await db
    .select({ count: sql<number>`COUNT(*)`.mapWith(Number) })
    .from(transactions)
    .where(and(eq(transactions.userId, userId), eq(transactions.categoryId, id)));

  const mine = and(eq(categories.id, id), eq(categories.userId, userId));
  const touched =
    count > 0
      ? await db.update(categories).set({ archived: true }).where(mine).returning({ id: categories.id })
      : await db.delete(categories).where(mine).returning({ id: categories.id });
  if (touched.length === 0) return fail(OWNERSHIP_MESSAGES.category);

  revalidateAll();
  return ok();
}

/* ------------------------------------------------------------------ *
 * Personas
 * ------------------------------------------------------------------ */

export async function savePerson(input: unknown): Promise<ActionResult<{ id: string }>> {
  const userId = await requireUserId();

  const parsed = personSchema.safeParse(input);
  if (!parsed.success) return fromZod(parsed.error);
  const data = parsed.data;

  const values = { name: data.name, color: data.color ?? null };

  try {
    if (data.id) {
      const updated = await db
        .update(people)
        .set(values)
        .where(and(eq(people.id, data.id), eq(people.userId, userId)))
        .returning({ id: people.id });
      if (updated.length === 0) return fail(OWNERSHIP_MESSAGES.person);
      revalidateAll();
      return ok({ id: data.id });
    }

    const id = newId();
    await db.insert(people).values({ ...values, id, userId });
    revalidateAll();
    return ok({ id });
  } catch (error) {
    return failFromDb(
      "savePerson",
      error,
      { people_user_name_idx: `Ya tienes a alguien llamado "${data.name}"` },
      "No se pudo guardar a la persona. Intenta de nuevo.",
    );
  }
}

/* ------------------------------------------------------------------ *
 * Cuotas por cobrar
 * ------------------------------------------------------------------ */

/**
 * Marca una cuota como cobrada.
 *
 * El dinero entra a la cuenta que elijas, así que el saldo sube. El análisis
 * NO cambia: ese gasto ya contaba neto desde que lo registraste, y esa es
 * exactamente la propiedad que evita que tus gráficas se muevan solas.
 */
export async function settleSplit(input: unknown): Promise<ActionResult> {
  const userId = await requireUserId();

  const parsed = settleSplitSchema.safeParse(input);
  if (!parsed.success) return fromZod(parsed.error);
  const data = parsed.data;

  const problem = await findOwnershipProblem(userId, { accounts: [data.settledAccountId] });
  if (problem) return fail(problem);

  const updated = await db
    .update(transactionSplits)
    .set({
      status: "settled",
      settledAccountId: data.settledAccountId,
      settledDate: data.settledDate,
    })
    .where(
      and(eq(transactionSplits.id, data.splitId), eq(transactionSplits.userId, userId)),
    )
    .returning({ id: transactionSplits.id });

  if (updated.length === 0) return fail(SPLIT_NOT_YOURS);

  revalidateAll();
  return ok();
}

/** Deshace el cobro, por si lo marcaste por error. */
export async function unsettleSplit(splitId: string): Promise<ActionResult> {
  const userId = await requireUserId();

  const updated = await db
    .update(transactionSplits)
    .set({ status: "pending", settledAccountId: null, settledDate: null })
    .where(and(eq(transactionSplits.id, splitId), eq(transactionSplits.userId, userId)))
    .returning({ id: transactionSplits.id });
  if (updated.length === 0) return fail(SPLIT_NOT_YOURS);

  revalidateAll();
  return ok();
}

/* ------------------------------------------------------------------ *
 * Configuración
 * ------------------------------------------------------------------ */

export async function saveSettings(input: unknown): Promise<ActionResult> {
  const userId = await requireUserId();

  const parsed = settingsSchema.safeParse(input);
  if (!parsed.success) return fromZod(parsed.error);
  const data = parsed.data;

  const values = { currency: data.currency.toUpperCase(), locale: data.locale };
  await db
    .insert(userSettings)
    .values({ userId, ...values })
    .onConflictDoUpdate({ target: userSettings.userId, set: values });

  revalidateAll();
  return ok();
}
