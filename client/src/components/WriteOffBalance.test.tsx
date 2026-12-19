/**
 * "Write off balance…" (Grok team request, Kyle-approved 2026-12-13; plan
 * .claude/plans/2026-12-13-write-off-balance.md). These pin what Kyle clicks and reads:
 *
 *   - the button is on the Take-payment card, shown only while a balance is owing and no financing fee
 *     is in progress, and GREYED WITH THE REASON (not hidden) for a login without the power;
 *   - the form: Amount prefilled with the balance and never more than it, a Reason from the fixed
 *     list, "Other" needs words, an optional Note, "Write off" and "Cancel";
 *   - the row reads "Written off $4.87 · Small balance · 12/13/2026 · by Kyle" with "Reverse…" on it,
 *     a reversed one struck through; the status at $0 reads "Closed — written off", never "Paid in full".
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { renderWithProviders } from "../test/renderWithProviders";
import { PaymentPanel, receiptOffer } from "./PaymentPanel";
import { writeOffRowText } from "./WriteOffBalance";
import { api } from "../lib/api";
import type { PaymentInfo } from "../lib/api";
import { CRM_POWERS } from "../../../shared/crmPowers";
import { OWNER_NO_GRANT, PIN_SESSION, ownerWith } from "../test/sessions";

afterEach(() => {
  vi.restoreAllMocks();
});

const REASON = CRM_POWERS.write_off_balances.reason;
const WROTE_AT = "2026-12-13T18:00:00.000Z";

/** Invoice 2026-1125 shape: $82.89 billed, a $78.02 check in, $4.87 never collected. */
function info(overrides: Partial<PaymentInfo> = {}): PaymentInfo {
  return {
    estimateId: "root-1",
    number: "2026-1125",
    billedTotal: 82.89,
    depositDue: 0,
    depositRequired: false,
    documents: [{ id: "root-1", number: "2026-1125", revision: 1, title: "Outlet repair", kind: "invoice", signedAt: "2026-10-20T17:00:00.000Z", billedTotal: 82.89, depositRequired: false }],
    depositPaid: 0,
    totalPaid: 78.02,
    balance: 4.87,
    depositSatisfied: true,
    paidInFull: false,
    writtenOff: 0,
    closedByWriteOff: false,
    payUrl: "https://example.test/pay/tok",
    depositPayUrl: "https://example.test/pay/tok?type=deposit",
    stripeConfigured: false,
    email: null,
    payments: [
      { id: "pay-1", amount: 78.02, method: "check", kind: "final", status: "paid", paidAt: "2026-10-31T17:00:00.000Z", payer: "customer", checkNumber: "1042" },
    ],
    ...overrides,
  };
}

function writtenOffRow(over: Record<string, unknown> = {}): PaymentInfo["payments"][number] {
  return {
    id: "wo-1", amount: 4.87, method: "write_off", kind: "other", status: "paid", paidAt: WROTE_AT, payer: "customer",
    writeOffReason: "Small balance", writeOffBy: "Kyle", note: null, voidedAt: null, voidReason: null, ...over,
  };
}

const showPanel = (i: PaymentInfo, session = PIN_SESSION) => {
  vi.spyOn(api, "estimatePaymentInfo").mockResolvedValue(i);
  vi.spyOn(api, "session").mockResolvedValue(session);
  return renderWithProviders(<PaymentPanel estimateId="root-1" emailPanel={false} />);
};

