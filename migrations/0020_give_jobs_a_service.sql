-- A job and a recurring series are of one of the services of their
-- organization (0019), in place of one of four types fixed for everyone.
ALTER TABLE jobs ADD COLUMN service_id uuid;
ALTER TABLE recurring_series ADD COLUMN service_id uuid;

-- Each type becomes the service 0019 gave the organization under the name
-- that type printed on invoices. Should one of those have been renamed or
-- deleted in between, the NOT NULL below stops this migration, and nothing
-- of it is kept.
UPDATE jobs j
SET service_id = s.id
FROM services s
WHERE s.organization_id = j.organization_id
  AND s.name = CASE j.service_type
    WHEN 'regular' THEN 'Regular cleaning'
    WHEN 'deep' THEN 'Deep cleaning'
    WHEN 'move_in' THEN 'Move-in cleaning'
    WHEN 'move_out' THEN 'Move-out cleaning'
  END;

UPDATE recurring_series r
SET service_id = s.id
FROM services s
WHERE s.organization_id = r.organization_id
  AND s.name = CASE r.service_type
    WHEN 'regular' THEN 'Regular cleaning'
    WHEN 'deep' THEN 'Deep cleaning'
    WHEN 'move_in' THEN 'Move-in cleaning'
    WHEN 'move_out' THEN 'Move-out cleaning'
  END;

ALTER TABLE jobs
  ALTER COLUMN service_id SET NOT NULL,
  -- No cascade: a service with jobs cannot be deleted, so history is kept.
  ADD FOREIGN KEY (organization_id, service_id)
    REFERENCES services (organization_id, id),
  DROP COLUMN service_type;

-- The service of the jobs a series generates.
ALTER TABLE recurring_series
  ALTER COLUMN service_id SET NOT NULL,
  ADD FOREIGN KEY (organization_id, service_id)
    REFERENCES services (organization_id, id),
  DROP COLUMN service_type;

CREATE INDEX jobs_organization_id_service_id_idx
  ON jobs (organization_id, service_id);

CREATE INDEX recurring_series_organization_id_service_id_idx
  ON recurring_series (organization_id, service_id);
