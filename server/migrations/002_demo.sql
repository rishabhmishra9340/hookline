-- Set only for the private, temporary projects given to demo visitors.
ALTER TABLE projects
  ADD COLUMN demo_expires_at  timestamptz,
  ADD COLUMN demo_events_left int;
CREATE INDEX projects_demo ON projects (demo_expires_at) WHERE demo_expires_at IS NOT NULL;
