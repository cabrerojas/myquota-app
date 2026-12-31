import {
  QueryClient,
  QueryClientProvider,
  notifyManager,
} from "@tanstack/react-query";
import React from "react";
import renderer, { act } from "react-test-renderer";
import { requestWithAuth } from "@/features/auth/hooks/useAuth";
import FinancialHealthIndicator from "@/features/dashboard/components/FinancialHealthIndicator";

jest.mock("@/features/auth/hooks/useAuth", () => ({
  requestWithAuth: jest.fn(),
}));
jest.mock("@/config/api", () => ({ API_BASE_URL: "https://api.test/api" }));
jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));

const request = jest.mocked(requestWithAuth);
const period = {
  id: "cycle-1",
  startDate: "2026-11-22",
  endDate: "2026-12-21",
  daysToClose: 0,
  spentCLP: 125000,
  spentUSD: -5,
};

const response = (body: unknown, status = 200): Response =>
  ({ ok: status === 200, status, json: async () => body }) as Response;

let queryClient: QueryClient;
let tree: renderer.ReactTestRenderer;

const widget = (creditCardId: string) => {
  const props = {
    creditCardId,
    monthlyBudgetCLP: 200000,
    monthlyBudgetUSD: 100,
  };
  return (
    <QueryClientProvider client={queryClient}>
      <FinancialHealthIndicator {...props} />
    </QueryClientProvider>
  );
};

beforeEach(() => {
  notifyManager.setScheduler(queueMicrotask);
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  request.mockReset();
});

afterEach(async () => {
  if (tree) await act(async () => tree.unmount());
  queryClient.clear();
  notifyManager.setScheduler((callback) => setTimeout(callback, 0));
});

it("loads only the selected card and renders the active cycle's totals, dates, and closing day", async () => {
  request.mockResolvedValue(response({ period }));

  await act(async () => {
    tree = renderer.create(widget("visa-1"));
  });

  expect(JSON.stringify(tree.toJSON())).toContain(
    "gastado en el período activo",
  );
  const visible = JSON.stringify(tree.toJSON());
  expect(visible).toContain("125.000");
  expect(visible).toContain("22/11/2026 – 21/12/2026");
  expect(visible).toContain("Tu facturación cierra hoy");
  expect(visible).toContain("75.000");
  expect(visible).toContain("-5");
  expect(visible).not.toContain("gastado este mes");
  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[0][0]).toBe(
    "https://api.test/api/creditCards/visa-1/stats/active-billing-cycle-spending",
  );
});

it("shows that a cycle is missing instead of reporting zero spending", async () => {
  request.mockResolvedValue(response({ period: null }));
  await act(async () => {
    tree = renderer.create(widget("visa-1"));
  });
  const visible = JSON.stringify(tree.toJSON());
  expect(visible).toContain("Sin período de facturación activo");
  expect(visible).not.toContain("gastado en el período activo");
});

it("renders actual zero spending as an active cycle", async () => {
  request.mockResolvedValue(
    response({ period: { ...period, spentCLP: 0, spentUSD: 0 } }),
  );
  await act(async () => {
    tree = renderer.create(widget("visa-1"));
  });
  const visible = JSON.stringify(tree.toJSON());
  expect(visible).toContain("gastado en el período activo");
  expect(visible).toContain("0% del presupuesto utilizado");
  expect(visible).not.toContain("Sin período de facturación activo");
});

it("does not show the previous card's spending while loading a different card", async () => {
  let completeSecondCard!: (result: Response) => void;
  request.mockResolvedValueOnce(response({ period })).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        completeSecondCard = resolve;
      }),
  );
  await act(async () => {
    tree = renderer.create(widget("visa-1"));
  });
  expect(JSON.stringify(tree.toJSON())).toContain("125.000");

  await act(async () => tree.update(widget("visa-2")));
  const loading = JSON.stringify(tree.toJSON());
  expect(loading).toContain("Cargando gasto del período");
  expect(loading).not.toContain("125.000");
  await act(async () =>
    completeSecondCard(
      response({ period: { ...period, id: "cycle-2", spentCLP: 42000 } }),
    ),
  );
  expect(JSON.stringify(tree.toJSON())).toContain("42.000");
  expect(request.mock.calls[1][0]).toContain("/creditCards/visa-2/");
});

it.each([
  ["HTTP failure", response({ period: null }, 500)],
  ["invalid payload", response({ period: { ...period, spentCLP: "125000" } })],
])(
  "does not report a missing period for %s and lets the user retry",
  async (_, failure) => {
    request
      .mockResolvedValueOnce(failure)
      .mockResolvedValueOnce(response({ period }));
    await act(async () => {
      tree = renderer.create(widget("visa-1"));
    });
    const visible = JSON.stringify(tree.toJSON());
    expect(visible).toContain("No pudimos cargar el gasto del período");
    expect(visible).not.toContain("Sin período de facturación activo");
    const retry = tree.root.findAll(
      (node) =>
        node.props.accessibilityLabel === "Reintentar gasto del período" &&
        typeof node.props.onPress === "function",
    )[0];
    await act(async () => retry.props.onPress());
    expect(request).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(tree.toJSON())).toContain("125.000");
  },
);
