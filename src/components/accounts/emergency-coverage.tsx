import type { Cents } from "@/lib/money";

/** La recomendación habitual: un fondo de emergencia de 3 a 6 meses de gastos. */
export const EMERGENCY_TARGET_MONTHS = { min: 3, max: 6 } as const;

/** Cuántos meses de gastos cubre el fondo. `null` si no hay gastos con qué medir. */
export function coverageMonths(emergency: Cents, avgMonthlyExpense: Cents | null): number | null {
  if (!avgMonthlyExpense || avgMonthlyExpense <= 0) return null;
  return emergency / avgMonthlyExpense;
}

/**
 * Pista de la tarjeta «Fondo de emergencia»: cuántos meses de gastos cubre
 * contra la meta de 3 a 6. Se renderiza en línea porque vive dentro del <p>
 * de la pista de `StatCard`.
 */
export function EmergencyCoverage({
  emergency,
  avgMonthlyExpense,
}: {
  emergency: Cents;
  avgMonthlyExpense: Cents | null;
}) {
  const months = coverageMonths(emergency, avgMonthlyExpense);
  if (months === null) {
    return <>Registra gastos para ver cuántos meses te cubre</>;
  }

  const { min, max } = EMERGENCY_TARGET_MONTHS;
  const label = months.toLocaleString("es", { maximumFractionDigits: 1 });
  const status =
    months >= max
      ? "meta cumplida"
      : months >= min
        ? `meta mínima cumplida, ideal ${max}`
        : `meta ${min}–${max}`;

  return (
    <>
      Cubre <span className="font-medium text-foreground">≈ {label} meses</span> de
      gastos · {status}
    </>
  );
}
