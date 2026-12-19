-- More ad attribution on a booking chat (2026-12-19, plan booking-chat-ad-attribution). Additive, nullable: existing rows read null.
ALTER TABLE "BookingChat" ADD COLUMN "wbraid" TEXT;
ALTER TABLE "BookingChat" ADD COLUMN "gbraid" TEXT;
ALTER TABLE "BookingChat" ADD COLUMN "utmContent" TEXT;
ALTER TABLE "BookingChat" ADD COLUMN "landingPage" TEXT;
ALTER TABLE "BookingChat" ADD COLUMN "currentPage" TEXT;