describe("the Write off balance… button", () => {
  it("is on the Take payment card while a balance is owing", async () => {
    showPanel(info());
    expect(await screen.findByRole("button", { name: "Write off balance…" })).toBeEnabled();
  });

  it("is not offered at a $0 balance, and not while a financing fee is in progress", async () => {
    showPanel(info({ balance: 0, paidInFull: true, totalPaid: 82.89 }));
    await screen.findByText(/Take payment/);
    expect(screen.queryByRole("button", { name: "Write off balance…" })).not.toBeInTheDocument();
  });

  it("is hidden while financing is in progress (the balance carries the fee; only the Synchrony payment closes it)", async () => {
    showPanel(info({
      balance: 90, financingFee: { id: "fee-1", planNumber: "964", planDescription: "x", fee: 7.11, feeBase: 82.89, appliedAt: "2026-12-01T00:00:00.000Z", locked: false, lockedByPaymentId: null },
    }));
    await screen.findByText(/Take payment/);
    expect(screen.queryByRole("button", { name: "Write off balance…" })).not.toBeInTheDocument();
  });

  it("is GREYED with the reason for a login without the power — never hidden", async () => {
    showPanel(info(), OWNER_NO_GRANT);
    const button = await screen.findByRole("button", { name: "Write off balance…" });
    await waitFor(() => expect(button).toBeDisabled());
    expect(button).toHaveAttribute("title", REASON);
    expect(screen.getByText(REASON)).toBeInTheDocument();
  });

  it("is enabled for an owner login Kyle granted the power to", async () => {
    showPanel(info(), ownerWith("write_off_balances"));
    const button = await screen.findByRole("button", { name: "Write off balance…" });
    await waitFor(() => expect(button).toBeEnabled());
  });
});

describe("the form", () => {
  const open = async () => {
    fireEvent.click(await screen.findByRole("button", { name: "Write off balance…" }));
    return {
      amount: await screen.findByLabelText("Amount to write off") as HTMLInputElement,
      reason: screen.getByLabelText("Reason for the write-off") as HTMLSelectElement,
      save: screen.getByRole("button", { name: "Write off" }) as HTMLButtonElement,
    };
  };

  it("prefills the Amount with the balance, lists the five reasons, and needs one before 'Write off' works", async () => {
    showPanel(info());
    const { amount, reason, save } = await open();
    expect(amount.value).toBe("4.87");
    expect([...reason.options].map((o) => o.textContent)).toEqual(["Choose a reason…", "Uncollectible", "Customer dispute", "Small balance", "Courtesy", "Other"]);
    expect(save).toBeDisabled();
    fireEvent.change(reason, { target: { value: "small_balance" } });
    expect(save).toBeEnabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeInTheDocument();
  });

  it("will not take more than the balance, to the cent — it says so and 'Write off' stays off", async () => {
    showPanel(info());
    const { amount, reason, save } = await open();
    fireEvent.change(reason, { target: { value: "courtesy" } });
    fireEvent.change(amount, { target: { value: "4.88" } });
    expect(save).toBeDisabled();
    expect(screen.getByText(/More than the \$4\.87 still owing/)).toBeInTheDocument();
    fireEvent.change(amount, { target: { value: "4.87" } });
    expect(save).toBeEnabled();
    fireEvent.change(amount, { target: { value: "1.50" } }); // less is fine
    expect(save).toBeEnabled();
    fireEvent.change(amount, { target: { value: "0" } });
    expect(save).toBeDisabled();
  });

  it("'Other' needs words: the text box appears, and 'Write off' waits for it", async () => {
    showPanel(info());
    const { reason, save } = await open();
    expect(screen.queryByLabelText("Other reason")).not.toBeInTheDocument();
    fireEvent.change(reason, { target: { value: "other" } });
    const other = screen.getByLabelText("Other reason");
    expect(save).toBeDisabled();
    expect(screen.getByText(/"Other" needs a few words/)).toBeInTheDocument();
    fireEvent.change(other, { target: { value: "Estate closed" } });
    expect(save).toBeEnabled();
  });

  it("Cancel closes the form without writing anything", async () => {
    const write = vi.spyOn(api, "writeOffBalance");
    showPanel(info());
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByLabelText("Amount to write off")).not.toBeInTheDocument();
    expect(write).not.toHaveBeenCalled();
    // and reopening starts fresh from the balance
    fireEvent.click(screen.getByRole("button", { name: "Write off balance…" }));
    expect((await screen.findByLabelText("Amount to write off") as HTMLInputElement).value).toBe("4.87");
  });

  it("'Write off' posts the invoice, the amount, the reason key and the note — and refreshes the money screens", async () => {
    const write = vi.spyOn(api, "writeOffBalance").mockResolvedValue({} as Awaited<ReturnType<typeof api.writeOffBalance>>);
    const invalidate = vi.spyOn(QueryClient.prototype, "invalidateQueries");
    showPanel(info());
    const { reason, save } = await open();
    fireEvent.change(reason, { target: { value: "small_balance" } });
    fireEvent.change(screen.getByLabelText("Write-off note"), { target: { value: "Customer paid the quoted $78.02 by check on 10/31." } });
    fireEvent.click(save);
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(write).toHaveBeenCalledWith({ estimateId: "root-1", amount: 4.87, reason: "small_balance", note: "Customer paid the quoted $78.02 by check on 10/31." });
    await waitFor(() => expect(screen.queryByLabelText("Amount to write off")).not.toBeInTheDocument());
    // The money screens refetch (review finding F5): this card's own payment info, and every screen that reads money.
    const keys = invalidate.mock.calls.map((c) => JSON.stringify((c[0] as { queryKey?: unknown })?.queryKey));
    for (const key of [["paymentInfo", "root-1"], ["invoices"], ["financials"], ["jobs"], ["accounts"]]) expect(keys).toContain(JSON.stringify(key));
  });

  it("'Other' sends the typed words; the server's refusal is shown where the button was pressed", async () => {
    const write = vi.spyOn(api, "writeOffBalance").mockRejectedValue(new Error("This invoice has no balance owing — there is nothing to write off."));
    showPanel(info());
    const { reason, save } = await open();
    fireEvent.change(reason, { target: { value: "other" } });
    fireEvent.change(screen.getByLabelText("Other reason"), { target: { value: "Estate closed" } });
    fireEvent.click(save);
    await waitFor(() => expect(write).toHaveBeenCalledWith({ estimateId: "root-1", amount: 4.87, reason: "other", otherText: "Estate closed" }));
    expect(await screen.findByText(/nothing to write off/)).toBeInTheDocument();
  });
});

