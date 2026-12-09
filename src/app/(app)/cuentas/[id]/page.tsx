import { notFound } from "next/navigation";
import { requireUserId } from "@/auth";
import { getAccountWithBalance } from "@/lib/queries/balances";
import { getTransactions } from "@/lib/queries/transactions";
import { getSettings } from "@/lib/queries/lookups";
import { formatMoney } from "@/lib/money";
import { accruedInterest, formatRate, parseRate, projectionSeries } from "@/lib/interest";
import { todayIso } from "@/lib/periods";
import { PageHeader, Panel, StatCard } from "@/components/shell";
import { TransactionList } from "@/components/transactions/transaction-list";
import { AccountDialog } from "@/components/accounts/account-dialog";
import { AccountActions } from "@/components/accounts/account-actions";
import { InterestPanel } from "@/components/accounts/interest-panel";
import { ACCOUNT_TYPES, supportsInterest } from "@/components/accounts/account-meta";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { LifeBuoy } from "lucide-react";

export default async function CuentaPage(props: PageProps<"/cuentas/[id]">) {
  const userId = await requireUserId();
  const { id } = await props.params;

  const account = await getAccountWithBalance(userId, id);
  if (!account) notFound();

  const [movements, settings] = await Promise.all([
    getTransactions(userId, { accountIds: [id] }, { limit: 25 }),
    getSettings(userId),
  ]);

  const money = (cents: number) => formatMoney(cents, settings);
  const rate = parseRate(account.interestAnnualRate);
  const hasInterest =
    account.interestEnabled &&
    rate !== null &&
    rate > 0 &&
    account.interestCompounding !== null;

  const interestConfig = hasInterest
    ? { annualRate: rate, compounding: account.interestCompounding! }
    : null;

  const accrued =
    interestConfig && account.interestStartDate
      ? accruedInterest(
          account.balance,
          interestConfig,
          account.interestStartDate,
          todayIso(),
        )
      : 0;

  const projection = interestConfig
    ? projectionSeries(account.balance, interestConfig, 10)
    : [];

  return (
    <>
      <PageHeader
        title={account.name}
        description={account.institution ?? ACCOUNT_TYPES[account.type].longLabel}
        action={
          <div className="flex items-center gap-2">
            <AccountDialog account={account} />
            <AccountActions account={account} />
          </div>
        }
      />

      {account.archived && (
        <Alert className="mb-4">
          <AlertDescription className="text-sm">
            Esta cuenta está archivada: no aparece al registrar movimientos. Puedes
            restaurarla desde el menú <span className="font-medium">⋯</span>.
          </AlertDescription>
        </Alert>
      )}

      <div className="grid gap-3 sm:grid-cols-3">
        <StatCard tone="primary" label="Saldo actual" value={money(account.balance)} />
        <StatCard
          label="Saldo inicial"
          value={money(account.initialBalance)}
          hint="Con el que empezaste a usar la app"
        />
        <StatCard
          label="Movimiento neto"
          value={money(account.balance - account.initialBalance)}
          hint="Todo lo que ha entrado y salido desde entonces"
        />
      </div>

      {hasInterest && interestConfig && (
        <InterestPanel
          accountId={account.id}
          balance={account.balance}
          rateLabel={formatRate(interestConfig.annualRate, settings.locale)}
          compounding={interestConfig.compounding}
          startDate={account.interestStartDate}
          accrued={accrued}
          projection={projection}
        />
      )}

      {account.type === "emergency" && (
        <Alert className="mt-4">
          <LifeBuoy className="size-4" />
          <AlertDescription className="text-sm">
            Este es tu fondo de emergencia: no cuenta como dinero disponible. Sácalo
            solo para emergencias reales
            {hasInterest
              ? "; retirarlo antes de tiempo puede hacerte perder intereses."
              : "."}
          </AlertDescription>
        </Alert>
      )}

      {supportsInterest(account.type) && !account.interestEnabled && (
        <Panel
          className="mt-4"
          title={
            account.type === "emergency"
              ? "¿Este fondo va a generar intereses?"
              : "¿Este ahorro va a generar intereses?"
          }
        >
          <p className="text-sm text-muted-foreground">
            Hoy está sin intereses. Si la cuenta paga, actívalos al editarla: pones
            la tasa anual y si capitaliza cada mes, cada año o no capitaliza. La app
            te mostrará la proyección y podrás registrar lo que el banco te abone.
          </p>
        </Panel>
      )}

      <Panel className="mt-4" title="Movimientos de esta cuenta">
        <TransactionList items={movements} />
      </Panel>
    </>
  );
}
