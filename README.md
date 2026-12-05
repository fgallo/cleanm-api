# cleanm-api

REST API for CleanM: scheduling, client management and invoicing for residential cleaning businesses

## Getting started

Requires Node 24 and PostgreSQL 18. Node is pinned in `.nvmrc`, so with nvm:

```sh
nvm install
npm ci
```

Install PostgreSQL with Homebrew and create the development database:

```sh
brew install postgresql@18
echo 'export PATH="/opt/homebrew/opt/postgresql@18/bin:$PATH"' >> ~/.zshrc
brew services start postgresql@18
createdb cleanm_dev
```

Configure the environment, apply the migrations, create the development
organization with its services and its two admin users, and start the server:

```sh
cp .env.example .env   # then choose SEED_ADMIN_PASSWORD
npm run db:migrate
npm run db:seed        # creates ana@example.com and bruno@example.com
npm run dev
```

Then:

```sh
curl localhost:3000/health
# {"status":"ok"}
curl -c cookies.txt -X POST localhost:3000/auth/login \
  -H 'content-type: application/json' \
  -d '{"email":"ana@example.com","password":"<SEED_ADMIN_PASSWORD>"}'
# {"user":{...},"organization":{...}}
curl -b cookies.txt localhost:3000/clients
# []
```

To have something to look at, fill the organization with invented clients,
visits, invoices and payments, all placed around today:

```sh
npm run db:seed:sample
```

It does nothing on an organization that already has clients; to start over,
see Database below.

Configuration comes from environment variables, loaded from `.env` when the
file exists (see `.env.example`): `PORT` (default `3000`), `DATABASE_URL`,
`SEED_ADMIN_PASSWORD` (only read by `npm run db:seed`), `LOG_LEVEL` (`info`
by default; `debug`, `warn`, `error` or `silent`) and `TRUST_PROXY`, the
number of proxies in front of the API (default `0`, `1` on the usual hosts),
so the client address comes from `X-Forwarded-For` and sign-in rate limiting
counts real addresses. `NODE_ENV=production` turns on what only works behind
HTTPS, such as the `Secure` cookie flag.

`GET /health` answers `200` when the database answers and `503` otherwise,
for the host's health check. On `SIGTERM` (what hosts send on a deploy) or
Ctrl-C, the server stops accepting connections, finishes the requests in
flight, closes Chromium and the database pool, and exits; whatever is still
running after 10 seconds is dropped.

Every request is logged when its response ends, as one JSON line (made
readable when the output is a terminal, as with `npm run dev`): method, path,
status, duration, client address and a request id, which the response also
carries as `X-Request-Id`. Health checks are not logged, and passwords,
cookies and authorization headers are redacted wherever they would appear.

## API

JSON in and out, camelCase keys. Errors always look like
`{ "error": { "code": "...", "message": "...", "issues": [...] } }`, where
`issues` (path and message per field) is present for `validation_error`.

