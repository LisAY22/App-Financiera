import { beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, seedUser, USER_ID, type TestDb } from "./helpers/db";
import * as schema from "@/db/schema";

/** Mismo truco que en balances.test.ts: `@/db` apunta a PGlite. */
const holder = vi.hoisted(() => ({
  db: null as unknown as TestDb,
  rawRows: null as unknown as (query: unknown) => Promise<unknown[]>,
}));

vi.mock("@/db", () => ({
  db: new Proxy({} as Record<string | symbol, unknown>, {
    get(_target, prop) {
      const value = (holder.db as unknown as Record<string | symbol, unknown>)[prop];
      return typeof value === "function" ? value.bind(holder.db) : value;
    },
  }),
  rawRows: (query: unknown) => holder.rawRows(query),
  schema,
}));

const { getNetWorth } = await import("@/lib/queries/balances");
const { getAverageMonthlyExpense } = await import("@/lib/queries/analytics");

const IDS = {
  banco: "11111111-1111-4111-8111-111111111111",
  ahorro: "22222222-2222-4222-8222-222222222222",
  emergencia: "33333333-3333-4333-8333-333333333333",
  comida: "44444444-4444-4444-8444-444444444444",
};

beforeAll(async () => {
  const test = await createTestDb();
  holder.db = test.db;
  holder.rawRows = test.rawRows as never;

  await seedUser(test.db);

  await test.db.insert(schema.accounts).values([
    { id: IDS.banco, userId: USER_ID, name: "Banco", type: "bank", initialBalance: 100_000 },
    { id: IDS.ahorro, userId: USER_ID, name: "Ahorro", type: "savings", initialBalance: 50_000 },
    {
      id: IDS.emergencia,
      userId: USER_ID,
      name: "Fondo",
      type: "emergency",
      initialBalance: 300_000,
      interestEnabled: true,
      interestAnnualRate: "0.1000",
      interestCompounding: "simple",
      interestStartDate: "2026-01-01",
    },
  ]);

  await test.db
    .insert(schema.categories)
    .values([{ id: IDS.comida, userId: USER_ID, name: "Comida", kind: "expense" }]);

  await test.db.insert(schema.transactions).values([
    // Enero: 40000 de gasto; febrero: 60000; marzo sin gastos.
    { userId: USER_ID, type: "expense", amount: 40_000, date: "2026-01-10", categoryId: IDS.comida, fromAccountId: IDS.banco },
    { userId: USER_ID, type: "expense", amount: 60_000, date: "2026-02-10", categoryId: IDS.comida, fromAccountId: IDS.banco },
    // Una transferencia del banco al fondo: mueve dinero, no lo crea.
    { userId: USER_ID, type: "transfer", amount: 10_000, date: "2026-02-15", fromAccountId: IDS.banco, toAccountId: IDS.emergencia },
  ]);
});

describe("fondo de emergencia", () => {
  it("queda fuera de lo disponible pero dentro de los activos totales", async () => {
    const { liquid, savings, emergency, assets, net } = await getNetWorth(USER_ID);

    // 100000 − 40000 − 60000 − 10000 transferidos al fondo
    expect(liquid).toBe(-10_000);
    expect(savings).toBe(50_000);
    expect(emergency).toBe(310_000);
    expect(assets).toBe(liquid + savings + emergency);
    expect(net).toBe(assets);
  });

  it("el gasto mensual promedio ignora los meses sin gastos", async () => {
    const avg = await getAverageMonthlyExpense(USER_ID, {
      from: "2026-01-01",
      to: "2026-03-31",
    });
    // (40000 + 60000) / 2 meses con gasto; marzo vacío no hunde el promedio.
    expect(avg).toBe(50_000);
  });

  it("devuelve null si no hay gastos en el rango", async () => {
    const avg = await getAverageMonthlyExpense(USER_ID, {
      from: "2025-01-01",
      to: "2025-03-31",
    });
    expect(avg).toBeNull();
  });
});
