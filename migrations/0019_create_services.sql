-- What a business offers: the kinds of work a job is one of, each named as
-- the client reads it. The API had four of them fixed (service_type on jobs
-- and recurring series); as rows, each organization has its own list.
CREATE TABLE services (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid NOT NULL REFERENCES organizations (id),
  -- As it prints, on an invoice too: "Regular cleaning".
  name text NOT NULL,
  -- Its place in the list the owner picks from, lowest first. Places may
  -- repeat or leave gaps: the list reads them in order, then by id.
  position integer NOT NULL,
  -- A service with jobs in the history cannot be deleted; one the business
  -- no longer offers is deactivated instead, so new jobs do not offer it.
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id)
);

CREATE INDEX services_organization_id_idx ON services (organization_id);

-- Every organization there is starts with the four the API had fixed, under
-- the names their invoices printed, in the order they were offered.
INSERT INTO services (organization_id, name, position)
SELECT o.id, s.name, s.position
FROM organizations o
CROSS JOIN (
  VALUES
    ('Regular cleaning', 1),
    ('Deep cleaning', 2),
    ('Move-in cleaning', 3),
    ('Move-out cleaning', 4)
) AS s (name, position);
