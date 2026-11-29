/**
 * The public allowlist — the single, explicit answer to "what may be reached without a session?"
 *
 * P015, 2026-08-15. Before this, that question had TWO implicit answers and neither was written
 * down:
 *
 *   1. `pinAuthMiddleware` skipped any request whose path did not begin `/api`, and every data
 *    | "URL-path token"
    | "query-string secret"
    | "svix signature"
    | "unguessable id in path";  route is mounted at its BARE path. So `GET /api/accounts` returned 401 while
 *      `GET /accounts` returned the full customer list to anyone on the internet. Demonstrated
 *      live in production — P014 report, STOP §1.
 *   2. The middleware was installed most of the way down `app.ts`, so "is this route public?"
 *      was also answered by *where in a 4000-line file the route happened to be written*. A
 *      route added above the mount was public; the same route added below was not.
 *
 * Both are the same failure: public was the DEFAULT and had to be revoked, rather than private
 * being the default and having to be granted. `webhookSecret.ts` already records where that
 * leads — "with no single place that states which routes are public, a route added later simply
 * didn't get the paragraph, and nothing noticed."
 *
 * So: the middleware now runs BEFORE every route, and nothing is public unless it is in this
 * file. A new route is protected by default. Making one public is a visible diff here, with a
 * reason, which is the point.
 *
 * WHAT "PUBLIC" MEANS HERE. It means "exempt from the PIN/JWT session", NOT "unauthenticated".
 * Most entries below carry a DIFFERENT credential — a webhook secret, a bearer token, a
 * URL-path token, an unguessable id — and that credential is checked by the route itself. The
 * `credential` field on each entry names it, so an entry claiming "public, no credential" stands
 * out from one that is simply authenticated another way. Entries whose credential is `none` are
 * the ones worth re-reading periodically.
 *
 * PATHS ARE MATCHED AFTER THE `/api` PREFIX IS STRIPPED (app.ts). That is deliberate and it is
 * what makes the two spellings identical: `/api/accounts` and `/accounts` arrive here as the
 * same path and get the same answer.
 */

import { twilioInboundEnabled } from "../services/automationGate";
import { hubRouteScopes, type AgentScope } from "../../shared/agentScopes";

/** HTTP methods an entry covers. `"*"` means every method. */
type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE" | "*";

export interface PublicRoute {
  methods: Method[];
  /** Exact bare path, or a prefix when `prefix` is true. */
  path: string;
  /** Match `path` and anything beneath it. Boundary-aware: `/health-record` never matches `/health-record-admin`. */
  prefix?: boolean;
  /** What actually authorizes the caller. `none` = genuinely open. */
  credential:
    | "none"
    | "webhook_secret header"
    | "webhook_secret header (flag-gated)"
    | "bearer token"
    | "URL-path token"
    | "query-string secret"
    | "svix signature"
    | "unguessable id in path";
  /** Why this is not behind the session. One line, for the next person deciding whether it still should be. */
  reason: string;
  /**
   * Optional predicate: the entry only grants public access while this returns true.
   *
   * Used for a surface that is *conditionally* in operation. A conditional entry is strictly
   * safer than a permanent one — when the condition is false the route falls through to
   * default-deny — but it does cost the static-table property, so it earns its place only when
   * the alternative is a permanently-public route that is usually switched off.
   */
  when?: () => boolean;
}