describe("what a write-off looks like once it is on the invoice", () => {
  it("reads 'Closed — written off' at $0, never 'Paid in full', and says what the customer actually paid", async () => {
    showPanel(info({ balance: 0, paidInFull: true, totalPaid: 82.89, writtenOff: 4.87, closedByWriteOff: true, payments: [writtenOffRow()] }));
    expect(await screen.findByText("Closed — written off")).toBeInTheDocument();
    expect(screen.queryByText("Paid in full")).not.toBeInTheDocument();
    // totalPaid 82.89 is the settlement figure; the customer paid 78.02 and $4.87 was written off.
    expect(screen.getByText(/Paid \$78\.02/)).toBeInTheDocument();
    // the summary line carries it too (and so does the row below it)
    expect(screen.getAllByText(/Written off \$4\.87/).length).toBeGreaterThanOrEqual(2);
  });

  it("a normal paid-in-full invoice still says 'Paid in full'", async () => {
    showPanel(info({ balance: 0, paidInFull: true, totalPaid: 82.89 }));
    expect(await screen.findByText("Paid in full")).toBeInTheDocument();
    expect(screen.queryByText("Closed — written off")).not.toBeInTheDocument();
  });

  it("the row reads 'Written off $4.87 · Small balance · <date> · by Kyle', muted, with 'Reverse…' instead of 'Void…'", async () => {
    showPanel(info({ balance: 0, paidInFull: true, totalPaid: 82.89, writtenOff: 4.87, closedByWriteOff: true, payments: [writtenOffRow(), ...info().payments] }));
    const row = await screen.findByTestId("write-off-row");
    expect(row.textContent).toBe(`Written off $4.87 · Small balance · ${new Date(WROTE_AT).toLocaleDateString()} · by Kyle`);
    expect(row.className).toContain("text-slate-500");
    expect(row.className).not.toContain("green");
    expect(row.className).not.toContain("line-through");
    expect(screen.getByRole("button", { name: "Reverse…" })).toBeEnabled();
    // the ordinary check keeps its own "Void…"
    expect(screen.getAllByRole("button", { name: "Void…" })).toHaveLength(1);
  });

  it("'Reverse…' asks for a reason (required) and posts the existing void", async () => {
    const voidIt = vi.spyOn(api, "voidPayment").mockResolvedValue({ ok: true, id: "wo-1", voidedAt: WROTE_AT, voidedBy: "Kyle", voidReason: "x" });
    const prompt = vi.spyOn(window, "prompt").mockReturnValue("Customer says he will pay it");
    vi.spyOn(window, "confirm").mockReturnValue(true);
    showPanel(info({ balance: 0, paidInFull: true, totalPaid: 82.89, writtenOff: 4.87, closedByWriteOff: true, payments: [writtenOffRow()] }));
    fireEvent.click(await screen.findByRole("button", { name: "Reverse…" }));
    expect(prompt.mock.calls[0][0]).toMatch(/write-off being reversed/);
    await waitFor(() => expect(voidIt).toHaveBeenCalledWith("wo-1", "Customer says he will pay it"));
  });

  it("'Reverse…' with no reason posts nothing", async () => {
    const voidIt = vi.spyOn(api, "voidPayment");
    vi.spyOn(window, "prompt").mockReturnValue("   ");
    const alertSpy = vi.spyOn(window, "alert").mockImplementation(() => undefined);
    showPanel(info({ balance: 0, paidInFull: true, totalPaid: 82.89, writtenOff: 4.87, closedByWriteOff: true, payments: [writtenOffRow()] }));
    fireEvent.click(await screen.findByRole("button", { name: "Reverse…" }));
    expect(alertSpy).toHaveBeenCalled();
    expect(voidIt).not.toHaveBeenCalled();
  });

  it("'Reverse…' is greyed with the reason for a login without the power", async () => {
    showPanel(info({ balance: 0, paidInFull: true, totalPaid: 82.89, writtenOff: 4.87, closedByWriteOff: true, payments: [writtenOffRow()] }), OWNER_NO_GRANT);
    const button = await screen.findByRole("button", { name: "Reverse…" });
    await waitFor(() => expect(button).toBeDisabled());
    expect(button).toHaveAttribute("title", REASON);
  });

  it("a reversed write-off is struck through and says 'Reversed <date> — <reason>'; the balance is back and the button returns", async () => {
    showPanel(info({
      payments: [writtenOffRow({ voidedAt: "2026-12-14T18:00:00.000Z", voidReason: "Customer will pay" }), ...info().payments],
    }));
    const row = await screen.findByTestId("write-off-row");
    expect(row.className).toContain("line-through");
    expect(screen.getByText(/Reversed .* — Customer will pay/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Reverse…" })).not.toBeInTheDocument();
    expect(screen.queryByText("Closed — written off")).not.toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Write off balance…" })).toBeInTheDocument();
  });

  it("the Receipt choice is OFFERED on a written-off invoice once the balance is $0.00 - a receipt for the money really paid - and never reads 'paid in full' (review finding F2)", () => {
    const offer = receiptOffer(info({ balance: 0, paidInFull: true, totalPaid: 82.89, writtenOff: 4.87, closedByWriteOff: true }));
    expect(offer.blocked).toBeUndefined();
    expect(offer.label).toBe("Receipt — Invoice 2026-1125");
    expect(offer.label).not.toMatch(/paid in full/i);
    // an ordinary paid-in-full invoice keeps its words
    const plain = receiptOffer(info({ balance: 0, paidInFull: true, totalPaid: 82.89 }));
    expect(plain.blocked).toBeUndefined();
    expect(plain.label).toBe("Receipt — Invoice 2026-1125 paid in full");
    // a balance still owing (even a part written off) is still greyed with the ordinary reason
    expect(receiptOffer(info({ writtenOff: 1, totalPaid: 79.02, balance: 3.87 })).blocked).toMatch(/paid in full/);
  });

  it("writeOffRowText carries the note when there is one", () => {
    expect(writeOffRowText({ amount: 4.87, paidAt: WROTE_AT, writeOffReason: "Other — Estate closed", writeOffBy: "Michael", note: "Paid by check 10/31" }))
      .toBe(`Written off $4.87 · Other — Estate closed · ${new Date(WROTE_AT).toLocaleDateString()} · by Michael — Paid by check 10/31`);
  });
});
