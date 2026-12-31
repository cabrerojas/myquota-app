import React from "react";
import renderer, { act } from "react-test-renderer";
import { RefreshControl, Text, TouchableOpacity } from "react-native";
import QuotasScreen from "@/features/quotas/screens/QuotasScreen";

const mockGetCreditCards = jest.fn();
const mockGetTransactionsByCreditCard = jest.fn();
const mockGetQuotasByTransaction = jest.fn();

jest.mock("@expo/vector-icons", () => ({
  Ionicons: (props: Record<string, unknown>) =>
    require("react").createElement("Icon", props),
}));

jest.mock("@/features/creditCards/services/creditCardsApi", () => ({
  getCreditCards: (...args: unknown[]) => mockGetCreditCards(...args),
}));

jest.mock("@/features/transactions/services/transactionsApi", () => ({
  getTransactionsByCreditCard: (...args: unknown[]) =>
    mockGetTransactionsByCreditCard(...args),
}));

jest.mock("@/features/quotas/services/quotasApi", () => ({
  getQuotasByTransaction: (...args: unknown[]) =>
    mockGetQuotasByTransaction(...args),
  splitQuotas: jest.fn(),
  updateQuota: jest.fn(),
}));

jest.mock("@/shared/components/ErrorState", () => {
  const React = require("react");
  return function MockErrorState({
    message,
    onRetry,
  }: {
    message: string;
    onRetry?: () => void;
  }) {
    return React.createElement("ErrorState", { message, onPress: onRetry });
  };
});

jest.mock("@/shared/utils/authEvents", () => ({
  isSessionExpired: () => false,
}));

jest.mock("@/features/quotas/components/QuotasSkeleton", () => {
  const React = require("react");
  return function MockQuotasSkeleton() {
    return React.createElement("QuotasSkeleton");
  };
});

