/**
 * Collect payment while the balance is financed (Kyle, 2026-10-08; Phase 6 Unit 6A).
 *
 * The server closes the QR / pay link while a financing fee is on the invoice (chargeableAmount
 * refuses with "Financing in progress"), so the screen must not offer them: the tech sees the fee
 * as its own line, the balance it is inside, and the reason — read-only. The field never records
 * a Synchrony payment; that is the office's, on the CRM payment panel.
 *
 * The field suite renders static markup (no DOM), so the branch is pinned through the pure
 * `collectionModeFor` and the `FinancingInProgress` block the loaded screen mounts.
 */

import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { CollectPayment, FinancingBlockedNote, FinancingInProgress, FinancingStatusLine, RemoveFinancingVerification, VerifyFinancing, collectionModeFor, noDepositChosenReason, verifyFinancingMissing } from './CollectPayment'
import { FINANCING_NO_DEPOSIT_CHOSEN } from '../../../../shared/financingDisplay'

const REASON = 'Financing in progress — balance is being paid through Synchrony'
const financing = { planNumber: '965', planDescription: '11.99% APR until paid in full', fee: 8.64, reason: REASON }

describe('collectionModeFor', () => {
  it('paid in full wins; then financing; otherwise the ordinary collect flow', () => {
    expect(collectionModeFor({ paidInFull: true, financing })).toBe('paid')
    expect(collectionModeFor({ paidInFull: false, financing })).toBe('financing')
    expect(collectionModeFor({ paidInFull: false, financing: null })).toBe('collect')
    expect(collectionModeFor({ paidInFull: false })).toBe('collect') // an older server build leaves it out
  })
})

describe('FinancingInProgress', () => {
  it('shows the fee as its own line, the balance it is inside, and the server\'s reason — nothing to tap', () => {
    const html = renderToStaticMarkup(<FinancingInProgress info={{ balance: 291.97, financing }} />)
    expect(html).toContain('Financing fee — Plan 965')
    expect(html).toContain('$8.64')
    expect(html).toContain('$291.97')
    expect(html).toContain(REASON)
    expect(html).toContain('the office records the Synchrony payment')
    // No QR, no pay link, no email-the-invoice, no recording control.
    expect(html).not.toContain('Payment QR')
    expect(html).not.toContain('Open pay page')
    expect(html).not.toContain('Email invoice')
    expect(html).not.toContain('Record')
    expect(html).not.toContain('<a ')
    expect(html).not.toContain('<button')
  })

  it('carries no rate: the fee and the balance are the only figures', () => {
    const html = renderToStaticMarkup(<FinancingInProgress info={{ balance: 291.97, financing }} />)
    expect(html).not.toMatch(/%/)
    expect(html).not.toMatch(/rate/i)
  })

  it('renders nothing when there is no financing on the visit', () => {
    expect(renderToStaticMarkup(<FinancingInProgress info={{ balance: 283.33, financing: null }} />)).toBe('')
  })
})

describe('FinancingBlockedNote (Phase 6 Unit 6C — decision 8)', () => {
  const DEPOSIT_REASON = 'The 1/3 deposit has not been collected yet — financing is for the balance after the deposit.'

  it("shows the server's reason on the payment screen, read-only — no button, no link, no rate", () => {
    const html = renderToStaticMarkup(<FinancingBlockedNote info={{ financingBlocked: DEPOSIT_REASON }} />)
    expect(html).toContain('Financing: ')
    // renderToStaticMarkup escapes nothing in this sentence, but the em dash must survive.
    expect(html).toContain('The 1/3 deposit has not been collected yet')
    expect(html).not.toContain('<button')
    expect(html).not.toContain('<a ')
    expect(html).not.toMatch(/%/)
  })

  it('renders nothing when financing is open, already on, or the invoice is paid (null) or the server is older (absent)', () => {
    expect(renderToStaticMarkup(<FinancingBlockedNote info={{ financingBlocked: null }} />)).toBe('')
    expect(renderToStaticMarkup(<FinancingBlockedNote info={{}} />)).toBe('')
  })
})

describe('CollectPayment closed', () => {
  it('is just the button — no Synchrony word on a screen a customer may be glancing at', () => {
    const html = renderToStaticMarkup(<CollectPayment visitId="visit-1" />)
    expect(html).toContain('Collect payment')
    expect(html.toLowerCase()).not.toContain('synchrony')
  })

  it('greyed WITH the reason, never hidden, while a signature taken on this phone has not reached the office (Phase 7 U8)', () => {
    const html = renderToStaticMarkup(<CollectPayment visitId="visit-1" blockedReason="Waiting for the signature to reach the office" />)
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>💳 Collect payment</)
    expect(html).toContain('Waiting for the signature to reach the office')
    // Nothing to tap through to: no QR, no pay link, no email.
    expect(html).not.toContain('Payment QR')
    expect(html).not.toContain('Email invoice')
    // Even when asked to start open: the block wins.
    expect(renderToStaticMarkup(<CollectPayment visitId="visit-1" startOpen blockedReason="Waiting for the signature to reach the office" />)).not.toContain('refresh')
  })
})

/**
 * VERIFY FINANCING ON SITE (Kyle, 2026-11-28). Static markup, so the closed states and the greyed
 * reasons are pinned here; the requests are pinned in lib/crmSync.financingVerify.test.ts and the
 * server's rules (deposit in for "with deposit", "Deposit required" switched off for "no deposit",
 * the exit) in tests/financingTiers.test.ts through the real routes.
 */
