# VoltForge: electronics store with AI PC Builder (stage 1)

    [Presentation: Next.js (stage 2)]
                 | REST / WebSocket
    [Application: Express API, builder engine]
                 | SQL
    [Data: PostgreSQL]

## Run locally
```sh
cd api
npm install
npm run start:local
```

For production, use the [Ubuntu deployment guide](./deploy/README.md), which runs the API behind Caddy or Nginx:
```sh
docker compose --profile caddy up -d --build
```

Local builder example:
```sh
curl -X POST localhost:4000/api/headline-feature/suggest -H 'Content-Type: application/json' -d '{"budget":120000,"useCase":"gaming"}'
```

Unpaid orders reserve stock for 30 minutes by default. The API cancels any outstanding Stripe PaymentIntent, releases the reserved stock, and cancels expired orders every five minutes. Set `ORDER_RESERVATION_TIMEOUT_MINUTES` in `.env` to change the timeout.

Stripe checkout uses Payment Element in BDT. Add your Stripe test keys to `STRIPE_SECRET_KEY` and `STRIPE_PUBLISHABLE_KEY`, and set `STRIPE_WEBHOOK_SECRET` from a Stripe webhook endpoint listening for `payment_intent.succeeded` and `payment_intent.payment_failed` at `/api/webhooks/stripe`. For local testing, Stripe CLI can forward events with `stripe listen --forward-to localhost:4000/api/webhooks/stripe`; copy its `whsec_...` value into `.env`. PaymentIntent amounts are sent in poisha (100 per ৳1).

Each product has a detail page with specifications and reviews. Admins can upload PNG, JPEG, or WebP product images up to 5 MB; uploaded files are stored under `api/public/uploads` and served from `/uploads`.

Numbered SQL migrations in `db/migrations` run automatically at API startup and are recorded in `schema_migrations`. Existing databases without migration history are adopted as baseline when their core tables are present. Seed data is kept separately under `db/seeds` and is idempotent.

For local development without Docker, install the API dependencies with `cd api && npm install`, then run `npm run start:local`. This uses PGlite instead of a PostgreSQL service and stores its data under `%LOCALAPPDATA%\VoltForge\data` on Windows. The Docker setup remains the standard PostgreSQL deployment.

Demo only: admin username `admin` / `12345678`; customer `customer@voltforge.test` / `Customer123!`.

## API
GET /health, /api/products (q, category, minPrice, maxPrice, minRating, sort, page), /api/products/:id
GET /api/products/:id/review-eligibility (login required)
POST /api/auth/{register,login,logout}; registration requires firstName, lastName, email, phone, address, birthdate, and password.
GET /api/builder/products
POST /api/builder/suggestions {productIds} (compatible one-component replacements or additions)
POST /api/headline-feature/suggest {budget,useCase,priority?} (`priority`: `performance` or `value`), /check {productIds}
GET /api/builds and /api/builds/:id (login required)
POST /api/builds {name,useCase?,productIds} and DELETE /api/builds/:id (login required; builds belong to the signed-in user)
GET /api/cart (login required)
POST /api/cart/items {productId,quantity} (login; set item quantity, maximum 20 and current stock)
PATCH /api/cart/items/:productId {quantity} (login; update an existing item)
DELETE /api/cart/items/:productId and POST /api/cart/clear (login)
POST /api/checkout and /api/checkout/create-payment-intent (login + Idempotency-Key header) {address}; checkout reads items and quantities from the server cart
POST /api/webhooks/stripe (Stripe-Signature header; raw JSON body)
POST /api/products/:id/reviews (paid purchase required)
POST /api/admin/products/:id/image (admin; multipart image upload)

## PC Builder
The storefront offers manual component selection with live totals and compatibility checks, plus smart suggestions
for gaming, productivity, and office builds. Suggestions can prioritize highest performance or best value within
budget. The rules engine (not a language model) checks socket, RAM type, case fit, graphics, and PSU headroom.
It searches every combination, so it suits a small catalog. It does not check BIOS versions or part dimensions.

## Website
Open http://localhost:4000. The storefront and admin screens are plain HTML, CSS and JavaScript in `api/public`,
served by the API (this replaces the earlier Next.js plan; no build step).

Also available: GET /api/auth/me, /api/orders; POST /api/orders/:id/{pay,cancel}; POST /api/products/:id/reviews (delivered purchases only); GET /api/admin/{summary,products,orders,reviews,conversations}; customer and admin chat endpoints under /api/chat.

The storefront has separate `/login.html` and `/register.html` pages. Signed-in users can view account details from their profile link, update profile information from Settings with current-password verification, and change their password on a separate page. Staff use `/admin.html` for the dashboard, product catalog, fulfillment, feedback, and customer chat. Product management supports descriptions, verified image uploads, price and availability editing, and guarded stock adjustments; the dashboard groups paid sales by payment date for today, this week, and this month. Customer chat is available from the storefront after signing in; messages are stored in the database and refreshed by polling.

Forgot-password emails require SMTP configuration in `.env` (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, and `SMTP_FROM`) and a public `APP_BASE_URL`. Reset links are single-use and expire after 30 minutes. Without SMTP configured, the forgot-password form reports that email delivery is unavailable.

Customers can view their full order history and chronological status timeline at `/api/orders` and in their account page. New orders record a `pending` event; payment and fulfillment changes are recorded with timestamps, and existing orders receive a baseline timeline when migration `005_order_status_history.sql` runs (older transition dates cannot be reconstructed). Stripe payment success records `paid`; admins can then advance orders through `processing`, `shipped`, and `delivered` from `/admin.html`. Each `paid`, `processing`, `shipped`, or `delivered` change sends an HTML and plain-text email using the SMTP settings above. Email delivery failures do not undo a committed status change; the admin panel reports the outcome and the API logs failures.

API rate limits are applied by route group, with higher limits for requests carrying a valid login cookie. Login cookies and JWTs expire after seven days. Helmet sets a Content-Security-Policy, and rejected, malformed, or rate-limited requests are logged with method, path, status, IP, and user ID (never request bodies or query values). Set `TRUST_PROXY` to the explicit trusted proxy IP/CIDR or hop count for deployment; wildcard trust is rejected.

The demo catalog seeds 20 products in each of the seven PC component categories, plus 10 monitors, 10 mice, and 10 keyboards (170 products total). Manual PC builds also support optional monitors, mice, and keyboards.

## Not built yet
WebSocket push for chat (the current chat refreshes by polling), profile and saved addresses, category add/edit,
Redis, automated backup scripts.
