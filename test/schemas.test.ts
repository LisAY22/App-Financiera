import { describe, expect, it } from "vitest";
import {
  accountSchema,
  amountSchema,
  debtSchema,
  settingsSchema,
  transactionSchema,
} from "@/lib/validation/schemas";
import { countsAsExpenseFor, debtOriginHelp } from "@/lib/debt-rules";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const CAT = "33333333-3333-4333-8333-333333333333";

describe("amountSchema", () => {
  it("convierte lo tecleado a centavos", () => {
    expect(amountSchema.parse("1,234.56")).toBe(123_456);
    expect(amountSchema.parse(10.1)).toBe(1_010);
  });

  it("rechaza cero, negativos y texto", () => {
    expect(amountSchema.safeParse("0").success).toBe(false);
    expect(amountSchema.safeParse(-5).success).toBe(false);
    expect(amountSchema.safeParse("abc").success).toBe(false);
  });
});

describe("transactionSchema", () => {
  it("una transferencia a la misma cuenta no es válida", () => {
    const r = transactionSchema.safeParse({
      type: "transfer",
      amount: 1,
      date: "2026-01-01",
      fromAccountId: A,
      toAccountId: A,
    });
    expect(r.success).toBe(false);
  });

  it("las cuotas no pueden sumar más que el gasto", () => {
    const r = transactionSchema.safeParse({
      type: "expense",
      amount: "100",
      date: "2026-01-01",
      fromAccountId: A,
      categoryId: CAT,
      splits: [
        { personName: "Ana", amount: "60" },
        { personName: "Luis", amount: "50" },
      ],
    });
    expect(r.success).toBe(false);
  });

  it("una cuota cobrada necesita cuenta y una cuota necesita persona", () => {
    const r = transactionSchema.safeParse({
      type: "expense",
      amount: "100",
      date: "2026-01-01",
      fromAccountId: A,
      categoryId: CAT,
      splits: [{ amount: "10" }, { personName: "Ana", amount: "10", settled: true }],
    });
    expect(r.success).toBe(false);
    if (r.success) return;
    const paths = r.error.issues.map((i) => i.path.join("."));
    expect(paths).toContain("splits.0.personId");
    expect(paths).toContain("splits.1.settledAccountId");
  });

  it("rechaza fechas mal formadas", () => {
    const r = transactionSchema.safeParse({
      type: "income",
      amount: 1,
      date: "01/02/2026",
      toAccountId: B,
      categoryId: CAT,
    });
    expect(r.success).toBe(false);
  });
});

describe("accountSchema", () => {
  it("acepta saldo inicial negativo (descubierto)", () => {
    expect(accountSchema.parse({ name: "Banco", type: "bank", initialBalance: "-50" }).initialBalance).toBe(-5_000);
  });

  it("los intereses solo aplican a ahorro o emergencia y exigen todos sus campos", () => {
    const bank = accountSchema.safeParse({
      name: "Banco",
      type: "bank",
      interestEnabled: true,
      interestAnnualRate: "5",
      interestCompounding: "monthly",
      interestStartDate: "2026-01-01",
    });
    expect(bank.success).toBe(false);

    const incomplete = accountSchema.safeParse({ name: "Ahorro", type: "savings", interestEnabled: true });
    expect(incomplete.success).toBe(false);
  });

  it("guarda la tasa como fracción y acepta coma decimal", () => {
    const r = accountSchema.parse({
      name: "Ahorro",
      type: "savings",
      interestEnabled: true,
      interestAnnualRate: "7,5",
      interestCompounding: "monthly",
      interestStartDate: "2026-01-01",
    });
    expect(r.interestAnnualRate).toBeCloseTo(0.075, 10);
  });

  it("rechaza tasas mayores a 100 %", () => {
    const r = accountSchema.safeParse({
      name: "Ahorro",
      type: "savings",
      interestEnabled: true,
      interestAnnualRate: "150",
      interestCompounding: "annual",
      interestStartDate: "2026-01-01",
    });
    expect(r.success).toBe(false);
  });
});

describe("deudas y configuración", () => {
  it("una deuda necesita descripción, acreedor y monto", () => {
    expect(
      debtSchema.safeParse({ description: "", creditorName: "", originalAmount: "0", startDate: "2026-01-01", origin: "cash_loan" })
        .success,
    ).toBe(false);
  });

  it("counts_as_expense se deriva del origen", () => {
    expect(countsAsExpenseFor("purchase_untracked")).toBe(true);
    expect(countsAsExpenseFor("purchase_tracked")).toBe(false);
    expect(countsAsExpenseFor("cash_loan")).toBe(false);
    expect(debtOriginHelp("cash_loan")).not.toBe("");
  });

  it("la moneda es un código de 3 letras", () => {
    expect(settingsSchema.safeParse({ currency: "MX", locale: "es-MX" }).success).toBe(false);
    expect(settingsSchema.safeParse({ currency: "MXN", locale: "es-MX" }).success).toBe(true);
  });
});