describe('FinancingStatusLine (Tier 4)', () => {
  const status = { option: 'with_deposit' as const, planNumber: '965', chosenAt: null, chosenBy: 'customer', verified: false, approvalNumber: null, verifiedAt: null, verifiedBy: null }

  it('prints what the customer chose, and that it is not verified', () => {
    const html = renderToStaticMarkup(<FinancingStatusLine info={{ financingStatus: status }} />)
    expect(html).toContain('Financing chosen — with deposit — Plan 965 — not verified')
  })

  it('prints the verification with the approval number', () => {
    const html = renderToStaticMarkup(<FinancingStatusLine info={{ financingStatus: { ...status, option: 'no_deposit', verified: true, approvalNumber: 'SYN-APPR-1' } }} />)
    expect(html).toContain('Financing verified — no deposit — Plan 965 — approval #SYN-APPR-1')
  })

  it('renders nothing when nothing was chosen (or the server is older)', () => {
    expect(renderToStaticMarkup(<FinancingStatusLine info={{ financingStatus: null }} />)).toBe('')
    expect(renderToStaticMarkup(<FinancingStatusLine info={{}} />)).toBe('')
  })
})

describe('VerifyFinancing / RemoveFinancingVerification (the one tool, on the field payment screen)', () => {
  const plans = [{ planNumber: '965', description: '11.99% APR until paid in full' }]

  it('is a "Verify financing" button when there is a balance to finance - and never an open form until tapped', () => {
    const html = renderToStaticMarkup(<VerifyFinancing visitId="v1" info={{ financingStatus: null, financingPlans: plans, paidInFull: false, financing: null }} onDone={() => {}} />)
    expect(html).toContain('Verify financing')
    expect(html).not.toContain('Synchrony approval')
  })

  it('is not offered once the invoice is paid or the financing is already verified (the remove control takes over)', () => {
    expect(renderToStaticMarkup(<VerifyFinancing visitId="v1" info={{ financingPlans: plans, paidInFull: true, financing: null }} onDone={() => {}} />)).toBe('')
    expect(renderToStaticMarkup(<VerifyFinancing visitId="v1" info={{ financingPlans: [], paidInFull: false, financing: financing }} onDone={() => {}} />)).toBe('')
  })

  it('"Remove verification" is the exit on the same screen, a button until tapped', () => {
    const html = renderToStaticMarkup(<RemoveFinancingVerification visitId="v1" onDone={() => {}} />)
    expect(html).toContain('Remove verification')
    expect(html).not.toContain('Why is it being removed')
  })
})

describe('review fixes (Kyle, 2026-11-28): the field card is the same tool as the CRM card', () => {
  const plans = [{ planNumber: '965', description: '11.99% APR until paid in full' }]
  const chosen = { option: 'with_deposit' as const, planNumber: '965', chosenAt: null, chosenBy: 'customer', verified: false, approvalNumber: null, verifiedAt: null, verifiedBy: null }

  it('"Save verification" is greyed for with deposit while the deposit is unpaid, with the CRM card own sentence - and not for no deposit', () => {
    const blocked = 'Collect the deposit first, or switch to no deposit.'
    expect(verifyFinancingMissing({ financingPlans: plans, financingWithDepositBlocked: blocked }, 'with_deposit', 'SYN-1')).toBe(blocked)
    expect(verifyFinancingMissing({ financingPlans: plans, financingWithDepositBlocked: blocked }, 'no_deposit', 'SYN-1')).toBeNull()
    expect(verifyFinancingMissing({ financingPlans: plans, financingWithDepositBlocked: null }, 'with_deposit', 'SYN-1')).toBeNull()
    expect(verifyFinancingMissing({ financingPlans: plans }, 'with_deposit', '  ')).toBe("Type Synchrony's approval number first.")
    expect(verifyFinancingMissing({ financingPlans: plans }, null, 'x')).toBe('Pick with deposit or no deposit.')
    expect(verifyFinancingMissing({ financingPlans: [] }, 'no_deposit', 'x')).toBe('No financing plan is switched on for this estimate.')
  })

  it('the in-progress block prints the "Deposit discount (3%)" line, so the fee and the balance add up', () => {
    const html = renderToStaticMarkup(<FinancingInProgress info={{ balance: 250, financing: { ...financing, fee: 40, depositDiscount: 12.75 } }} />)
    expect(html).toContain('Deposit discount (3%)')
    expect(html).toContain('−$12.75')
    // No discount: no line.
    expect(renderToStaticMarkup(<FinancingInProgress info={{ balance: 250, financing: { ...financing, fee: 40 } }} />)).not.toContain('Deposit discount')
  })

  it('once the financing is verified the form is gone even when the fee is locked and money is still owed (no false "no plan" reason)', () => {
    const verified = { ...chosen, verified: true, approvalNumber: 'SYN-1' }
    expect(renderToStaticMarkup(<VerifyFinancing visitId="v1" info={{ financingStatus: verified, financingPlans: [], paidInFull: false, financing: null }} onDone={() => {}} />)).toBe('')
  })

  it('the deposit request is greyed with its reason for an unverified no-deposit choice; not otherwise', () => {
    const noDeposit = { ...chosen, option: 'no_deposit' as const }
    expect(noDepositChosenReason({ depositSatisfied: false, financingStatus: noDeposit })).toBe(FINANCING_NO_DEPOSIT_CHOSEN)
    expect(noDepositChosenReason({ depositSatisfied: false, financingStatus: chosen })).toBeNull()
    expect(noDepositChosenReason({ depositSatisfied: false, financingStatus: { ...noDeposit, verified: true } })).toBeNull()
    expect(noDepositChosenReason({ depositSatisfied: true, financingStatus: noDeposit })).toBeNull()
    expect(noDepositChosenReason({ depositSatisfied: false, financingStatus: null })).toBeNull()
  })
})
