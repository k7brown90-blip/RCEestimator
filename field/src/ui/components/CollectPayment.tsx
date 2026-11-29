/**
 * Collect payment in the driveway (Kyle, 2026-08-25). The customer scans the
 * QR or takes the shared link and pays on their own phone through Stripe
 * Checkout — the tech never touches a card number and can't change an amount.
 * Deposit collects first; the balance QR appears once the deposit is in.
 * Needs signal, deliberately: payment status has to be live to be trusted.
 *
 * Extracted from AssignmentScreen when the job-site screen arrived (Phase 2)
 * so both surfaces show the identical collection flow.
 */

import { useEffect, useState } from 'react'
import QRCode from 'qrcode'
import {
  clearVisitFinancingChoice, emailFinancing, emailPaymentRequest, emailReviewRequest, fetchVisitPaymentInfo, removeVisitFinancing, verifyVisitFinancing,
  type VisitPaymentInfo,
} from '../../lib/crmSync'
import { GOOGLE_REVIEW_URL } from '../../../../shared/reviewRequestUrl'
import type { FinancingChoiceOption } from '../../../../shared/financing'
import { FINANCING_CHOICE_LABEL, FINANCING_NO_DEPOSIT_CHOSEN, financingStatusLine } from '../../../../shared/financingDisplay'

/**
 * Which of the three collection states the screen is in (Phase 6 Unit 6A, 2026-10-09). Pure, so
 * the field suite (static markup, no DOM) can pin it: paid → nothing to collect; financing → the
 * read-only fee block below; collect → the QR / pay link / email-the-invoice flow as before.
 */
export function collectionModeFor(info: Pick<VisitPaymentInfo, 'paidInFull' | 'financing'>): 'paid' | 'financing' | 'collect' {
  if (info.paidInFull) return 'paid'
  if (info.financing) return 'financing'
  return 'collect'
}

/**
 * FINANCING IN PROGRESS (Kyle, 2026-10-08; Phase 6 Unit 6A). Read-only on site: the fee as its
 * own line and the balance it is inside, and the fact that it is being paid through Synchrony.
 * The QR, the pay link and "email the invoice" are NOT offered — the server has closed them
 * (chargeableAmount refuses; the pay page would only say so), and a QR that leads to a refusal
 * is worse than none. The office records the Synchrony payment on the CRM; the tech never
 * records one. The reason is the server's own sentence.
 */
export function FinancingInProgress({ info }: { info: Pick<VisitPaymentInfo, 'balance' | 'financing'> }) {
  if (!info.financing) return null
  return (
    <div className="space-y-1 rounded-lg bg-slate-900/60 p-2 text-xs text-slate-300">
      <p>
        Financing fee — Plan {info.financing.planNumber}: <b>${info.financing.fee.toFixed(2)}</b>
      </p>
      {info.financing.depositDiscount ? (
        <p>
          Deposit discount (3%): <b>−${info.financing.depositDiscount.toFixed(2)}</b>
        </p>
      ) : null}
      <p>
        Balance (fee {info.financing.depositDiscount ? 'and discount ' : ''}included): <b>${info.balance.toFixed(2)}</b>
      </p>
      <p className="text-amber-200">{info.financing.reason}.</p>
      <p className="text-[10px] text-slate-500">
        No QR or pay link while the balance is financed — the office records the Synchrony payment.
      </p>
    </div>
  )
}

/**
 * WHY FINANCING CANNOT START YET (Kyle, 2026-10-08, decision 8; Phase 6 Unit 6C). A customer asks
 * "can I finance this?" while the 1/3 deposit is still owing: the tech reads the server's reason
 * right here instead of promising something the office will have to refuse. Read-only, no button —
 * the office adds the fee and records the Synchrony payment on the CRM. Nothing when there is no
 * reason (financing is open, already on, or the invoice is paid).
 */
export function FinancingBlockedNote({ info }: { info: Pick<VisitPaymentInfo, 'financingBlocked'> }) {
  if (!info.financingBlocked) return null
  return (
    <p className="rounded-lg bg-slate-900/60 p-2 text-[11px] text-amber-200">
      Financing: {info.financingBlocked}
    </p>
  )
}

/**
 * WHERE THE FINANCING STANDS (Kyle, 2026-11-28, Tier 4): what the customer chose on their own
 * estimate page, then the verification - "Financing chosen — with deposit — Plan 965 — not verified".
 * Read-only; nothing when nothing was chosen. The same sentence the office's screens print.
 */
