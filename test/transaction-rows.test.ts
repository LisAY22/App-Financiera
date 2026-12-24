import { describe, expect, it } from "vitest";
import { transactionSchema, type TransactionOutput } from "@/lib/validation/schemas";
import {
  buildSplitRows,
  buildTransactionRow,
  newPersonNames,
  splitsOf,
  transactionRefs,
} from "@/lib/transaction-rows";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const CAT = "33333333-3333-4333-8333-333333333333";
const ANA = "44444444-4444-4444-8444-444444444444";
const NOW = new Date("2026-03-10T12:00:00Z");
const IDS = { id: "tx-1", userId: "user-1" };

function parse(input: unknown): TransactionOutput {
  return transactionSchema.parse(input);
}

describe("buildTransactionRow", () => {
  it("un ingreso solo tiene cuenta destino", () => {
    const row = buildTransactionRow(
      parse({ type: "income", amount: "100", date: "2026-03-01", toAccountId: A, categoryId: CAT }),
      IDS,
      NOW,
    );
    expect(row).toMatchObject({
      type: "income",
      amount: 10_000,
      fromAccountId: null,
      toAccountId: A,
      categoryId: CAT,
      debtId: null,
      updatedAt: NOW,
    });
  });

  it("un egreso solo tiene cuenta de origen", () => {
    const row = buildTransactionRow(
      parse({ type: "expense", amount: 5, date: "2026-03-01", fromAccountId: A, categoryId: CAT }),
      IDS,
    );
    expect(row).toMatchObject({ type: "expense", fromAccountId: A, toAccountId: null, categoryId: CAT });
  });

  it("una transferencia no tiene categoría", () => {
    const row = buildTransactionRow(
      parse({ type: "transfer", amount: 5, date: "2026-03-01", fromAccountId: A, toAccountId: B }),
      IDS,
    );
    expect(row).toMatchObject({ type: "transfer", fromAccountId: A, toAccountId: B, categoryId: null });
  });

  it("no toca las notas si no vienen, para no borrarlas al editar", () => {
    const row = buildTransactionRow(
      parse({ type: "income", amount: 1, date: "2026-03-01", toAccountId: A, categoryId: CAT }),
      IDS,
    );
    expect(row).not.toHaveProperty("notes");
  });

  it("guarda las notas vacías como NULL", () => {
    const row = buildTransactionRow(
      parse({
        type: "income",
        amount: 1,
        date: "2026-03-01",
        toAccountId: A,
        categoryId: CAT,
        notes: "",
      }),
      IDS,
    );
    expect(row.notes).toBeNull();
  });
});

describe("cuotas", () => {
  const expense = parse({
    type: "expense",
    amount: "1000",
    date: "2026-03-05",
    fromAccountId: A,
    categoryId: CAT,
    splits: [
      { personId: ANA, amount: "200" },
      { personName: "  Luis ", amount: "200", settled: true, settledAccountId: B },
    ],
  });

  it("solo los egresos tienen cuotas", () => {
    expect(splitsOf(expense)).toHaveLength(2);
    expect(
      splitsOf(parse({ type: "transfer", amount: 1, date: "2026-03-01", fromAccountId: A, toAccountId: B })),
    ).toEqual([]);
  });

  it("detecta los nombres escritos al vuelo", () => {
    expect(newPersonNames(splitsOf(expense))).toEqual(["Luis"]);
  });

  it("una cuota cobrada sin fecha toma la del gasto; una pendiente queda limpia", () => {
    let n = 0;
    const rows = buildSplitRows(splitsOf(expense), {
      userId: "user-1",
      transactionId: "tx-1",
      date: "2026-03-05",
      newId: () => `split-${++n}`,
      personIdFor: (s) => s.personId ?? "luis-id",
    });

    expect(rows).toEqual([
      {
        id: "split-1",
        userId: "user-1",
        transactionId: "tx-1",
        personId: ANA,
        amount: 20_000,
        status: "pending",
        settledAccountId: null,
        settledDate: null,
      },
      {
        id: "split-2",
        userId: "user-1",
        transactionId: "tx-1",
        personId: "luis-id",
        amount: 20_000,
        status: "settled",
        settledAccountId: B,
        settledDate: "2026-03-05",
      },
    ]);
  });

  it("descarta la cuota cuya persona no se pudo resolver", () => {
    const rows = buildSplitRows(splitsOf(expense), {
      userId: "u",
      transactionId: "t",
      date: "2026-03-05",
      newId: () => "x",
      personIdFor: (s) => s.personId,
    });
    expect(rows.map((r) => r.personId)).toEqual([ANA]);
  });
});

describe("transactionRefs", () => {
  it("un ingreso pide una categoría de ingreso y su cuenta destino", () => {
    const refs = transactionRefs(
      parse({ type: "income", amount: 1, date: "2026-03-01", toAccountId: A, categoryId: CAT }),
    );
    expect(refs.accounts?.filter(Boolean)).toEqual([A]);
    expect(refs.categories).toEqual([{ id: CAT, kind: "income" }]);
  });

  it("un egreso incluye las cuentas de cobro y las personas de sus cuotas", () => {
    const refs = transactionRefs(
      parse({
        type: "expense",
        amount: 10,
        date: "2026-03-01",
        fromAccountId: A,
        categoryId: CAT,
        splits: [{ personId: ANA, amount: 2, settled: true, settledAccountId: B }],
      }),
    );
    expect(refs.accounts?.filter(Boolean)).toEqual([A, B]);
    expect(refs.categories).toEqual([{ id: CAT, kind: "expense" }]);
    expect(refs.people).toEqual([ANA]);
  });

  it("una transferencia no pide categoría", () => {
    const refs = transactionRefs(
      parse({ type: "transfer", amount: 1, date: "2026-03-01", fromAccountId: A, toAccountId: B }),
    );
    expect(refs.categories).toEqual([]);
    expect(refs.accounts?.filter(Boolean)).toEqual([A, B]);
  });
});
