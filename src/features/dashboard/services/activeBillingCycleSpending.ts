import { skipToken, useQuery } from "@tanstack/react-query";
import { API_BASE_URL } from "@/config/api";
import { requestWithAuth } from "@/features/auth/hooks/useAuth";
import { transactionKeys } from "@/features/transactions/services/transactionsApi";

interface ActiveBillingCycle {
  id: string;
  startDate: string;
  endDate: string;
  daysToClose: number;
  spentCLP: number;
  spentUSD: number;
}

interface ActiveBillingCycleSpending {
  period: ActiveBillingCycle | null;
}

const isCalendarDate = (value: unknown): value is string =>
  typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);

function isCycle(value: unknown): value is ActiveBillingCycle {
  if (!value || typeof value !== "object") return false;
  const cycle = value as Partial<Record<keyof ActiveBillingCycle, unknown>>;
  return (
    typeof cycle.id === "string" &&
    isCalendarDate(cycle.startDate) &&
    isCalendarDate(cycle.endDate) &&
    cycle.startDate <= cycle.endDate &&
    typeof cycle.daysToClose === "number" &&
    Number.isInteger(cycle.daysToClose) &&
    cycle.daysToClose >= 0 &&
    typeof cycle.spentCLP === "number" &&
    Number.isFinite(cycle.spentCLP) &&
    typeof cycle.spentUSD === "number" &&
    Number.isFinite(cycle.spentUSD)
  );
}

export const activeBillingCycleSpendingKey = (creditCardId: string | null) =>
  [...transactionKeys.all, "activeBillingCycleSpending", creditCardId] as const;

async function getActiveBillingCycleSpending(
  creditCardId: string,
  signal: AbortSignal,
): Promise<ActiveBillingCycleSpending> {
  const response = await requestWithAuth(
    `${API_BASE_URL}/creditCards/${encodeURIComponent(creditCardId)}/stats/active-billing-cycle-spending`,
    { signal },
  );
  if (!response.ok) {
    throw new Error("No pudimos cargar el gasto del período");
  }

  const data: unknown = await response.json();
  if (!data || typeof data !== "object" || !("period" in data)) {
    throw new Error("Respuesta de período de facturación inválida");
  }
  if (data.period !== null && !isCycle(data.period)) {
    throw new Error("Respuesta de período de facturación inválida");
  }
  return { period: data.period };
}

export const useActiveBillingCycleSpending = (creditCardId: string | null) =>
  useQuery({
    queryKey: activeBillingCycleSpendingKey(creditCardId),
    queryFn: creditCardId
      ? ({ signal }) => getActiveBillingCycleSpending(creditCardId, signal)
      : skipToken,
  });
