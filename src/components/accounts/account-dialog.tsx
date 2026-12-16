"use client";

import { useState, useTransition } from "react";
import { Pencil, Plus } from "lucide-react";
import type { Account, AccountType, Compounding } from "@/db/schema";
import { saveAccount } from "@/actions/accounts";
import { parseMoney, type Cents } from "@/lib/money";
import { COMPOUNDING_LABELS } from "@/lib/interest";
import { todayIso } from "@/lib/periods";
import {
  ACCOUNT_TYPES,
  ACCOUNT_TYPE_ORDER,
  supportsInterest,
} from "@/components/accounts/account-meta";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "sonner";

const TYPE_OPTIONS = ACCOUNT_TYPE_ORDER.map((value) => ({
  value,
  label: ACCOUNT_TYPES[value].label,
  hint: ACCOUNT_TYPES[value].hint,
}));

type EditableAccount = Account & {
  /** Saldo calculado hoy. Si viene, el formulario edita el saldo ACTUAL. */
  balance?: Cents;
};

type FormState = {
  name: string;
  type: AccountType;
  institution: string;
  balance: string;
  interestEnabled: boolean;
  rate: string;
  compounding: Compounding;
  startDate: string;
};

const centsToInput = (cents: Cents) => (cents / 100).toFixed(2);

/** 0.085 → "8.5", sin el ruido de coma flotante de 0.07 * 100. */
const rateToInput = (rate: string | null) =>
  rate ? String(Number((Number(rate) * 100).toFixed(4))) : "";

function initialState(account?: EditableAccount): FormState {
  return {
    name: account?.name ?? "",
    type: account?.type ?? "bank",
    institution: account?.institution ?? "",
    balance: account ? centsToInput(account.balance ?? account.initialBalance) : "",
    interestEnabled: account?.interestEnabled ?? false,
    rate: rateToInput(account?.interestAnnualRate ?? null),
    compounding: account?.interestCompounding ?? "monthly",
    startDate: account?.interestStartDate ?? todayIso(),
  };
}

/**
 * Alta y edición de cuentas.
 *
 * Al editar se muestra el saldo ACTUAL, que es el que la persona conoce (el
 * del banco). Como el saldo nunca se guarda materializado, al guardar se
 * traduce a un nuevo saldo inicial: `inicial = actual − movimiento neto`.
 * Si no se toca el campo, el saldo inicial queda exactamente igual.
 */
