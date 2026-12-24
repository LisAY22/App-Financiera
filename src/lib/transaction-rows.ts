import type { TransactionOutput } from "@/lib/validation/schemas";
import type { OwnershipRefs } from "@/lib/queries/ownership";
import type { IsoDate } from "@/lib/periods";

/**
 * Traducción pura de un movimiento validado a las filas que se guardan.
 *
 * Vive fuera de la Server Action para poder probarse sin base de datos: es
 * aquí donde se decide qué columnas quedan en NULL según el tipo, y un error en
 * eso lo atraparía el CHECK `transactions_shape` solo en producción.
 */

type SplitInput = Extract<TransactionOutput, { type: "expense" }>["splits"][number];

export type TransactionRow = {
  id: string;
  userId: string;
  type: "income" | "expense" | "transfer";
  amount: number;
  date: IsoDate;
  description: string;
  /** Ausente = no tocar. El formulario no edita notas; editar no debe borrarlas. */
  notes?: string | null;
  fromAccountId: string | null;
  toAccountId: string | null;
  categoryId: string | null;
  debtId: null;
  updatedAt: Date;
};

export type SplitRow = {
  id: string;
  userId: string;
  transactionId: string;
  personId: string;
  amount: number;
  status: "pending" | "settled";
  settledAccountId: string | null;
  settledDate: IsoDate | null;
};

function nullIfBlank(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

/**
 * Cada tipo deja vacías exactamente las columnas que no le corresponden:
 * un ingreso no tiene cuenta de origen, un egreso no tiene destino y una
 * transferencia no tiene categoría (no es ingreso ni gasto).
 */
export function buildTransactionRow(
  data: TransactionOutput,
  ids: { id: string; userId: string },
  now: Date = new Date(),
): TransactionRow {
  const base = {
    id: ids.id,
    userId: ids.userId,
    amount: data.amount,
    date: data.date,
    description: data.description ?? "",
    ...(data.notes !== undefined ? { notes: nullIfBlank(data.notes) } : {}),
    debtId: null,
    updatedAt: now,
  };

  switch (data.type) {
    case "income":
      return {
        ...base,
        type: "income",
        fromAccountId: null,
        toAccountId: data.toAccountId,
        categoryId: data.categoryId,
      };
    case "expense":
      return {
        ...base,
        type: "expense",
        fromAccountId: data.fromAccountId,
        toAccountId: null,
        categoryId: data.categoryId,
      };
    case "transfer":
      return {
        ...base,
        type: "transfer",
        fromAccountId: data.fromAccountId,
        toAccountId: data.toAccountId,
        categoryId: null,
      };
  }
}

export function splitsOf(data: TransactionOutput): SplitInput[] {
  return data.type === "expense" ? data.splits : [];
}

/** Nombres escritos al vuelo en las cuotas, para crear a esas personas. */
export function newPersonNames(splits: SplitInput[]): string[] {
  return splits.flatMap((s) => (!s.personId && s.personName?.trim() ? [s.personName] : []));
}

/**
 * Las cuotas del gasto, ya con el id de cada persona.
 *
 * Una cuota cobrada sin fecha toma la del gasto: es la suposición menos
 * sorprendente y satisface el CHECK `splits_settled_shape`. Una cuota sin
 * persona resoluble se descarta en vez de guardarse huérfana.
 */
export function buildSplitRows(
  splits: SplitInput[],
  ctx: {
    userId: string;
    transactionId: string;
    date: IsoDate;
    personIdFor: (split: SplitInput) => string | undefined;
    newId: () => string;
  },
): SplitRow[] {
  return splits.flatMap((split) => {
    const personId = ctx.personIdFor(split);
    if (!personId) return [];
    return [
      {
        id: ctx.newId(),
        userId: ctx.userId,
        transactionId: ctx.transactionId,
        personId,
        amount: split.amount,
        status: split.settled ? "settled" : "pending",
        settledAccountId: split.settled ? (split.settledAccountId ?? null) : null,
        settledDate: split.settled ? (split.settledDate ?? ctx.date) : null,
      } satisfies SplitRow,
    ];
  });
}

/**
 * Todo lo que el movimiento referencia y que, por tanto, tiene que ser tuyo.
 *
 * Además de la pertenencia, la categoría debe ser del tipo correcto: un
 * ingreso clasificado en «Comida» aparecería en el desglose de ingresos con una
 * categoría de gastos y descuadraría las gráficas.
 */
export function transactionRefs(data: TransactionOutput): OwnershipRefs {
  const splits = splitsOf(data);
  return {
    accounts: [
      data.type !== "income" ? data.fromAccountId : null,
      data.type !== "expense" ? data.toAccountId : null,
      ...splits.map((s) => (s.settled ? s.settledAccountId : null)),
    ],
    categories:
      data.type === "transfer" ? [] : [{ id: data.categoryId, kind: data.type }],
    people: splits.map((s) => s.personId),
  };
}
