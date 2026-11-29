-- System Collection of known places. The launcher detects them on the phone (Wi-Fi network or
-- a geofence) and sends the place with each "now" request; each place says which context and
-- area it implies. Like Settings, it has a fixed id and cannot be archived.
INSERT INTO collections (id, name, definitions, fields, visible) VALUES (
  '00000000-0000-7000-8000-000000000002', 'Places',
  '{"title":"Name","subtitle":"Wi-Fi network","body":"Notes"}',
  '[{"id":"00000000-0000-7000-8000-000000000101","name":"Context","description":"Where tasks of this context can be done","type":"select","options":["home","computer","outside","phone"]},
    {"id":"00000000-0000-7000-8000-000000000102","name":"Area","description":"Area whose tasks come first here","type":"select","options":["employment","freelance","venture","wellbeing","maintenance","social","entertainment"]},
    {"id":"00000000-0000-7000-8000-000000000103","name":"Latitude","type":"number"},
    {"id":"00000000-0000-7000-8000-000000000104","name":"Longitude","type":"number"},
    {"id":"00000000-0000-7000-8000-000000000105","name":"Radius","description":"Geofence radius in meters","type":"number"}]',
  '["subtitle","00000000-0000-7000-8000-000000000101","00000000-0000-7000-8000-000000000102"]'
) ON CONFLICT (id) DO NOTHING;
ALTER TABLE collections ADD CHECK (id <> '00000000-0000-7000-8000-000000000002' OR "archivedAt" IS NULL);
