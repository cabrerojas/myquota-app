import React from "react";
import renderer, { act } from "react-test-renderer";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { requestWithAuth } from "@/features/auth/hooks/useAuth";
import {
  useCreateBillingPeriod,
  useDeleteBillingPeriod,
  useUpdateBillingPeriod,
} from "@/features/billingPeriods/services/billingPeriodsApi";

jest.mock("@/config/api", () => ({ API_BASE_URL: "https://api.test/api" }));
jest.mock("@/features/auth/hooks/useAuth", () => ({
  requestWithAuth: jest.fn(),
}));

const request = jest.mocked(requestWithAuth);
const body = {
  creditCardId: "card-a",
  month: "2026-12",
  startDate: "2026-11-22",
  endDate: "2026-12-21",
};
const keys = [
  ["billingPeriods", "card-a"],
  ["debtSummary"],
  ["transactions", "activeBillingCycleSpending", "card-a"],
  ["transactions", "activeBillingCycleSpending", "card-a-other"],
  ["billingPeriods", "card-a-other"],
  ["transactions", "detail", "tx-1"],
  ["monthlyStats", "card-a"],
];

it.each(["POST", "PUT", "DELETE"] as const)(
  "%s preserves its request and invalidates active spending only for the affected card after success",
  async (method) => {
    const client = new QueryClient({
      defaultOptions: {
        queries: { gcTime: Infinity },
        mutations: { retry: false, gcTime: Infinity },
      },
    });
    const result = { id: "period-1", ...body };
    const rejected = "El período fue rechazado";
    request
      .mockReset()
      .mockResolvedValueOnce({
        ok: false,
        json: async () => ({ message: rejected }),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => result,
      } as Response);
    keys.forEach((key, index) => client.setQueryData(key, { index }));
    const state = () => keys.map((key) => client.getQueryState(key));
    const initial = JSON.stringify(state());
    const args = {
      creditCardId: "card-a",
      billingPeriodId: "period-1",
      data: body,
    };
    let run!: () => Promise<unknown>;

    function Harness() {
      const create = useCreateBillingPeriod();
      const update = useUpdateBillingPeriod();
      const remove = useDeleteBillingPeriod();
      run = () =>
        method === "POST"
          ? create.mutateAsync(args)
          : method === "PUT"
            ? update.mutateAsync(args)
            : remove.mutateAsync(args);
      return null;
    }

    let tree: renderer.ReactTestRenderer | undefined;
    try {
      await act(async () => {
        tree = renderer.create(
          <QueryClientProvider client={client}>
            <Harness />
          </QueryClientProvider>,
        );
      });
      await act(async () => {
        await expect(run()).rejects.toThrow(rejected);
      });
      expect(JSON.stringify(state())).toBe(initial);
      await act(async () => {
        await expect(run()).resolves.toEqual(
          method === "DELETE" ? undefined : result,
        );
      });

      const url = `https://api.test/api/creditCards/card-a/billingPeriods${method === "POST" ? "" : "/period-1"}`;
      const options =
        method === "DELETE"
          ? { method }
          : { method, body: JSON.stringify(body) };
      expect(request.mock.calls).toEqual([
        [url, options],
        [url, options],
      ]);
      expect(state().map((entry) => entry?.data)).toEqual(
        keys.map((_, index) => ({ index })),
      );
      expect(state().map((entry) => entry?.isInvalidated)).toEqual([
        true,
        true,
        true,
        false,
        false,
        false,
        false,
      ]);
    } finally {
      await act(async () => tree?.unmount());
      client.clear();
    }
  },
);
