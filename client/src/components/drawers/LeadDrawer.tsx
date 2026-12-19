/**
 * The lead drawer (2026-09-20). Everything a lead card on the Leads page can do — Mark
 * Contacted, Book on the Calendar (converting first when it must, then landing on the Calendar
 * with the new visit selected), Convert only (with the duplicate-account question), Mark Lost
 * with a reason, the email campaign, Delete — plus the edit form in place (Kyle: "the drawer
 * allows edits throughout as the user finds and corrects or updates any information"), and its
 * job's drawer once it has one.
 *
 * ONE SCHEDULER (2026-10-01, plan item E3). Until today this drawer opened its own `JobScheduler`
 * inline, drawing a second month grid against `/crm/schedule/month` — a picker that showed a dot
 * for "busy" and nothing about who or what, while the Calendar page shows the whole month. Kyle:
 * "It all needs consolidated into a single scheduling system in one place." Booking a lead is
 * the same `/calendar?schedule=<visitId>` door "Book consultation" on the account page uses.
 *
 * WEBSITE CHAT (plan 2026-10-30-website-booking-chat, U3). A lead that came through the chat has a
 * "Website chat" section: what the homeowner said and showed, and the held time on the calendar
 * with Confirm booking / Release hold. While a chat holds a slot THIS is the one way to book it —
 * "Book on the Calendar" is replaced by a line saying so (one tool for one task), because a second
 * door would book a second event on top of the hold.
 *
 * Kyle 2026-11-26: the "SMS consent:" line is gone and nothing replaces it. Texting a lead needs no consent (the Conversation's "Text the
 * customer" box works for any lead with a phone); `smsConsent === false` now only means the person replied STOP, and the Conversation
 * says so on the greyed box.
 */

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router-dom";
import { api } from "../../lib/api";
import { useDrawerParams } from "../../lib/drawers";
import { refreshHub } from "../../lib/hubQueries";
import { ADDRESS_QUERY_KEYS, SEARCH_QUERY_KEYS } from "../../lib/queryKeys";
import { formatDay, formatReceived, parseSourceUrl } from "../../../../shared/calendarDay";
import { useLead } from "../../lib/recordQueries";
import { scheduleDoorLabel, scheduleDoorPath } from "../../lib/scheduleDoor";
import { LEAD_LOST_REASONS, type CustomerMatch, type Lead } from "../../lib/types";
import { platformLabel } from "../../../../shared/leadPlatform";
import { Drawer } from "../Drawer";
import { LeadDuplicatePicker, type ConvertInput } from "../LeadDuplicatePicker";
import { LeadForm } from "../LeadForm";
import { LeadBallparkSection } from "../LeadBallparkSection";
import { RecordConversation } from "../RecordConversation";
import { SendEmailPanel } from "../SendEmailPanel";
import { OpenDrawerButton } from "./OpenDrawerButton";
import { WebsiteChatSection } from "./WebsiteChatSection";

const STATUS_TONE: Record<string, string> = {
  new: "bg-rce-accentBg text-rce-warning",
  contacted: "bg-blue-100 text-blue-700",
  converted: "bg-green-100 text-rce-success",
  lost: "bg-zinc-200 text-zinc-700",
};

/** The address to show, from whichever track has one (structured fields, or the webhook's line). */
function displayAddress(lead: Lead): string | null {
  // A part address counts (plan lead-intake-fixes B1, "Allow part") — State alone does not, the
  // form defaults it. Same guard as LeadsPage's copy.
  if (lead.addressLine1 || lead.city || lead.postalCode) {
    return [lead.addressLine1, lead.addressLine2, lead.city, [lead.state, lead.postalCode].filter(Boolean).join(" ")]
      .filter(Boolean)
      .join(", ");
  }
  return lead.address ?? null;
}

