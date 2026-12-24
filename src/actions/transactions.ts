"use server";

import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { transactions, transactionSplits } from "@/db/schema";
import { requireUserId } from "@/auth";
import { ensurePeople, personKey } from "@/db/ensure-people";
import { transactionSchema, type TransactionInput } from "@/lib/validation/schemas";
import { getTransactionWithSplits } from "@/lib/queries/transactions";
import { findOwnershipProblem } from "@/lib/queries/ownership";
import {
  buildSplitRows,
  buildTransactionRow,
  newPersonNames,
  splitsOf,
  transactionRefs,
} from "@/lib/transaction-rows";
import {
  asBatch,
  fail,
  failFromDb,
  fromZod,
  newId,
  ok,
  revalidateAll,
  type ActionResult,
} from "./_shared";

const NOT_YOURS = "Ese movimiento no existe o no es tuyo";
const BELONGS_TO_DEBT = "Los movimientos de una deuda se gestionan desde Deudas";

/**
 * Los CHECK del esquema son la última línea de defensa contra un movimiento mal
 * formado; si uno salta, es un bug nuestro, no un dato que la persona pueda
 * arreglar escribiendo distinto.
 */
const CONSTRAINT_MESSAGES = {
  transactions_shape:
    "El movimiento quedó mal formado (cuentas o categoría inconsistentes con el tipo).",
  amount_positive: "El monto debe ser mayor que cero.",
  splits_settled_shape: "Una cuota marcada como pagada necesita cuenta destino y fecha.",
};

export async function saveTransaction(
  input: TransactionInput,
): Promise<ActionResult<{ id: string }>> {
  const userId = await requireUserId();

  const parsed = transactionSchema.safeParse(input);
  if (!parsed.success) return fromZod(parsed.error);
  const data = parsed.data;

  const isEdit = Boolean(data.id);
  const transactionId = data.id ?? newId();

  // Todo lo que el movimiento referencia tiene que ser tuyo: las llaves
  // foráneas solo comprueban que el id exista.
  const problem = await findOwnershipProblem(userId, transactionRefs(data));
  if (problem) return fail(problem);

  if (isEdit) {
    const [existing] = await db
      .select({ id: transactions.id, debtId: transactions.debtId })
      .from(transactions)
      .where(and(eq(transactions.id, transactionId), eq(transactions.userId, userId)))
      .limit(1);
    if (!existing) return fail(NOT_YOURS);
    if (existing.debtId) return fail(BELONGS_TO_DEBT);
  }

  const row = buildTransactionRow(data, { id: transactionId, userId });
  const splits = splitsOf(data);

  try {
    /*
      Las personas escritas al vuelo se crean ANTES del lote atómico a
      propósito: si el gasto luego falla, lo peor que queda es una persona sin
      movimientos, que es inofensivo. Al revés —cuotas apuntando a una persona
      que no existe— sería una violación de la llave foránea.
    */
    const created = await ensurePeople(userId, newPersonNames(splits));
    const splitRows = buildSplitRows(splits, {
      userId,
      transactionId,
      date: data.date,
      newId,
      personIdFor: (split) =>
        split.personId ?? (split.personName ? created.get(personKey(split.personName)) : undefined),
    });
    const insertSplits = splitRows.length ? [db.insert(transactionSplits).values(splitRows)] : [];

    await db.batch(
      isEdit
        ? asBatch([
            db.update(transactions).set(row).where(eq(transactions.id, transactionId)),
            // Las cuotas se reemplazan enteras en vez de reconciliarse una por
            // una: más simple y sin estados intermedios en los que el neto
            // quedaría mal.
            db.delete(transactionSplits).where(eq(transactionSplits.transactionId, transactionId)),
            ...insertSplits,
          ])
        : asBatch([db.insert(transactions).values(row), ...insertSplits]),
    );
  } catch (error) {
    return failFromDb(
      "saveTransaction",
      error,
      CONSTRAINT_MESSAGES,
      "No se pudo guardar el movimiento. Intenta de nuevo.",
    );
  }

  revalidateAll();
  return ok({ id: transactionId });
}

export type EditableTransaction = {
  id: string;
  type: "income" | "expense" | "transfer";
  amount: number;
  date: string;
  description: string;
  fromAccountId: string | null;
  toAccountId: string | null;
  categoryId: string | null;
  splits: {
    personId: string;
    amount: number;
    settled: boolean;
    settledAccountId: string | null;
    settledDate: string | null;
  }[];
};

/**
 * Carga un movimiento con sus cuotas para el formulario de edición.
 *
 * Los pagos y desembolsos de deuda no se editan aquí: pertenecen a una deuda y
 * guardarlos como movimiento suelto rompería el vínculo con ella.
 */
export async function getTransactionForEdit(
  id: string,
): Promise<ActionResult<EditableTransaction>> {
  const userId = await requireUserId();
  const tx = await getTransactionWithSplits(userId, id);
  if (!tx) return fail(NOT_YOURS);
  if (tx.type !== "income" && tx.type !== "expense" && tx.type !== "transfer") {
    return fail(BELONGS_TO_DEBT);
  }

  return ok({
    id: tx.id,
    type: tx.type,
    amount: tx.amount,
    date: tx.date,
    description: tx.description,
    fromAccountId: tx.fromAccountId,
    toAccountId: tx.toAccountId,
    categoryId: tx.categoryId,
    splits: tx.splits.map((s) => ({
      personId: s.personId,
      amount: s.amount,
      settled: s.status === "settled",
      settledAccountId: s.settledAccountId,
      settledDate: s.settledDate,
    })),
  });
}

export async function deleteTransaction(id: string): Promise<ActionResult> {
  const userId = await requireUserId();

  const deleted = await db
    .delete(transactions)
    .where(and(eq(transactions.id, id), eq(transactions.userId, userId)))
    .returning({ id: transactions.id });

  if (deleted.length === 0) return fail(NOT_YOURS);

  revalidateAll();
  return ok();
}
