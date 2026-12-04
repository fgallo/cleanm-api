import { Router } from "express";

import { NotFoundError, ValidationError } from "../http/errors.ts";
import * as services from "./repository.ts";
import {
  createServiceSchema,
  orderServicesSchema,
  serviceIdSchema,
  updateServiceSchema,
} from "./schemas.ts";

export const servicesRouter = Router();

servicesRouter.get("/", async (_req, res) => {
  res.json(await services.listServices(res.locals.organizationId));
});

servicesRouter.post("/", async (req, res) => {
  const input = createServiceSchema.parse(req.body);
  const service = await services.createService(
    res.locals.organizationId,
    input,
  );
  res.status(201).json(service);
});

// The order is of the list, not of one service: it is sent whole, as the
// owner arranged it, and answered with the list as it now reads.
servicesRouter.put("/order", async (req, res) => {
  const { serviceIds } = orderServicesSchema.parse(req.body);
  const ordered = await services.orderServices(
    res.locals.organizationId,
    serviceIds,
  );
  if (ordered === undefined) {
    throw new ValidationError([
      {
        path: "serviceIds",
        message: "Must list every service of the organization",
      },
    ]);
  }
  res.json(ordered);
});

servicesRouter.get("/:id", async (req, res) => {
  const { id } = serviceIdSchema.parse(req.params);
  const service = await services.findService(res.locals.organizationId, id);
  if (service === undefined) {
    throw new NotFoundError("Service not found");
  }
  res.json(service);
});

servicesRouter.patch("/:id", async (req, res) => {
  const { id } = serviceIdSchema.parse(req.params);
  const patch = updateServiceSchema.parse(req.body);
  const service = await services.updateService(
    res.locals.organizationId,
    id,
    patch,
  );
  if (service === undefined) {
    throw new NotFoundError("Service not found");
  }
  res.json(service);
});

servicesRouter.delete("/:id", async (req, res) => {
  const { id } = serviceIdSchema.parse(req.params);
  const deleted = await services.deleteService(res.locals.organizationId, id);
  if (!deleted) {
    throw new NotFoundError("Service not found");
  }
  res.status(204).end();
});