export const PUBLIC_ROUTES: PublicRoute[] = [
  // ── Genuinely open ────────────────────────────────────────────────────────────────────────
  {
    methods: ["GET"], path: "/health", credential: "none",
    reason: "Liveness probe. Returns {ok:true} and reads nothing.",
  },
  {
    methods: ["GET"], path: "/healthz", credential: "none",
    reason: "Railway's configured healthcheckPath (railway.json). Gating it fails every deploy.",
  },
  {
    methods: ["POST"], path: "/auth/pin", credential: "none",
    reason: "The login itself. Cannot require the session it issues.",
  },
  {
    methods: ["POST"], path: "/auth/login", credential: "none",
    reason: "The AI admin's own username/password login (Kyle, 2026-11-15). Cannot require the session it issues. IP rate-limited (publicLimiter); every failure returns the same 401.",
  },

  // ── Self-authenticating with a different credential ───────────────────────────────────────
  {
    methods: ["*"], path: "/internal", prefix: true, credential: "URL-path token",
    reason: "Railway crash + Twilio status webhooks. INTERNAL_WEBHOOK_TOKEN in the path, constant-time compare; neither sender can set an Authorization header.",
  },
  {
    methods: ["*"], path: "/health-record", prefix: true, credential: "bearer token",
    reason: "Field PWA's data surface. Per-technician bearer token. NOTE: /health-record-admin is a DIFFERENT mount and stays session-gated — the boundary check below is what keeps them apart.",
  },

  // ── Machine-to-machine, webhook_secret in the handler ─────────────────────────────────────
  {
    methods: ["GET"], path: "/calls/daily-summary", credential: "webhook_secret header",
    reason: "Today's leads (names, phones, addresses, notes). requireWebhookSecret (hard, fail-closed).",
  },
  {
    methods: ["POST"], path: "/leads", credential: "webhook_secret header",
    reason: "The website's lead-capture form. POST ONLY — GET /leads is the full lead list and is deliberately absent from this file; a path exemption for it was removed once before for exactly that reason (see pinAuth.ts).",
  },
  {
    methods: ["POST"], path: "/leads/classify", credential: "webhook_secret header",
    reason: "Email-classifier intake. Checks WEBHOOK_SECRET in the handler.",
  },
  {
    methods: ["GET"], path: "/leads/follow-ups-due", credential: "webhook_secret header",
    reason: "Automation pull for the follow-up queue. Checks WEBHOOK_SECRET in the handler.",
  },
  {
    methods: ["GET"], path: "/leads/loss-report", credential: "webhook_secret header",
    reason: "Automation pull. Checks WEBHOOK_SECRET in the handler.",
  },
  {
    methods: ["PATCH"], path: "/leads/:id/lost", credential: "webhook_secret header",
    reason: "Automation write. Checks WEBHOOK_SECRET in the handler.",
  },
  {
    methods: ["PATCH"], path: "/leads/:id/won", credential: "webhook_secret header",
    reason: "Automation write. Checks WEBHOOK_SECRET in the handler.",
  },
  {
    methods: ["*"], path: "/schedule", prefix: true, credential: "webhook_secret header",
    reason: "Agent/automation schedule reads and writes (today, week, block-time, move-job, cancel-job, update-job). Every handler checks WEBHOOK_SECRET. The CRM's own schedule screens use /crm/schedule/*, which is NOT here and stays session-gated.",
  },
  {
    methods: ["GET", "POST"], path: "/receipts", credential: "webhook_secret header",
    reason: "Receipt capture/read for the automation path. Both handlers check WEBHOOK_SECRET.",
  },
  {
    methods: ["POST"], path: "/documents/generate-contract", credential: "webhook_secret header",
    reason: "Document generation from automation. Checks WEBHOOK_SECRET.",
  },
  {
    methods: ["POST"], path: "/documents/generate-change-order", credential: "webhook_secret header",
    reason: "Change-order generation from automation. Checks WEBHOOK_SECRET.",
  },
  {
    methods: ["POST"], path: "/documents/generate-work-order", credential: "webhook_secret header",
    reason: "Work-order generation from automation. Checks WEBHOOK_SECRET.",
  },
  {
    methods: ["POST"], path: "/documents/generate-material-list", credential: "webhook_secret header",
    reason: "Material-list generation from automation. Checks WEBHOOK_SECRET.",
  },
  {
    methods: ["POST"], path: "/bookings/from-email", credential: "webhook_secret header",
    reason: "Email-booking intake. Checks WEBHOOK_SECRET.",
  },
  {
    methods: ["POST"], path: "/booking-chat/start", credential: "webhook_secret header",
    reason: "Website booking chat: the website's SERVER opens a conversation (visitor IP in x-visitor-ip). requireWebhookSecret on the router; capped per visitor IP per day and rate-limited.",
  },
  {
    methods: ["POST"], path: "/booking-chat/:token/message", credential: "webhook_secret header",
    reason: "Website booking chat: relays one visitor message and runs one AI turn. requireWebhookSecret on the router; length, message and AI-call caps per chat.",
  },
  {
    methods: ["POST"], path: "/booking-chat/:token/photo", credential: "webhook_secret header",
    reason: "Website booking chat: relays one visitor photo (raw image, 8mb). requireWebhookSecret on the router; refused until the chat has a Lead; 15 photos per chat; magic-byte checked.",
  },

  // ── Customer-facing surfaces reached from a link we sent them ─────────────────────────────
  {
    methods: ["POST"], path: "/sms/inbound", credential: "none",
    // CLOSED by default as of P017 rev 2 (Kyle's 2026-08-16 ruling). While the channel is shut
    // this entry does not apply, so the route is not public at all — and the closure middleware
    // ahead of the gate answers 410 before default-deny gets to answer 401. The entry survives so
    // that re-opening the channel is one env var and not a code change.
    when: () => twilioInboundEnabled("smsWebhook"),
    reason: "Twilio's inbound-message webhook — public ONLY while TWILIO_INBOUND_SMS_WEBHOOK is on, which it is not. Twilio cannot send a session header, so the channel needs this entry when it is in use; when it is closed the route is refused with 410 and this entry is inert.",
  },
  {
    methods: ["GET"], path: "/unsubscribe", prefix: true, credential: "unguessable id in path",
    reason: "One-click campaign unsubscribe (CAN-SPAM). The customer arrives from a marketing email carrying a per-recipient random token; the handler resolves it or 404s. GET only.",
  },
  {
    methods: ["GET", "POST"], path: "/confirm", prefix: true, credential: "unguessable id in path",
    reason: "Appointment confirm/reschedule/cancel page. The customer arrives from an emailed link carrying a random confirmationToken; requiring a login would make the link useless.",
  },
  {
    methods: ["GET"], path: "/sign", prefix: true, credential: "unguessable id in path",
    reason: "Contract signing page. The document cuid in the URL is the capability. Customers are not CRM users and cannot log in.",
  },
  {
    methods: ["POST"], path: "/documents/:id/sign", credential: "unguessable id in path",
    reason: "The signature submission from that page. Same capability model.",
  },
  {
    methods: ["GET"], path: "/documents/:id/pdf", credential: "unguessable id in path",
    reason: "Signed-document retrieval by cuid, linked from the signing flow and from emails. Same capability model — worth revisiting when documents carry per-recipient tokens.",
  },

  // ── Issued estimates: the customer reads and signs (P027) ─────────────────────────────────
  // The ONLY two routes P027 adds to this file. The token is 32 random bytes (256 bits), not a
  // cuid — a cuid embeds a timestamp and a counter, so one issued link would narrow the search
  // space for the next. It scopes to exactly one estimate (`findUnique({ where: { token } })`),
  // and every failure — wrong, malformed, superseded, voided — renders the same 404 page, so a
  // prober cannot tell them apart.
  {
    methods: ["GET"], path: "/e/:token", credential: "URL-path token",
    reason: "The customer's estimate page. They arrive from an email we sent; they are not CRM users and cannot log in. Read-only.",
  },
  {
    methods: ["POST"], path: "/e/:token/sign", credential: "URL-path token",
    reason: "The signature submission from that page — the only write on this surface. Same token, same one-estimate scope; sign-once is enforced by a conditional update in issuedEstimateService.",
  },
  {
    methods: ["POST"], path: "/e/:token/finance", credential: "URL-path token",
    reason: "The customer's financing choice from the \"Finance this project\" panel on their own estimate page (Kyle, 2026-11-28): one of two options and one plan, stored on that one estimate, then the page sends them on to Synchrony. Same token and one-estimate scope as /sign; stores only the option, the plan and when; rate-limited per estimate token (not per IP: behind the proxy that is shared); a void, lost, superseded or change-order estimate is refused.",
  },
  {
    methods: ["GET"], path: "/pay/:token", credential: "URL-path token",
    reason: "The customer's pay-online link from the invoice email. Same estimate token as /e; mints a fresh Stripe Checkout session and redirects — signed, unpaid estimates only, enforced in stripePayments.",
  },
  {
    methods: ["GET"], path: "/pay/:token/qr.svg", credential: "URL-path token",
    reason: "QR image of the pay link, scanned off the tech's or office's screen. Same token; encodes nothing the link itself doesn't.",
  },
  {
    methods: ["GET"], path: "/pay/:token/checkout", credential: "URL-path token",
    reason: "The pay page's second leg — mints the Stripe Checkout session for exactly the amount due (card or bank, same price) and redirects. Same token, same guards in stripePayments.",
  },
  {
    methods: ["POST"], path: "/stripe/webhook", credential: "query-string secret",
    reason: "Stripe event delivery. Authenticated by the Stripe-Signature header verified against STRIPE_WEBHOOK_SECRET over the raw body — mounted before the JSON parser in app.ts for exactly that reason.",
  },
  {
    methods: ["POST"], path: "/resend/webhook", credential: "svix signature",
    reason: "Resend delivery events (delivered / delayed / bounced / complained) for transactional email (Kyle, 2026-09-09: \"very few are actually getting through\"). Authenticated by the svix-id / svix-timestamp / svix-signature headers verified with RESEND_WEBHOOK_SECRET over the raw body (HMAC-SHA256, 5-minute window) — mounted before the JSON parser in app.ts like /stripe/webhook. 503 while the secret is unset.",
  },
];

