/**
 * "Verify financing" — the financing verification and the Synchrony payment, on the Take-payment
 * panel (Kyle, 2026-10-08, one-estimating-system plan decisions 7 and 12; Phase 6 Unit 6A; reworked
 * 2026-11-28, financing without a required deposit).
 *
 *   7.  Fee = 50% of the plan's Synchrony rate x the balance the fee is worked on; financed =
 *       balance + fee. Shown as its own line, never folded in. (Internal: the customer never sees it.)
 *   8.  SUPERSEDED 2026-11-28 (Kyle: "I want to try and get a deposit and will give a 3% discount for
 *       those who do. If they can't there is no discunt and they get full price."): financing is
 *       allowed with OR without the one-third deposit.
 *         With the deposit: the deposit must be collected first; "Deposit discount (3%)" comes off.
 *         No deposit: no discount; the verification unticks "Deposit required" so the job can be scheduled.
 *   12. The plan is chosen when the customer applies at Synchrony, and verified HERE.
 *
 * Kyle, 2026-11-28: "we do not see if the customer applies for financing because it is separate from
 * our system ... We need a verificaton of their financing and of deposit paid with that option chosen
 * and what plan they picked." Asked what verifies it: "Synchrony approval number". So this ONE card
 * (the one tool - the old "Pay balance with Synchrony" became it) records, in one step: the option,
 * the plan and Synchrony's approval number, saves who verified and when, and applies the fee.
 *
 * The flow, in the order the office clicks it:
 *   1. The status line shows what the customer chose on their own estimate page ("Financing chosen —
 *      with deposit — Plan 965 — not verified"), or nothing when they chose nothing yet.
 *   2. "Verify financing" → option and plan prefilled from the customer's choice (changeable: the
 *      office sets them when the customer told us by phone), and Synchrony's approval number, which
 *      is REQUIRED → "Save verification". The fee is now on the invoice: the balance carries it, the
 *      card paths are greyed with the reason, and the customer's copies read the balance as "Amount financed through Synchrony" with the fee inside it - no fee line, no fee amount (Kyle, 2026-11-28, "Remove from customer view"). The office copies and this screen keep the fee as its own line.
 *   3. Later, when Synchrony has approved and the customer has released the funds:
 *      "Record Synchrony payment" — plan (fixed), authorization number, amount (fixed: the whole
 *      financed amount, no partial releases) — closes the balance. The server captures Synchrony's cut
 *      and the net funded from the fee's rate snapshot. Greyed WITH the reason when the deposit is no
 *      longer in or the balance drifted off the fee's base (2026-10-09).
 *   Exit (standing rule): "Remove verification", reason required, until the Synchrony payment is
 *   recorded (it puts a deposit-required tick back that the verification took off); after that the fee
 *   is LOCKED and the exit is voiding the payment (VoidPaymentButton, administrator only), which
 *   unlocks it. The customer's choice is cleared from the same card ("Clear the customer's choice").
 *   Greyed with the reason, never hidden.
 *   A LOCKED fee is PAID (2026-10-09): whatever is still owed after it — a deposit check that
 *   bounced and was voided — is plain invoice money, and card, QR, cash and check reopen for it
 *   (`financingInProgress` below is the one test every closed control reads).
 */

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import type { PaymentInfo } from "../lib/api";
import { money } from "../lib/utils";
import type { FinancingChoiceOption } from "../../../shared/financing";
import { FINANCING_CHOICE_LABEL, feeBaseDrifted, financingStatusLine } from "../../../shared/financingDisplay";

/** The sentence every closed card path shows while a fee is applied (the server says the same). */
export const FINANCING_IN_PROGRESS = "Financing in progress — balance is being paid through Synchrony";

/** The cap on Synchrony's approval number (the server's FINANCING_AUTH_MAX). */
export const FINANCING_APPROVAL_MAX = 60;

/**
 * The one state that closes the other rails (the server's financingFee.ts financingInProgress,
 * same rule): a fee is on the invoice and NOT yet paid through Synchrony. A locked fee (the
 * Synchrony payment is recorded) is paid — anything still owed after it is plain invoice money and
 * every rail is open for it (review finding, 2026-10-09).
 */
