import React from "react";
import { Platform } from "react-native";
import renderer, { act } from "react-test-renderer";
import BillingPeriodFormModal from "@/features/billingPeriods/components/BillingPeriodFormModal";

jest.mock("@expo/vector-icons", () => ({ Ionicons: () => null }));

const platform = Platform as { OS: typeof Platform.OS };
const originalOS = platform.OS;

beforeEach(() => {
  platform.OS = "web";
});

afterEach(() => {
  platform.OS = originalOS;
});

async function submitSuggestion(
  initialData: React.ComponentProps<
    typeof BillingPeriodFormModal
  >["initialData"],
) {
  const onSubmit = jest.fn().mockResolvedValue(undefined);
  const onClose = jest.fn();
  let tree!: renderer.ReactTestRenderer;

  await act(async () => {
    tree = renderer.create(
      <BillingPeriodFormModal
        visible
        isOrphanSuggestion
        initialData={initialData}
        onClose={onClose}
        onSubmit={onSubmit}
      />,
    );
  });

  const submit = tree.root.findAll(
    (node) =>
      node.props.accessibilityLabel === "Crear período" &&
      typeof node.props.onPress === "function",
  )[0];
  try {
    if (!submit) throw new Error("Missing create period button");
    expect(submit.props.disabled).toBe(false);
    await act(async () => {
      await submit.props.onPress();
    });
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
    return onSubmit.mock.calls[0][0];
  } finally {
    await act(async () => tree.unmount());
  }
}

it("submits an untouched sync suggestion with the expected month and calendar dates", async () => {
  await expect(
    submitSuggestion({
      creditCardId: "card-1",
      month: "Diciembre 2026",
      startDate: "2026-11-21T00:00:00.000Z",
      endDate: "2026-12-21T00:00:00.000Z",
    }),
  ).resolves.toEqual({
    creditCardId: "card-1",
    month: "2026-12",
    startDate: "2026-11-21",
    endDate: "2026-12-21",
    dueDate: "2027-01-10",
  });
});

it("preserves an already canonical month and a supplied due date", async () => {
  const suggestion = {
    creditCardId: "card-1",
    month: "2027-01",
    startDate: "2026-11-22",
    endDate: "2026-12-21",
    dueDate: "2027-01-08",
  };
  await expect(submitSuggestion(suggestion)).resolves.toEqual(suggestion);
});
