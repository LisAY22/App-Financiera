import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import * as schema from "@/db/schema";
import { OTHER_USER_ID, seedOtherUser, seedUser, USER_ID, type TestDb } from "./helpers/db";
import { installTestDb } from "./helpers/mock-db";

/**
 * Las Server Actions de punta a punta: validación, pertenencia, escritura en
 * Postgres real y traducción de errores.
 *
 * `@/auth` se sustituye para elegir quién "inició sesión" en cada prueba, y
 * `next/cache` porque `revalidatePath` solo existe dentro de una petición de
 * Next.
 */
const session = vi.hoisted(() => ({ userId: "user-test" }));

vi.mock("@/db", async () => (await import("./helpers/mock-db")).dbModule);
vi.mock("@/auth", () => ({ requireUserId: async () => session.userId }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const { saveTransaction, deleteTransaction, getTransactionForEdit } = await import(
  "@/actions/transactions"
);
const { saveAccount, deleteAccount, unarchiveAccount, recordInterest } = await import(
  "@/actions/accounts"
);
const { saveDebt, payDebt, linkOriginExpense, deleteDebt } = await import("@/actions/debts");
const { saveCategory, deleteCategory, savePerson, settleSplit, unsettleSplit, saveSettings } =
  await import("@/actions/misc");
const { getAccountsWithBalances } = await import("@/lib/queries/balances");

const ID = {
  banco: "11111111-1111-4111-8111-111111111111",
  efectivo: "22222222-2222-4222-8222-222222222222",
  comida: "33333333-3333-4333-8333-333333333333",
  salario: "44444444-4444-4444-8444-444444444444",
  ana: "55555555-5555-4555-8555-555555555555",
  // De la otra persona
  bancoAjeno: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  comidaAjena: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  personaAjena: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
};

let db: TestDb;

async function balanceOf(accountId: string, userId = USER_ID) {
  const all = await getAccountsWithBalances(userId, { includeArchived: true });
  return all.find((a) => a.id === accountId)?.balance;
}

beforeAll(async () => {
  db = (await installTestDb()).db;
  await seedUser(db);
  await seedOtherUser(db);

  await db.insert(schema.accounts).values([
    { id: ID.banco, userId: USER_ID, name: "Banco", type: "bank", initialBalance: 100_000 },
    { id: ID.efectivo, userId: USER_ID, name: "Efectivo", type: "cash", initialBalance: 0 },
    { id: ID.bancoAjeno, userId: OTHER_USER_ID, name: "Ajeno", type: "bank", initialBalance: 500_000 },
  ]);
  await db.insert(schema.categories).values([
    { id: ID.comida, userId: USER_ID, name: "Comida", kind: "expense" },
    { id: ID.salario, userId: USER_ID, name: "Salario", kind: "income" },
    { id: ID.comidaAjena, userId: OTHER_USER_ID, name: "Comida", kind: "expense" },
  ]);
  await db.insert(schema.people).values([
    { id: ID.ana, userId: USER_ID, name: "Ana" },
    { id: ID.personaAjena, userId: OTHER_USER_ID, name: "Ana" },
  ]);
});

beforeEach(() => {
  session.userId = USER_ID;
});

describe("saveTransaction", () => {
  it("guarda un gasto con cuotas y crea a las personas nuevas una sola vez", async () => {
    const result = await saveTransaction({
      type: "expense",
      amount: "900",
      date: "2026-03-05",
      description: "Cena",
      fromAccountId: ID.banco,
      categoryId: ID.comida,
      splits: [
        { personId: ID.ana, amount: "300" },
        { personName: "Luis", amount: "300" },
      ],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const splits = await db
      .select()
      .from(schema.transactionSplits)
      .where(eq(schema.transactionSplits.transactionId, result.data.id));
    expect(splits).toHaveLength(2);

    // «luis» en minúsculas reutiliza a la persona creada antes.
    const again = await saveTransaction({
      type: "expense",
      amount: "100",
      date: "2026-03-06",
      fromAccountId: ID.banco,
      categoryId: ID.comida,
      splits: [{ personName: "luis", amount: "50" }],
    });
    expect(again.ok).toBe(true);
    const luises = await db
      .select()
      .from(schema.people)
      .where(and(eq(schema.people.userId, USER_ID), eq(schema.people.name, "Luis")));
    expect(luises).toHaveLength(1);
  });

  it("rechaza una cuenta de otra persona y no le cambia el saldo", async () => {
    const before = await balanceOf(ID.bancoAjeno, OTHER_USER_ID);
    const result = await saveTransaction({
      type: "expense",
      amount: "1000",
      date: "2026-03-05",
      fromAccountId: ID.bancoAjeno,
      categoryId: ID.comida,
    });
    expect(result).toMatchObject({ ok: false, error: "Esa cuenta no existe o no es tuya" });
    expect(await balanceOf(ID.bancoAjeno, OTHER_USER_ID)).toBe(before);
  });

  it("rechaza categorías y personas ajenas", async () => {
    const cat = await saveTransaction({
      type: "expense",
      amount: "10",
      date: "2026-03-05",
      fromAccountId: ID.banco,
      categoryId: ID.comidaAjena,
    });
    expect(cat).toMatchObject({ ok: false, error: "Esa categoría no existe o no es tuya" });

    const person = await saveTransaction({
      type: "expense",
      amount: "10",
      date: "2026-03-05",
      fromAccountId: ID.banco,
      categoryId: ID.comida,
      splits: [{ personId: ID.personaAjena, amount: "5" }],
    });
    expect(person).toMatchObject({ ok: false, error: "Esa persona no existe o no es tuya" });
  });

  it("rechaza un ingreso clasificado con una categoría de gastos", async () => {
    const result = await saveTransaction({
      type: "income",
      amount: "10",
      date: "2026-03-05",
      toAccountId: ID.banco,
      categoryId: ID.comida,
    });
    expect(result).toMatchObject({
      ok: false,
      error: "La categoría no corresponde al tipo de movimiento",
    });
  });

  it("al editar reemplaza las cuotas y conserva las notas", async () => {
    const created = await saveTransaction({
      type: "expense",
      amount: "500",
      date: "2026-03-07",
      fromAccountId: ID.banco,
      categoryId: ID.comida,
      notes: "factura 123",
      splits: [{ personId: ID.ana, amount: "100" }],
    });
    if (!created.ok) throw new Error(created.error);
    const id = created.data.id;

    const loaded = await getTransactionForEdit(id);
    if (!loaded.ok) throw new Error(loaded.error);
    expect(loaded.data.splits).toHaveLength(1);

    // El formulario no envía `notes`.
    const edited = await saveTransaction({
      id,
      type: "expense",
      amount: "600",
      date: "2026-03-07",
      fromAccountId: ID.banco,
      categoryId: ID.comida,
      splits: [],
    });
    expect(edited.ok).toBe(true);

    const [row] = await db.select().from(schema.transactions).where(eq(schema.transactions.id, id));
    expect(row.amount).toBe(60_000);
    expect(row.notes).toBe("factura 123");
    const splits = await db
      .select()
      .from(schema.transactionSplits)
      .where(eq(schema.transactionSplits.transactionId, id));
    expect(splits).toHaveLength(0);
  });

  it("no deja que otra persona edite ni borre tu movimiento", async () => {
    const created = await saveTransaction({
      type: "income",
      amount: "50",
      date: "2026-03-08",
      toAccountId: ID.banco,
      categoryId: ID.salario,
    });
    if (!created.ok) throw new Error(created.error);

    session.userId = OTHER_USER_ID;
    expect(await deleteTransaction(created.data.id)).toMatchObject({
      ok: false,
      error: "Ese movimiento no existe o no es tuyo",
    });
    expect((await getTransactionForEdit(created.data.id)).ok).toBe(false);
  });

  it("devuelve un error de validación en vez de lanzar", async () => {
    const result = await saveTransaction({
      type: "transfer",
      amount: "10",
      date: "2026-03-05",
      fromAccountId: ID.banco,
      toAccountId: ID.banco,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.fieldErrors?.toAccountId).toBeDefined();
  });
});

describe("cuentas", () => {
  it("borra una cuenta sin historial y archiva una con historial", async () => {
    const empty = await saveAccount({ name: "Vacía", type: "cash", initialBalance: "0" });
    const used = await saveAccount({ name: "Usada", type: "cash", initialBalance: "0" });
    if (!empty.ok || !used.ok) throw new Error("no se crearon");

    await saveTransaction({
      type: "income",
      amount: "10",
      date: "2026-03-01",
      toAccountId: used.data.id,
      categoryId: ID.salario,
    });

    expect((await deleteAccount(empty.data.id)).ok).toBe(true);
    expect((await deleteAccount(used.data.id)).ok).toBe(true);

    const rows = await db.select().from(schema.accounts).where(eq(schema.accounts.userId, USER_ID));
    expect(rows.find((a) => a.id === empty.data.id)).toBeUndefined();
    expect(rows.find((a) => a.id === used.data.id)?.archived).toBe(true);

    expect((await unarchiveAccount(used.data.id)).ok).toBe(true);
  });

  it("no deja borrar, archivar ni editar la cuenta de otra persona", async () => {
    expect((await deleteAccount(ID.bancoAjeno)).ok).toBe(false);
    expect((await unarchiveAccount(ID.bancoAjeno)).ok).toBe(false);
    expect(
      (await saveAccount({ id: ID.bancoAjeno, name: "Mía", type: "bank", initialBalance: "0" })).ok,
    ).toBe(false);
  });

  it("registra el interés abonado como ingreso en la categoría reservada", async () => {
    const before = (await balanceOf(ID.efectivo)) ?? 0;
    const result = await recordInterest({ accountId: ID.efectivo, amount: "12.5", date: "2026-03-31" });
    expect(result.ok).toBe(true);
    expect(await balanceOf(ID.efectivo)).toBe(before + 1_250);
  });
});

describe("deudas", () => {
  it("un préstamo en efectivo suma al saldo y vincula al acreedor existente", async () => {
    const before = (await balanceOf(ID.banco)) ?? 0;
    const result = await saveDebt({
      description: "Préstamo",
      creditorName: "ana",
      originalAmount: "1000",
      startDate: "2026-03-01",
      origin: "cash_loan",
      disbursementAccountId: ID.banco,
    });
    if (!result.ok) throw new Error(result.error);
    expect(await balanceOf(ID.banco)).toBe(before + 100_000);

    const [debt] = await db.select().from(schema.debts).where(eq(schema.debts.id, result.data.id));
    // «ana» en minúsculas es Ana, no una persona nueva.
    expect(debt.creditorPersonId).toBe(ID.ana);
    expect(debt.countsAsExpense).toBe(false);

    const paid = await payDebt({
      debtId: result.data.id,
      amount: "100",
      fromAccountId: ID.banco,
      date: "2026-03-15",
    });
    expect(paid.ok).toBe(true);
    expect(await balanceOf(ID.banco)).toBe(before + 90_000);

    expect((await deleteDebt(result.data.id)).ok).toBe(true);
    // Los movimientos de la deuda caen con ella.
    expect(await balanceOf(ID.banco)).toBe(before);
  });

  it("no acepta cuentas ni acreedores de otra persona", async () => {
    const debt = await saveDebt({
      description: "X",
      creditorName: "Ana",
      creditorPersonId: ID.personaAjena,
      originalAmount: "10",
      startDate: "2026-03-01",
      origin: "purchase_untracked",
    });
    expect(debt).toMatchObject({ ok: false, error: "Esa persona no existe o no es tuya" });

    const mine = await saveDebt({
      description: "Y",
      creditorName: "Marta",
      originalAmount: "10",
      startDate: "2026-03-01",
      origin: "purchase_untracked",
    });
    if (!mine.ok) throw new Error(mine.error);
    const paid = await payDebt({
      debtId: mine.data.id,
      amount: "1",
      fromAccountId: ID.bancoAjeno,
      date: "2026-03-02",
    });
    expect(paid).toMatchObject({ ok: false, error: "Esa cuenta no existe o no es tuya" });
  });

  it("solo vincula como origen un egreso propio", async () => {
    const debt = await saveDebt({
      description: "Tele",
      creditorName: "Tienda",
      originalAmount: "300",
      startDate: "2026-03-01",
      origin: "purchase_untracked",
    });
    const income = await saveTransaction({
      type: "income",
      amount: "300",
      date: "2026-03-01",
      toAccountId: ID.banco,
      categoryId: ID.salario,
    });
    const expense = await saveTransaction({
      type: "expense",
      amount: "300",
      date: "2026-03-01",
      fromAccountId: ID.banco,
      categoryId: ID.comida,
    });
    if (!debt.ok || !income.ok || !expense.ok) throw new Error("setup");

    expect(await linkOriginExpense(debt.data.id, income.data.id)).toMatchObject({
      ok: false,
      error: "Ese gasto no existe o no es tuyo",
    });
    expect((await linkOriginExpense(debt.data.id, expense.data.id)).ok).toBe(true);

    const [row] = await db.select().from(schema.debts).where(eq(schema.debts.id, debt.data.id));
    expect(row.origin).toBe("purchase_tracked");
    expect(row.countsAsExpense).toBe(false);
  });
});

describe("categorías, personas, cuotas y configuración", () => {
  it("un nombre de categoría repetido devuelve un mensaje, no tumba la página", async () => {
    const result = await saveCategory({ name: "Comida", kind: "expense" });
    expect(result).toMatchObject({
      ok: false,
      error: 'Ya tienes una categoría de egreso llamada "Comida"',
    });
  });

  it("una persona repetida devuelve un mensaje, no tumba la página", async () => {
    const result = await savePerson({ name: "Ana" });
    expect(result).toMatchObject({ ok: false, error: 'Ya tienes a alguien llamado "Ana"' });
  });

  it("archiva la categoría en uso y avisa si no es tuya", async () => {
    expect((await deleteCategory(ID.comida)).ok).toBe(true);
    const [row] = await db.select().from(schema.categories).where(eq(schema.categories.id, ID.comida));
    expect(row.archived).toBe(true);
    await db.update(schema.categories).set({ archived: false }).where(eq(schema.categories.id, ID.comida));

    expect((await deleteCategory(ID.comidaAjena)).ok).toBe(false);
  });

  it("cobra y descobra una cuota, solo hacia cuentas propias", async () => {
    const created = await saveTransaction({
      type: "expense",
      amount: "200",
      date: "2026-03-10",
      fromAccountId: ID.banco,
      categoryId: ID.comida,
      splits: [{ personId: ID.ana, amount: "100" }],
    });
    if (!created.ok) throw new Error(created.error);
    const [split] = await db
      .select()
      .from(schema.transactionSplits)
      .where(eq(schema.transactionSplits.transactionId, created.data.id));

    const foreign = await settleSplit({
      splitId: split.id,
      settledAccountId: ID.bancoAjeno,
      settledDate: "2026-03-11",
    });
    expect(foreign).toMatchObject({ ok: false, error: "Esa cuenta no existe o no es tuya" });

    const before = (await balanceOf(ID.efectivo)) ?? 0;
    const settled = await settleSplit({
      splitId: split.id,
      settledAccountId: ID.efectivo,
      settledDate: "2026-03-11",
    });
    expect(settled.ok).toBe(true);
    expect(await balanceOf(ID.efectivo)).toBe(before + 10_000);

    expect((await unsettleSplit(split.id)).ok).toBe(true);
    expect(await balanceOf(ID.efectivo)).toBe(before);

    session.userId = OTHER_USER_ID;
    expect((await unsettleSplit(split.id)).ok).toBe(false);
  });

  it("guarda la moneda en mayúsculas", async () => {
    expect((await saveSettings({ currency: "mxn", locale: "es-MX" })).ok).toBe(true);
    const [row] = await db
      .select()
      .from(schema.userSettings)
      .where(eq(schema.userSettings.userId, USER_ID));
    expect(row.currency).toBe("MXN");
  });
});
