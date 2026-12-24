# Arquitectura

Guía para orientarse en el código antes de cambiarlo. Las decisiones de
producto (por qué el saldo se deriva, cómo cuentan las cuotas y las deudas)
están en el [README](../README.md); aquí se explica **dónde** vive cada cosa y
**qué contrato** cumple cada capa.

## Mapa de carpetas

```
src/
├── app/                  Rutas (App Router). Páginas de servidor que leen con
│                         `lib/queries` y pintan componentes.
├── actions/              Server Actions: la ÚNICA puerta de escritura.
│   ├── _shared.ts        ActionResult, ok/fail, errores de BD, revalidación.
│   ├── accounts.ts       Cuentas e intereses abonados.
│   ├── transactions.ts   Ingresos, egresos, transferencias y cuotas.
│   ├── debts.ts          Deudas propias, pagos y vínculo con el gasto de origen.
│   ├── misc.ts           Categorías, personas, cobro de cuotas, configuración.
│   └── session.ts        Entrar y salir.
├── components/           UI (cliente). `ui/` es shadcn sin modificar.
├── db/
│   ├── schema.ts         Tablas, enums y CHECKs (fuente de verdad del modelo).
│   ├── index.ts          Cliente Neon HTTP + `rawRows`.
│   ├── seed-defaults.ts  Categorías iniciales y `ensureCategory`.
│   ├── ensure-people.ts  `ensurePeople` / `ensurePerson`.
│   └── ensure-enums.ts   Auto-reparación de enums agregados tarde.
└── lib/
    ├── queries/          Lecturas (solo servidor). Todo lo que se grafica.
    │   └── ownership.ts  Verificación de pertenencia de ids referenciados.
    ├── validation/       Esquemas Zod compartidos cliente/servidor.
    ├── transaction-rows.ts  Traducción pura movimiento → filas.
    ├── money.ts · periods.ts · interest.ts · debt-rules.ts · session-policy.ts
    └── chart-theme.ts
```

## El flujo de una escritura

Toda Server Action sigue los mismos pasos, en este orden:

1. **Autenticar** — `requireUserId()`. Sin sesión, lanza.
2. **Validar** — `schema.safeParse(input)`. Si falla, `return fromZod(error)`.
   La entrada se trata como `unknown`: las acciones son alcanzables por POST
   directo, no solo desde el formulario.
3. **Verificar pertenencia** — `findOwnershipProblem(userId, refs)` para cada
   id que la escritura va a *referenciar* (cuentas, categorías, personas,
   gastos). Ver la sección siguiente.
4. **Escribir** — una sola sentencia, o `db.batch([...])` si son varias que
   deben entrar o fallar juntas.
5. **Traducir errores** — `failFromDb(scope, error, { restricción: mensaje }, genérico)`.
   Un error que se escapa de una acción tumba la página entera.
6. **Revalidar** — `revalidateAll()`. Todo se deriva de las mismas tablas, así
   que se revalida el layout completo.
7. **Responder** — `ok(data)` o `fail(mensaje)`. Nunca `throw` hacia la UI.

Las ediciones y borrados filtran siempre por `id` **y** `user_id`, y usan
`.returning()` para distinguir «hecho» de «no existe o no es tuyo».

## Pertenencia: por qué hace falta además de las llaves foráneas

Las llaves foráneas solo garantizan que un id **exista**, no que sea **tuyo**.
Como `ALLOWED_EMAILS` admite varias personas, sin una comprobación explícita una
petición manipulada podría, por ejemplo, registrar un egreso con el
`fromAccountId` de otra persona: su saldo —que se deriva de los movimientos—
bajaría sin que ella hiciera nada.

[`ownership.ts`](../src/lib/queries/ownership.ts) resuelve esto con una
consulta por tabla:

| Referencia | Se comprueba |
|---|---|
| `accounts` | Que cada cuenta sea tuya. |
| `categories` | Que sea tuya **y** del tipo correcto (un ingreso no puede ir en «Comida»). |
| `people` | Que cada persona sea tuya. |
| `expenses` | Que el movimiento sea tuyo **y** un egreso (para vincular el origen de una deuda). |

Al agregar una acción que guarde un id nuevo, añádelo a esta comprobación.

## Lógica pura vs. lógica con base de datos

Lo que se puede decidir sin la base se separa para probarlo aislado:

- [`transaction-rows.ts`](../src/lib/transaction-rows.ts) decide qué columnas
  quedan en NULL según el tipo de movimiento, arma las cuotas y lista las
  referencias a verificar.
- [`debt-rules.ts`](../src/lib/debt-rules.ts) deriva `counts_as_expense` del
  origen de la deuda.
- [`money.ts`](../src/lib/money.ts), [`periods.ts`](../src/lib/periods.ts) e
  [`interest.ts`](../src/lib/interest.ts) no tocan la base.

## Fechas

Las fechas civiles son cadenas `YYYY-MM-DD` (`IsoDate`), nunca instantes. Las
consultas que dependen de «hoy» reciben la fecha desde JS (`todayIso()` por
defecto) en lugar de usar `CURRENT_DATE`:

- la ventana no depende de la zona horaria del servidor de base de datos, y
- los tests pueden fijar la fecha y no caducan con el calendario.

Para sumar meses usa `addMonths` de date-fns (respeta el fin de mes) y
`toIso()` para formatear en hora local; `toISOString()` convierte a UTC y
puede cambiar el día.

## Migraciones

El esquema vive en [`schema.ts`](../src/db/schema.ts). Tras cambiarlo:

```bash
npm run db:generate   # crea drizzle/000N_*.sql
npm run db:push       # aplica a la base de DATABASE_URL
```

Si agregas un valor a un enum existente, añade también su
`ALTER TYPE ... ADD VALUE IF NOT EXISTS` a
[`ensure-enums.ts`](../src/db/ensure-enums.ts): así un despliegue que llega
antes que la migración se repara solo en vez de fallar.
