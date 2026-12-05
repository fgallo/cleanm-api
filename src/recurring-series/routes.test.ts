import { describe, expect, it } from "vitest";

import { createService, startApi } from "../../test/api.ts";
import { addDays, occurrences } from "./occurrences.ts";
import * as repository from "./repository.ts";

const api = await startApi();

const missingId = "00000000-0000-7000-8000-000000000000";

// Today on the organization's calendar (the test organization is in Toronto),
// the same way the service sees it.
const today = new Date().toLocaleDateString("en-CA", {
  timeZone: "America/Toronto",
});
const horizon = addDays(today, 56);

type AssignedHelpers = Array<{
  helper: { id: string; name: string; hourlyRateCents: number | null };
  hourlyRateCents: number | null;
  payCents: number | null;
}>;

// Who is assigned and at which rate of their own, without the rest.
function ratesOf(helpers: AssignedHelpers): Array<[string, number | null]> {
  return helpers.map((assigned) => [
    assigned.helper.name,
    assigned.hourlyRateCents,
  ]);
}

type SeriesBody = {
  id: string;
  everyWeeks: number | null;
  dayOfMonth: number | null;
  startDate: string;
  endDate: string | null;
  generatedUntil: string | null;
  startTime: string;
  durationMinutes: number;
  service: { id: string; name: string };
  hourlyRateCents: number;
  fixedPriceCents: number | null;
  notes: string | null;
  property: { id: string };
  client: { id: string; name: string };
  helpers: AssignedHelpers;
  ownerWorks: boolean;
  people: number;
  onSiteMinutes: number;
  createdAt: string;
  updatedAt: string;
};

type JobBody = {
  id: string;
  scheduledDate: string;
  startTime: string;
  durationMinutes: number;
  service: { id: string; name: string };
  status: string;
  hourlyRateCents: number;
  priceCents: number;
  notes: string | null;
  helpers: AssignedHelpers;
  ownerWorks: boolean;
  people: number;
  onSiteMinutes: number;
  recurringSeriesId: string | null;
  updatedAt: string;
};

async function createProperty(): Promise<string> {
  const client = await api.post<{ id: string }>("/clients", {
    name: "Jane Doe",
  });
  const property = await api.post<{ id: string }>(
    `/clients/${client.body.id}/properties`,
    {
      addressLine1: "123 Example St",
      city: "Toronto",
      province: "ON",
      postalCode: "M5V 0A1",
    },
  );
  expect(property.status).toBe(201);
  return property.body.id;
}

async function createHelper(name = "Maria Silva"): Promise<string> {
  const res = await api.post<{ id: string }>("/helpers", { name });
  expect(res.status).toBe(201);
  return res.body.id;
}

async function createSeries(input: object = {}): Promise<SeriesBody> {
  const res = await api.post<SeriesBody>("/recurring-series", {
    propertyId: await createProperty(),
    everyWeeks: 1,
    startDate: today,
    startTime: "09:00",
    durationMinutes: 120,
    serviceId: await api.serviceId(),
    hourlyRateCents: 4500,
    ...input,
  });
  expect(res.status).toBe(201);
  return res.body;
}

// The series' jobs in the next year, in date order.
async function jobsOf(seriesId: string): Promise<JobBody[]> {
  const res = await api.get<JobBody[]>(
    `/jobs?from=2000-01-01&to=${addDays(today, 365)}`,
  );
  expect(res.status).toBe(200);
  return res.body.filter((job) => job.recurringSeriesId === seriesId);
}

async function jobsUpTo(seriesId: string, to: string): Promise<JobBody[]> {
  const res = await api.get<JobBody[]>(`/jobs?from=2000-01-01&to=${to}`);
  expect(res.status).toBe(200);
  return res.body.filter((job) => job.recurringSeriesId === seriesId);
}

