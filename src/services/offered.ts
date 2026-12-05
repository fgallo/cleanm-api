import { ValidationError } from "../http/errors.ts";
import * as services from "./repository.ts";

// A job or a series can only be given a service that exists in the
// organization and is active. The one it already has (`current`, its id)
// stays its service after being deactivated: a client that sends every field
// back must not be refused for the one it did not change. Nothing to check
// when no service is given.
export async function assertOffered(
  organizationId: string,
  serviceId: string | undefined,
  current?: string,
): Promise<void> {
  if (serviceId === undefined) {
    return;
  }
  const service = await services.findService(organizationId, serviceId);
  if (service === undefined) {
    throw new ValidationError([
      { path: "serviceId", message: "Service not found" },
    ]);
  }
  if (!service.active && serviceId !== current) {
    throw new ValidationError([
      { path: "serviceId", message: "Service is not active" },
    ]);
  }
}
