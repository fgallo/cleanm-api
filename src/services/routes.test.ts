import { describe, expect, it } from "vitest";

import { createOrganization, startApi } from "../../test/api.ts";
import * as services from "./repository.ts";

const api = await startApi();

const missingId = "00000000-0000-7000-8000-000000000000";

type ServiceBody = {
  id: string;
  name: string;
  active: boolean;
  createdAt: string;
  updatedAt: string;
};

async function createService(name = "Regular cleaning"): Promise<ServiceBody> {
  const res = await api.post<ServiceBody>("/services", { name });
  expect(res.status).toBe(201);
  return res.body;
}

// The names of the services, in the order the list gives them.
async function listed(): Promise<string[]> {
  const res = await api.get<ServiceBody[]>("/services");
  expect(res.status).toBe(200);
  return res.body.map((service) => service.name);
}

// A service that exists, but in an organization the API is not serving.
async function createServiceElsewhere(): Promise<{
  organizationId: string;
  id: string;
}> {
  const organizationId = await createOrganization();
  const service = await services.createService(organizationId, {
    name: "Window washing",
  });
  return { organizationId, id: service.id };
}

describe("POST /services", () => {
  it("creates an active service", async () => {
    const res = await api.post("/services", { name: " Regular cleaning " });

    expect(res.status).toBe(201);
    expect(res.body).toEqual({
      id: expect.any(String),
      name: "Regular cleaning",
      active: true,
      createdAt: expect.any(String),
      updatedAt: expect.any(String),
    });
  });

  it("does not take active at creation", async () => {
    const res = await api.post("/services", {
      name: "Deep cleaning",
      active: false,
    });

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ active: true });
  });

  it("puts a new service at the end of the list", async () => {
    await createService("Regular cleaning");
    await createService("Deep cleaning");
    await createService("Carpet cleaning");

    // As they were added, not by name.
    expect(await listed()).toEqual([
      "Regular cleaning",
      "Deep cleaning",
      "Carpet cleaning",
    ]);
  });

  it("answers 400 without a name, or with a blank one", async () => {
    const none = await api.post("/services", {});
    const blank = await api.post("/services", { name: "  " });

    for (const res of [none, blank]) {
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({
        error: { code: "validation_error", issues: [{ path: "name" }] },
      });
    }
  });
});

describe("GET /services", () => {
  it("lists the services in their order, inactive ones included", async () => {
    await createService("Regular cleaning");
    const deep = await createService("Deep cleaning");
    await api.patch(`/services/${deep.id}`, { active: false });

    const res = await api.get<ServiceBody[]>("/services");

    expect(res.status).toBe(200);
    expect(res.body.map((service) => [service.name, service.active])).toEqual([
      ["Regular cleaning", true],
      ["Deep cleaning", false],
    ]);
  });

  it("does not list services of another organization", async () => {
    await createServiceElsewhere();

    const res = await api.get("/services");

    expect(res).toEqual({ status: 200, body: [] });
  });
});

describe("GET /services/:id", () => {
  it("returns the service", async () => {
    const service = await createService();

    const res = await api.get(`/services/${service.id}`);

    expect(res).toEqual({ status: 200, body: service });
  });

  it("answers 404 for a service that does not exist", async () => {
    const res = await api.get(`/services/${missingId}`);

    expect(res).toEqual({
      status: 404,
      body: { error: { code: "not_found", message: "Service not found" } },
    });
  });

  it("answers 404 for a service of another organization", async () => {
    const { id } = await createServiceElsewhere();

    const res = await api.get(`/services/${id}`);

    expect(res.status).toBe(404);
  });

  it("answers 400 for an id that is not a UUID", async () => {
    const res = await api.get("/services/not-a-uuid");

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ error: { issues: [{ path: "id" }] } });
  });
});

describe("PATCH /services/:id", () => {
  it("renames a service, which keeps its place in the list", async () => {
    const regular = await createService("Regular cleaning");
    await createService("Deep cleaning");

    const res = await api.patch<ServiceBody>(`/services/${regular.id}`, {
      name: "Standard cleaning",
    });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      id: regular.id,
      name: "Standard cleaning",
      active: true,
    });
    expect(res.body.updatedAt > regular.updatedAt).toBe(true);
    expect(await listed()).toEqual(["Standard cleaning", "Deep cleaning"]);
  });

  it("deactivates and reactivates a service", async () => {
    const service = await createService();

    const off = await api.patch(`/services/${service.id}`, { active: false });
    const on = await api.patch(`/services/${service.id}`, { active: true });

    expect(off.body).toMatchObject({ name: "Regular cleaning", active: false });
    expect(on.body).toMatchObject({ name: "Regular cleaning", active: true });
  });

  it("answers 400 for an empty patch", async () => {
    const service = await createService();

    const res = await api.patch(`/services/${service.id}`, {});

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({
      error: { issues: [{ message: "At least one field is required" }] },
    });
  });

  it("answers 400 for a blank name", async () => {
    const service = await createService();

    const res = await api.patch(`/services/${service.id}`, { name: "" });

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ error: { issues: [{ path: "name" }] } });
    expect(await listed()).toEqual(["Regular cleaning"]);
  });

  it("answers 404 for a service that does not exist", async () => {
    const res = await api.patch(`/services/${missingId}`, { name: "Other" });

    expect(res.status).toBe(404);
  });

  it("answers 404 for a service of another organization, and leaves it alone", async () => {
    const { organizationId, id } = await createServiceElsewhere();

    const res = await api.patch(`/services/${id}`, { name: "Taken over" });

    expect(res.status).toBe(404);
    expect(await services.findService(organizationId, id)).toMatchObject({
      name: "Window washing",
    });
  });
});

