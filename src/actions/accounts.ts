"use server";

import { and, eq, sql } from "drizzle-orm";
import { db, rawRows } from "@/db";
import { accounts, transactions, transactionSplits } from "@/db/schema";
import { requireUserId } from "@/auth";
import { ensureCategory, INTEREST_CATEGORY } from "@/db/seed-defaults";
import { isMissingEnumValue, withEnumRepair } from "@/db/ensure-enums";
import { accountSchema, recordInterestSchema } from "@/lib/validation/schemas";
import { OWNERSHIP_MESSAGES } from "@/lib/queries/ownership";
import {
  fail,
  failFromDb,
  fromZod,
  newId,
  nullIfEmpty,
  ok,
  revalidateAll,
  type ActionResult,
} from "./_shared";

const NOT_YOURS = OWNERSHIP_MESSAGES.account;

export async function saveAccount(input: unknown): Promise<ActionResult<{ id: string }>> {
  const userId = await requireUserId();

  const parsed = accountSchema.safeParse(input);
  if (!parsed.success) return fromZod(parsed.error);
  const data = parsed.data;

  const values = {
    name: data.name,
    type: data.type,
    institution: nullIfEmpty(data.institution),
    initialBalance: data.initialBalance,
    // El formulario no edita el color: si no viene, se conserva el que había.
    ...(data.color !== undefined ? { color: data.color } : {}),
    interestEnabled: data.interestEnabled,
    // Los campos de interés se limpian cuando el switch está apagado, para que
    // una tasa vieja no reaparezca si alguien lo vuelve a encender.
    interestAnnualRate: data.interestEnabled ? String(data.interestAnnualRate) : null,
    interestCompounding: data.interestEnabled ? (data.interestCompounding ?? null) : null,
    interestStartDate: data.interestEnabled ? (data.interestStartDate ?? null) : null,
  };

  const editingId = data.id;
  const id = editingId ?? newId();

  /** Devuelve cuántas filas tocó: 0 al editar significa que no es tuya. */
  const write = async (): Promise<number> => {
    if (editingId) {
      const updated = await db
        .update(accounts)
        .set(values)
        .where(and(eq(accounts.id, editingId), eq(accounts.userId, userId)))
        .returning({ id: accounts.id });
      return updated.length;
    }
    await db.insert(accounts).values({ ...values, userId, id });
    return 1;
  };

  let written: number;
  try {
    // Base sin la migración de los tipos nuevos (fondo de emergencia, interés
    // simple, capitalización semestral): se agregan y se reintenta.
    written = await withEnumRepair(write);
  } catch (error) {
    if (isMissingEnumValue(error)) {
      console.error("saveAccount", error);
      return fail(
        "La base de datos no está actualizada. Aplica las migraciones (npm run db:push) e intenta de nuevo.",
      );
    }
    return failFromDb(
      "saveAccount",
      error,
      { accounts_rate_range: "La tasa anual debe estar entre 0 y 100 %" },
      "No se pudo guardar la cuenta. Intenta de nuevo.",
    );
  }

  if (written === 0) return fail(NOT_YOURS);
  revalidateAll();
  return ok({ id });
}

/** ¿Algún movimiento o cuota cobrada apunta a esta cuenta? */
async function accountHasHistory(userId: string, accountId: string): Promise<boolean> {
  const [row] = await rawRows<{ used: boolean }>(sql`
    SELECT
      EXISTS (
        SELECT 1 FROM ${transactions} t
        WHERE t.user_id = ${userId}
          AND (t.from_account_id = ${accountId} OR t.to_account_id = ${accountId})
      )
      OR EXISTS (
        SELECT 1 FROM ${transactionSplits} s
        WHERE s.user_id = ${userId} AND s.settled_account_id = ${accountId}
      ) AS used
  `);
  return Boolean(row?.used);
}

/**
 * Archivar en vez de borrar cuando la cuenta ya tiene historial.
 *
 * Borrarla obligaría a borrar o mutilar movimientos pasados, y el análisis de
 * meses anteriores dejaría de cuadrar. Una cuenta archivada desaparece de los
 * selectores pero conserva su historia.
 */
export async function deleteAccount(id: string): Promise<ActionResult> {
  const userId = await requireUserId();
  const mine = and(eq(accounts.id, id), eq(accounts.userId, userId));

  const touched = (await accountHasHistory(userId, id))
    ? await db.update(accounts).set({ archived: true }).where(mine).returning({ id: accounts.id })
    : await db.delete(accounts).where(mine).returning({ id: accounts.id });

  if (touched.length === 0) return fail(NOT_YOURS);
  revalidateAll();
  return ok();
}

export async function unarchiveAccount(id: string): Promise<ActionResult> {
  const userId = await requireUserId();
  const updated = await db
    .update(accounts)
    .set({ archived: false })
    .where(and(eq(accounts.id, id), eq(accounts.userId, userId)))
    .returning({ id: accounts.id });
  if (updated.length === 0) return fail(NOT_YOURS);
  revalidateAll();
  return ok();
}

/**
 * Registra el interés que el banco realmente abonó.
 *
 * La app calcula una proyección, pero NUNCA suma intereses al saldo por su
 * cuenta: si lo hiciera, tu saldo dejaría de cuadrar con el del banco en cuanto
 * el banco pagara una cantidad distinta. Este paso siempre lo confirmas tú.
 */
export async function recordInterest(input: unknown): Promise<ActionResult> {
  const userId = await requireUserId();

  const parsed = recordInterestSchema.safeParse(input);
  if (!parsed.success) return fromZod(parsed.error);
  const { accountId, amount, date } = parsed.data;

  const [account] = await db
    .select({ id: accounts.id, name: accounts.name })
    .from(accounts)
    .where(and(eq(accounts.id, accountId), eq(accounts.userId, userId)))
    .limit(1);
  if (!account) return fail(NOT_YOURS);

  const categoryId = await ensureCategory(userId, INTEREST_CATEGORY, "income");

  await db.insert(transactions).values({
    id: newId(),
    userId,
    type: "income",
    amount,
    date,
    description: `Intereses · ${account.name}`,
    categoryId,
    toAccountId: accountId,
  });

  revalidateAll();
  return ok();
}
