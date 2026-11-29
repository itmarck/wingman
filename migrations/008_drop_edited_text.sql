-- The text is never edited (corrections are new captures), so editedText goes away with any value it held.
ALTER TABLE entries DROP COLUMN IF EXISTS "editedText";
