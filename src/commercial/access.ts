/**
 * Who opens the commercial estimating module (build plan ruling G3, "I agree with you here"): the owner PIN session, and
 * a CRM login whose role is owner, admin or office. A CRM login with role tech, and the AI admin session, are refused
 * with a plain sentence. This is the ONE guard; every route in src/commercial/ sits behind it (routes.ts mounts it first).
 *
 * How a session identifies itself (middleware/pinAuth.ts): the PIN is `_authActor === "owner"` with no `_crmLogin`; a
 * person's login is `_crmLogin` with a `.role`; the AI admin is `_authActor === "ai-admin"`. The gate-disabled dev/test
 * convenience passes, exactly as middleware/kylePowers.ts isKyle passes it.
 */
import type { Request, RequestHandler } from "express";
import type { RequestAuthState } from "../middleware/accessLog";
import { COMMERCIAL_ACCESS_DENIED_AI, COMMERCIAL_ACCESS_DENIED_ROLE, COMMERCIAL_ROLES } from "../../shared/commercial/constants";

export function mayOpenCommercial(req: Request): boolean {
  const state = req as Request & RequestAuthState;
  if (state._authActor === "ai-admin") return false;
  if (state._crmLogin) return (COMMERCIAL_ROLES as readonly string[]).includes(state._crmLogin.role);
  return state._authActor === "owner" || state._authOutcome === "gate-disabled";
}

export const requireCommercialAccess: RequestHandler = (req, res, next) => {
  if (mayOpenCommercial(req)) {
    next();
    return;
  }
  const state = req as Request & RequestAuthState;
  res.status(403).json({ error: state._authActor === "ai-admin" ? COMMERCIAL_ACCESS_DENIED_AI : COMMERCIAL_ACCESS_DENIED_ROLE });
};
