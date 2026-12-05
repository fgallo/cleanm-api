import { Router } from "express";

import {
  ConflictError,
  NotFoundError,
  ValidationError,
} from "../http/errors.ts";
import * as jobs from "../jobs/repository.ts";
import * as organizations from "../organizations/repository.ts";
import { renderPdf } from "./pdf/render.ts";
import { invoiceHtml } from "./pdf/template.ts";
import * as invoices from "./repository.ts";
import type { Invoice, InvoicePatch } from "./repository.ts";
import {
  createInvoiceSchema,
  invoiceIdSchema,
  listInvoicesQuerySchema,
  updateInvoiceSchema,
} from "./schemas.ts";

export const invoicesRouter = Router();

invoicesRouter.get("/", async (req, res) => {
  const range = listInvoicesQuerySchema.parse(req.query);
  res.json(await invoices.listInvoices(res.locals.organizationId, range));
});

// A visit is invoiced once, before or after it happens (scheduled or
// completed). The checks here give the precise answer; the database keeps
// the guarantee when two requests race for the same job.
invoicesRouter.post("/", async (req, res) => {
  const input = createInvoiceSchema.parse(req.body);
  const job = await jobs.findJob(res.locals.organizationId, input.jobId);
  if (job === undefined) {
    throw new ValidationError([{ path: "jobId", message: "Job not found" }]);
  }
  if (job.invoice !== null) {
    throw new ConflictError("Cannot invoice: the job is already invoiced");
  }
  if (job.status !== "scheduled" && job.status !== "completed") {
    throw new ConflictError(`Cannot invoice a job that is ${job.status}`);
  }

  const issueDate =
    input.issueDate ?? (await organizations.today(res.locals.organizationId));
  assertDueDate(issueDate, input.dueDate ?? null);
  assertDiscount(input.fixedDiscountCents ?? null, job.priceCents);

  const invoice = await invoices.createInvoice(res.locals.organizationId, {
    jobId: job.id,
    issueDate,
    dueDate: input.dueDate,
    // The service by the name it has today, which the invoice keeps.
    item: input.item ?? job.service.name,
    description: input.description,
    fixedDiscountCents: input.fixedDiscountCents,
    discountBasisPoints: input.discountBasisPoints,
    discountDescription: input.discountDescription,
    notes: input.notes,
  });
  if (invoice === undefined) {
    // The job was invoiced, changed or deleted since it was checked above.
    throw new ConflictError(
      "Cannot invoice: the job can no longer be invoiced",
    );
  }
  res.status(201).json(invoice);
});

invoicesRouter.get("/:id", async (req, res) => {
  const { id } = invoiceIdSchema.parse(req.params);
  const invoice = await invoices.findInvoice(res.locals.organizationId, id);
  if (invoice === undefined) {
    throw new NotFoundError("Invoice not found");
  }
  res.json(invoice);
});

// Rendered on request, never stored. Everything it prints is the invoice's
// own copy, so the same invoice gives the same page whatever was edited
// since; only the logo is the organization's current one.
invoicesRouter.get("/:id/pdf", async (req, res) => {
  const { id } = invoiceIdSchema.parse(req.params);
  const invoice = await invoices.findInvoice(res.locals.organizationId, id);
  if (invoice === undefined) {
    throw new NotFoundError("Invoice not found");
  }
  const logo = await organizations.findLogo(res.locals.organizationId);

  const pdf = await renderPdf(invoiceHtml({ invoice, logo }));
  res
    .type("application/pdf")
    .set(
      "content-disposition",
      `inline; filename="invoice-${invoice.number}.pdf"`,
    )
    .send(pdf);
});

// The owner edits the invoice itself, until it is paid in full. The rules
// that span fields (dueDate against issueDate, a fixed discount against the
// subtotal) are checked on the invoice as it will be after the patch, since
// a patch may bring only some of the fields involved.
invoicesRouter.patch("/:id", async (req, res) => {
  const { id } = invoiceIdSchema.parse(req.params);
  const patch = withOneDiscountForm(updateInvoiceSchema.parse(req.body));
  const current = await invoices.findInvoice(res.locals.organizationId, id);
  if (current === undefined) {
    throw new NotFoundError("Invoice not found");
  }
  assertEditable(current);
  const after = { ...current, ...patch };
  assertDueDate(after.issueDate, after.dueDate);
  assertDiscount(after.fixedDiscountCents, subtotalOf(after));

  const invoice = await invoices.updateInvoice(
    res.locals.organizationId,
    id,
    patch,
  );
  if (invoice === undefined) {
    throw new NotFoundError("Invoice not found");
  }
  res.json(invoice);
});

// An invoice does not follow the client, the property or the organization
// when they are edited. This is the way to bring their current details into
// one invoice on purpose, such as after fixing a misspelled name. It is an
// edit like any other: not on an invoice paid in full.
invoicesRouter.post("/:id/refresh", async (req, res) => {
  const { id } = invoiceIdSchema.parse(req.params);
  const current = await invoices.findInvoice(res.locals.organizationId, id);
  if (current === undefined) {
    throw new NotFoundError("Invoice not found");
  }
  assertEditable(current);

  const invoice = await invoices.refreshInvoice(res.locals.organizationId, id);
  if (invoice === undefined) {
    throw new NotFoundError("Invoice not found");
  }
  res.json(invoice);
});

// Frees the job for another invoice. The number is not reused.
invoicesRouter.delete("/:id", async (req, res) => {
  const { id } = invoiceIdSchema.parse(req.params);
  const deleted = await invoices.deleteInvoice(res.locals.organizationId, id);
  if (!deleted) {
    throw new NotFoundError("Invoice not found");
  }
  res.status(204).end();
});

// An invoice paid in full is a closed document: what was charged and what
// was received stay as they are. The payments remain editable, and changing
// them is the deliberate way to open the invoice again.
function assertEditable(invoice: Invoice): void {
  if (invoice.locked) {
    throw new ConflictError("Cannot edit: the invoice is paid");
  }
}

function assertDueDate(issueDate: string, dueDate: string | null): void {
  if (dueDate !== null && dueDate < issueDate) {
    throw new ValidationError([
      { path: "dueDate", message: "Must not be before issueDate" },
    ]);
  }
}

function assertDiscount(
  fixedDiscountCents: number | null,
  subtotalCents: number,
): void {
  if (fixedDiscountCents !== null && fixedDiscountCents > subtotalCents) {
    throw new ValidationError([
      { path: "fixedDiscountCents", message: "Must not exceed the subtotal" },
    ]);
  }
}

// Setting one form of discount clears the other, so a patch that switches
// forms does not have to send both. The schema already refused both set.
function withOneDiscountForm(patch: InvoicePatch): InvoicePatch {
  if (
    patch.fixedDiscountCents !== undefined &&
    patch.fixedDiscountCents !== null
  ) {
    return { ...patch, discountBasisPoints: null };
  }
  if (
    patch.discountBasisPoints !== undefined &&
    patch.discountBasisPoints !== null
  ) {
    return { ...patch, fixedDiscountCents: null };
  }
  return patch;
}

// The same formula as the query: the fixed price, otherwise hourly rate x
// duration. Only needed here, to check a discount before the row changes.
function subtotalOf(pricing: {
  durationMinutes: number;
  hourlyRateCents: number;
  fixedPriceCents: number | null;
}): number {
  return (
    pricing.fixedPriceCents ??
    Math.round((pricing.hourlyRateCents * pricing.durationMinutes) / 60)
  );
}
