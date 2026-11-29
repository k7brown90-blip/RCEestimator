/**
 * The customer's financing choice rides a REVISION (Kyle, 2026-11-28, Tier 2/4: the choice lives on the
 * root until the office verifies it). A customer who chose "No Deposit - Finance Full Balance" on v1 and
 * applied at Synchrony must not lose that when the office revises the estimate: v2 carries it, so the
 * office still sees "Financing chosen ... not verified" and a deposit request is still refused.
 * Where the plan they chose is no longer offered on the revision it is NOT carried, with an event saying so.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { deleteAtomics, ensurePriceBookGates, quotableAtomic, seedAtomics } from "./helpers/priceBookFixture";

vi.mock("../src/services/confirmationEmail", async (importOriginal) => {
  const mod = await importOriginal<typeof import("../src/services/confirmationEmail")>();
  return { ...mod, sendBrandedEmail: vi.fn().mockResolvedValue(true), sendKyleNotificationEmail: vi.fn().mockResolvedValue(undefined) };
});

import { prisma } from "../src/lib/prisma";
import { addLine, createDraft } from "../src/services/atomicEstimateService";
import { issueDraft, reviseEstimate } from "../src/services/issuedEstimateService";
import { financingStatusFor, saveCustomerFinancingChoice } from "../src/services/financingFee";

const MARK = "FCREV";
const ITEM_A = "FCREV001";
const ITEM_C = "FCREV003";
let customerId: string;
let propertyId: string;
let visitId: string;
const draftIds: string[] = [];

beforeAll(async () => {
  await ensurePriceBookGates();
  await seedAtomics([quotableAtomic(ITEM_A), quotableAtomic(ITEM_C)]);
  const customer = await prisma.customer.create({ data: { name: `${MARK} Test Account`, email: "fcrev-account@example.com", phone: "615-555-0161" } });
  customerId = customer.id;
  const property = await prisma.property.create({ data: { customerId, name: `${MARK} House`, addressLine1: "1 Example Way", city: "Smyrna", state: "TN", postalCode: "37167" } });
  propertyId = property.id;
  visitId = (await prisma.visit.create({ data: { customerId, propertyId, mode: "onsite", purpose: `${MARK} job`, status: "scheduled" } })).id;
});

afterAll(async () => {
  const estIds = (await prisma.issuedEstimate.findMany({ where: { draftId: { in: draftIds } }, select: { id: true } })).map((e) => e.id);
  await prisma.issuedEstimateEvent.deleteMany({ where: { estimateId: { in: estIds } } });
  await prisma.issuedEstimateLine.deleteMany({ where: { estimateId: { in: estIds } } });
  await prisma.issuedEstimate.updateMany({ where: { id: { in: estIds } }, data: { supersedesId: null } });
  await prisma.issuedEstimate.deleteMany({ where: { id: { in: estIds } } });
  await prisma.priceBookDraftLine.deleteMany({ where: { draftId: { in: draftIds } } });
  await prisma.priceBookDraftEstimate.deleteMany({ where: { id: { in: draftIds } } });
  await prisma.visit.deleteMany({ where: { customerId } });
  await prisma.property.deleteMany({ where: { id: propertyId } });
  await prisma.customer.deleteMany({ where: { id: customerId } });
  await deleteAtomics([ITEM_A, ITEM_C]);
});

/** An estimate the customer has SEEN (so saving it makes a real revision, not an in-place replace). */
async function seenEstimate(title: string) {
  const draft = await createDraft(prisma, { title: `${MARK} ${title}`, supplierId: "HD", visitId });
  draftIds.push(draft.id);
  await addLine(prisma, draft.id, { itemId: ITEM_A, quantity: 2, quantitySource: "COUNT" });
  const first = await issueDraft(prisma, { draftId: draft.id, accountId: customerId, serviceAddressId: propertyId, actor: "human:test" });
  if (!first.ok) throw new Error(first.reasons.join(" "));
  await prisma.issuedEstimate.update({ where: { id: first.estimateId }, data: { firstViewedAt: new Date() } });
  return { draftId: draft.id, estimateId: first.estimateId };
}

describe("a revision keeps the customer's financing choice", () => {
  it("v2 carries option + plan + who/when while the plan is still offered, so the office still sees 'chosen - not verified'", async () => {
    const { draftId, estimateId } = await seenEstimate("carry");
    const v1 = await prisma.issuedEstimate.findUniqueOrThrow({ where: { id: estimateId } });
    const plan = (JSON.parse(v1.financingPlansJson!) as { plans: Array<{ planNumber: string; active: boolean }> }).plans.find((p) => p.active)!;
    expect(await saveCustomerFinancingChoice(prisma, v1.token, { option: "no_deposit", planNumber: plan.planNumber })).toMatchObject({ ok: true });
    const chosen = await prisma.issuedEstimate.findUniqueOrThrow({ where: { id: estimateId } });

    await addLine(prisma, draftId, { itemId: ITEM_C, quantity: 1, quantitySource: "COUNT" });
    const revised = await reviseEstimate(prisma, estimateId, { actor: "human:test" });
    expect(revised.ok && revised.replacedInPlace).toBeFalsy();
    if (!revised.ok) throw new Error("revise refused");
    expect(revised.estimateId).not.toBe(estimateId);

    const v2 = await prisma.issuedEstimate.findUniqueOrThrow({ where: { id: revised.estimateId } });
    expect(v2).toMatchObject({ financingChoiceOption: "no_deposit", financingChoicePlan: plan.planNumber, financingChosenBy: "customer" });
    expect(v2.financingChosenAt?.getTime()).toBe(chosen.financingChosenAt?.getTime());
    expect(await financingStatusFor(prisma, v2.id)).toMatchObject({ option: "no_deposit", planNumber: plan.planNumber, verified: false });
  });

  it("is NOT carried where the chosen plan is no longer offered on the revision, and the history says so", async () => {
    const { draftId, estimateId } = await seenEstimate("not-carried");
    await prisma.issuedEstimate.update({ where: { id: estimateId }, data: { financingChoiceOption: "with_deposit", financingChoicePlan: "NOPLAN", financingChosenAt: new Date(), financingChosenBy: "customer" } });
    await addLine(prisma, draftId, { itemId: ITEM_C, quantity: 1, quantitySource: "COUNT" });
    const revised = await reviseEstimate(prisma, estimateId, { actor: "human:test" });
    if (!revised.ok) throw new Error("revise refused");
    const v2 = await prisma.issuedEstimate.findUniqueOrThrow({ where: { id: revised.estimateId } });
    expect(v2.financingChoiceOption).toBeNull();
    expect(v2.financingChoicePlan).toBeNull();
    const events = await prisma.issuedEstimateEvent.findMany({ where: { estimateId: v2.id, type: "financing_choice_not_carried" } });
    expect(events).toHaveLength(1);
    expect(events[0].detail).toContain("Plan NOPLAN");
  });
});
