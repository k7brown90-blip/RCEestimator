-- AlterTable
-- A write-off (Grok team request, 2026-12-13): the reason the person chose and who wrote it off. Nullable, no default;
-- every existing row stays exactly as it was.
ALTER TABLE "Payment" ADD COLUMN     "writeOffBy" TEXT,
ADD COLUMN     "writeOffReason" TEXT;