export function LeadDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const queryClient = useQueryClient();
  const drawers = useDrawerParams();
  const navigate = useNavigate();
  const { data: lead, isLoading, error } = useLead(id);

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["leads"] });
    void queryClient.invalidateQueries({ queryKey: ["crm-analytics"] });
    void queryClient.invalidateQueries({ queryKey: ["calendar"] });
    for (const key of ADDRESS_QUERY_KEYS) void queryClient.invalidateQueries({ queryKey: [...key] });
    // The Search panel stays open under this drawer — it would keep the old status.
    for (const key of SEARCH_QUERY_KEYS) void queryClient.invalidateQueries({ queryKey: [...key] });
    // Convert and Confirm booking file the lead's "From the lead:" call note on the account; this
    // drawer's own Conversation is the screen where the button was pressed, so it must read again.
    refreshHub(queryClient);
  };

  const [editing, setEditing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [duplicate, setDuplicate] = useState<CustomerMatch[] | null>(null);
  // The duplicate-account question is asked by Convert and by Confirm booking alike; the picker's
  // answer goes back to whichever one asked.
  const [pickerFor, setPickerFor] = useState<"convert" | "confirm">("convert");
  const [losing, setLosing] = useState(false);
  const [lostReason, setLostReason] = useState("");
  const [lostNotes, setLostNotes] = useState("");

  /**
   * 409 = "this might already be a customer" — a question, so open the picker. 400 with
   * `needs: "address"` = cannot convert yet — say so instead of doing nothing.
   */
  const handleConvertError = (err: unknown, asker: "convert" | "confirm" = "convert") => {
    const body = (err as { body?: { matches?: CustomerMatch[]; needs?: string; message?: string } })?.body;
    if (body?.matches?.length) { setPickerFor(asker); setDuplicate(body.matches); return; }
    if (body?.needs === "address") {
      setNotice(body.message ?? "This lead has no usable address, so it can't be converted yet. Add a complete street address, city, state, and ZIP, then convert again.");
      return;
    }
    setNotice((err as Error).message);
  };

  const [convertIntent, setConvertIntent] = useState<"convert" | "schedule">("convert");
  const convert = useMutation({
    mutationFn: (input?: ConvertInput) => api.convertLead(id, input),
    onSuccess: (result) => {
      invalidate();
      setDuplicate(null);
      setNotice(null);
      if (result.visit && convertIntent === "schedule") {
        // Straight to the Calendar with the new visit selected — the same landing "Book
        // consultation" uses. Leaving /leads drops `?lead=`, which closes this drawer; the
        // Calendar's own hint names the customer so the operator knows where they landed.
        navigate(scheduleDoorPath(result.visit.id));
      } else if (result.visit) {
        setNotice("Converted — account, address and job created.");
      }
    },
    onError: (err) => handleConvertError(err, "convert"),
  });
  /** Confirm booking: convert (same refusal, same picker) + schedule the held time + emails + photos, in one server call. */
  const confirmBooking = useMutation({
    mutationFn: (input?: ConvertInput) => api.confirmBooking(id, input),
    onSuccess: (result) => {
      invalidate();
      setDuplicate(null);
      const parts = [
        `Booking confirmed — ${result.label}.`,
        result.customerEmail ? `Confirmation emailed to ${result.customerEmail}.` : null,
        result.photosCopied > 0 ? `${result.photosCopied} photo${result.photosCopied === 1 ? "" : "s"} put on the job.` : null,
        ...result.warnings,
      ].filter(Boolean);
      setNotice(parts.join(" "));
    },
    onError: (err) => handleConvertError(err, "confirm"),
  });
  const releaseHold = useMutation({
    mutationFn: () => api.releaseHold(id),
    onSuccess: () => { invalidate(); setNotice("Hold released — the time is back on the calendar and the lead is kept."); },
    onError: (err) => setNotice((err as Error).message),
  });
  const deletePhoto = useMutation({
    mutationFn: (photoId: string) => api.deleteLeadPhoto(id, photoId),
    onSuccess: invalidate,
    onError: (err) => setNotice((err as Error).message),
  });
  const contact = useMutation({
    mutationFn: () => api.updateLead(id, { status: "contacted" }),
    onSuccess: invalidate,
    onError: (err) => setNotice((err as Error).message),
  });
  const lost = useMutation({
    mutationFn: () => api.updateLead(id, { status: "lost", leadStatus: "lost", lostReason: lostReason as never, lostNotes: lostNotes.trim() || null }),
    onSuccess: () => { invalidate(); setLosing(false); setLostReason(""); setLostNotes(""); },
    onError: (err) => setNotice((err as Error).message),
  });
  const remove = useMutation({
    mutationFn: () => api.deleteLead(id),
    onSuccess: () => { invalidate(); onClose(); },
    onError: (err) => setNotice((err as Error).message),
  });
  const { data: membership } = useQuery({ queryKey: ["campaignLeadMembership"], queryFn: api.campaignLeadMembership });
  const onCampaign = Boolean(membership?.leadIds.includes(id));
  const addToCampaign = useMutation({
    mutationFn: () => api.addLeadToCampaign(id),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["campaignLeadMembership"] }),
    onError: (err) => setNotice((err as Error).message),
  });
  // The standing rule's exit for the button above (CLAUDE.md: whatever can be added must be
  // removable from the same surface) — same drawer, opposite action.
  const removeFromCampaign = useMutation({
    mutationFn: () => api.removeLeadFromCampaign(id),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["campaignLeadMembership"] }),
    onError: (err) => setNotice((err as Error).message),
  });

  const startSchedule = () => {
    if (!lead) return;
    if (lead.linkedVisit) { navigate(scheduleDoorPath(lead.linkedVisit.id)); return; }
    if (window.confirm(`Booking an appointment for ${lead.name} will first convert this lead into an account, property, and job, then open the Calendar to pick the date. Continue?`)) {
      setConvertIntent("schedule");
      convert.mutate(undefined);
    }
  };

  const visit = lead?.linkedVisit ?? null;
  const chat = lead?.bookingChat ?? null;
  /** A website chat is holding a slot on the calendar for this lead — Confirm booking is the one way to book it. */
  const holdsSlot = chat?.status === "held";
  const closed = lead?.status === "lost" || visit?.status === "completed" || visit?.status === "cancelled";
  const address = lead ? displayAddress(lead) : null;
  // Google Ads attribution (2026-12-07): blanks skipped so a stray space never prints a dangling " · ".
  // utm_content (the ad group) and the iOS/Safari click ids gbraid / wbraid joined 2026-12-19 (plan lead-ad-attribution-fields).
  const adTags = lead ? [lead.utmSource, lead.utmMedium, lead.utmCampaign, lead.utmContent].map((v) => v?.trim()).filter((v): v is string => !!v) : [];
  const adClickId = lead?.gclid?.trim() || lead?.gbraid?.trim() || lead?.wbraid?.trim() || null;
  const landingPage = lead?.landingPage?.trim() || null;
  const sentFrom = lead?.currentPage?.trim() || null;

  /*
    Platform beside source, because they are different facts (Kyle, 2026-09-20): source is HOW it
    arrived, platform is WHO SENT IT. An untagged lead reads "unknown" here rather than showing
    nothing, so it is obvious there is something to set in the edit form.
  */
  const subtitle = lead
    ? `${lead.source.replaceAll("_", " ")} · ${platformLabel(lead.platform).toLowerCase()} · received ${formatReceived(lead.receivedAt)}`
    : undefined;

  return (
    <Drawer
      title={lead?.name ?? "Lead"}
      subtitle={subtitle}
      onClose={onClose}
      wide={editing}
      headerActions={lead ? (
        <>
          <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold uppercase ${STATUS_TONE[lead.status] ?? ""}`}>{lead.status}</span>
          <Link to={`/leads/${lead.id}/edit`} className="btn btn-secondary px-2 py-1 text-xs min-h-0">Full page →</Link>
        </>
      ) : null}
    >
      {error && <p className="text-sm text-red-600">Could not load this lead: {(error as Error).message}</p>}
      {isLoading && <p className="text-sm text-rce-muted">Loading…</p>}
      {lead && !editing && (
        <div className="space-y-3 pb-4 text-sm">
          <div className="space-y-1 text-rce-muted">
            {(lead.email || lead.phone) && <p>{[lead.email, lead.phone].filter(Boolean).join(" · ")}</p>}
            {address && <p><span className="text-rce-soft">Address:</span> {address}</p>}
            {lead.jobType && <p><span className="text-rce-soft">Job type:</span> {lead.jobType}</p>}
            {lead.callType && <p><span className="text-rce-soft">Call type:</span> {lead.callType.replaceAll("_", " ")}</p>}
            {/* Google Ads attribution (2026-12-07): source / medium / campaign, then the click id (full value on hover). */}
            {(adTags.length > 0 || adClickId) && (
              <p>
                <span className="text-rce-soft">Ad tracking:</span>{" "}
                {adTags.join(" · ")}
                {adClickId && (
                  <>
                    {adTags.length > 0 ? " · " : ""}
                    <span title={adClickId}>Google click ID ✓</span>
                  </>
                )}
              </p>
            )}
            {(landingPage || sentFrom) && (
              <p>
                <span className="text-rce-soft">Landing page:</span> {landingPage ?? "—"}
                {sentFrom && sentFrom !== landingPage ? <> · <span className="text-rce-soft">sent from</span> {sentFrom}</> : null}
              </p>
            )}
            {lead.followUpDate && <p><span className="text-rce-soft">Follow up:</span> {formatDay(lead.followUpDate)}{lead.followUpReason ? ` — ${lead.followUpReason.replaceAll("_", " ")}` : ""}</p>}
            {/* The marketplace's own page for this lead (Kyle, 2026-11-15, F3). http/https only, new tab. */}
            {lead.sourceUrl && parseSourceUrl(lead.sourceUrl).ok && (
              <p>
                <span className="text-rce-soft">Marketplace link:</span>{" "}
                <a href={lead.sourceUrl} target="_blank" rel="noopener noreferrer" className="text-rce-accent underline">
                  Open on marketplace ↗
                </a>
              </p>
            )}
            {lead.notes && <p className="whitespace-pre-wrap">{lead.notes}</p>}
            {lead.status === "lost" && lead.lostReason && (
              <p>Lost — {lead.lostReason}{lead.lostNotes ? `: "${lead.lostNotes}"` : ""}</p>
            )}
            {lead.customerId && <p className="text-xs text-rce-accent">Linked to an existing account</p>}
          </div>

          {chat && (
            <WebsiteChatSection
              lead={lead}
              chat={chat}
              photos={lead.photos ?? []}
              onConfirm={() => confirmBooking.mutate(undefined)}
              confirming={confirmBooking.isPending}
              onRelease={() => releaseHold.mutate()}
              releasing={releaseHold.isPending}
              onDeletePhoto={(photoId) => deletePhoto.mutate(photoId)}
              deletingPhotoId={deletePhoto.isPending ? (deletePhoto.variables ?? null) : null}
            />
          )}

          {visit && (
            <p className="text-xs">
              {visit.scheduledStart
                ? <span className="rounded bg-rce-accentBg px-2 py-1 font-medium text-rce-warning">Scheduled {new Date(visit.scheduledStart).toLocaleString("en-US", { timeZone: "America/Chicago", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</span>
                : visit.status === "completed" ? <span className="rounded bg-green-100 px-2 py-1 font-medium text-rce-success">Job completed</span>
                : visit.status === "cancelled" ? <span className="rounded bg-red-100 px-2 py-1 font-medium text-red-700">Job cancelled</span>
                : <span className="rounded bg-amber-100 px-2 py-1 font-medium text-amber-800">Converted — needs scheduling</span>}
            </p>
          )}

          {/* The saved ballpark (Kyle, 2026-11-15): start / open it, see it, delete it — right here. */}
          <LeadBallparkSection lead={lead} onNotice={setNotice} />

          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn btn-secondary text-xs" onClick={() => setEditing(true)}>Edit</button>
            {lead.status === "new" && (
              <button type="button" className="btn btn-secondary text-xs" disabled={contact.isPending} onClick={() => contact.mutate()}>Mark Contacted</button>
            )}
            {visit && <OpenDrawerButton kind="job" id={visit.id} onOpen={drawers.open} label="Go to Job" className="btn btn-secondary text-xs" />}
            {!closed && !holdsSlot && (
              <button
                type="button"
                className="btn btn-primary text-xs"
                disabled={convert.isPending}
                onClick={startSchedule}
                title="Dates are picked on the Calendar page — this lands there with the visit already selected"
              >
                {convert.isPending ? "Converting…" : scheduleDoorLabel(visit?.status ?? "estimate", visit?.scheduledStart)}
              </button>
            )}
            {!closed && !visit && lead.status !== "converted" && (
              <button
                type="button"
                className="btn btn-secondary text-xs"
                disabled={convert.isPending}
                onClick={() => { if (window.confirm("Convert this lead into an account, property, and job?")) { setConvertIntent("convert"); convert.mutate(undefined); } }}
              >
                Convert only
              </button>
            )}
            {lead.status !== "lost" && (
              <button type="button" className="btn btn-secondary text-xs" onClick={() => { setLosing((s) => !s); setLostReason(""); setLostNotes(""); }}>Mark Lost</button>
            )}
            {lead.email && (onCampaign ? (
              <button
                type="button"
                className="rounded-lg border border-green-300 bg-green-50 px-3 py-1.5 text-xs font-medium text-green-700"
                disabled={removeFromCampaign.isPending}
                onClick={() => removeFromCampaign.mutate()}
                title="Remove from the email campaign list"
              >
                ✓ On email campaign — remove
              </button>
            ) : (
              <button type="button" className="btn btn-secondary text-xs" disabled={addToCampaign.isPending} onClick={() => addToCampaign.mutate()}>+ Email campaign</button>
            ))}
            {/* A converted lead can't be deleted — the server 409s. */}
            {lead.status !== "converted" && (
              <button
                type="button"
                className="btn btn-danger text-xs"
                disabled={remove.isPending}
                onClick={() => {
                  // Its unsent ballpark goes too (Kyle's default, 2026-11-15) — the confirm says so.
                  const ballpark = lead.ballparks?.[0];
                  const also = ballpark ? ` Its saved ballpark estimate "${ballpark.title}" will be deleted too.` : "";
                  if (window.confirm(`Delete lead "${lead.name}"?${also} This cannot be undone.`)) remove.mutate();
                }}
              >
                Delete
              </button>
            )}
          </div>

          {!closed && holdsSlot && (
            <p className="rounded bg-rce-accentBg px-2 py-1 text-xs text-rce-warning" data-testid="book-door-replaced">
              Book on the Calendar is replaced by <strong>Confirm booking</strong> (Website chat, above) for this lead: the website chat is
              already holding {chat?.heldLabel ?? "a time"} on the calendar, and booking it any other way would put a second event on top of the hold.
            </p>
          )}

          {losing && (
            <form
              className="space-y-2 rounded-lg border border-rce-border p-3"
              onSubmit={(event) => { event.preventDefault(); lost.mutate(); }}
            >
              <p className="text-xs text-rce-muted">Why it didn't close — this is what the loss report reads.</p>
              <label className="block text-xs font-medium">
                Reason
                <select className="field mt-1" value={lostReason} onChange={(e) => setLostReason(e.target.value)} required>
                  <option value="">Pick one</option>
                  {LEAD_LOST_REASONS.map((r) => <option key={r} value={r}>{r}</option>)}
                </select>
              </label>
              <label className="block text-xs font-medium">
                What they said <span className="text-rce-soft">(optional, internal only)</span>
                <textarea className="field mt-1" rows={2} value={lostNotes} onChange={(e) => setLostNotes(e.target.value)} />
              </label>
              <div className="flex justify-end gap-2">
                <button type="button" className="btn btn-secondary text-xs" onClick={() => setLosing(false)}>Cancel</button>
                <button type="submit" className="btn btn-primary text-xs" disabled={lost.isPending || !lostReason}>{lost.isPending ? "Saving…" : "Save as lost"}</button>
              </div>
            </form>
          )}

          {notice &&<p className="rounded bg-amber-50 px-2 py-1 text-xs text-amber-900">{notice}</p>}

          {/*
            ONE Conversation per record (work order agent-team, U2 / D3): the lead's emails, the website
            chat's one line, what the hub holds — and, once the lead is an account, the account's whole
            conversation. "Email the customer" is the ONE composer (it used to sit here alone, with its
            own list of what was sent; the list is now this timeline).
          */}
          <RecordConversation
            surface="lead"
            record={{ key: "leadId", id }}
            accountId={lead.customerId ?? null}
            emailPanel={
              lead.email
                ? <SendEmailPanel target="lead" id={id} primaryEmail={lead.email} accountIdForContacts={lead.customerId ?? undefined} showThread={false} openLabel="Email the customer" />
                : undefined
            }
            emailNote="This lead has no email address. Add one with Edit, then email from here."
          />
        </div>
      )}

      {lead && editing && (
        <div className="pb-4">
          <LeadForm existing={lead} compact onSaved={() => { setEditing(false); setNotice("Saved."); }} onCancel={() => setEditing(false)} />
        </div>
      )}

      {lead && duplicate && (
        <LeadDuplicatePicker
          lead={lead}
          matches={duplicate}
          busy={pickerFor === "confirm" ? confirmBooking.isPending : convert.isPending}
          error={(pickerFor === "confirm" ? confirmBooking.error : convert.error) ? ((pickerFor === "confirm" ? confirmBooking.error : convert.error) as Error).message : null}
          onPick={(input) => (pickerFor === "confirm" ? confirmBooking.mutate(input) : convert.mutate(input))}
          onClose={() => setDuplicate(null)}
        />
      )}
    </Drawer>
  );
}