describe("POST /recurring-series", () => {
  it("creates the series and its jobs for the next eight weeks", async () => {
    const helperId = await createHelper();

    const series = await createSeries({
      everyWeeks: 2,
      helpers: [{ helperId }],
      notes: "Side door",
    });

    expect(series).toMatchObject({
      everyWeeks: 2,
      dayOfMonth: null,
      startDate: today,
      endDate: null,
      generatedUntil: horizon,
      startTime: "09:00:00",
      service: { id: await api.serviceId(), name: "Regular cleaning" },
      helpers: [{ helper: { id: helperId, name: "Maria Silva" } }],
      // The owner works on the visits unless the series says otherwise.
      ownerWorks: true,
      people: 2,
      onSiteMinutes: 60,
      client: { name: "Jane Doe" },
    });
    const jobs = await jobsUpTo(series.id, horizon);
    expect(jobs.map((job) => job.scheduledDate)).toEqual(
      occurrences(series, today, horizon),
    );
    expect(jobs).toHaveLength(5);
    expect(jobs[0]).toMatchObject({
      startTime: "09:00:00",
      durationMinutes: 120,
      service: series.service,
      status: "scheduled",
      hourlyRateCents: 4500,
      priceCents: 9000,
      notes: "Side door",
      helpers: [{ helper: { id: helperId } }],
      ownerWorks: true,
      people: 2,
      onSiteMinutes: 60,
      recurringSeriesId: series.id,
    });
  });

  it("generates visits the owner does not work on", async () => {
    const maria = await createHelper();
    const zoe = await createHelper("Zoe");

    const series = await createSeries({
      everyWeeks: 2,
      durationMinutes: 150,
      ownerWorks: false,
      helpers: [{ helperId: maria, hourlyRateCents: 2400 }, { helperId: zoe }],
    });

    // 150 minutes between the two helpers: 75 minutes each.
    const visit = {
      ownerWorks: false,
      people: 2,
      onSiteMinutes: 75,
      helpers: [
        { helper: { name: "Maria Silva" }, payCents: 3000 },
        { helper: { name: "Zoe" }, payCents: null },
      ],
    };
    expect(series).toMatchObject(visit);
    const jobs = await jobsUpTo(series.id, horizon);
    expect(jobs).toHaveLength(5);
    expect(jobs).toMatchObject([visit, visit, visit, visit, visit]);
  });

  it("generates the visits with the helpers of the series, at its rates", async () => {
    const maria = await createHelper();
    const zoe = await createHelper("Zoe");

    const series = await createSeries({
      everyWeeks: 2,
      helpers: [{ helperId: zoe }, { helperId: maria, hourlyRateCents: 2500 }],
    });

    const team = [
      ["Maria Silva", 2500],
      ["Zoe", null],
    ];
    expect(ratesOf(series.helpers)).toEqual(team);
    const jobs = await jobsUpTo(series.id, horizon);
    expect(jobs).toHaveLength(5);
    expect(jobs.map((job) => ratesOf(job.helpers))).toEqual([
      team,
      team,
      team,
      team,
      team,
    ]);
  });

  it("generates monthly visits on the day of the month", async () => {
    const series = await createSeries({
      everyWeeks: undefined,
      dayOfMonth: 14,
      startDate: addDays(today, 1),
    });

    const jobs = await jobsUpTo(series.id, horizon);

    expect(jobs.map((job) => job.scheduledDate)).toEqual(
      occurrences(series, addDays(today, 1), horizon),
    );
    expect(jobs.length).toBeGreaterThanOrEqual(1);
    expect(jobs.length).toBeLessThanOrEqual(2);
  });

  it("stops at the end date", async () => {
    const endDate = addDays(today, 14);

    const series = await createSeries({ everyWeeks: 1, endDate });

    const jobs = await jobsOf(series.id);
    expect(jobs.map((job) => job.scheduledDate)).toEqual([
      today,
      addDays(today, 7),
      addDays(today, 14),
    ]);
  });

  it("answers 400 unless exactly one rule is given", async () => {
    const none = await api.post("/recurring-series", {
      propertyId: await createProperty(),
      startDate: today,
      startTime: "09:00",
      durationMinutes: 120,
      serviceId: await api.serviceId(),
      hourlyRateCents: 4500,
    });
    const both = await api.post("/recurring-series", {
      propertyId: await createProperty(),
      everyWeeks: 1,
      dayOfMonth: 14,
      startDate: today,
      startTime: "09:00",
      durationMinutes: 120,
      serviceId: await api.serviceId(),
      hourlyRateCents: 4500,
    });

    for (const res of [none, both]) {
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({
        error: {
          issues: [
            {
              path: "everyWeeks",
              message: "Set either everyWeeks or dayOfMonth",
            },
          ],
        },
      });
    }
  });

  it("answers 400 when the end is before the start", async () => {
    const res = await api.post("/recurring-series", {
      propertyId: await createProperty(),
      everyWeeks: 1,
      startDate: today,
      endDate: addDays(today, -1),
      startTime: "09:00",
      durationMinutes: 120,
      serviceId: await api.serviceId(),
      hourlyRateCents: 4500,
    });

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({
      error: { issues: [{ path: "endDate" }] },
    });
  });

  it("answers 400 for a property or helper that does not exist", async () => {
    const property = await api.post("/recurring-series", {
      propertyId: missingId,
      everyWeeks: 1,
      startDate: today,
      startTime: "09:00",
      durationMinutes: 120,
      serviceId: await api.serviceId(),
      hourlyRateCents: 4500,
    });
    const helper = await api.post("/recurring-series", {
      propertyId: await createProperty(),
      helpers: [{ helperId: missingId }],
      everyWeeks: 1,
      startDate: today,
      startTime: "09:00",
      durationMinutes: 120,
      serviceId: await api.serviceId(),
      hourlyRateCents: 4500,
    });

    expect(property.status).toBe(400);
    expect(property.body).toMatchObject({
      error: {
        issues: [{ path: "propertyId", message: "Property not found" }],
      },
    });
    expect(helper.status).toBe(400);
    expect(helper.body).toMatchObject({
      error: {
        issues: [{ path: "helpers.0.helperId", message: "Helper not found" }],
      },
    });
  });
});