export function financingInProgress(info: Pick<PaymentInfo, "financingFee">): boolean {
  return Boolean(info.financingFee && !info.financingFee.locked);
}

/**
 * Decision 7 holds only on the balance the fee was worked on (the server's feeBaseDriftReason, same
 * words): a change order signed after the fee went on, or a payment voided, moves the balance, and
 * "balance + fee" would be a new balance plus a fee worked on the old one. Null when they agree, or
 * when an older server build sends no balanceBeforeFee (the server still refuses the record).
 */
export function synchronyDriftReason(info: Pick<PaymentInfo, "financingFee" | "balanceBeforeFee">): string | null {
  const fee = info.financingFee;
  if (!fee || fee.locked || info.balanceBeforeFee == null) return null;
  if (!feeBaseDrifted(fee.feeBase, info.balanceBeforeFee)) return null;
  return `The balance changed since the financing was verified — the fee was worked on $${fee.feeBase.toFixed(2)} and the balance is now $${info.balanceBeforeFee.toFixed(2)} (a change order joined the invoice, or a payment was voided). Remove the verification (with a reason) and verify again so the fee is worked on the current balance.`;
}

/**
 * Why "Record Synchrony payment" is greyed while a fee is on and not yet paid: a deposit that is
 * REQUIRED is not in (voided, or "Deposit required" ticked again), or the balance drifted off the
 * fee's base (decision 7). Null when it can be recorded. The server refuses the same things.
 */
export function synchronyRecordBlockedReason(info: Pick<PaymentInfo, "financingFee" | "balanceBeforeFee" | "depositRequired" | "depositSatisfied">): string | null {
  const fee = info.financingFee;
  if (!fee || fee.locked) return null;
  return synchronyDepositReason(info) ?? synchronyDriftReason(info);
}

/** The query keys every money surface reads — all of them refetch after the fee or the payment changes. */
const MONEY_QUERY_KEYS: string[][] = [
  ["paymentInfo"], ["payments"], ["invoices"], ["financials"], ["jobs"], ["schedule"], ["calendar"],
  ["jobProfitability"], ["account-summary"], ["accounts"], ["financing-options"],
];

/**
 * The same words as the server's financingDepositReason. Since 2026-11-28 financing no longer
 * REQUIRES a deposit (Kyle: financing is allowed with or without the one-third deposit), so the only
 * deposit refusal left is a deposit that is ticked as required and not in. Applies to recording the
 * Synchrony payment; "with deposit" verification has its own, plainer reason (server-sent).
 */
export function synchronyDepositReason(info: Pick<PaymentInfo, "depositRequired" | "depositSatisfied">): string | null {
  if (info.depositRequired && !info.depositSatisfied) return "The 1/3 deposit has not been collected yet — financing is for the balance after the deposit.";
  return null;
}

/** Why the button is greyed, before the server is even asked (the server repeats the same rule). */
export function synchronyBlockedReason(info: Pick<PaymentInfo, "paidInFull" | "balance" | "financingFee">): string | null {
  if (info.financingFee) return "Financing is already verified on this invoice.";
  if (info.paidInFull) return "This invoice is paid in full — there is nothing to finance.";
  if (!(info.balance > 0)) return "Nothing is owed on this invoice.";
  return null;
}

const OPTIONS: FinancingChoiceOption[] = ["with_deposit", "no_deposit"];

