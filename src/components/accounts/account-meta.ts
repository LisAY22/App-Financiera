import { Banknote, LifeBuoy, PiggyBank, Wallet, type LucideIcon } from "lucide-react";
import type { AccountType } from "@/db/schema";

/** Etiqueta, ícono y explicación de cada tipo de cuenta, en un solo lugar. */
export const ACCOUNT_TYPES: Record<
  AccountType,
  { label: string; longLabel: string; hint: string; icon: LucideIcon }
> = {
  bank: {
    label: "Banco",
    longLabel: "Cuenta de banco",
    hint: "Cuenta corriente o de nómina",
    icon: Banknote,
  },
  cash: {
    label: "Efectivo",
    longLabel: "Efectivo",
    hint: "El dinero que traes encima",
    icon: Wallet,
  },
  savings: {
    label: "Ahorro",
    longLabel: "Cuenta de ahorro",
    hint: "Puede generar intereses. No cuenta como disponible",
    icon: PiggyBank,
  },
  emergency: {
    label: "Emergencia",
    longLabel: "Fondo de emergencia",
    hint: "Solo se toca en emergencias. Puede generar intereses y no cuenta como disponible",
    icon: LifeBuoy,
  },
};

export const ACCOUNT_TYPE_ORDER: AccountType[] = ["bank", "cash", "savings", "emergency"];

/** Cuentas que pueden configurar intereses. */
export function supportsInterest(type: AccountType): boolean {
  return type === "savings" || type === "emergency";
}

/**
 * Cuentas reservadas: tuyas, pero fuera de lo disponible. Sacar dinero de
 * ellas merece un aviso porque puede romper el ahorro o costar intereses.
 */
export function isReserved(type: AccountType): boolean {
  return type === "savings" || type === "emergency";
}
