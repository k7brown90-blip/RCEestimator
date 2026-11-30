import type { PropsWithChildren } from "react";
import { useSession, useSessionFailed } from "../../lib/session";
import {
  canOpenCommercial,
  COMMERCIAL_ACCESS_DENIED_AI,
  COMMERCIAL_ACCESS_DENIED_ROLE,
} from "../../../../shared/commercial/constants";

/**
 * Every commercial screen sits inside this. A session that may not open the module (a tech login, the AI admin) is told so in
 * a plain sentence instead of a screen of errors; the server refuses the same sessions on every route.
 */
export function CommercialAccess({ children }: PropsWithChildren) {
  const session = useSession();
  const sessionFailed = useSessionFailed();
  // Until we know who is signed in, show nothing (no call goes out, nothing flashes). If the session cannot be read at all, show
  // the screen anyway: the server refuses an unauthorised session on every route.
  if (!session && !sessionFailed) return null;
  if (session && !canOpenCommercial(session)) {
    return (
      <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900" role="alert">
        {session.kind === "ai-admin" ? COMMERCIAL_ACCESS_DENIED_AI : COMMERCIAL_ACCESS_DENIED_ROLE}
      </p>
    );
  }
  return <>{children}</>;
}
