import "server-only";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { accounts, categories, people, transactions } from "@/db/schema";
import type { CategoryKind } from "@/db/schema";

/**
 * Las referencias que una acción quiere guardar, agrupadas por tabla.
 *
 * Los `null`/`undefined` se ignoran: un campo opcional vacío no es una
 * referencia que verificar.
 */
export type OwnershipRefs = {
  accounts?: (string | null | undefined)[];
  /** Cada categoría con el tipo que debe tener (ingreso o egreso). */
  categories?: { id: string | null | undefined; kind: CategoryKind }[];
  people?: (string | null | undefined)[];
  /** Movimientos que deben ser egresos de la misma persona. */
  expenses?: (string | null | undefined)[];
};

export const OWNERSHIP_MESSAGES = {
  account: "Esa cuenta no existe o no es tuya",
  category: "Esa categoría no existe o no es tuya",
  categoryKind: "La categoría no corresponde al tipo de movimiento",
  person: "Esa persona no existe o no es tuya",
  expense: "Ese gasto no existe o no es tuyo",
} as const;

function present(ids: (string | null | undefined)[] | undefined): string[] {
  return [...new Set((ids ?? []).filter((id): id is string => Boolean(id)))];
}

/**
 * Comprueba que cada id referenciado pertenezca a `userId`.
 *
 * Las llaves foráneas del esquema solo garantizan que el id EXISTA, no que sea
 * tuyo. Las Server Actions son alcanzables por POST directo, así que sin esta
 * comprobación una petición manipulada podría registrar un egreso contra la
 * cuenta de otra persona —y su saldo, que se deriva de los movimientos,
 * cambiaría sin que ella hiciera nada.
 *
 * Devuelve el mensaje del primer problema encontrado, o `null` si todo es
 * tuyo. Se consulta una vez por tabla, no una vez por id.
 */
export async function findOwnershipProblem(
  userId: string,
  refs: OwnershipRefs,
): Promise<string | null> {
  const accountIds = present(refs.accounts);
  if (accountIds.length) {
    const found = await db
      .select({ id: accounts.id })
      .from(accounts)
      .where(and(eq(accounts.userId, userId), inArray(accounts.id, accountIds)));
    if (found.length !== accountIds.length) return OWNERSHIP_MESSAGES.account;
  }

  const categoryRefs = (refs.categories ?? []).filter(
    (c): c is { id: string; kind: CategoryKind } => Boolean(c.id),
  );
  if (categoryRefs.length) {
    const ids = present(categoryRefs.map((c) => c.id));
    const found = await db
      .select({ id: categories.id, kind: categories.kind })
      .from(categories)
      .where(and(eq(categories.userId, userId), inArray(categories.id, ids)));
    if (found.length !== ids.length) return OWNERSHIP_MESSAGES.category;

    const kindById = new Map(found.map((c) => [c.id, c.kind]));
    if (categoryRefs.some((c) => kindById.get(c.id) !== c.kind)) {
      return OWNERSHIP_MESSAGES.categoryKind;
    }
  }

  const personIds = present(refs.people);
  if (personIds.length) {
    const found = await db
      .select({ id: people.id })
      .from(people)
      .where(and(eq(people.userId, userId), inArray(people.id, personIds)));
    if (found.length !== personIds.length) return OWNERSHIP_MESSAGES.person;
  }

  const expenseIds = present(refs.expenses);
  if (expenseIds.length) {
    const found = await db
      .select({ id: transactions.id })
      .from(transactions)
      .where(
        and(
          eq(transactions.userId, userId),
          eq(transactions.type, "expense"),
          inArray(transactions.id, expenseIds),
        ),
      );
    if (found.length !== expenseIds.length) return OWNERSHIP_MESSAGES.expense;
  }

  return null;
}