describe("POST /recurring-series with a service", () => {
  it("answers 400 for a service that does not exist or is not active", async () => {
    const retired = await createService(api.organizationId, "Carpet cleaning");
    await api.patch(`/services/${retired}`, { active: false });
    const series = {
      everyWeeks: 1,
      startDate: today,
      startTime: "09:00",
      durationMinutes: 120,
      hourlyRateCents: 4500,
    };

    const unknown = await api.post("/recurring-series", {
      ...series,
      propertyId: await createProperty(),
      serviceId: missingId,
    });
    const inactive = await api.post("/recurring-series", {
      ...series,
      propertyId: await createProperty(),
      serviceId: retired,
    });
    const none = await api.post("/recurring-series", {
      ...series,
      propertyId: await createProperty(),
    });

    expect(unknown.status).toBe(400);
    expect(unknown.body).toMatchObject({
      error: {
        issues: [{ path: "serviceId", message: "Service not found" }],
      },
    });
    expect(inactive.status).toBe(400);
    expect(inactive.body).toMatchObject({
      error: {
        issues: [{ path: "serviceId", message: "Service is not active" }],
      },
    });
    expect(none.status).toBe(400);
    expect(none.body).toMatchObject({
      error: { issues: [{ path: "serviceId" }] },
    });
    expect((await api.get("/recurring-series")).body).toEqual([]);
  });
});