export function FinancingStatusLine({ info }: { info: Pick<VisitPaymentInfo, 'financingStatus'> }) {
  if (!info.financingStatus) return null
  return (
    <p className="rounded-lg bg-slate-900/60 p-2 text-[11px] font-medium text-sky-200" data-testid="financing-status">
      {financingStatusLine(info.financingStatus)}
    </p>
  )
}

/**
 * Why "Save verification" is greyed (the words are shown beside it), or null when it can be pressed. The
 * CRM card's own sentences: no plan switched on; no option; "with deposit" while the deposit is not in
 * ("Collect the deposit first, or switch to no deposit."); no approval number.
 */
export function verifyFinancingMissing(
  info: Pick<VisitPaymentInfo, 'financingPlans' | 'financingWithDepositBlocked'>,
  option: FinancingChoiceOption | null,
  approval: string,
): string | null {
  if ((info.financingPlans ?? []).length === 0) return 'No financing plan is switched on for this estimate.'
  if (!option) return 'Pick with deposit or no deposit.'
  if (option === 'with_deposit' && info.financingWithDepositBlocked) return info.financingWithDepositBlocked
  if (!approval.trim()) return "Type Synchrony's approval number first."
  return null
}

/**
 * The customer chose "No Deposit — Finance Full Balance" and it is not verified yet: no deposit request is
 * sent (the server refuses it), so the button is greyed with the reason instead of refused after the tap.
 */
export function noDepositChosenReason(info: Pick<VisitPaymentInfo, 'depositSatisfied' | 'financingStatus'>): string | null {
  return !info.depositSatisfied && info.financingStatus?.option === 'no_deposit' && !info.financingStatus.verified
    ? FINANCING_NO_DEPOSIT_CHOSEN
    : null
}

const OPTIONS: FinancingChoiceOption[] = ['with_deposit', 'no_deposit']

/**
 * "VERIFY FINANCING" ON SITE (Kyle, 2026-11-28: "We need a verificaton of their financing and of
 * deposit paid with that option chosen and what plan they picked" - "Synchrony approval number").
 * The customer is at the panel with their approval on their phone: the tech picks the option and the
 * plan (prefilled from what the customer chose on their estimate page) and types the approval number,
 * and the SAME server verification the office's card runs applies the fee. The server decides - with
 * the deposit it refuses until the deposit is in, and says so here in its own words.
 */
