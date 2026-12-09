import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { requireUserId } from "@/auth";
import { getAccountsWithBalances, getNetWorth } from "@/lib/queries/balances";
import { getAverageMonthlyExpense } from "@/lib/queries/analytics";
import { getSettings } from "@/lib/queries/lookups";
import { formatMoney } from "@/lib/money";
import { formatRate, parseRate } from "@/lib/interest";
import { lastCompleteMonths } from "@/lib/periods";
import { PageHeader, StatCard } from "@/components/shell";
import { AccountDialog } from "@/components/accounts/account-dialog";
import { ACCOUNT_TYPES, ACCOUNT_TYPE_ORDER } from "@/components/accounts/account-meta";
import { EmergencyCoverage } from "@/components/accounts/emergency-coverage";

export const metadata = { title: "Cuentas" };

export default async function CuentasPage() {
  const userId = await requireUserId();

  const [accounts, netWorth, settings, avgMonthlyExpense] = await Promise.all([
    getAccountsWithBalances(userId, { includeArchived: true }),
    getNetWorth(userId),
    getSettings(userId),
    getAverageMonthlyExpense(userId, lastCompleteMonths(3)),
  ]);

  const money = (cents: number) => formatMoney(cents, settings);
  // Agrupadas por tipo: lo disponible arriba, lo reservado abajo.
  const active = accounts
    .filter((a) => !a.archived)
    .sort((a, b) => ACCOUNT_TYPE_ORDER.indexOf(a.type) - ACCOUNT_TYPE_ORDER.indexOf(b.type));
  const archived = accounts.filter((a) => a.archived);

  return (
    <>
      <PageHeader
        title="Cuentas"
        description="Tus bancos, el efectivo, el ahorro y el fondo de emergencia. El saldo se calcula solo a partir de tus movimientos."
        action={<AccountDialog />}
      />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
        <StatCard
          tone="primary"
          label="Disponible (líquido)"
          value={money(netWorth.liquid)}
          hint="Banco y efectivo: lo que puedes gastar hoy"
        />
        <StatCard
          label="Activos totales"
          value={money(netWorth.assets)}
          hint="Todas tus cuentas, incluido ahorro y emergencia"
        />
        <StatCard
          className="max-lg:col-span-2"
          label="Patrimonio neto"
          value={money(netWorth.net)}
          hint={
            [
              `${money(netWorth.assets)} en cuentas`,
              netWorth.receivable > 0 ? `+ ${money(netWorth.receivable)} que te deben` : null,
              netWorth.debt > 0 ? `− ${money(netWorth.debt)} que debes` : null,
            ]
              .filter(Boolean)
              .join(" ")
          }
        />
        <StatCard
          label="En ahorro"
          value={money(netWorth.savings)}
          hint={netWorth.savings === 0 ? "Sin cuentas de ahorro" : "Suma a los activos, no al disponible"}
        />
        <StatCard
          label="Fondo de emergencia"
          value={money(netWorth.emergency)}
          hint={
            netWorth.emergency === 0 ? (
              "Sin fondo de emergencia"
            ) : (
              <EmergencyCoverage
                emergency={netWorth.emergency}
                avgMonthlyExpense={avgMonthlyExpense}
              />
            )
          }
        />
        <StatCard
          label="Lo que debes"
          value={money(netWorth.debt)}
          hint={netWorth.debt === 0 ? "Sin deudas abiertas" : "No sale de ninguna cuenta hasta que pagues"}
        />
      </div>

      <ul className="mt-6 space-y-3">
        {active.map((account) => {
          const { icon: Icon, label } = ACCOUNT_TYPES[account.type];
          const rate = parseRate(account.interestAnnualRate);

          return (
            // El lápiz va fuera del enlace (un botón dentro de un <a> no es HTML
            // válido), así que la tarjeta es el <li> y el enlace ocupa el resto.
            <li
              key={account.id}
              className="flex items-center rounded-2xl border border-border bg-card pr-2 transition-colors has-[a:hover]:border-primary/40"
            >
              <Link
                href={`/cuentas/${account.id}`}
                className="flex min-w-0 flex-1 items-center gap-4 p-4 pr-2"
              >
                <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-accent text-accent-foreground">
                  <Icon className="size-5" />
                </span>

                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{account.name}</p>
                  <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                    <span>{label}</span>
                    {account.institution && (
                      <>
                        <span aria-hidden>·</span>
                        <span>{account.institution}</span>
                      </>
                    )}
                    {account.interestEnabled && rate !== null && (
                      <>
                        <span aria-hidden>·</span>
                        <span className="text-[var(--income-ink)]">
                          {formatRate(rate, settings.locale)} anual
                        </span>
                      </>
                    )}
                  </p>
                </div>

                <div className="shrink-0 text-right">
                  <p className="tabular text-base font-semibold">
                    {money(account.balance)}
                  </p>
                </div>

                <ArrowRight className="size-4 shrink-0 text-muted-foreground" />
              </Link>
              <AccountDialog account={account} compact />
            </li>
          );
        })}
      </ul>

      {archived.length > 0 && (
        <section className="mt-8">
          <h2 className="mb-1 text-sm font-semibold">Archivadas</h2>
          <p className="mb-3 text-xs text-muted-foreground">
            Ya no aparecen al registrar movimientos, pero conservan su historial para
            que el análisis de meses pasados siga cuadrando. Ábrelas para editarlas o
            restaurarlas.
          </p>
          <ul className="space-y-2">
            {archived.map((account) => (
              <li key={account.id}>
                <Link
                  href={`/cuentas/${account.id}`}
                  className="flex items-center justify-between gap-3 rounded-xl border border-dashed border-border px-4 py-3 transition-colors hover:border-primary/40"
                >
                  <span className="truncate text-sm text-muted-foreground">
                    {account.name}
                  </span>
                  <span className="flex shrink-0 items-center gap-2">
                    <span className="tabular text-sm text-muted-foreground">
                      {money(account.balance)}
                    </span>
                    <ArrowRight className="size-4 text-muted-foreground" />
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