export function SynchronyFinancing({ info, queryKey }: { info: PaymentInfo; queryKey: unknown[] }) {
  const queryClient = useQueryClient();
  const refetchMoney = () => {
    void queryClient.invalidateQueries({ queryKey });
    for (const key of MONEY_QUERY_KEYS) void queryClient.invalidateQueries({ queryKey: key });
  };
  const [choosing, setChoosing] = useState(false);
  // null = "not touched yet": the form shows the customer's choice, then falls back to a sensible default.
  const [pickedOption, setPickedOption] = useState<FinancingChoiceOption | null>(null);
  const [pickedPlan, setPickedPlan] = useState<string | null>(null);
  const [approval, setApproval] = useState("");
  const [recording, setRecording] = useState(false);
  const [authNumber, setAuthNumber] = useState("");
  const [amount, setAmount] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const fee = info.financingFee ?? null;
  const status = info.financingStatus ?? null;
  const blocked = synchronyBlockedReason(info);
  // The fee is on but a REQUIRED deposit is no longer in (voided, or ticked again), or the balance
  // drifted off the fee's base: the Synchrony payment cannot be recorded — greyed WITH the reason,
  // and the server refuses it too.
  const recordBlocked = synchronyRecordBlockedReason(info);

  const options = useQuery({
    queryKey: ["financing-options", info.estimateId],
    queryFn: () => api.financingOptions(info.estimateId),
    enabled: choosing && !fee,
  });
  const data = options.data;
  const option: FinancingChoiceOption | null = pickedOption ?? data?.choice?.option ?? null;
  const chosenPlan = data?.options.find((o) => o.planNumber === (pickedPlan ?? data?.choice?.planNumber)) ?? data?.options[0] ?? null;
  const approvalTrimmed = approval.trim();
  const withDepositBlocked = option === "with_deposit" ? data?.withDepositBlockedReason ?? null : null;
  const verifyBlockedReason = !option
    ? "Pick with deposit or no deposit."
    : withDepositBlocked
      ? withDepositBlocked
      : !approvalTrimmed
        ? "Type Synchrony's approval number first."
        : data?.blockedReason ?? null;

  const verify = useMutation({
    mutationFn: () => api.verifyFinancing(info.estimateId, { planNumber: chosenPlan!.planNumber, option: option!, approvalNumber: approvalTrimmed }),
    onSuccess: (f) => {
      setError(null);
      setNotice(
        `Financing verified — Plan ${f.planNumber}, approval #${f.approvalNumber ?? approvalTrimmed}. The balance now reads ${money(info.balance + f.fee - (f.depositDiscount ?? 0))} and is being paid through Synchrony.` +
        (f.option === "no_deposit" && info.depositRequired && !info.depositSatisfied ? " \"Deposit required\" was switched off so the job can be scheduled." : ""),
      );
      setChoosing(false); setApproval(""); setPickedOption(null); setPickedPlan(null);
      refetchMoney();
    },
    onError: (err) => { setNotice(null); setError((err as Error).message); },
  });

  const clearChoice = useMutation({
    mutationFn: () => api.clearFinancingChoice(info.estimateId),
    onSuccess: () => {
      setError(null);
      setNotice("The customer's financing choice was cleared.");
      refetchMoney();
    },
    onError: (err) => { setNotice(null); setError((err as Error).message); },
  });

  const removeFee = useMutation({
    mutationFn: (reason: string) => api.removeFinancingFee(fee!.id, reason),
    onSuccess: () => {
      setError(null);
      setNotice("Financing verification removed — the balance is back to the invoice amount and the pay link is open again.");
      refetchMoney();
    },
    onError: (err) => { setNotice(null); setError((err as Error).message); },
  });

  const recordPayment = useMutation({
    mutationFn: () =>
      api.recordPayment({
        amount: Number(amount),
        method: "synchrony",
        kind: "final",
        estimateId: info.estimateId,
        planNumber: fee!.planNumber,
        authNumber: authNumber.trim(),
      }),
    onSuccess: (row) => {
      setError(null);
      setRecording(false); setAuthNumber(""); setAmount("");
      setNotice(`Synchrony payment recorded — ${money(row.amount)} financed; Synchrony's cut ${money(row.financingCut ?? 0)}, ${money(row.financingNet ?? 0)} funded to Red Cedar.`);
      refetchMoney();
    },
    onError: (err) => { setNotice(null); setError((err as Error).message); },
  });

  const askRemove = () => {
    if (!fee) return;
    const reason = window.prompt(`Why is the financing verification (Plan ${fee.planNumber}${fee.approvalNumber ? `, approval #${fee.approvalNumber}` : ""}) being removed? (required — the record is kept)`);
    if (reason == null) return;
    if (!reason.trim()) { window.alert("A reason is required to remove the verification."); return; }
    removeFee.mutate(reason.trim());
  };

  const figures = chosenPlan && option ? (option === "with_deposit" ? chosenPlan.withDeposit : chosenPlan.noDeposit) : null;

  return (
    <div className="mt-3 rounded-lg border border-rce-border p-3">
      {/* Tier 4: where the financing stands, in the words every office screen uses. */}
      {status && (
        <p className="mb-2 text-sm font-medium" data-testid="financing-status">
          {financingStatusLine(status)}
        </p>
      )}
      {!fee && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="btn btn-secondary text-sm"
              disabled={Boolean(blocked)}
              title={blocked ?? "Verify the customer's financing: the option, the plan and Synchrony's approval number"}
              onClick={() => { setChoosing((v) => !v); setError(null); }}
            >
              {choosing ? "Cancel verification" : "Verify financing"}
            </button>
            {status && (
              <button
                type="button"
                className="btn btn-secondary text-sm"
                disabled={clearChoice.isPending}
                title="Takes the customer's financing choice off this invoice (they can choose again on their estimate page)"
                onClick={() => clearChoice.mutate()}
              >
                Clear the customer's choice
              </button>
            )}
            {blocked && <span className="text-xs text-rce-muted">{blocked}</span>}
          </div>
          {choosing && (
            <div className="mt-2 space-y-2 text-sm">
              {options.isLoading && <p className="text-xs text-rce-muted">Loading the plans…</p>}
              {options.error && <p className="text-xs text-red-700">{(options.error as Error).message}</p>}
              {data && data.options.length === 0 && (
                <p className="text-xs text-amber-800">No financing plan is switched on for this estimate — turn one on under Settings → Financing plans (Synchrony).</p>
              )}
              {data && chosenPlan && (
                <>
                  <p className="text-rce-muted">Balance owing before financing: <b className="text-rce-text">{money(data.balance)}</b></p>
                  <fieldset className="space-y-1">
                    <legend className="text-xs font-medium text-rce-soft">What the customer chose</legend>
                    {OPTIONS.map((o) => (
                      <label key={o} className="flex items-center gap-2">
                        <input
                          type="radio"
                          name="financing-option"
                          value={o}
                          checked={option === o}
                          onChange={() => setPickedOption(o)}
                        />
                        <span>{FINANCING_CHOICE_LABEL[o]}</span>
                      </label>
                    ))}
                  </fieldset>
                  <label className="flex flex-wrap items-center gap-2">
                    <span>Plan</span>
                    <select className="field" value={chosenPlan.planNumber} onChange={(e) => setPickedPlan(e.target.value)} aria-label="Synchrony plan">
                      {data.options.map((o) => (
                        <option key={o.planNumber} value={o.planNumber}>Plan {o.planNumber} — {o.description}</option>
                      ))}
                    </select>
                  </label>
                  {figures && (
                    <p>
                      Financing fee — Plan {chosenPlan.planNumber}: <b>{money(figures.fee)}</b>
                      {option === "with_deposit" && chosenPlan.withDeposit.discount > 0 && (
                        <>{" · "}Deposit discount (3%): <b>−{money(chosenPlan.withDeposit.discount)}</b></>
                      )}
                      {" · "}To run on Synchrony: <b>{money(figures.financed)}</b>
                    </p>
                  )}
                  <label className="flex flex-wrap items-center gap-2">
                    <span>Synchrony approval number</span>
                    <input
                      className="field w-52"
                      placeholder="Synchrony approval #"
                      aria-label="Synchrony approval number"
                      maxLength={FINANCING_APPROVAL_MAX}
                      value={approval}
                      onChange={(e) => setApproval(e.target.value)}
                    />
                  </label>
                  <button
                    type="button"
                    className="btn btn-primary text-sm"
                    disabled={verify.isPending || Boolean(verifyBlockedReason)}
                    title={verifyBlockedReason ?? undefined}
                    onClick={() => verify.mutate()}
                  >
                    {verify.isPending ? "Saving…" : "Save verification"}
                  </button>
                  {verifyBlockedReason && <p className="text-xs text-amber-800">{verifyBlockedReason}</p>}
                  {option === "no_deposit" && info.depositRequired && !info.depositSatisfied && (
                    <p className="text-xs text-rce-muted">No deposit: this switches "Deposit required" off so the job can be scheduled. Removing the verification ticks it back.</p>
                  )}
                </>
              )}
            </div>
          )}
        </>
      )}

      {fee && (
        <div className="space-y-2 text-sm">
          <p className="font-medium">Financing — Plan {fee.planNumber} ({fee.planDescription})</p>
          <p className="text-rce-muted">
            Financing fee — Plan {fee.planNumber}: <b className="text-rce-text">{money(fee.fee)}</b> on a balance of {money(fee.feeBase)}
            {(fee.depositDiscount ?? 0) > 0 && (
              <>{" · "}Deposit discount (3%): <b className="text-rce-text">−{money(fee.depositDiscount ?? 0)}</b></>
            )}
            {" · "}Amount to run on Synchrony: <b className="text-rce-text">{money(info.balance)}</b>
          </p>
          {fee.locked
            // Locked = paid (2026-10-09): the fee is inside the Synchrony payment, so anything still owed is plain invoice money and every rail is open for it.
            ? <p className="text-xs text-rce-muted">The financing fee was paid with the Synchrony payment. Anything still owed on this invoice is plain invoice money — card, cash, check and Zelle are open for it.</p>
            : <p className="text-xs text-amber-800">{FINANCING_IN_PROGRESS}. Card, cash and check are closed until the Synchrony payment is recorded or the verification is removed.</p>}
          {recordBlocked && <p className="text-xs text-amber-800">{recordBlocked}</p>}
          {fee.locked ? (
            <p className="text-xs text-green-700">Synchrony payment recorded against this financing.</p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {!info.paidInFull && (
                <button
                  type="button"
                  className="btn btn-primary text-sm"
                  disabled={Boolean(recordBlocked) && !recording}
                  title={recordBlocked ?? undefined}
                  onClick={() => { setRecording((v) => !v); setAmount(info.balance.toFixed(2)); setError(null); }}
                >
                  {recording ? "Cancel" : "Record Synchrony payment"}
                </button>
              )}
              <button
                type="button"
                className="btn btn-secondary text-sm"
                disabled={removeFee.isPending}
                title="Takes the financing off the invoice with a reason — the balance goes back to the invoice amount and the pay link reopens"
                onClick={askRemove}
              >
                Remove verification
              </button>
            </div>
          )}
          {fee.locked && (
            <button
              type="button"
              className="btn btn-secondary text-sm"
              disabled
              title="A Synchrony payment is recorded against this financing — void that payment first (administrator only); the verification unlocks when it is voided."
            >
              Remove verification
            </button>
          )}
          {recording && !fee.locked && (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-rce-border p-3">
              <span className="font-medium">Synchrony paid:</span>
              <span className="text-xs text-rce-muted">Plan {fee.planNumber}</span>
              <input
                className="field w-44"
                placeholder="Synchrony authorization #"
                aria-label="Synchrony authorization number"
                value={authNumber}
                onChange={(e) => setAuthNumber(e.target.value)}
              />
              {/*
                NO PARTIAL RELEASES (Kyle, 2026-10-08, decision 8: "I will not include partial
                releases"). The amount is what is owed — balance plus the fee, less any deposit
                discount — and is not editable: a smaller figure would lock the fee with money still
                owed and no rail left to take it. The server refuses anything but the full amount
                (review finding, 2026-10-09).
              */}
              <input className="field w-28" type="number" step="0.01" aria-label="Amount financed" value={amount} readOnly title="Synchrony releases the whole financed amount at once — no partial releases. If the customer is financing a different amount, remove the verification and verify again on the right balance." />
              <span className="text-xs text-rce-muted">the whole financed amount — Synchrony releases it at once, no partial releases</span>
              <button
                type="button"
                className="btn btn-primary text-sm"
                disabled={!authNumber.trim() || !(Number(amount) > 0) || recordPayment.isPending}
                title={!authNumber.trim() ? "Type Synchrony's authorization number first" : undefined}
                onClick={() => recordPayment.mutate()}
              >
                {recordPayment.isPending ? "Recording…" : "Record"}
              </button>
            </div>
          )}
        </div>
      )}
      {notice && <p className="mt-2 text-xs text-green-700">{notice}</p>}
      {error && <p className="mt-2 text-xs text-red-700">{error}</p>}
    </div>
  );
}