export function AccountDialog({
  account,
  compact = false,
}: {
  account?: EditableAccount;
  /** Solo el ícono del lápiz, para filas de lista. */
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [form, setForm] = useState<FormState>(() => initialState(account));

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  const { name, type, institution, balance, interestEnabled, rate, compounding, startDate } =
    form;

  const isEdit = Boolean(account);
  // Movimiento neto desde que empezaste a usar la app: lo que separa el saldo
  // actual del inicial. Sin saldo calculado, se edita el inicial directamente.
  const netMovement =
    account && account.balance !== undefined ? account.balance - account.initialBalance : null;
  const editsCurrentBalance = netMovement !== null;

  const canEarnInterest = supportsInterest(type);
  const withInterest = canEarnInterest && interestEnabled;

  function handleOpenChange(next: boolean) {
    // Al abrir, partir de los datos más recientes de la cuenta (pudo cambiar
    // desde la última vez) y sin errores viejos.
    if (next) {
      setForm(initialState(account));
      setErrors({});
    }
    setOpen(next);
  }

  function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setErrors({});

    let initialBalance: string = balance || "0";
    if (netMovement !== null) {
      const current = parseMoney(initialBalance);
      if (current === null) {
        setErrors({ initialBalance: ["Escribe un saldo válido"] });
        return;
      }
      initialBalance = centsToInput(current - netMovement);
    }

    startTransition(async () => {
      // Si la acción lanza (sin red, el servidor cayó), el error subiría hasta
      // la página y la dejaría en blanco: se muestra como aviso y ya.
      let result: Awaited<ReturnType<typeof saveAccount>>;
      try {
        result = await saveAccount({
          id: account?.id,
          name,
          type,
          institution,
          initialBalance,
          interestEnabled: withInterest,
          interestAnnualRate: withInterest ? rate : undefined,
          interestCompounding: withInterest ? compounding : undefined,
          interestStartDate: withInterest ? startDate : undefined,
        });
      } catch {
        toast.error("No se pudo guardar la cuenta. Revisa tu conexión e intenta de nuevo.");
        return;
      }

      if (!result.ok) {
        setErrors(result.fieldErrors ?? {});
        toast.error(result.error);
        return;
      }

      toast.success(isEdit ? "Cuenta actualizada" : "Cuenta creada");
      setOpen(false);
    });
  }

  const fieldError = (key: string) => errors[key]?.[0];

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      {isEdit ? (
        compact ? (
          <DialogTrigger
            render={<Button size="icon" variant="ghost" aria-label={`Editar ${account!.name}`} />}
          >
            <Pencil className="size-4" />
          </DialogTrigger>
        ) : (
          <DialogTrigger render={<Button size="sm" variant="outline" />}>
            <Pencil className="size-4" />
            Editar
          </DialogTrigger>
        )
      ) : (
        <DialogTrigger render={<Button size="sm" />}>
          <Plus className="size-4" />
          Nueva cuenta
        </DialogTrigger>
      )}

      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{isEdit ? "Editar cuenta" : "Nueva cuenta"}</DialogTitle>
          <DialogDescription>
            {isEdit
              ? "Cambia el nombre, el tipo, el saldo o los intereses. Los movimientos ya registrados no cambian."
              : "Pon el saldo que tiene hoy y la app calcula el resto desde tus movimientos."}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">Nombre</Label>
            <Input
              autoFocus
              value={name}
              onChange={(e) => set("name", e.target.value)}
              placeholder="Banco principal"
            />
            {fieldError("name") && (
              <p className="text-xs text-destructive">{fieldError("name")}</p>
            )}
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">Tipo</Label>
            <Select
              items={Object.fromEntries(TYPE_OPTIONS.map((o) => [o.value, o.label]))}
              value={type}
              onValueChange={(v) => set("type", (v as AccountType) ?? "bank")}
            >
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {TYPE_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              {TYPE_OPTIONS.find((o) => o.value === type)?.hint}
            </p>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">
                {isEdit && !editsCurrentBalance ? "Saldo inicial" : "Saldo actual"}
              </Label>
              <Input
                inputMode="decimal"
                value={balance}
                onChange={(e) => set("balance", e.target.value)}
                placeholder="0.00"
                className="tabular"
              />
              {fieldError("initialBalance") ? (
                <p className="text-xs text-destructive">{fieldError("initialBalance")}</p>
              ) : (
                isEdit && (
                  <p className="text-xs text-muted-foreground">
                    {editsCurrentBalance
                      ? "Ajústalo si no cuadra con tu banco. Tus movimientos no cambian."
                      : "Con el que empezaste a usar la app."}
                  </p>
                )
              )}
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">Banco (opcional)</Label>
              <Input
                value={institution}
                onChange={(e) => set("institution", e.target.value)}
                placeholder="BBVA, Nu…"
              />
            </div>
          </div>

          {canEarnInterest && (
            <section className="space-y-3 rounded-xl border border-border bg-muted/40 p-3">
              <label className="flex items-center justify-between gap-3">
                <span>
                  <span className="block text-sm font-medium">Genera intereses</span>
                  <span className="block text-xs text-muted-foreground">
                    {type === "emergency"
                      ? "Actívalo si el fondo está en una cuenta o inversión que paga."
                      : "Actívalo cuando pases el ahorro a una cuenta que sí pague."}
                  </span>
                </span>
                <Switch checked={interestEnabled} onCheckedChange={(v) => set("interestEnabled", v)} />
              </label>

              {interestEnabled && (
                <>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label className="text-xs text-muted-foreground">
                        Tasa anual (%)
                      </Label>
                      <Input
                        inputMode="decimal"
                        value={rate}
                        onChange={(e) => set("rate", e.target.value)}
                        placeholder="8.5"
                        className="tabular"
                      />
                      {fieldError("interestAnnualRate") && (
                        <p className="text-xs text-destructive">
                          {fieldError("interestAnnualRate")}
                        </p>
                      )}
                    </div>

                    <div className="space-y-1.5">
                      <Label className="text-xs text-muted-foreground">
                        ¿Cada cuánto capitaliza?
                      </Label>
                      <Select
                        items={COMPOUNDING_LABELS}
                        value={compounding}
                        onValueChange={(v) => set("compounding", (v as Compounding) ?? "monthly")}
                      >
                        <SelectTrigger className="w-full">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {Object.entries(COMPOUNDING_LABELS).map(([value, label]) => (
                            <SelectItem key={value} value={value}>
                              {label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>

                  <p className="text-xs text-muted-foreground">
                    {compounding === "simple"
                      ? "Sin capitalizar: los intereses no generan más intereses, siempre se calculan sobre el capital."
                      : "Capitalizable: cada periodo los intereses se suman al capital y también generan intereses."}
                  </p>

                  <div className="space-y-1.5">
                    <Label className="text-xs text-muted-foreground">Desde cuándo</Label>
                    <Input
                      type="date"
                      value={startDate}
                      onChange={(e) => set("startDate", e.target.value)}
                    />
                    {fieldError("interestStartDate") && (
                      <p className="text-xs text-destructive">
                        {fieldError("interestStartDate")}
                      </p>
                    )}
                  </div>

                  <Alert>
                    <AlertDescription className="text-xs">
                      La app calcula la proyección, pero nunca suma intereses sola. Cuando
                      el banco te los abone, los registras con un botón para que tu saldo
                      siempre cuadre con el suyo.
                    </AlertDescription>
                  </Alert>
                </>
              )}
            </section>
          )}

          <Button type="submit" className="w-full" disabled={pending}>
            {pending ? "Guardando…" : isEdit ? "Guardar cambios" : "Crear cuenta"}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