export function VerifyFinancing({ visitId, info, onDone }: {
  visitId: string
  info: Pick<VisitPaymentInfo, 'financingStatus' | 'financingPlans' | 'financingWithDepositBlocked' | 'paidInFull' | 'financing'>
  onDone: () => void
}) {
  const [open, setOpen] = useState(false)
  const [pickedOption, setPickedOption] = useState<FinancingChoiceOption | null>(null)
  const [pickedPlan, setPickedPlan] = useState<string | null>(null)
  const [approval, setApproval] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [clearing, setClearing] = useState(false)
  const plans = info.financingPlans ?? []
  // Once financing is verified (even with the Synchrony payment recorded and money still owed) this form has
  // nothing to do: the status line says so, and "Remove verification" is the exit while it can be removed.
  if (info.paidInFull || info.financing || info.financingStatus?.verified) return null
  const option = pickedOption ?? info.financingStatus?.option ?? null
  const planNumber = pickedPlan ?? info.financingStatus?.planNumber ?? plans[0]?.planNumber ?? null
  const approvalTrimmed = approval.trim()
  const chosenPlan = plans.find((p) => p.planNumber === planNumber) ?? null
  // The CRM card's own sentence: with deposit is greyed, with the reason, until the deposit is in.
  const missing = verifyFinancingMissing(info, option, approvalTrimmed)
  const figures = option === 'with_deposit' ? chosenPlan?.withDeposit : option === 'no_deposit' ? chosenPlan?.noDeposit : undefined

  const clearChoice = async () => {
    setClearing(true)
    setError(null)
    try {
      await clearVisitFinancingChoice(visitId)
      onDone()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setClearing(false)
    }
  }

  const save = async () => {
    if (!option || !planNumber) return
    setSaving(true)
    setError(null)
    try {
      await verifyVisitFinancing(visitId, { option, planNumber, approvalNumber: approvalTrimmed })
      setOpen(false)
      setApproval('')
      setPickedOption(null)
      setPickedPlan(null)
      onDone()
    } catch (err) {
      // The server's refusal (the deposit is not in, a balance changed) is readable text; shown as-is.
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-2">
      <button
        type="button"
        onClick={() => { setOpen((v) => !v); setError(null) }}
        className="w-full rounded-lg border border-sky-700 bg-sky-950/40 p-2 text-xs font-medium text-sky-200"
      >
        {open ? 'Cancel verification' : 'Verify financing'}
      </button>
      {open && (
        <div className="space-y-2 rounded-lg bg-slate-900/60 p-2 text-xs text-slate-200">
          <fieldset className="space-y-1">
            <legend className="text-[11px] text-slate-400">What the customer chose</legend>
            {OPTIONS.map((o) => (
              <label key={o} className="flex items-center gap-2">
                <input type="radio" name="field-financing-option" value={o} checked={option === o} onChange={() => setPickedOption(o)} />
                <span>{FINANCING_CHOICE_LABEL[o]}</span>
              </label>
            ))}
          </fieldset>
          <label className="flex items-center gap-2">
            <span>Plan</span>
            <select
              className="flex-1 rounded border border-slate-600 bg-slate-950 p-1"
              aria-label="Synchrony plan"
              value={planNumber ?? ''}
              onChange={(e) => setPickedPlan(e.target.value)}
            >
              {plans.map((p) => <option key={p.planNumber} value={p.planNumber}>Plan {p.planNumber} — {p.description}</option>)}
            </select>
          </label>
          {figures && (
            <p>
              Financing fee — Plan {planNumber}: <b>${figures.fee.toFixed(2)}</b>
              {option === 'with_deposit' && chosenPlan?.withDeposit && chosenPlan.withDeposit.discount > 0 && (
                <> · Deposit discount (3%): <b>−${chosenPlan.withDeposit.discount.toFixed(2)}</b></>
              )}
              {' · '}To run on Synchrony: <b>${figures.financed.toFixed(2)}</b>
            </p>
          )}
          <input
            className="w-full rounded border border-slate-600 bg-slate-950 p-2"
            placeholder="Synchrony approval #"
            aria-label="Synchrony approval number"
            maxLength={60}
            value={approval}
            onChange={(e) => setApproval(e.target.value)}
          />
          <button
            type="button"
            disabled={saving || Boolean(missing)}
            title={missing ?? undefined}
            onClick={() => void save()}
            className="w-full rounded-lg bg-sky-600 p-2 text-xs font-medium text-white disabled:opacity-40"
          >
            {saving ? 'Saving…' : 'Save verification'}
          </button>
          {missing && <p className="text-[11px] text-amber-200">{missing}</p>}
          {info.financingStatus && !info.financingStatus.verified && (
            <button
              type="button"
              disabled={clearing}
              onClick={() => void clearChoice()}
              className="w-full rounded-lg border border-slate-600 p-2 text-xs text-slate-200 disabled:opacity-40"
            >
              {clearing ? 'Clearing…' : "Clear the customer's choice"}
            </button>
          )}
          {error && <p className="rounded bg-red-950/60 p-2 text-xs text-red-200">{error}</p>}
        </div>
      )}
    </div>
  )
}

/**
 * THE EXIT FOR THE VERIFICATION (standing rule: nothing the app creates is permanent): "Remove
 * verification" with a reason, on the screen that created it. The record is kept; a "Deposit
 * required" tick the verification took off goes back on. Refused by the server once a Synchrony
 * payment is recorded against it (the office voids that payment first).
 */
export function RemoveFinancingVerification({ visitId, onDone }: { visitId: string; onDone: () => void }) {
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const remove = async () => {
    setSaving(true)
    setError(null)
    try {
      await removeVisitFinancing(visitId, reason.trim())
      setOpen(false)
      setReason('')
      onDone()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-2">
      <button
        type="button"
        onClick={() => { setOpen((v) => !v); setError(null) }}
        className="w-full rounded-lg border border-slate-600 p-2 text-xs text-slate-200"
      >
        {open ? 'Cancel' : 'Remove verification'}
      </button>
      {open && (
        <div className="space-y-2 rounded-lg bg-slate-900/60 p-2 text-xs text-slate-200">
          <input
            className="w-full rounded border border-slate-600 bg-slate-950 p-2"
            placeholder="Why is it being removed? (required)"
            aria-label="Reason for removing the verification"
            maxLength={300}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          <button
            type="button"
            disabled={saving || !reason.trim()}
            title={!reason.trim() ? 'Say why the verification is being removed' : undefined}
            onClick={() => void remove()}
            className="w-full rounded-lg bg-slate-600 p-2 text-xs font-medium text-white disabled:opacity-40"
          >
            {saving ? 'Removing…' : 'Remove it'}
          </button>
          {error && <p className="rounded bg-red-950/60 p-2 text-xs text-red-200">{error}</p>}
        </div>
      )}
    </div>
  )
}

export function CollectPayment({ visitId, startOpen = false, blockedReason = null }: {
  visitId: string
  startOpen?: boolean
  /**
   * Greyed WITH this reason, never hidden (Phase 7 U8, 2026-10-10): while a signature taken on this
   * phone has not reached the office there is no signed estimate to collect against — "Waiting for
   * the signature to reach the office" (design §2). The caller words it; this only prints it.
   */
  blockedReason?: string | null
}) {
  const [open, setOpen] = useState(startOpen)
  const [info, setInfo] = useState<VisitPaymentInfo | null | 'none'>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [loaded, setLoaded] = useState(false)
  // Bill in writing (Kyle, 2026-09-01): the customer who isn't standing there
  // gets the deposit request / final bill by email instead of a QR.
  const [emailState, setEmailState] = useState<'idle' | 'sending' | string>('idle')
  // The review ask, on its own (Kyle, 2026-10-01). `reviewSentTo` relabels the button to a
  // deliberate re-send the same way QuoteScreen's estimate-email button already does — see
  // its 2026-10-01 comment for why a second press must be a decision, not a stale default.
  const [reviewState, setReviewState] = useState<'idle' | 'sending' | string>('idle')
  const [reviewSentTo, setReviewSentTo] = useState<string | null>(null)
  const [showReviewQr, setShowReviewQr] = useState(false)
  const [reviewQrSrc, setReviewQrSrc] = useState<string | null>(null)
  // Financing, on its own (Kyle, 2026-10-01). Its own error slot rather than the shared one:
  // this send sits beside the review ask, and a failure here must not read as that one failing.
  const [financingState, setFinancingState] = useState<'idle' | 'sending'>('idle')
  const [financingSentTo, setFinancingSentTo] = useState<string | null>(null)
  const [financingError, setFinancingError] = useState<string | null>(null)

  const sendBill = async (kind: 'deposit' | 'balance') => {
    setEmailState('sending')
    setError(null)
    try {
      const r = await emailPaymentRequest(visitId, kind)
      setEmailState(`✓ ${kind === 'deposit' ? 'Deposit request' : 'Invoice'} emailed to ${r.to} — $${r.amount.toFixed(2)} due`)
    } catch (err) {
      setEmailState('idle')
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const sendFinancing = async () => {
    const estimateId = info !== 'none' && info ? info.estimateId : undefined
    if (!estimateId) return
    setFinancingState('sending')
    setFinancingError(null)
    try {
      const r = await emailFinancing(estimateId)
      setFinancingSentTo(r.to)
    } catch (err) {
      // The server's refusal — no customer email, estimate gone — is readable text; surfaced as-is.
      setFinancingError(err instanceof Error ? err.message : String(err))
    } finally {
      setFinancingState('idle')
    }
  }

  const sendReview = async () => {
    setReviewState('sending')
    setError(null)
    try {
      const r = await emailReviewRequest(visitId)
      setReviewSentTo(r.to)
      setReviewState('idle')
    } catch (err) {
      setReviewState('idle')
      // The server's refusal — job not completed, already asked on this job, no email on
      // file — is readable text; surfaced as-is.
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const toggleReviewQr = () => {
    if (showReviewQr) { setShowReviewQr(false); return }
    setShowReviewQr(true)
    if (!reviewQrSrc) {
      void QRCode.toDataURL(GOOGLE_REVIEW_URL, { margin: 1, width: 220 }).then(setReviewQrSrc)
    }
  }

  const load = async () => {
    setLoading(true)
    setError(null)
    try {
      const result = await fetchVisitPaymentInfo(visitId)
      setInfo(result ?? 'none')
      setLoaded(true)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (open && !loaded) void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  if (blockedReason !== null) {
    return (
      <div className="space-y-1">
        <button
          type="button"
          disabled
          title={blockedReason}
          className="w-full cursor-not-allowed rounded-lg border border-emerald-800 bg-emerald-950/40 p-2 text-xs text-emerald-200 opacity-50"
        >
          💳 Collect payment
        </button>
        <p className="text-[11px] text-amber-200">{blockedReason}</p>
      </div>
    )
  }

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="w-full rounded-lg border border-emerald-800 bg-emerald-950/40 p-2 text-xs text-emerald-200"
      >
        💳 Collect payment
      </button>
    )
  }

  const noDepositChosen = info && info !== 'none' ? noDepositChosenReason(info) !== null : false
  return (
    <div className="space-y-2 rounded-lg border border-emerald-800 bg-emerald-950/30 p-3">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-emerald-200">Collect payment</span>
        <span className="flex gap-3">
          <button type="button" className="text-xs text-sky-300 underline" onClick={() => void load()}>
            {loading ? 'checking…' : 'refresh'}
          </button>
          <button type="button" className="text-xs text-slate-400 underline" onClick={() => setOpen(false)}>
            close
          </button>
        </span>
      </div>
      {error && <p className="rounded bg-red-950/60 p-2 text-xs text-red-200">{error}</p>}
      {info === 'none' && (
        <p className="text-xs text-slate-400">No signed estimate on this visit yet — nothing to collect.</p>
      )}
      {info && info !== 'none' && (
        <>
          <p className="text-xs text-slate-300">
            Invoice {info.number} · total ${info.billedTotal.toFixed(2)}
            {info.totalPaid > 0 && ` · paid $${info.totalPaid.toFixed(2)}`}
          </p>
          {/*
            WHAT THEY ARE PAYING FOR (2026-09-29). On a job with a diagnostic plus its resolutions
            change order this is ONE invoice made of two documents, and the tech is the person the
            customer asks. The server has always had this list; the screen showed only the total,
            so the tech had nothing to point at.
          */}
          {(info.documents?.length ?? 0) > 1 && (
            <ul className="space-y-0.5 rounded-lg bg-slate-900/60 p-2 text-[11px] text-slate-400">
              {info.documents!.map((d) => (
                <li key={d.number} className="flex justify-between gap-2">
                  <span>
                    {d.kind === 'change_order' ? 'Change order' : 'Invoice'} {d.number} — {d.title}
                  </span>
                  <span className="tabular-nums">${d.billedTotal.toFixed(2)}</span>
                </li>
              ))}
              <li className="border-t border-slate-700 pt-0.5 font-medium text-slate-300">
                One invoice, one payment.
              </li>
            </ul>
          )}
          {/*
            FINANCING AND THE REVIEW ASK, STANDALONE (Kyle, 2026-10-01: "I also need to have the
            financing link available to email on its own along with a google review request to
            email on its own" / "These should be a manual send both from the field app and from
            the CRM"). Shown regardless of paid-in-full, same as the CRM's PaymentPanel.
          */}
          {/*
            LIVE as of 2026-10-01. This shipped disabled for a day because the visit's payment
            info did not carry the estimate id this send is keyed by — the route had it and was
            dropping it. The id is in the payload now, so the button works. It stays GREYED WITH
            THE REASON (never hidden) on the older-build case where the id is absent, per
            CLAUDE.md click-through rule 5.
          */}
          <button
            type="button"
            disabled={!info.estimateId || financingState === 'sending'}
            title={info.estimateId
              ? undefined
              : "This visit's payment info is from an older app version and doesn't carry the estimate id this send needs. Send financing from the CRM."}
            onClick={() => void sendFinancing()}
            className="w-full rounded-lg border border-slate-600 p-2 text-xs text-slate-200 disabled:opacity-40"
          >
            {financingState === 'sending'
              ? 'Sending…'
              : financingSentTo
                ? '📧 Send the financing link again'
                : '📧 Email the financing link'}
          </button>
          {financingSentTo && (
            <p className="rounded bg-emerald-900/50 p-2 text-xs text-emerald-200">
              Financing link emailed to {financingSentTo}.
            </p>
          )}
          {financingError && (
            <p className="rounded bg-red-950/60 p-2 text-xs text-red-200">{financingError}</p>
          )}
          <button
            type="button"
            disabled={reviewState === 'sending'}
            onClick={() => void sendReview()}
            className="w-full rounded-lg border border-emerald-700 bg-emerald-950/40 p-2 text-xs font-medium text-emerald-200 disabled:opacity-50"
          >
            {reviewState === 'sending'
              ? 'Sending…'
              : reviewSentTo
                ? '📧 Send it again'
                : '📧 Email a review request'}
          </button>
          {reviewSentTo && (
            <p className="rounded bg-emerald-900/50 p-2 text-xs text-emerald-200">
              Review request emailed to {reviewSentTo}.
            </p>
          )}
          {/*
            THE REVIEW QR — ask in person (Kyle, 2026-10-01). Generated client-side from
            GOOGLE_REVIEW_URL with the same `qrcode` package the CRM uses — never a server route;
            see shared/reviewRequestUrl.ts for why this one must stay client-drawn.
          */}
          <button
            type="button"
            onClick={toggleReviewQr}
            className="w-full rounded-lg border border-slate-600 p-2 text-xs text-slate-200"
          >
            {showReviewQr ? 'Hide review QR' : 'Review QR (in person)'}
          </button>
          {showReviewQr && (
            <div className="rounded-lg bg-white p-2 text-center">
              {reviewQrSrc ? (
                <img src={reviewQrSrc} alt="Scan to leave a Google review" className="mx-auto h-44 w-44" />
              ) : (
                <p className="flex h-44 w-44 items-center justify-center text-xs text-slate-500">Generating…</p>
              )}
            </div>
          )}

          {collectionModeFor(info) === 'paid' ? (
            <p className="rounded bg-emerald-900/60 p-2 text-sm font-medium text-emerald-200">
              ✓ Paid in full — nothing to collect.
            </p>
          ) : collectionModeFor(info) === 'financing' ? (
            <>
              <FinancingStatusLine info={info} />
              <FinancingInProgress info={info} />
              <RemoveFinancingVerification visitId={visitId} onDone={() => void load()} />
            </>
          ) : (
            <>
              <div className="rounded-lg bg-white p-2 text-center">
                <p className="mb-1 text-xs font-medium text-slate-800">
                  {info.depositSatisfied
                    ? `Balance due: $${info.balance.toFixed(2)} — customer scans:`
                    : `Deposit due: $${(info.depositDue - info.depositPaid).toFixed(2)} — customer scans:`}
                </p>
                <img
                  src={info.depositSatisfied ? info.qrUrl : info.depositQrUrl}
                  alt="Payment QR"
                  className="mx-auto h-44 w-44"
                />
              </div>
              <div className="flex gap-2">
                <a
                  href={info.depositSatisfied ? info.payUrl : info.depositPayUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="flex-1 rounded-lg bg-sky-600 p-2 text-center text-xs font-medium text-white"
                >
                  Open pay page
                </a>
                {typeof navigator.share === 'function' && (
                  <button
                    type="button"
                    className="flex-1 rounded-lg border border-slate-600 p-2 text-xs text-slate-200"
                    onClick={() =>
                      void navigator.share({
                        title: 'Red Cedar Electric — pay online',
                        url: info.depositSatisfied ? info.payUrl : info.depositPayUrl,
                      }).catch(() => {})
                    }
                  >
                    Share link
                  </button>
                )}
              </div>
              <button
                type="button"
                disabled={emailState === 'sending' || noDepositChosen}
                title={noDepositChosen ? FINANCING_NO_DEPOSIT_CHOSEN : undefined}
                onClick={() => void sendBill(info.depositSatisfied ? 'balance' : 'deposit')}
                className="w-full rounded-lg border border-emerald-700 bg-emerald-950/40 p-2 text-xs font-medium text-emerald-200 disabled:opacity-50"
              >
                {/* One vocabulary across both apps (2026-09-29) — the CRM's button says
                    "Email invoice NNNN — $X due" for this same send. */}
                {emailState === 'sending'
                  ? 'Sending…'
                  : info.depositSatisfied
                    ? `📧 Email invoice ${info.number} instead — $${info.balance.toFixed(2)} due`
                    : '📧 Email the deposit request instead'}
              </button>
              {noDepositChosen && <p className="text-[11px] text-amber-200">{FINANCING_NO_DEPOSIT_CHOSEN}</p>}
              {emailState !== 'idle' && emailState !== 'sending' && (
                <p className="rounded bg-emerald-900/50 p-2 text-xs text-emerald-200">{emailState}</p>
              )}
              <FinancingBlockedNote info={info} />
              <FinancingStatusLine info={info} />
              <VerifyFinancing visitId={visitId} info={info} onDone={() => void load()} />
              <p className="text-[10px] text-slate-500">
                Tap refresh after they pay — the paid mark comes from the office record, live.
              </p>
            </>
          )}
        </>
      )}
    </div>
  )
}