describe("GET /jobs with recurring series", () => {
  it("keeps generating visits of a service deactivated since", async () => {
    const series = await createSeries({ everyWeeks: 1 });
    await api.patch(`/services/${series.service.id}`, { active: false });

    const jobs = await jobsUpTo(series.id, addDays(horizon, 14));

    expect(jobs).toHaveLength(11);
    expect(jobs.every((job) => job.service.id === series.service.id)).toBe(
      true,
    );
  });

  it("generates further ahead when the calendar looks past the horizon", async () => {
    const series = await createSeries({ everyWeeks: 4 });
    const farAhead = addDays(today, 120);

    const jobs = await jobsUpTo(series.id, farAhead);

    expect(jobs.map((job) => job.scheduledDate)).toEqual(
      occurrences(series, today, farAhead),
    );
    expect(jobs).toHaveLength(5);
    const after = await api.get<SeriesBody>(`/recurring-series/${series.id}`);
    expect(after.body.generatedUntil).toBe(farAhead);
  });

  it("does not create a visit twice, even for parallel requests", async () => {
    const series = await createSeries({ everyWeeks: 1 });
    const farAhead = addDays(today, 70);

    await jobsUpTo(series.id, horizon);
    // Several calendar tabs asking for the same range at once.
    await Promise.all(
      Array.from({ length: 5 }, () => jobsUpTo(series.id, farAhead)),
    );
    const jobs = await jobsUpTo(series.id, farAhead);

    expect(new Set(jobs.map((job) => job.scheduledDate)).size).toBe(
      jobs.length,
    );
    expect(jobs).toHaveLength(11);
  });

  it("ignores a generation based on a stale generated_until", async () => {
    // What a request that lost the race holds: the series as it was before
    // another request generated the same dates.
    const series = await createSeries({ everyWeeks: 1 });

    const inserted = await repository.generateJobs(
      api.organizationId,
      series.id,
      null,
      [today, addDays(today, 7)],
      horizon,
    );

    expect(inserted).toBe(0);
    expect(await jobsUpTo(series.id, horizon)).toHaveLength(9);
  });

  it("counts the visits a generation created, whatever their helpers", async () => {
    const series = await createSeries({
      everyWeeks: 1,
      helpers: [
        { helperId: await createHelper() },
        { helperId: await createHelper("Zoe") },
      ],
    });
    const dates = [addDays(horizon, 1), addDays(horizon, 2)];

    const inserted = await repository.generateJobs(
      api.organizationId,
      series.id,
      horizon,
      dates,
      addDays(horizon, 2),
    );

    expect(inserted).toBe(2);
    const created = (await jobsUpTo(series.id, addDays(horizon, 2))).filter(
      (job) => dates.includes(job.scheduledDate),
    );
    expect(created.map((job) => ratesOf(job.helpers))).toEqual([
      [
        ["Maria Silva", null],
        ["Zoe", null],
      ],
      [
        ["Maria Silva", null],
        ["Zoe", null],
      ],
    ]);
  });

  it("does not bring back a visit that was moved or deleted", async () => {
    const series = await createSeries({ everyWeeks: 1 });
    const [first, second] = await jobsUpTo(series.id, horizon);
    if (first === undefined || second === undefined) {
      throw new Error("Expected generated jobs");
    }
    const moved = await api.patch(`/jobs/${first.id}`, {
      scheduledDate: addDays(today, 1),
    });
    const deleted = await api.delete(`/jobs/${second.id}`);
    expect(moved.status).toBe(200);
    expect(deleted.status).toBe(204);

    const jobs = await jobsUpTo(series.id, addDays(today, 70));

    expect(jobs.map((job) => job.scheduledDate)).toEqual([
      addDays(today, 1),
      ...occurrences(series, addDays(today, 14), addDays(today, 70)),
    ]);
  });
});

describe("GET /recurring-series", () => {
  it("lists the series ordered by client name", async () => {
    const a = await createSeries();
    const b = await createSeries({ dayOfMonth: 1, everyWeeks: undefined });

    const res = await api.get<SeriesBody[]>("/recurring-series");

    expect(res.status).toBe(200);
    expect(res.body.map((series) => series.id).sort()).toEqual(
      [a.id, b.id].sort(),
    );
  });

  it("returns one series or 404", async () => {
    const series = await createSeries();

    const found = await api.get(`/recurring-series/${series.id}`);
    const missing = await api.get(`/recurring-series/${missingId}`);

    expect(found).toEqual({ status: 200, body: series });
    expect(missing.status).toBe(404);
  });
});