| Method and path                      | Body                                                | Response                                    |
| ------------------------------------ | --------------------------------------------------- | ------------------------------------------- |
| `GET /health`                        |                                                     | `200` or `503`                              |
| `POST /auth/login`                   | `{ email, password }`                               | `200` user and organization, `401` or `429` |
| `POST /auth/logout`                  |                                                     | `204`                                       |
| `GET /auth/me`                       |                                                     | `200` user and organization                 |
| `GET /organization`                  |                                                     | `200` settings                              |
| `PATCH /organization`                | any of the settings, see below                      | `200` settings                              |
| `PUT /organization/logo`             | the image bytes, see below                          | `200` settings, `400`, `413` or `415`       |
| `GET /organization/logo`             |                                                     | `200` image or `404`                        |
| `DELETE /organization/logo`          |                                                     | `204` or `404`                              |
| `GET /clients`                       |                                                     | `200` list                                  |
| `POST /clients`                      | `{ name, email?, phone? }`                          | `201` client                                |
| `GET /clients/:id`                   |                                                     | `200` or `404`                              |
| `PATCH /clients/:id`                 | any of `name`, `email`, `phone`                     | `200` or `404`                              |
| `DELETE /clients/:id`                |                                                     | `204` or `404`                              |
| `GET /clients/:clientId/properties`  |                                                     | `200` list or `404`                         |
| `POST /clients/:clientId/properties` | property fields, see below                          | `201` property or `404`                     |
| `GET /properties/:id`                |                                                     | `200` or `404`                              |
| `PATCH /properties/:id`              | any of the property fields                          | `200` or `404`                              |
| `DELETE /properties/:id`             |                                                     | `204`, `404` or `409`                       |
| `GET /jobs?from=&to=`                |                                                     | `200` list                                  |
| `POST /jobs`                         | job fields, see below                               | `201` job                                   |
| `GET /jobs/:id`                      |                                                     | `200` or `404`                              |
| `PATCH /jobs/:id`                    | any of the job fields except `propertyId`           | `200` or `404`                              |
| `DELETE /jobs/:id`                   |                                                     | `204`, `404` or `409`                       |
| `GET /helpers`                       |                                                     | `200` list                                  |
| `POST /helpers`                      | `{ name, phone?, hourlyRateCents? }`                | `201` helper                                |
| `GET /helpers/:id`                   |                                                     | `200` or `404`                              |
| `PATCH /helpers/:id`                 | any of `name`, `phone`, `hourlyRateCents`, `active` | `200` or `404`                              |
| `DELETE /helpers/:id`                |                                                     | `204`, `404` or `409`                       |
| `GET /services`                      |                                                     | `200` list                                  |
| `POST /services`                     | `{ name }`                                          | `201` service                               |
| `PUT /services/order`                | `{ serviceIds }`, see below                         | `200` list or `400`                         |
| `GET /services/:id`                  |                                                     | `200` or `404`                              |
| `PATCH /services/:id`                | any of `name`, `active`                             | `200` or `404`                              |
| `DELETE /services/:id`               |                                                     | `204`, `404` or `409`                       |
| `GET /recurring-series`              |                                                     | `200` list                                  |
| `POST /recurring-series`             | series fields, see below                            | `201` series                                |
| `GET /recurring-series/:id`          |                                                     | `200` or `404`                              |
| `PATCH /recurring-series/:id`        | any of the job template fields, `endDate`           | `200`, `404` or `409`                       |
| `DELETE /recurring-series/:id`       |                                                     | `204`, `404` or `409`                       |
| `GET /invoices?from=&to=`            |                                                     | `200` list                                  |
| `POST /invoices`                     | `{ jobId }`, optional fields, see below             | `201` invoice, `400` or `409`               |
| `GET /invoices/:id`                  |                                                     | `200` or `404`                              |
| `GET /invoices/:id/pdf`              |                                                     | `200` PDF or `404`                          |
| `PATCH /invoices/:id`                | any of the invoice fields, see below                | `200`, `404` or `409`                       |
| `POST /invoices/:id/refresh`         |                                                     | `200` invoice, `404` or `409`               |
| `DELETE /invoices/:id`               |                                                     | `204`, `404` or `409`                       |
| `POST /invoices/:invoiceId/payments` | `{ method, amountCents }`, see below                | `201` payment, `400` or `404`               |
| `GET /payments/:id`                  |                                                     | `200` or `404`                              |
| `PATCH /payments/:id`                | any of the payment fields                           | `200` or `404`                              |
| `DELETE /payments/:id`               |                                                     | `204` or `404`                              |
| `GET /revenue?year=`                 |                                                     | `200` twelve months                         |

Every route except `/health` and `POST /auth/login` needs a signed-in user and
answers `401 unauthorized` without one. Signing in sets the `cleanm_session`
cookie (`HttpOnly`, `SameSite=Lax`, `Secure` in production), valid for 30
days; the user's organization is the one every other route serves. A wrong
email or password answers `401 invalid_credentials` with the same message for
both, and more than ten attempts on one email in fifteen minutes answers
`429 too_many_requests`. Signing out deletes the session.

