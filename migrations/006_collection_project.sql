-- A Collection may belong to a project (e.g. a business groups its Entries and Collections).
ALTER TABLE collections ADD COLUMN "projectId" uuid REFERENCES entries(id);
CREATE INDEX collections_project ON collections ("projectId");