describe("PATCH /recurring-series/:id", () => {
  it("changes the series and its upcoming jobs that still match", async () => {
    const series = await createSeries({ everyWeeks: 1, hourlyRateCents: 4500 });
    const [first, second, third] = await jobsUpTo(series.id, horizon);
    if (first === undefined || second === undefined || third === undefined) {
      throw new Error("Expected generated jobs");
    }
    // One visit was adjusted by hand: it keeps its own time.
    await api.patch(`/jobs/${second.id}`, { startTime: "14:00" });
    // One visit already happened: it is left alone.
    await api.patch(`/jobs/${first.id}`, { status: "completed" });

    const res = await api.patch<SeriesBody>(`/recurring-series/${series.id}`, {
      startTime: "10:00",
      hourlyRateCents: 5000,
    });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      startTime: "10:00:00",
      hourlyRateCents: 5000,
    });
    const jobs = await jobsUpTo(series.id, horizon);
    expect(jobs.map((job) => [job.startTime, job.hourlyRateCents])).toEqual([
      ["09:00:00", 4500], // completed
      ["14:00:00", 5000], // hand-adjusted time kept, rate followed
      ["10:00:00", 5000],
      ["10:00:00", 5000],
      ["10:00:00", 5000],
      ["10:00:00", 5000],
      ["10:00:00", 5000],
      ["10:00:00", 5000],
      ["10:00:00", 5000],
    ]);
  });

  it("changes the service of the upcoming jobs that still were of the previous one", async () => {
    const series = await createSeries({ everyWeeks: 1 });
    const deep = await createService(api.organizationId, "Deep cleaning");
    const moveOut = await createService(
      api.organizationId,
      "Move-out cleaning",
    );
    const [first, second] = await jobsUpTo(series.id, horizon);
    if (first === undefined || second === undefined) {
      throw new Error("Expected generated jobs");
    }
    // One visit was made a deep cleaning by hand: it stays one.
    await api.patch(`/jobs/${second.id}`, { serviceId: deep });
    // One visit already happened: it is left alone.
    await api.patch(`/jobs/${first.id}`, { status: "completed" });

    const res = await api.patch<SeriesBody>(`/recurring-series/${series.id}`, {
      serviceId: moveOut,
    });

    expect(res.status).toBe(200);
    expect(res.body.service).toEqual({
      id: moveOut,
      name: "Move-out cleaning",
    });
    const jobs = await jobsUpTo(series.id, horizon);
    expect(jobs.map((job) => job.service.name)).toEqual([
      "Regular cleaning", // completed
      "Deep cleaning", // changed by hand
      ...Array<string>(7).fill("Move-out cleaning"),
    ]);
  });

  it("takes a service deactivated since only when the series already is of it", async () => {
    const series = await createSeries();
    const retired = await createService(api.organizationId, "Carpet cleaning");
    await api.patch(`/services/${series.service.id}`, { active: false });
    await api.patch(`/services/${retired}`, { active: false });

    const kept = await api.patch<SeriesBody>(`/recurring-series/${series.id}`, {
      serviceId: series.service.id,
      notes: "Side door",
    });
    const changed = await api.patch(`/recurring-series/${series.id}`, {
      serviceId: retired,
    });
    const unknown = await api.patch(`/recurring-series/${series.id}`, {
      serviceId: missingId,
    });

    expect(kept.status).toBe(200);
    expect(kept.body).toMatchObject({
      service: series.service,
      notes: "Side door",
    });
    expect(changed.status).toBe(400);
    expect(changed.body).toMatchObject({
      error: {
        issues: [{ path: "serviceId", message: "Service is not active" }],
      },
    });
    expect(unknown.status).toBe(400);
    expect(unknown.body).toMatchObject({
      error: {
        issues: [{ path: "serviceId", message: "Service not found" }],
      },
    });
  });

  it("takes the owner off the upcoming jobs, and puts the owner back", async () => {
    const helperId = await createHelper();
    const series = await createSeries({
      everyWeeks: 2,
      helpers: [{ helperId }],
    });
    const [first] = await jobsUpTo(series.id, horizon);
    if (first === undefined) {
      throw new Error("Expected generated jobs");
    }
    // One visit already happened: it is left as it was done.
    await api.patch(`/jobs/${first.id}`, { status: "completed" });

    const off = await api.patch<SeriesBody>(`/recurring-series/${series.id}`, {
      ownerWorks: false,
    });
    const without = await jobsUpTo(series.id, horizon);
    const back = await api.patch<SeriesBody>(`/recurring-series/${series.id}`, {
      ownerWorks: true,
    });
    const withOwner = await jobsUpTo(series.id, horizon);

    const team = (jobs: JobBody[]) =>
      jobs.map((job) => [job.ownerWorks, job.people, job.onSiteMinutes]);
    expect(off.body).toMatchObject({
      ownerWorks: false,
      people: 1,
      onSiteMinutes: 120,
    });
    expect(team(without)).toEqual([
      [true, 2, 60], // completed
      [false, 1, 120],
      [false, 1, 120],
      [false, 1, 120],
      [false, 1, 120],
    ]);
    expect(back.body).toMatchObject({
      ownerWorks: true,
      people: 2,
      onSiteMinutes: 60,
    });
    expect(team(withOwner)).toEqual(withOwner.map(() => [true, 2, 60]));
  });

  it("assigns and unassigns the helpers on the upcoming jobs", async () => {
    const helperId = await createHelper();
    const series = await createSeries({ everyWeeks: 2 });

    const assigned = await api.patch<SeriesBody>(
      `/recurring-series/${series.id}`,
      { helpers: [{ helperId }] },
    );
    const withHelper = await jobsUpTo(series.id, horizon);
    const unassigned = await api.patch<SeriesBody>(
      `/recurring-series/${series.id}`,
      { helpers: [] },
    );
    const without = await jobsUpTo(series.id, horizon);

    expect(assigned.body.helpers).toEqual([
      {
        helper: { id: helperId, name: "Maria Silva", hourlyRateCents: null },
        hourlyRateCents: null,
        payCents: null,
      },
    ]);
    expect(assigned.body).toMatchObject({ people: 2, onSiteMinutes: 60 });
    expect(unassigned.body).toMatchObject({ people: 1, onSiteMinutes: 120 });
    expect(withHelper.map((job) => ratesOf(job.helpers))).toEqual(
      withHelper.map(() => [["Maria Silva", null]]),
    );
    expect(unassigned.body.helpers).toEqual([]);
    expect(without.every((job) => job.helpers.length === 0)).toBe(true);
  });

  it("gives its new helpers to the upcoming jobs that still had the previous ones", async () => {
    const maria = await createHelper();
    const zoe = await createHelper("Zoe");
    const ana = await createHelper("Ana");
    const series = await createSeries({
      everyWeeks: 2,
      helpers: [{ helperId: maria }, { helperId: zoe }],
    });
    const [first, second, third, fourth] = await jobsUpTo(series.id, horizon);
    if (
      first === undefined ||
      second === undefined ||
      third === undefined ||
      fourth === undefined
    ) {
      throw new Error("Expected generated jobs");
    }
    // One visit already happened: it is left alone.
    await api.patch(`/jobs/${first.id}`, { status: "completed" });
    // Two visits were changed by hand, one helper more and one less: each
    // keeps who it has.
    const more = await api.patch<JobBody>(`/jobs/${second.id}`, {
      helpers: [{ helperId: maria }, { helperId: zoe }, { helperId: ana }],
    });
    await api.patch(`/jobs/${third.id}`, { helpers: [{ helperId: zoe }] });

    const res = await api.patch<SeriesBody>(`/recurring-series/${series.id}`, {
      helpers: [{ helperId: maria }, { helperId: ana, hourlyRateCents: 2100 }],
    });

    const team = [
      ["Ana", 2100],
      ["Maria Silva", null],
    ];
    expect(res.status).toBe(200);
    expect(ratesOf(res.body.helpers)).toEqual(team);
    const jobs = await jobsUpTo(series.id, horizon);
    expect(jobs.map((job) => ratesOf(job.helpers))).toEqual([
      [
        ["Maria Silva", null],
        ["Zoe", null],
      ], // completed
      [
        ["Ana", null],
        ["Maria Silva", null],
        ["Zoe", null],
      ], // one more, by hand
      [["Zoe", null]], // one less, by hand
      team,
      team,
    ]);
    // Only the visits that took the new helpers were changed.
    expect(jobs[1]?.updatedAt).toBe(more.body.updatedAt);
    expect((jobs[3]?.updatedAt ?? "") > fourth.updatedAt).toBe(true);
  });

  it("does not touch the jobs when the helpers sent are the ones it had", async () => {
    const maria = await createHelper();
    const zoe = await createHelper("Zoe");
    const series = await createSeries({
      everyWeeks: 2,
      helpers: [{ helperId: maria, hourlyRateCents: 2500 }, { helperId: zoe }],
    });
    const jobs = await jobsUpTo(series.id, horizon);

    // The same two, the other way round, with the usual rate spelled out.
    const res = await api.patch<SeriesBody>(`/recurring-series/${series.id}`, {
      helpers: [
        { helperId: zoe, hourlyRateCents: null },
        { helperId: maria, hourlyRateCents: 2500 },
      ],
    });

    expect(res.body.helpers).toEqual(series.helpers);
    expect(await jobsUpTo(series.id, horizon)).toEqual(jobs);
  });

  it("changes a helper's rate on the upcoming jobs that still match", async () => {
    const helperId = await createHelper();
    const series = await createSeries({
      everyWeeks: 2,
      helpers: [{ helperId, hourlyRateCents: 2500 }],
    });
    const [, second] = await jobsUpTo(series.id, horizon);
    if (second === undefined) {
      throw new Error("Expected generated jobs");
    }
    // One visit pays a rate of its own: it keeps it.
    await api.patch(`/jobs/${second.id}`, {
      helpers: [{ helperId, hourlyRateCents: 3000 }],
    });

    const res = await api.patch<SeriesBody>(`/recurring-series/${series.id}`, {
      helpers: [{ helperId }],
    });

    expect(ratesOf(res.body.helpers)).toEqual([["Maria Silva", null]]);
    const jobs = await jobsUpTo(series.id, horizon);
    expect(jobs.map((job) => job.helpers[0]?.hourlyRateCents)).toEqual([
      null,
      3000,
      null,
      null,
      null,
    ]);
  });

  it("leaves the helpers alone when the list is not sent", async () => {
    const helperId = await createHelper();
    const series = await createSeries({
      everyWeeks: 2,
      helpers: [{ helperId, hourlyRateCents: 2500 }],
    });

    const res = await api.patch<SeriesBody>(`/recurring-series/${series.id}`, {
      notes: "Side door",
    });

    expect(res.body.helpers).toEqual(series.helpers);
    const jobs = await jobsUpTo(series.id, horizon);
    expect(jobs.map((job) => ratesOf(job.helpers))).toEqual(
      jobs.map(() => [["Maria Silva", 2500]]),
    );
  });

  it("takes a helper deactivated since only when the series already had them", async () => {
    const maria = await createHelper();
    const zoe = await createHelper("Zoe");
    const ana = await createHelper("Ana");
    const series = await createSeries({ helpers: [{ helperId: maria }] });
    await api.patch(`/helpers/${maria}`, { active: false });
    await api.patch(`/helpers/${ana}`, { active: false });

    const kept = await api.patch<SeriesBody>(`/recurring-series/${series.id}`, {
      helpers: [{ helperId: maria }, { helperId: zoe }],
    });
    const added = await api.patch(`/recurring-series/${series.id}`, {
      helpers: [{ helperId: maria }, { helperId: ana }],
    });

    expect(kept.status).toBe(200);
    expect(ratesOf(kept.body.helpers)).toEqual([
      ["Maria Silva", null],
      ["Zoe", null],
    ]);
    expect(added.status).toBe(400);
    expect(added.body).toMatchObject({
      error: {
        issues: [
          { path: "helpers.1.helperId", message: "Helper is not active" },
        ],
      },
    });
  });

  it("ends the series and removes the unrealized visits after the end", async () => {
    const series = await createSeries({ everyWeeks: 1 });
    const endDate = addDays(today, 10);

    const res = await api.patch<SeriesBody>(`/recurring-series/${series.id}`, {
      endDate,
    });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ endDate, generatedUntil: endDate });
    const jobs = await jobsOf(series.id);
    expect(jobs.map((job) => job.scheduledDate)).toEqual([
      today,
      addDays(today, 7),
    ]);
  });

  // A weekly series with its visit three weeks from now already invoiced.
  async function createSeriesWithInvoicedVisit(): Promise<{
    series: SeriesBody;
    jobs: JobBody[];
    invoicedDate: string;
  }> {
    const { id } = await createSeries({ everyWeeks: 1 });
    const invoicedDate = addDays(today, 21);
    const visit = (await jobsOf(id)).find(
      (job) => job.scheduledDate === invoicedDate,
    );
    const invoice = await api.post("/invoices", { jobId: visit?.id });
    expect(invoice.status).toBe(201);
    // Read once everything is in place (listing the jobs generates a year
    // ahead): the series and its jobs as the tests must find them again.
    const series = await api.get<SeriesBody>(`/recurring-series/${id}`);
    return { series: series.body, jobs: await jobsOf(id), invoicedDate };
  }

  it("answers 409 and changes nothing when a visit after the end is invoiced", async () => {
    const { series, jobs } = await createSeriesWithInvoicedVisit();

    const res = await api.patch(`/recurring-series/${series.id}`, {
      endDate: addDays(today, 10),
      notes: "Ending",
    });

    expect(res.status).toBe(409);
    expect(res.body).toEqual({
      error: {
        code: "conflict",
        message:
          "Cannot end the series on that date: a later visit is already invoiced. Delete its invoice or choose a later endDate.",
      },
    });
    expect((await api.get(`/recurring-series/${series.id}`)).body).toEqual(
      series,
    );
    expect(await jobsOf(series.id)).toEqual(jobs);
  });

  it("ends the series on the day of the invoiced visit, which stays", async () => {
    const { series, invoicedDate } = await createSeriesWithInvoicedVisit();

    const res = await api.patch<SeriesBody>(`/recurring-series/${series.id}`, {
      endDate: invoicedDate,
    });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      endDate: invoicedDate,
      generatedUntil: invoicedDate,
    });
    expect((await jobsOf(series.id)).map((job) => job.scheduledDate)).toEqual([
      today,
      addDays(today, 7),
      addDays(today, 14),
      invoicedDate,
    ]);
  });

  it("relies on the database to end the series and remove its visits together", async () => {
    const { series, jobs } = await createSeriesWithInvoicedVisit();

    // Straight to the statement, past the check the service makes first.
    await expect(
      repository.updateSeries(api.organizationId, series.id, {
        endDate: addDays(today, 10),
      }),
    ).rejects.toMatchObject({ code: "23503" });

    expect((await api.get(`/recurring-series/${series.id}`)).body).toEqual(
      series,
    );
    expect(await jobsOf(series.id)).toEqual(jobs);
  });

  it("resumes generating when the end is removed", async () => {
    const series = await createSeries({ everyWeeks: 1 });
    await api.patch(`/recurring-series/${series.id}`, {
      endDate: addDays(today, 10),
    });

    const res = await api.patch<SeriesBody>(`/recurring-series/${series.id}`, {
      endDate: null,
    });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ endDate: null, generatedUntil: horizon });
    expect(await jobsUpTo(series.id, horizon)).toHaveLength(9);
  });

  it("answers 400 for an end before the start, and for a rule change", async () => {
    const series = await createSeries({ startDate: addDays(today, 7) });

    const early = await api.patch(`/recurring-series/${series.id}`, {
      endDate: today,
    });
    const rule = await api.patch(`/recurring-series/${series.id}`, {
      everyWeeks: 2,
    });

    expect(early.status).toBe(400);
    expect(early.body).toMatchObject({
      error: { issues: [{ path: "endDate" }] },
    });
    expect(rule.status).toBe(400);
  });

  it("answers 404 for a series that does not exist", async () => {
    const res = await api.patch(`/recurring-series/${missingId}`, {
      startTime: "10:00",
    });

    expect(res.status).toBe(404);
  });
});

