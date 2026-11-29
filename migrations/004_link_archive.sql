-- Nothing is deleted: removing a link, changing a reference or dropping a reference field archives it.
ALTER TABLE links ADD COLUMN "archivedAt" timestamptz;
