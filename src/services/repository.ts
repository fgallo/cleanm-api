import { buildSetClause } from "../db/patch.ts";
import { pool } from "../db/pool.ts";
import { single } from "../db/rows.ts";

// What the business offers, such as "Regular cleaning": a job is of one of
// them, and its invoice prints that name unless the owner writes another.
export type Service = {
  id: string;
  name: string;
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
};

export type NewService = { name: string };

// Only the keys present are updated.
export type ServicePatch = Partial<NewService> & { active?: boolean };

const patchableColumns: Record<keyof ServicePatch, string> = {
  name: "name",
  active: "active",
};

const columns = `
  id,
  name,
  active,
  created_at AS "createdAt",
  updated_at AS "updatedAt"
`;

// In the order the owner gave them (`orderServices`), which is the order a
// client offers them in. Inactive services are listed too, with active =
// false: the history still shows them, and the client decides what to offer
// for new jobs.
export async function listServices(organizationId: string): Promise<Service[]> {
  const { rows } = await pool.query<Service>(
    `SELECT ${columns} FROM services
     WHERE organization_id = $1
     ORDER BY position, id`,
    [organizationId],
  );
  return rows;
}

export async function findService(
  organizationId: string,
  id: string,
): Promise<Service | undefined> {
  const { rows } = await pool.query<Service>(
    `SELECT ${columns} FROM services WHERE organization_id = $1 AND id = $2`,
    [organizationId, id],
  );
  return rows[0];
}

// A new service goes to the end of the list. An aggregate with no GROUP BY
// answers one row even for an organization with no services yet.
export async function createService(
  organizationId: string,
  input: NewService,
): Promise<Service> {
  const { rows } = await pool.query<Service>(
    `INSERT INTO services (organization_id, name, position)
     SELECT $1, $2, COALESCE(max(position), 0) + 1
     FROM services
     WHERE organization_id = $1
     RETURNING ${columns}`,
    [organizationId, input.name],
  );
  return single(rows);
}

export async function updateService(
  organizationId: string,
  id: string,
  patch: ServicePatch,
): Promise<Service | undefined> {
  const set = buildSetClause(patch, patchableColumns, 3);
  if (set.values.length === 0) {
    return findService(organizationId, id);
  }
  const { rows } = await pool.query<Service>(
    `UPDATE services
     SET ${set.assignments}, updated_at = now()
     WHERE organization_id = $1 AND id = $2
     RETURNING ${columns}`,
    [organizationId, id, ...set.values],
  );
  return rows[0];
}

// Puts the services in the order of `ids`, which must be every service of
// the organization, each once (the caller makes sure of "once"). All of them
// move in one statement or none does: returns undefined, with nothing
// changed, when a service is left out or an id is not one of them. The order
// belongs to the list, so no service counts as updated.
export async function orderServices(
  organizationId: string,
  ids: string[],
): Promise<Service[] | undefined> {
  const { rowCount } = await pool.query(
    `UPDATE services s
     SET position = wanted.place
     FROM unnest($2::uuid[]) WITH ORDINALITY AS wanted (id, place)
     WHERE s.organization_id = $1 AND s.id = wanted.id
       AND NOT EXISTS (
         SELECT 1 FROM services left_out
         WHERE left_out.organization_id = $1
           AND left_out.id <> ALL ($2::uuid[])
       )
       AND cardinality($2::uuid[]) = (
         SELECT count(*) FROM services WHERE organization_id = $1
       )`,
    [organizationId, ids],
  );
  return ids.length > 0 && rowCount === ids.length
    ? listServices(organizationId)
    : undefined;
}

export async function deleteService(
  organizationId: string,
  id: string,
): Promise<boolean> {
  const { rowCount } = await pool.query(
    "DELETE FROM services WHERE organization_id = $1 AND id = $2",
    [organizationId, id],
  );
  return (rowCount ?? 0) > 0;
}
