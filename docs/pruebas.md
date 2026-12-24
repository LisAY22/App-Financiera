# Pruebas

```bash
npm test            # una pasada
npm run test:watch  # modo observador
```

No necesitan red, Neon ni variables de entorno: corren contra
[PGlite](https://pglite.dev), un Postgres real compilado a WASM que vive en
memoria. Así se ejercitan los mismos `CHECK`, `date_trunc` y llaves foráneas
que en producción.

## Qué cubre cada archivo

| Archivo | Qué protege |
|---|---|
| `money.test.ts` | Parseo y formato de montos en centavos. |
| `periods.test.ts` | Rangos, presets y agrupación semana/mes/año. |
| `interest.test.ts` | Proyección de intereses por tipo de capitalización. |
| `schemas.test.ts` | Validación de formularios (montos, cuotas, intereses, deudas). |
| `transaction-rows.test.ts` | Qué columnas quedan en NULL por tipo, armado de cuotas y referencias a verificar. |
| `shared.test.ts` | `ActionResult`, traducción de errores de BD y reparación de enums. |
| `balances.test.ts` | Saldos derivados, patrimonio neto y la trampa de las subconsultas correlacionadas. |
| `analytics.test.ts` | Las tres reglas del README: neto por cuotas, transferencias fuera, deudas sin doble conteo. |
| `emergency.test.ts` | Fondo de emergencia (fuera de lo disponible, dentro de los activos) y gasto mensual promedio. |
| `ownership.test.ts` | Pertenencia entre dos usuarios y creación de personas sin duplicados. |
| `actions.test.ts` | Las Server Actions de punta a punta, incluida la protección entre usuarios. |

## Cómo escribir un test que use la base

```ts
import { beforeAll, it, vi } from "vitest";
import { seedUser, USER_ID } from "./helpers/db";
import { installTestDb } from "./helpers/mock-db";

// Redirige "@/db" a PGlite. Va antes de importar módulos de la app.
vi.mock("@/db", async () => (await import("./helpers/mock-db")).dbModule);

const { getNetWorth } = await import("@/lib/queries/balances");

beforeAll(async () => {
  const { db } = await installTestDb(); // base nueva con todas las migraciones
  await seedUser(db);
});
```

- `installTestDb()` aplica las migraciones de `drizzle/` en el orden del
  journal, así que un test también falla si una migración está rota.
- `db.batch()` (exclusivo del driver de Neon) se emula con
  `BEGIN … COMMIT/ROLLBACK`, de modo que la atomicidad de los lotes también se
  prueba.
- Para probar Server Actions, sustituye además la sesión y la caché de Next:

  ```ts
  const session = vi.hoisted(() => ({ userId: "user-test" }));
  vi.mock("@/auth", () => ({ requireUserId: async () => session.userId }));
  vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
  ```

  Cambiar `session.userId` a `OTHER_USER_ID` simula a otra persona.

## Fechas en los tests

Nunca dependas de la fecha real. Las funciones que miran «hoy» aceptan la fecha
como parámetro (por ejemplo `getPayoffProjection(userId, "2026-03-31")`); pásala
siempre en los tests para que no caduquen con el calendario.
