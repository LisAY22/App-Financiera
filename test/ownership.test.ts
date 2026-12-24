import { beforeAll, describe, expect, it, vi } from "vitest";
import * as schema from "@/db/schema";
import { OTHER_USER_ID, seedOtherUser, seedUser, USER_ID, type TestDb } from "./helpers/db";
import { installTestDb } from "./helpers/mock-db";

vi.mock("@/db", async () => (await import("./helpers/mock-db")).dbModule);

const { findOwnershipProblem, OWNERSHIP_MESSAGES } = await import("@/lib/queries/ownership");
const { ensurePeople, ensurePerson, personKey } = await import("@/db/ensure-people");

const ID = {
  cuenta: "11111111-1111-4111-8111-111111111111",
  cuentaAjena: "22222222-2222-4222-8222-222222222222",
  gasto: "33333333-3333-4333-8333-333333333333",
  ingreso: "44444444-4444-4444-8444-444444444444",
  comida: "55555555-5555-4555-8555-555555555555",
  salario: "66666666-6666-4666-8666-666666666666",
  inexistente: "99999999-9999-4999-8999-999999999999",
};

let db: TestDb;

beforeAll(async () => {
  db = (await installTestDb()).db;
  await seedUser(db);
  await seedOtherUser(db);
  await db.insert(schema.accounts).values([
    { id: ID.cuenta, userId: USER_ID, name: "Mía", type: "bank" },
    { id: ID.cuentaAjena, userId: OTHER_USER_ID, name: "Ajena", type: "bank" },
  ]);
  await db.insert(schema.categories).values([
    { id: ID.comida, userId: USER_ID, name: "Comida", kind: "expense" },
    { id: ID.salario, userId: USER_ID, name: "Salario", kind: "income" },
  ]);
  await db.insert(schema.transactions).values([
    { id: ID.gasto, userId: USER_ID, type: "expense", amount: 100, date: "2026-01-01", categoryId: ID.comida, fromAccountId: ID.cuenta },
    { id: ID.ingreso, userId: USER_ID, type: "income", amount: 100, date: "2026-01-01", categoryId: ID.salario, toAccountId: ID.cuenta },
  ]);
});

describe("findOwnershipProblem", () => {
  it("acepta referencias propias, repetidas o vacías", async () => {
    expect(
      await findOwnershipProblem(USER_ID, {
        accounts: [ID.cuenta, ID.cuenta, null, undefined],
        categories: [{ id: ID.comida, kind: "expense" }, { id: null, kind: "income" }],
        expenses: [ID.gasto],
      }),
    ).toBeNull();
    expect(await findOwnershipProblem(USER_ID, {})).toBeNull();
  });

  it("detecta cuentas ajenas o inexistentes", async () => {
    expect(await findOwnershipProblem(USER_ID, { accounts: [ID.cuenta, ID.cuentaAjena] })).toBe(
      OWNERSHIP_MESSAGES.account,
    );
    expect(await findOwnershipProblem(USER_ID, { accounts: [ID.inexistente] })).toBe(
      OWNERSHIP_MESSAGES.account,
    );
  });

  it("detecta una categoría del tipo equivocado", async () => {
    expect(await findOwnershipProblem(USER_ID, { categories: [{ id: ID.comida, kind: "income" }] })).toBe(
      OWNERSHIP_MESSAGES.categoryKind,
    );
  });

  it("solo acepta egresos como gasto de origen", async () => {
    expect(await findOwnershipProblem(USER_ID, { expenses: [ID.ingreso] })).toBe(
      OWNERSHIP_MESSAGES.expense,
    );
    expect(await findOwnershipProblem(OTHER_USER_ID, { expenses: [ID.gasto] })).toBe(
      OWNERSHIP_MESSAGES.expense,
    );
  });
});

describe("ensurePeople", () => {
  it("agrupa nombres que solo difieren en mayúsculas o espacios", async () => {
    const ids = await ensurePeople(USER_ID, ["Ana", " ana ", "ANA", "Luis", ""]);
    expect(ids.size).toBe(2);
    const rows = await db.select().from(schema.people);
    expect(rows.filter((p) => p.userId === USER_ID).map((p) => p.name).sort()).toEqual(["Ana", "Luis"]);
  });

  it("reutiliza a la persona existente", async () => {
    const before = (await ensurePeople(USER_ID, ["Ana"])).get(personKey("Ana"));
    expect(await ensurePerson(USER_ID, "aNa")).toBe(before);
  });

  it("las personas de cada usuario son independientes", async () => {
    const mine = await ensurePerson(USER_ID, "Ana");
    const theirs = await ensurePerson(OTHER_USER_ID, "Ana");
    expect(theirs).not.toBe(mine);
  });
});
