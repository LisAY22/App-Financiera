import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/db", () => ({ db: { execute: vi.fn(async () => ({ rows: [] })) } }));

const { errorMentions, failFromDb, fromZod, nullIfEmpty, ok, fail } = await import(
  "@/actions/_shared"
);
const { isMissingEnumValue, withEnumRepair } = await import("@/db/ensure-enums");
const { db } = (await import("@/db")) as unknown as { db: { execute: ReturnType<typeof vi.fn> } };

describe("ActionResult", () => {
  it("ok y fail tienen la forma que consumen los formularios", () => {
    expect(ok()).toEqual({ ok: true, data: undefined });
    expect(ok({ id: "x" })).toEqual({ ok: true, data: { id: "x" } });
    expect(fail("mal")).toEqual({ ok: false, error: "mal", fieldErrors: undefined });
  });

  it("fromZod aplana las rutas y usa el primer mensaje como error", () => {
    const schema = z.object({ a: z.string().min(2, "corto"), b: z.object({ c: z.number() }) });
    const result = schema.safeParse({ a: "x", b: { c: "no" } });
    if (result.success) throw new Error("debía fallar");
    const failed = fromZod(result.error);
    expect(failed.ok).toBe(false);
    if (failed.ok) return;
    expect(failed.error).toBe("corto");
    expect(Object.keys(failed.fieldErrors ?? {})).toEqual(["a", "b.c"]);
  });

  it("nullIfEmpty convierte vacíos y espacios en NULL", () => {
    expect(nullIfEmpty("")).toBeNull();
    expect(nullIfEmpty("   ")).toBeNull();
    expect(nullIfEmpty(undefined)).toBeNull();
    expect(nullIfEmpty(" hola ")).toBe("hola");
  });
});

describe("errores de base de datos", () => {
  it("encuentra la restricción en el mensaje, en `constraint` o en `cause`", () => {
    expect(errorMentions(new Error('violates "people_user_name_idx"'), "people_user_name_idx")).toBe(true);
    expect(errorMentions({ constraint: "debts_amount_positive" }, "debts_amount_positive")).toBe(true);
    const wrapped = new Error("Failed query", {
      cause: { message: "x", cause: { constraint: "splits_settled_shape" } },
    });
    expect(errorMentions(wrapped, "splits_settled_shape")).toBe(true);
    expect(errorMentions(new Error("otra cosa"), "splits_settled_shape")).toBe(false);
    expect(errorMentions(null, "x")).toBe(false);
  });

  it("failFromDb traduce lo conocido y registra lo desconocido", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(failFromDb("t", new Error("amount_positive"), { amount_positive: "Monto" }, "Genérico")).toMatchObject({
      ok: false,
      error: "Monto",
    });
    expect(spy).not.toHaveBeenCalled();
    expect(failFromDb("t", new Error("boom"), { amount_positive: "Monto" }, "Genérico")).toMatchObject({
      ok: false,
      error: "Genérico",
    });
    expect(spy).toHaveBeenCalledOnce();
    spy.mockRestore();
  });
});

describe("reparación de enums", () => {
  const enumError = Object.assign(new Error("Failed query"), {
    cause: { code: "22P02", message: 'invalid input value for enum account_type: "emergency"' },
  });

  it("reconoce el error de enum aunque venga envuelto", () => {
    expect(isMissingEnumValue(enumError)).toBe(true);
    expect(isMissingEnumValue(new Error("otra cosa"))).toBe(false);
  });

  it("repara y reintenta una sola vez", async () => {
    db.execute.mockClear();
    let calls = 0;
    const result = await withEnumRepair(async () => {
      calls++;
      if (calls === 1) throw enumError;
      return "listo";
    });
    expect(result).toBe("listo");
    expect(calls).toBe(2);
    expect(db.execute).toHaveBeenCalled();
  });

  it("no reintenta otros errores", async () => {
    db.execute.mockClear();
    let calls = 0;
    await expect(
      withEnumRepair(async () => {
        calls++;
        throw new Error("otra cosa");
      }),
    ).rejects.toThrow("otra cosa");
    expect(calls).toBe(1);
    expect(db.execute).not.toHaveBeenCalled();
  });
});
