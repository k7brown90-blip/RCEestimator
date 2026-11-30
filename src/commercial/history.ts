/**
 * The commercial module's one edit history (build plan E10, blueprint engineering rule 6). Every create, edit, archive,
 * restore and file add/remove writes a row here: who, when, which field, old value, new value.
 * `by` is the acting session's display name (src/lib/actorName.ts).
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";

/** Either the plain client or the one a `prisma.$transaction(async (tx) => ...)` hands you, so a change and its history commit together. */
export type HistoryDb = Pick<Prisma.TransactionClient, "comHistory">;

export interface HistoryEntry {
  entityType: string;
  entityId: string;
  field: string;
  oldValue: string | null;
  newValue: string | null;
}

/** Anything a column can hold, as the short text the History panel shows. */
export function historyText(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  return String(value);
}

/**
 * Write history rows. Every change the module makes calls this with the transaction's client (`tx`) so the change and its
 * history either both happen or neither does (review fix 5); `db` defaults to the plain client only for a call with no change beside it.
 */
export async function writeHistory(entries: HistoryEntry[], by: string, db: HistoryDb = prisma): Promise<void> {
  if (entries.length === 0) return;
  await db.comHistory.createMany({ data: entries.map((e) => ({ ...e, by })) });
}

export async function historyFor(entityType: string, entityId: string) {
  return prisma.comHistory.findMany({
    where: { entityType, entityId },
    orderBy: [{ at: "desc" }, { id: "desc" }],
  });
}