describe("DELETE /recurring-series/:id", () => {
  it("deletes the series and its visits while none happened", async () => {
    const helperId = await createHelper();
    const series = await createSeries({ helpers: [{ helperId }] });
    expect(await jobsUpTo(series.id, horizon)).toHaveLength(9);

    const res = await api.delete(`/recurring-series/${series.id}`);

    expect(res).toEqual({ status: 204, body: undefined });
    expect((await api.get(`/recurring-series/${series.id}`)).status).toBe(404);
    expect(await jobsOf(series.id)).toEqual([]);
    // Nothing of the series or of its visits holds the helper any more, or
    // the service.
    expect((await api.delete(`/helpers/${helperId}`)).status).toBe(204);
    expect((await api.delete(`/services/${series.service.id}`)).status).toBe(
      204,
    );
  });

  it("answers 409 once a visit was completed or cancelled", async () => {
    const series = await createSeries();
    const [first] = await jobsUpTo(series.id, horizon);
    if (first === undefined) {
      throw new Error("Expected generated jobs");
    }
    await api.patch(`/jobs/${first.id}`, { status: "cancelled" });

    const res = await api.delete(`/recurring-series/${series.id}`);

    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ error: { code: "conflict" } });
    expect((await api.get(`/recurring-series/${series.id}`)).status).toBe(200);
  });

  it("answers 404 for a series that does not exist", async () => {
    const res = await api.delete(`/recurring-series/${missingId}`);

    expect(res.status).toBe(404);
  });
});

describe("DELETE /services/:id", () => {
  it("answers 409 for the service of a series, even one with no visits yet", async () => {
    // Its first visit is past the eight weeks that are generated.
    const series = await createSeries({ startDate: addDays(today, 100) });
    expect(await jobsUpTo(series.id, horizon)).toEqual([]);

    const res = await api.delete(`/services/${series.service.id}`);

    expect(res).toEqual({
      status: 409,
      body: {
        error: {
          code: "conflict",
          message: "Cannot delete: still referenced by recurring_series",
        },
      },
    });
  });
});
