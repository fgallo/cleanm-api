import { z } from "zod";

// As it prints on an invoice, where an item takes more than this.
const name = z.string().trim().min(1).max(200);

export const createServiceSchema = z.object({ name });

// active is only changed after creation: a new service is always active.
export const updateServiceSchema = createServiceSchema
  .extend({ active: z.boolean() })
  .partial()
  .refine((patch) => Object.keys(patch).length > 0, {
    message: "At least one field is required",
  });

export const serviceIdSchema = z.object({ id: z.uuid() });

// The whole list, in the order wanted. That it names every service of the
// organization is checked against the database, by the statement that
// reorders them.
export const orderServicesSchema = z.object({
  serviceIds: z
    .array(z.uuid())
    .min(1)
    .max(500)
    .refine((ids) => new Set(ids).size === ids.length, {
      message: "A service can be listed only once",
    }),
});