A browser client on another origin, such as the web client on
`http://localhost:5173`, must be listed in `WEB_ORIGINS` (comma separated):
the API then answers its preflights and lets the session cookie travel
(`credentials: "include"` on the client's side). The cookie is `SameSite=Lax`,
so the client and the API must share a site: another port of `localhost`
works, and so do two subdomains of one domain.

The organization is a single resource, the signed-in user's. Its settings
are what an invoice copies when it is created, so a change here reaches the
invoices issued from then on: `name`, `timezone` (an
IANA name), the address (`addressLine1`, `addressLine2`, `city`, `province`,
`postalCode`, `country`), `phone`, `email`, `website` (printed as it is, such
as "www.example.com"), `paymentInstructions` (free text such as "Interac
e-Transfer: hello@example.com"), the tax: `taxName`, `taxRateBasisPoints`
(1300 is 13%; 0 is no tax) and `taxRegistrationNumber`, and
`nextInvoiceNumber`, the number the next invoice gets: set it once when moving
from another tool, to a value above `lastInvoiceNumber` (`400` otherwise).
`lastInvoiceNumber` is the highest number ever issued (0 before the first
invoice); it is read-only and stays when that invoice is deleted, so a number
is never used twice.

The logo is a PNG or JPEG of at most 1 MB, sent as the body of
`PUT /organization/logo` with its own `content-type` (no multipart form).
Any other type answers `415 unsupported_media_type`, bytes that are not the
declared image `400`, a larger file `413 payload_too_large`. `hasLogo` in
the settings says whether there is one; `GET /organization/logo` serves it.

```sh
curl -X PUT localhost:3000/organization/logo \
  -H 'content-type: image/png' --data-binary @logo.png
```

In a `PATCH`, fields left out are unchanged and `null` clears a field.
Invalid input answers `400 validation_error`; a malformed body answers
`400 invalid_json`, a body above the limit `413 payload_too_large`. Deleting
something that other records still reference, such as a client or a property
with jobs, answers `409 conflict`: history is never lost.

```sh
curl -X POST localhost:3000/clients \
  -H 'content-type: application/json' \
  -d '{"name":"Jane Doe","email":"jane@example.com"}'
# {"id":"...","name":"Jane Doe","email":"jane@example.com","phone":null,"createdAt":"...","updatedAt":"..."}
```

A property is an address where jobs happen, and it belongs to one client. The
collection is nested under the client (`404` when the client does not exist), a
single property is addressed by its own id, and deleting a client deletes its
properties (unless they have jobs). Property fields: `addressLine1`, `city`,
`province` and `postalCode` are required; `addressLine2`, `notes` and
`country` (two-letter code, default `CA`) are optional.

```sh
curl -X POST localhost:3000/clients/$CLIENT_ID/properties \
  -H 'content-type: application/json' \
  -d '{"addressLine1":"123 Example St","city":"Toronto","province":"ON","postalCode":"M5V 0A1"}'
# {"id":"...","clientId":"...","addressLine1":"123 Example St","addressLine2":null,"city":"Toronto","province":"ON","postalCode":"M5V 0A1","country":"CA","notes":null,"createdAt":"...","updatedAt":"..."}
```

A job is a visit to a property on a day of the organization's calendar. The
list takes an inclusive date range (`from` and `to` as `YYYY-MM-DD`), ordered
by date and time, and every job comes with its `service`, `property`,
`client`, `helpers` and `invoice` (`null` while it has none) embedded. Job
fields: `propertyId`, `scheduledDate` (`YYYY-MM-DD`), `startTime` (`HH:MM`),
`durationMinutes`, `serviceId` (one of the organization's services, see
below) and `hourlyRateCents` are required; `status` (`estimated`, `scheduled`,
`completed`, `cancelled`; default `scheduled`), `fixedPriceCents`, `helpers`,
`ownerWorks` and `notes` are optional. `priceCents` is derived: the fixed
price when set, otherwise hourly rate × duration. A `propertyId` that does not exist answers
`400 validation_error` on that field. Jobs generated by a recurring series
carry its id in `recurringSeriesId`. A job with an invoice cannot be deleted
(`409`).

A job says of its invoice what a calendar needs, so that no invoice is asked
for per job: `{ id, number, paidCents, amountDueCents, paid, paymentMethods }`.
The amounts and `paid` are the invoice's own, derived from its payments, and
`paymentMethods` is how it was paid: the methods of those payments, each
once, in alphabetical order (`[]` while nothing came in).

```sh
curl -X POST localhost:3000/jobs \
  -H 'content-type: application/json' \
  -d '{"propertyId":"'$PROPERTY_ID'","scheduledDate":"2026-10-14","startTime":"09:00","durationMinutes":150,"serviceId":"'$SERVICE_ID'","hourlyRateCents":4500}'
# {"id":"...","scheduledDate":"2026-10-14","startTime":"09:00:00","durationMinutes":150,"service":{"id":"...","name":"Regular cleaning"},"status":"scheduled","hourlyRateCents":4500,"fixedPriceCents":null,"priceCents":11250,"notes":null,"property":{...},"client":{"id":"...","name":"Jane Doe"},"helpers":[],"ownerWorks":true,"people":1,"onSiteMinutes":150,"recurringSeriesId":null,"invoice":null,"createdAt":"...","updatedAt":"..."}
```

A service is something the business offers, such as "Regular cleaning".
Every job is of one, and its invoice prints that name as the item unless
another is given. Each organization has its own list, in the order its owner
arranged: `POST /services` adds one at the end, and `PUT /services/order`
takes `serviceIds`, the ids of all of them in the order wanted, and answers
the list (`400` on `serviceIds` when a service is left out, listed twice or
not one of the organization's; nothing moves then). A service that a job or
a series is of cannot be deleted (`409`); one the business no longer offers
is deactivated with `active: false` instead, which keeps the history and
stops it from being given to another job. The list includes inactive
services.

A `serviceId` that does not exist, or a service that is not active, answers
`400 validation_error` on that field; a job keeps the service it has after
that service is deactivated. A job reads its service as `{ id, name }`, by
the name it has now: renaming a service renames it on every job, past ones
included, and on no invoice, which keeps the item it printed.

```sh
curl localhost:3000/services
# [{"id":"...","name":"Regular cleaning","active":true,"createdAt":"...","updatedAt":"..."},...]
```

A helper is a person who does the cleaning and can be assigned to jobs. A
helper with jobs, or on a series, cannot be deleted (`409`); one who left the
business is deactivated with `active: false` instead, which keeps the history
and stops new assignments. The list includes inactive helpers.

A job is done by any number of helpers. `helpers` is a list of
`{ helperId, hourlyRateCents? }`, each helper at most once; in a `PATCH` it
replaces the list the job had, so `[]` leaves nobody assigned and leaving it
out changes nothing. A `helperId` that does not exist, or a helper that is
not active, answers `400 validation_error` on its place in the list
(`helpers.0.helperId`); a helper the job already has stays in its list after
being deactivated. A job reads its helpers ordered by name, each as
`{ helper: { id, name, hourlyRateCents }, hourlyRateCents, payCents }`.

`durationMinutes` is the hours of cleaning: what the client pays for
(`priceCents`) and what an invoice copies, whoever does them. The people who
do the job share those hours, so three hours of cleaning take one person
three hours at the house, two people 1h30 and three people one hour. The
people are the helpers of the job and the owner of the business, unless
`ownerWorks` is `false` (default `true`) for a job the helpers do without
the owner. A job reads `people`, how many do it (one while nobody is marked),
and `onSiteMinutes`, how long it takes them at the house: `durationMinutes` ÷
`people`, rounded to the minute. Both are derived and never sent.

`hourlyRateCents` on a helper is what they are usually paid for an hour of
work. A job that pays one of its helpers differently carries that rate next
to the helper, in the list; `null` there means the usual rate, which the job
embeds as `helper.hourlyRateCents`. A helper is paid for the time at the
house: `payCents` is the rate in effect × `onSiteMinutes`, `null` for a
helper with no rate at all. Changing a helper's usual rate applies
from today on: the jobs before today that paid them the usual rate get the
previous one written on them, so what was paid for work already done does not
change.

A recurring series creates the jobs of a recurring client ahead of time: at
least eight weeks ahead, or as far as the calendar asks for with
`GET /jobs?to=`. Series fields: `propertyId`, `startDate`, exactly one of
`everyWeeks` (1 for weekly, 2 for biweekly, 4 for every four weeks, on the
weekday of `startDate`) or `dayOfMonth` (1 to 31, the last day of shorter
months), the job template (`startTime`, `durationMinutes`, `serviceId`,
`hourlyRateCents`, `fixedPriceCents?`, `helpers?`, `ownerWorks?`, `notes?`)
and an optional `endDate`. The rule and the property cannot change: to change
the rhythm, end the series with `endDate` and create another one. A series
reads `people`, `onSiteMinutes` and each helper's `payCents` as a job it
generates does.

Each generated job is edited on its own with `PATCH /jobs/:id`, and the
series never overwrites that: a `PATCH` on the series changes, in its
upcoming jobs that are still `scheduled` or `estimated`, only the fields that
still had the series' previous value, the service among them. The helpers
change together, as one
field: a job that still had the helpers the series had, each at the same
rate, gets the ones it has now. Setting `endDate` removes the unrealized
visits after it, in one step with the change: when one of those visits is
already invoiced the series is not ended and nothing changes (`409`). Setting
it back to `null` resumes generation. A series can be
deleted, together with its visits, only while none of them was completed or
cancelled; afterwards it answers `409` and `endDate` is the way to stop it.

```sh
curl -X POST localhost:3000/recurring-series \
  -H 'content-type: application/json' \
  -d '{"propertyId":"'$PROPERTY_ID'","everyWeeks":2,"startDate":"2026-10-13","startTime":"09:00","durationMinutes":150,"serviceId":"'$SERVICE_ID'","hourlyRateCents":4500}'
# {"id":"...","everyWeeks":2,"dayOfMonth":null,"startDate":"2026-10-13","endDate":null,"generatedUntil":"...","startTime":"09:00:00",...,"property":{...},"client":{...},"helpers":[],"ownerWorks":true,"people":1,"onSiteMinutes":150,"createdAt":"...","updatedAt":"..."}
```

An invoice bills one visit. `POST /invoices` takes the `jobId` of a job that
is `scheduled` or `completed` and not invoiced yet (`400` on the field when
the job does not exist, `409` otherwise), and copies into the invoice what it
prints: the job's pricing (`serviceDate`, `durationMinutes`,
`hourlyRateCents`, `fixedPriceCents`), the organization's tax (`taxName`,
`taxRateBasisPoints`, `taxRegistrationNumber`), who it bills (`billTo`: the
client's `name`, `email` and `phone` and the property's address) and who
issues it (`issuer`: the organization's `name`, address, `phone`, `email`,
`website` and `paymentInstructions`). The invoice keeps its own copy from
then on: editing the job, the client, the property or the organization later
never changes an invoice. `number` is sequential per organization and
assigned at creation. Optional on creation: `issueDate` (default: today on
the organization's calendar), `dueDate` (`null` means due on receipt),
`item` (what the invoice is for; default: the name of the job's service,
such as "Regular cleaning"), `description` (printed next to the item; `null`, the
default, prints nothing), a discount as either `fixedDiscountCents` or
`discountBasisPoints` (1000 is 10%; not both) with a `discountDescription`
printed next to it (such as "Referral for 1 cleaning"), and `notes`.
`subtotalCents` (the fixed price, otherwise hourly rate × duration),
`discountCents`, `taxCents` (on the discounted subtotal) and `totalCents`
are derived.

The owner edits the invoice itself: `PATCH` takes `issueDate`, `dueDate`,
`serviceDate`, `item`, `description`, `durationMinutes`, `hourlyRateCents`,
`fixedPriceCents`, `fixedDiscountCents`, `discountBasisPoints`,
`discountDescription` and `notes`, and the amounts follow; the tax is not
editable. Setting one form of discount clears the other. `dueDate` must not
be before `issueDate`, and a fixed discount must not exceed the subtotal
(`400` on the field). `POST /invoices/:id/refresh` copies `billTo` and
`issuer` again from the client, the property and the organization as they
are now, for an invoice issued with something wrong or missing in them; the
tax and the pricing stay as they were.

An invoice paid in full is closed: once it has payments and they cover the
total it is `locked`, and both `PATCH` and the refresh answer `409`. Its
payments remain editable, and lowering or deleting one is the deliberate way
to open the invoice again. An invoice with nothing to pay (a total of zero)
is `paid` without ever being locked.

The list takes an inclusive `issueDate` range, newest first, and every
invoice comes with its `job` (`id`, `scheduledDate`, `status`) and `payments`
embedded, `clientId` and `propertyId` to link to them, plus `paidCents`,
`amountDueCents`, `paid` and `locked` derived from the payments. Deleting an
invoice frees the job for a new one; the number is not reused. An invoice
with payments cannot be deleted (`409`).

`GET /invoices/:id/pdf` renders the invoice as a PDF (`application/pdf`,
shown inline), on request and never stored. It prints the invoice's own
copy, so the same invoice gives the same page whatever was edited since
(only the logo is the organization's current one): the business, who is
billed, the discount with its label, the tax line when there is a tax, and
the amount paid so far. The page
is HTML and CSS in `src/invoices/pdf/template.ts`, rendered by Chromium
through `puppeteer`, with the Inter font embedded; `npm run pdf:preview`
writes a sample to `tmp/invoice-preview.html` and `.pdf` to adjust the
layout. Amounts print in Canadian dollars.

```sh
curl -X POST localhost:3000/invoices \
  -H 'content-type: application/json' \
  -d '{"jobId":"'$JOB_ID'"}'
# {"id":"...","number":1,"issueDate":"2026-10-16","dueDate":null,"item":"Regular cleaning","description":null,"serviceDate":"2026-10-14","durationMinutes":150,"hourlyRateCents":4500,"fixedPriceCents":null,"subtotalCents":11250,"fixedDiscountCents":null,"discountBasisPoints":null,"discountCents":0,"discountDescription":null,"taxName":null,"taxRateBasisPoints":0,"taxRegistrationNumber":null,"taxCents":0,"totalCents":11250,"paidCents":0,"amountDueCents":11250,"paid":false,"locked":false,"payments":[],"notes":null,"billTo":{"name":"Jane Doe",...},"issuer":{"name":"Maple Leaf Cleaning",...},"job":{"id":"...","scheduledDate":"2026-10-14","status":"scheduled"},"clientId":"...","propertyId":"...","createdAt":"...","updatedAt":"..."}
```

A payment is money received for an invoice: `method` (`e_transfer` or
`cash`), `amountCents`, `paidOn` (default: today on the organization's
calendar) and optional `notes`. Several partial payments may cover one
invoice, and the invoice is `paid` once they reach its total; a payment above
`amountDueCents` answers `400` on the field, and so does any payment on a
paid invoice. A payment is created under its invoice (`404` when the invoice
does not exist) and addressed by its own id afterwards; there is no list
route, because the invoice embeds its payments. Editing a partly paid invoice
below what was already paid is allowed and shows as a negative
`amountDueCents`; the invoice is then paid, and locked like any other.

```sh
curl -X POST localhost:3000/invoices/$INVOICE_ID/payments \
  -H 'content-type: application/json' \
  -d '{"method":"e_transfer","amountCents":11250}'
# {"id":"...","invoiceId":"...","paidOn":"2026-10-19","method":"e_transfer","amountCents":11250,"notes":null,"createdAt":"...","updatedAt":"..."}
```

`GET /revenue?year=2026` answers the twelve months of the year (the current
one on the organization's calendar when `year` is left out), zeros where
nothing happened, each month on two bases side by side. By issue month:
`invoicedCents` (totals of the invoices issued that month), `paidCents` (what
came in for those invoices, whenever it did) and `outstandingCents` (the
difference). By payment month: `receivedCents` (payments dated that month,
whichever invoice they paid). And `uninvoicedCents`: completed jobs of that
month with no invoice yet, at the job's price.

```sh
curl 'localhost:3000/revenue?year=2026'
# {"year":2026,"months":[{"month":"2026-01","invoicedCents":0,"paidCents":0,"outstandingCents":0,"uninvoicedCents":0,"receivedCents":0},...]}
```

## Database

Migrations are plain SQL files in `migrations/`, named `NNNN_description.sql`
and applied in name order by `npm run db:migrate`. Applied names are recorded
in the `schema_migrations` table, so running the command again is a no-op.
Each file runs inside a transaction: if it fails, nothing from it is kept.

To add a migration, create the next numbered file and run `npm run db:migrate`.
There are no down migrations; to start over locally,
`dropdb cleanm_dev && createdb cleanm_dev`, then `npm run db:migrate`,
`npm run db:seed` and `npm run db:seed:sample` again.

## Tests

Endpoint tests run with Vitest against a real PostgreSQL database, separate
from the development one. Create it once, then run the tests:

```sh
createdb cleanm_test
npm test
```

Each run applies pending migrations to the test database first. A test file
starts the app on a free port, with an organization and a signed-in user
created for that file, and calls it with `fetch` sending that session cookie;
each test starts with no clients. Nothing is read
from `.env`: the database is `postgres://localhost:5432/cleanm_test` unless
`TEST_DATABASE_URL` is set.

Tests live next to the code they cover, as `*.test.ts`. The shared test setup
is `test/api.ts`.

The PDF test renders a real PDF with the Chrome that `puppeteer` downloads
when it is installed (`npm install` or `npm ci`). If that download was
skipped, `npx puppeteer browsers install chrome` fetches it. On Linux hosts
that block unprivileged user namespaces (Ubuntu 23.10+, most containers,
GitHub's runners) Chrome cannot start its sandbox: set
`CHROMIUM_NO_SANDBOX=true`, as the CI workflow does.

## Scripts

| Script                   | What it does                                              |
| ------------------------ | --------------------------------------------------------- |
| `npm run dev`            | Starts the server and restarts it when a file changes     |
| `npm start`              | Starts the server once                                    |
| `npm run typecheck`      | Type-checks with `tsc`, no output files                   |
| `npm run lint`           | Runs ESLint and checks formatting with Prettier           |
| `npm run lint:fix`       | Fixes what ESLint can fix and formats files with Prettier |
| `npm test`               | Runs the tests once against the test database             |
| `npm run test:watch`     | Runs the tests again when a file changes                  |
| `npm run db:migrate`     | Applies pending SQL migrations to `DATABASE_URL`          |
| `npm run db:seed`        | Creates the development organization, services and admins |
| `npm run db:seed:sample` | Fills the development organization with invented data     |
| `npm run pdf:preview`    | Renders a sample invoice to `tmp/` to adjust the layout   |

TypeScript runs directly on Node (native type stripping), so there is no build step.

Project context, scope and roadmap: [docs/project-brief.md](docs/project-brief.md).