describe("PUT /services/order", () => {
  it("puts the services in the order given", async () => {
    const regular = await createService("Regular cleaning");
    const deep = await createService("Deep cleaning");
    const moveOut = await createService("Move-out cleaning");

    const res = await api.put<ServiceBody[]>("/services/order", {
      serviceIds: [moveOut.id, regular.id, deep.id],
    });

    expect(res.status).toBe(200);
    // The list as it now reads, each service as it was.
    expect(res.body).toEqual([moveOut, regular, deep]);
    expect(await listed()).toEqual([
      "Move-out cleaning",
      "Regular cleaning",
      "Deep cleaning",
    ]);
  });

  it("still puts a new service at the end afterwards", async () => {
    const regular = await createService("Regular cleaning");
    const deep = await createService("Deep cleaning");
    await api.put("/services/order", { serviceIds: [deep.id, regular.id] });

    await createService("Carpet cleaning");

    expect(await listed()).toEqual([
      "Deep cleaning",
      "Regular cleaning",
      "Carpet cleaning",
    ]);
  });

  it("answers 400 when a service is left out, and moves none", async () => {
    const regular = await createService("Regular cleaning");
    const deep = await createService("Deep cleaning");
    await createService("Move-out cleaning");

    const res = await api.put("/services/order", {
      serviceIds: [deep.id, regular.id],
    });

    expect(res).toEqual({
      status: 400,
      body: {
        error: {
          code: "validation_error",
          message: "Invalid request",
          issues: [
            {
              path: "serviceIds",
              message: "Must list every service of the organization",
            },
          ],
        },
      },
    });
    expect(await listed()).toEqual([
      "Regular cleaning",
      "Deep cleaning",
      "Move-out cleaning",
    ]);
  });

  it("answers 400 for an id that is not one of the services, and moves none", async () => {
    const regular = await createService("Regular cleaning");
    const deep = await createService("Deep cleaning");
    const moveOut = await createService("Move-out cleaning");

    const added = await api.put("/services/order", {
      serviceIds: [moveOut.id, deep.id, regular.id, missingId],
    });
    // As many ids as there are services, one of them not a service.
    const inPlaceOfOne = await api.put("/services/order", {
      serviceIds: [moveOut.id, deep.id, missingId],
    });

    for (const res of [added, inPlaceOfOne]) {
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({
        error: { issues: [{ path: "serviceIds" }] },
      });
    }
    expect(await listed()).toEqual([
      "Regular cleaning",
      "Deep cleaning",
      "Move-out cleaning",
    ]);
  });

  it("orders only the services of the organization", async () => {
    const elsewhere = await createServiceElsewhere();
    const second = await services.createService(elsewhere.organizationId, {
      name: "Gutter cleaning",
    });
    const regular = await createService("Regular cleaning");
    const deep = await createService("Deep cleaning");

    const mixed = await api.put("/services/order", {
      serviceIds: [second.id, deep.id, elsewhere.id, regular.id],
    });
    const theirs = await api.put("/services/order", {
      serviceIds: [second.id, elsewhere.id],
    });

    expect(mixed.status).toBe(400);
    expect(theirs.status).toBe(400);
    expect(await listed()).toEqual(["Regular cleaning", "Deep cleaning"]);
    const others = await services.listServices(elsewhere.organizationId);
    expect(others.map((service) => service.name)).toEqual([
      "Window washing",
      "Gutter cleaning",
    ]);
  });

  it("answers 400 for a service listed twice", async () => {
    const regular = await createService("Regular cleaning");
    await createService("Deep cleaning");

    const res = await api.put("/services/order", {
      serviceIds: [regular.id, regular.id],
    });

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({
      error: {
        issues: [
          { path: "serviceIds", message: "A service can be listed only once" },
        ],
      },
    });
  });

  it("answers 400 for an empty list, or none", async () => {
    await createService();

    const empty = await api.put("/services/order", { serviceIds: [] });
    const none = await api.put("/services/order", {});

    for (const res of [empty, none]) {
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({
        error: { issues: [{ path: "serviceIds" }] },
      });
    }
  });
});

describe("DELETE /services/:id", () => {
  it("deletes the service", async () => {
    const service = await createService();

    const res = await api.delete(`/services/${service.id}`);

    expect(res.status).toBe(204);
    expect((await api.get(`/services/${service.id}`)).status).toBe(404);
  });

  it("answers 404 for a service that does not exist", async () => {
    const res = await api.delete(`/services/${missingId}`);

    expect(res.status).toBe(404);
  });

  it("answers 404 for a service of another organization, and keeps it", async () => {
    const { organizationId, id } = await createServiceElsewhere();

    const res = await api.delete(`/services/${id}`);

    expect(res.status).toBe(404);
    expect(await services.findService(organizationId, id)).toBeDefined();
  });
});