describe("QuotasScreen", () => {
  let tree: renderer.ReactTestRenderer | undefined;

  const flushPromises = async (): Promise<void> => {
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockGetQuotasByTransaction.mockResolvedValue([]);
  });

  afterEach(async () => {
    if (tree) {
      await act(async () => {
        tree?.unmount();
      });
      tree = undefined;
    }
  });

  it("leaves the initial loading state and shows an error when cards cannot load", async () => {
    mockGetCreditCards.mockRejectedValue(new Error("Network unavailable"));

    await act(async () => {
      tree = renderer.create(<QuotasScreen />);
    });
    await flushPromises();
    const renderedTree = tree;
    if (!renderedTree) throw new Error("QuotasScreen did not render");

    expect(
      renderedTree.root.findAll(
        (node) => String(node.type) === "QuotasSkeleton",
      ),
    ).toHaveLength(0);
    const errorState = renderedTree.root.find(
      (node) => String(node.type) === "ErrorState",
    );
    expect(errorState.props.message).toBe("No se pudieron cargar las cuotas.");

    mockGetCreditCards.mockResolvedValueOnce({ items: [] });
    await act(async () => {
      errorState.props.onPress({ nativeEvent: {} });
    });
    expect(mockGetCreditCards).toHaveBeenNthCalledWith(2);
    expect(mockGetTransactionsByCreditCard).not.toHaveBeenCalled();
    expect(
      renderedTree.root.findAll((node) => String(node.type) === "ErrorState"),
    ).toHaveLength(0);
  });

  it("retries the first page without treating the press event as a cursor", async () => {
    mockGetCreditCards.mockResolvedValue({
      items: [{ id: "card-1", cardType: "Visa", cardLastDigits: "4242" }],
    });
    mockGetTransactionsByCreditCard
      .mockRejectedValueOnce(new Error("Initial quota page failed"))
      .mockResolvedValueOnce({
        items: [],
        metadata: { hasMore: false, nextCursor: null },
      });

    await act(async () => {
      tree = renderer.create(<QuotasScreen />);
    });
    await flushPromises();
    if (!tree) throw new Error("QuotasScreen did not render");
    const errorStates = () =>
      tree?.root.findAll((node) => String(node.type) === "ErrorState") ?? [];
    expect(errorStates()).toHaveLength(1);
    expect(errorStates()[0].props.message).toBe(
      "No se pudieron cargar las cuotas.",
    );

    await act(async () => {
      errorStates()[0].props.onPress({ nativeEvent: {} });
    });

    expect(mockGetTransactionsByCreditCard).toHaveBeenNthCalledWith(
      2,
      "card-1",
      50,
      undefined,
    );
    expect(errorStates()).toHaveLength(0);
  });

  it("does not offer pagination when the API has no next cursor", async () => {
    mockGetCreditCards.mockResolvedValue({
      items: [{ id: "card-1", cardType: "Visa", cardLastDigits: "4242" }],
      metadata: { hasMore: false, nextCursor: null },
    });
    mockGetTransactionsByCreditCard.mockResolvedValue({
      items: [],
      metadata: { hasMore: true, nextCursor: null },
    });

    await act(async () => {
      tree = renderer.create(<QuotasScreen />);
    });
    await flushPromises();
    const renderedTree = tree;
    if (!renderedTree) throw new Error("QuotasScreen did not render");

    expect(
      renderedTree.root
        .findAllByType(TouchableOpacity)
        .some((node) =>
          node
            .findAllByType(Text)
            .some((text) => text.props.children === "Cargar más"),
        ),
    ).toBe(false);
  });

  it("re-enables pagination after a later page fails", async () => {
    mockGetCreditCards.mockResolvedValue({
      items: [{ id: "card-1", cardType: "Visa", cardLastDigits: "4242" }],
      metadata: { hasMore: false, nextCursor: null },
    });
    mockGetTransactionsByCreditCard
      .mockResolvedValueOnce({
        items: [],
        metadata: { hasMore: true, nextCursor: "cursor-2" },
      })
      .mockRejectedValueOnce(new Error("Page failed"));

    await act(async () => {
      tree = renderer.create(<QuotasScreen />);
    });
    await flushPromises();
    const renderedTree = tree;
    if (!renderedTree) throw new Error("QuotasScreen did not render");

    const loadMore = renderedTree.root
      .findAllByType(TouchableOpacity)
      .find((node) =>
        node
          .findAllByType(Text)
          .some((text) => text.props.children === "Cargar más"),
      );
    expect(loadMore).toBeDefined();

    await act(async () => {
      loadMore?.props.onPress();
    });
    await flushPromises();

    const recoveredLoadMore = renderedTree.root
      .findAllByType(TouchableOpacity)
      .find((node) =>
        node
          .findAllByType(Text)
          .some((text) => text.props.children === "Cargar más"),
      );
    expect(recoveredLoadMore?.props.disabled).toBe(false);
  });

  it("keeps visible quotas and retries the same cursor when a later quota request fails", async () => {
    const firstTransaction = {
      id: "tx-1",
      merchant: "Primera compra",
      amount: 1000,
      currency: "CLP",
      transactionDate: "2026-01-01T12:00:00Z",
    };
    const secondTransaction = {
      ...firstTransaction,
      id: "tx-2",
      merchant: "Segunda compra",
    };
    const transactionWithoutQuotas = {
      ...firstTransaction,
      id: "tx-3",
      merchant: "Compra sin cuotas",
    };
    const firstQuota = {
      id: "quota-1",
      transactionId: firstTransaction.id,
      amount: 1000,
      currency: "CLP",
      status: "pending",
      dueDate: "2026-02-01T12:00:00Z",
    };
    const lastPage = {
      items: [secondTransaction, transactionWithoutQuotas],
      metadata: { hasMore: false, nextCursor: null },
    };

    mockGetCreditCards.mockResolvedValue({
      items: [{ id: "card-1", cardType: "Visa", cardLastDigits: "4242" }],
      metadata: { hasMore: false, nextCursor: null },
    });
    mockGetTransactionsByCreditCard
      .mockResolvedValueOnce({
        items: [firstTransaction],
        metadata: { hasMore: true, nextCursor: "cursor-2" },
      })
      .mockResolvedValueOnce(lastPage)
      .mockResolvedValueOnce(lastPage);
    mockGetQuotasByTransaction
      .mockResolvedValueOnce([firstQuota])
      .mockRejectedValueOnce(new Error("Quota request failed"))
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { ...firstQuota, id: "quota-2", transactionId: secondTransaction.id },
      ])
      .mockResolvedValueOnce([]);

    await act(async () => {
      tree = renderer.create(<QuotasScreen />);
    });
    await flushPromises();
    const renderedTree = tree;
    if (!renderedTree) throw new Error("QuotasScreen did not render");

    const quotaLabels = (merchant: string) =>
      renderedTree.root
        .findAllByType(Text)
        .filter((node) => node.props.children === merchant);
    const findLoadMore = () =>
      renderedTree.root
        .findAllByType(TouchableOpacity)
        .find((node) =>
          node
            .findAllByType(Text)
            .some((text) => text.props.children === "Cargar más"),
        );

    expect(quotaLabels(firstTransaction.merchant)).toHaveLength(1);
    const loadMore = findLoadMore();
    expect(loadMore?.props.disabled).toBe(false);
    await act(async () => {
      loadMore?.props.onPress();
    });
    await flushPromises();

    expect(mockGetTransactionsByCreditCard).toHaveBeenNthCalledWith(
      2,
      "card-1",
      50,
      "cursor-2",
    );
    expect(mockGetQuotasByTransaction).toHaveBeenNthCalledWith(
      2,
      "card-1",
      secondTransaction.id,
    );
    expect(quotaLabels(firstTransaction.merchant)).toHaveLength(1);
    expect(quotaLabels(secondTransaction.merchant)).toHaveLength(0);
    const retry = findLoadMore();
    expect(retry?.props.disabled).toBe(false);

    await act(async () => {
      retry?.props.onPress();
    });
    await flushPromises();

    expect(mockGetTransactionsByCreditCard).toHaveBeenNthCalledWith(
      3,
      "card-1",
      50,
      "cursor-2",
    );
    expect(mockGetQuotasByTransaction).toHaveBeenNthCalledWith(
      4,
      "card-1",
      secondTransaction.id,
    );
    expect(quotaLabels(firstTransaction.merchant)).toHaveLength(1);
    expect(quotaLabels(secondTransaction.merchant)).toHaveLength(1);
    expect(findLoadMore()).toBeUndefined();

    const createQuotas = renderedTree.root
      .findAllByType(TouchableOpacity)
      .find((node) =>
        node
          .findAllByType(Text)
          .some((text) => text.props.children === "Crear Cuotas"),
      );
    expect(createQuotas).toBeDefined();
    await act(async () => {
      createQuotas?.props.onPress();
    });

    expect(
      quotaLabels("Selecciona la compra a dividir en cuotas:"),
    ).toHaveLength(1);
    expect(quotaLabels(transactionWithoutQuotas.merchant)).toHaveLength(1);
  });

  it.each(["refresh", "card switch"])(
    "does not restore a pending page's cursor or transactions after a %s",
    async (replacement) => {
      const staleTransaction = {
        id: "stale-tx",
        merchant: "Compra anterior",
        amount: 1000,
        currency: "CLP",
        transactionDate: "2026-01-01T12:00:00Z",
      };
      let finishStalePage: (quotas: []) => void = () => {
        throw new Error("Later page did not request quotas");
      };
      mockGetCreditCards.mockResolvedValue({
        items: [
          { id: "card-1", cardType: "Visa", cardLastDigits: "4242" },
          { id: "card-2", cardType: "Mastercard", cardLastDigits: "1234" },
        ],
      });
      mockGetTransactionsByCreditCard
        .mockResolvedValueOnce({
          items: [],
          metadata: { hasMore: true, nextCursor: "cursor-2" },
        })
        .mockResolvedValueOnce({
          items: [staleTransaction],
          metadata: { hasMore: true, nextCursor: "stale-cursor" },
        })
        .mockResolvedValueOnce({
          items: [],
          metadata: { hasMore: false, nextCursor: null },
        });
      mockGetQuotasByTransaction.mockImplementationOnce(
        () =>
          new Promise<[]>((resolve) => {
            finishStalePage = resolve;
          }),
      );

      await act(async () => {
        tree = renderer.create(<QuotasScreen />);
      });
      const renderedTree = tree;
      if (!renderedTree) throw new Error("QuotasScreen did not render");
      const buttonWith = (label: string) =>
        renderedTree.root
          .findAllByType(TouchableOpacity)
          .find((button) =>
            button
              .findAllByType(Text)
              .some((text) => [text.props.children].flat().includes(label)),
          );

      await act(async () => {
        buttonWith("Cargar más")?.props.onPress();
      });
      expect(mockGetQuotasByTransaction).toHaveBeenCalledWith(
        "card-1",
        staleTransaction.id,
      );

      await act(async () => {
        if (replacement === "refresh") {
          await renderedTree.root.findByType(RefreshControl).props.onRefresh();
        } else {
          buttonWith("Mastercard")?.props.onPress();
        }
      });
      expect(mockGetTransactionsByCreditCard).toHaveBeenNthCalledWith(
        3,
        replacement === "refresh" ? "card-1" : "card-2",
        50,
        undefined,
      );
      expect(buttonWith("Cargar más")).toBeUndefined();

      await act(async () => {
        finishStalePage([]);
      });
      expect(buttonWith("Cargar más")).toBeUndefined();
      await act(async () => {
        buttonWith("Crear Cuotas")?.props.onPress();
      });
      expect(
        renderedTree.root
          .findAllByType(Text)
          .some(
            (text) =>
              text.props.children ===
              "Selecciona la compra a dividir en cuotas:",
          ),
      ).toBe(true);
      expect(buttonWith(staleTransaction.merchant)).toBeUndefined();
    },
  );
});
