import type { ReactNode } from "react";

/**
 * A button that is never hidden when it cannot be used: it is greyed AND the reason is printed beside it (standing rule: "greyed with a
 * reason beats hidden"). `reason` set means unavailable.
 */
export function ActionButton({ children, onClick, reason, variant = "secondary", busy = false, ariaLabel, type = "button" }: {
  children: ReactNode;
  onClick?: () => void;
  reason?: string | null;
  variant?: "primary" | "secondary" | "danger";
  busy?: boolean;
  ariaLabel?: string;
  type?: "button" | "submit";
}) {
  const blocked = !!reason;
  return (
    <span className="inline-flex flex-col items-start gap-1">
      <button
        className={`btn btn-${variant}`}
        type={type}
        onClick={onClick}
        disabled={blocked || busy}
        title={reason ?? undefined}
        aria-label={ariaLabel}
      >
        {children}
      </button>
      {blocked && <span className="max-w-xs text-xs text-amber-800" data-testid="why-unavailable">{reason}</span>}
    </span>
  );
}
