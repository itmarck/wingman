-- A repeating task: every N units, counted from its date ('due') or from when it was finished.
-- The next task is created when this one is finished and points back with previousId.
ALTER TABLE entries
  ADD COLUMN "repeatEvery" integer CHECK ("repeatEvery" BETWEEN 1 AND 999),
  ADD COLUMN "repeatUnit" text CHECK ("repeatUnit" IN ('day','week','month','year')),
  ADD COLUMN "repeatFrom" text CHECK ("repeatFrom" IN ('due','finished')),
  ADD COLUMN "previousId" uuid REFERENCES entries(id),
  ADD CHECK (("repeatEvery" IS NULL) = ("repeatUnit" IS NULL) AND ("repeatEvery" IS NULL) = ("repeatFrom" IS NULL)),
  ADD CHECK (kind = 'task' OR ("repeatEvery" IS NULL AND "previousId" IS NULL));
-- One successor per task, so finishing it again after a reopen never duplicates the next one.
CREATE UNIQUE INDEX entries_previous ON entries ("previousId");
