-- More ad attribution on a lead (2026-12-19, plan lead-ad-attribution-fields). Additive, nullable: existing rows read null.
ALTER TABLE "Lead" ADD COLUMN "wbraid" TEXT;
ALTER TABLE "Lead" ADD COLUMN "gbraid" TEXT;
ALTER TABLE "Lead" ADD COLUMN "utmContent" TEXT;
ALTER TABLE "Lead" ADD COLUMN "landingPage" TEXT;
ALTER TABLE "Lead" ADD COLUMN "currentPage" TEXT;