/** Path-segment-aware prefix test: `/health-record` matches `/health-record/x`, never `/health-record-admin`. */
function matchesPrefix(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`);
}

/**
 * Match a concrete request path against an entry whose declared path may contain `:params`.
 * `/documents/:id/sign` matches `/documents/abc123/sign` and nothing shorter or longer.
 */
function matchesParamPath(path: string, declared: string): boolean {
  const a = path.split("/");
  const b = declared.split("/");
  if (a.length !== b.length) return false;
  return b.every((seg, i) => (seg.startsWith(":") ? a[i].length > 0 : seg === a[i]));
}

/**
 * The allowlist entry covering this request, or null when the request needs a session.
 *
 * Trailing slashes are normalized so `/accounts/` cannot slip past an exact-match entry — the
 * whole class of bug this file exists to close is "the same resource under a different spelling".
 */
/**
 * Does this entry's METHOD and PATH cover the request? Pure — ignores `when` entirely.
 *
 * Separated from `publicRouteFor` so a test can verify every entry's own declared path matches
 * its own matcher (catching a typo that would silently grant nothing) without that check being
 * defeated by a conditional entry that happens to be switched off.
 */
export function entryCovers(entry: Pick<PublicRoute, "methods" | "path" | "prefix">, method: string, rawPath: string): boolean {
  const path = rawPath.length > 1 ? rawPath.replace(/\/+$/, "") : rawPath;
  const m = method.toUpperCase();
  if (!entry.methods.includes("*") && !entry.methods.includes(m as Method)) return false;
  return entry.prefix
    ? matchesPrefix(path, entry.path)
    : entry.path.includes(":")
      ? matchesParamPath(path, entry.path)
      : path === entry.path;
}

export function publicRouteFor(method: string, rawPath: string): PublicRoute | null {
  for (const entry of PUBLIC_ROUTES) {
    if (!entryCovers(entry, method, rawPath)) continue;
    // A conditional entry that is currently false grants nothing. Continue rather than return,
    // so a later entry could still cover the path — and if none does, default-deny.
    if (entry.when && !entry.when()) continue;
    return entry;
  }
  return null;
}

/** True when this request may proceed without a PIN/JWT session. */
export function isPublicRoute(method: string, path: string): boolean {
  return publicRouteFor(method, path) !== null;
}

// ── Agent-key routes (work order agent-team, K-U1) ────────────────────────────────────────────────
//
// NOT public, and NOT in PUBLIC_ROUTES: nothing here is reachable without a credential. These are the
// routes that accept an AGENT KEY (`rce_live_...` / `rce_test_...`) instead of a session. The session
// gate hands a key-shaped bearer to agentKeyGate (src/agentApi/gate.ts) only when an entry below
// covers the request; a key-shaped bearer anywhere else is a 401, and a session token on one of these
// routes is not an agent key. Each entry names the ONE scope that opens it (or "any" where the door
// checks scopes per tool, as /mcp will), reusing `entryCovers` so the path rules are the allowlist's.
//
// The list is short on purpose. REST /api/hub/* (K-U7) is the first three entries below, mounted in the SAME
// router the CRM screens use (routes/hub.ts) - there is no separate bot router. The thread read is
// GET /hub/threads/:id/messages (the path the team's contract names); GET /hub/threads/:id stays the CRM's. The fourth entry is /mcp (W2-B). NEVER list an approve, edit-approve, reject,
// send or audit route: an agent key that reaches one is refused by the session gate with a 401.

export interface AgentKeyRoute extends Pick<PublicRoute, "methods" | "path" | "prefix"> {
  /**
   * The scope a key must hold; a LIST means any ONE of them opens the route (W2: the hub routes take every scope that opens
   * some kind of thread, HUB_KIND_SCOPES, and the door then checks the thread's own kind); "any" where the door checks scopes
   * itself, tool by tool.
   */
  scope: AgentScope | readonly AgentScope[] | "any";
  /** A write: refused while the kill switch is read_only and for a key with writes off. */
  write?: boolean;
  /** Makes a draft: a write that also counts toward the key's 500 a day. */
  draft?: boolean;
  /** The name the audit records for this route. */
  tool?: string;
  /**
   * Only agent keys use this route (/mcp): every request, with or without a bearer, goes to the agent
   * gate, so a session JWT, a technician token or no credential at all is a 401 there. Without it
   * (REST /api/hub/*, shared with the CRM's own screens) only a key-shaped bearer goes to the gate.
   */
  agentOnly?: boolean;
  reason: string;
}

export const AGENT_KEY_ROUTES: AgentKeyRoute[] = [
  {
    methods: ["GET"], path: "/hub/threads", scope: hubRouteScopes("read"), tool: "hub.threads.list",
    reason: "K-U7: an agent lists the Messages threads its key may read (its scopes and hubThreadKinds limit the kinds; no search); the answer is the every-key message profile.",
  },
  {
    methods: ["GET"], path: "/hub/threads/:id/messages", scope: hubRouteScopes("read"), tool: "hub.threads.get",
    reason: "K-U7: an agent reads one thread and its messages (403 on a kind its scopes or hubThreadKinds do not open); no phone, email, street address, toAddress or cc.",
  },
  {
    // W2: any scope that opens a thread kind to post in (hub:draft, team:reply, training:write). A customer DRAFT counts toward the
    // 500 a day (the door reserves a slot and records madeDraft only for those, so the route itself is a plain write); a Team, group or
    // crew post does not count. Both need the key's writes switch and a kill switch that is not read_only.
    methods: ["POST"], path: "/hub/messages", scope: hubRouteScopes("post"), write: true, tool: "hub.messages.draft",
    reason: "K-U7 + W2 + Kyle 2026-11-24 (no check-ins): an agent's email or text to a customer is SENT when posted, through the kill switch, the key's Allow writes, consent and unsubscribe, the channel's env gate and the 500-a-day cap (services/hubAgentSend.ts); a post in a Team, group or crew chat is published at once when its key's Team posts publish immediately box is ticked; a Training post is published.",
  },
  {
    // W2-B: the agents' MCP door. agentOnly, so pinAuth hands EVERY /mcp request (key or not) to the one gate: no bearer, a session token,
    // a technician token or a revoked key is refused there with an audit row, and nothing here ever joins PUBLIC_ROUTES. The scope is
    // "any": whoami needs none, and each tool checks its own any-of list, writes switch and kill switch per call (src/agentApi/registry.ts).
    // Stateless (team answer 12): POST carries the JSON-RPC call; GET and DELETE are answered 405 by the handler (src/mcp/agentServer.ts).
    methods: ["GET", "POST", "DELETE"], path: "/mcp", scope: "any", agentOnly: true, tool: "mcp",
    reason: "W2-B: the agents' stateless MCP door (whoami, the hub tools, the price-book tools and the Research and CFO read tools); every tool call is audited.",
  },
  // Kyle 2026-11-24: the PRICE BOOK door (src/routes/agentPriceBook.ts, cores in src/agentApi/priceBookDoor.ts). agentOnly: a session token, a
  // technician token or no credential is a 401 there (the one agent gate), and none of it is public. Reads need pricebook:read, the two writes
  // pricebook:write AND the key's Allow writes switch. There is deliberately NO delete, retire, archive or edit entry: an agent adds NEW items and
  // PROPOSES changes (a card a person approves). Never list one.
  {
    methods: ["GET"], path: "/agent/price-book/categories", scope: ["pricebook:read"], agentOnly: true, tool: "pricebook.categories",
    reason: "Kyle 2026-11-24: an agent lists the price book's categories and their counts.",
  },
  {
    methods: ["GET"], path: "/agent/price-book/items", scope: ["pricebook:read"], agentOnly: true, tool: "pricebook.items.search",
    reason: "Kyle 2026-11-24: an agent searches the live price book (?search=&category=): cost (PRE-TAX), hours per unit and sell prices.",
  },
  {
    methods: ["GET"], path: "/agent/price-book/items/:id", scope: ["pricebook:read"], agentOnly: true, tool: "pricebook.items.get",
    reason: "Kyle 2026-11-24: an agent reads one price book item, with an assembly's parts.",
  },
  {
    methods: ["POST"], path: "/agent/price-book/items", scope: ["pricebook:write"], write: true, agentOnly: true, tool: "pricebook.items.create",
    reason: "Kyle 2026-11-24: an agent adds a NEW item (labor, material or assembly), idempotent, refused when its name nearly duplicates one in the same category. Never an edit.",
  },
  {
    methods: ["POST"], path: "/agent/price-book/items/:id/proposals", scope: ["pricebook:write"], write: true, agentOnly: true, tool: "pricebook.items.propose",
    reason: "Kyle 2026-11-24: an agent proposes a price, hours or name change to an EXISTING item; nothing changes until a person approves the card in Messages.",
  },
];

/** The agent-key entry covering this request (path as the session gate sees it, after the /api strip), or null. */
export function agentKeyRouteFor(
  method: string, rawPath: string, routes: readonly AgentKeyRoute[] = AGENT_KEY_ROUTES,
): AgentKeyRoute | null {
  // Match the way Express ROUTES: path case-insensitive, and HEAD goes to the GET handler. Without
  // this, `POST /MCP` or `HEAD /mcp` would miss an agent-only entry while Express still served the
  // handler behind a human session. (Trailing slashes are already normalized by entryCovers.)
  const m = method.toUpperCase() === "HEAD" ? "GET" : method.toUpperCase();
  const path = rawPath.toLowerCase();
  for (const entry of routes) {
    if (entryCovers({ ...entry, path: entry.path.toLowerCase() }, m, path)) return entry;
  }
  return null;
}
