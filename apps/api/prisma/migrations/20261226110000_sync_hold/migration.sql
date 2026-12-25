-- Epic 19, F19.2: a send whose answer was lost may have made a ticket. Until its
-- next try, no other job of the same item runs, so there is never a second one (US-1904).
ALTER TABLE "sync_jobs" ADD COLUMN "hold_item" BOOLEAN NOT NULL DEFAULT false;
