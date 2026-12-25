# VoltForge: electronics store with AI PC Builder (stage 1)

    [Presentation: Next.js (stage 2)]
                 | REST / WebSocket
    [Application: Express API, builder engine]
                 | SQL
    [Data: PostgreSQL]

## Run
    cp .env.example .env    # change the secrets
    docker compose up --build
    curl -X POST localhost:4000/api/headline-feature/suggest -H 'Content-Type: application/json' -d '{"budget":120000,"useCase":"gaming"}'

For local development without Docker, install the API dependencies with `cd api && npm install`, then run `npm run start:local`. This uses PGlite instead of a PostgreSQL service and stores its data under `%LOCALAPPDATA%\VoltForge\data` on Windows. The Docker setup remains the standard PostgreSQL deployment.

Demo only: admin username `admin` / `12345678`; customer `customer@voltforge.test` / `Customer123!`.

## API
GET /health, /api/products (q, category, minPrice, maxPrice, minRating, sort, page)
POST /api/auth/{register,login,logout}; registration requires firstName, lastName, email, phone, address, birthdate, and password.
GET /api/builder/products
POST /api/builder/suggestions {productIds} (compatible one-component replacements or additions)
POST /api/headline-feature/suggest {budget,useCase,priority?} (`priority`: `performance` or `value`), /check {productIds}
POST /api/checkout (login + Idempotency-Key header) {address, items:[{productId,quantity}]}

## PC Builder
The storefront offers manual component selection with live totals and compatibility checks, plus smart suggestions
for gaming, productivity, and office builds. Suggestions can prioritize highest performance or best value within
budget. The rules engine (not a language model) checks socket, RAM type, case fit, graphics, and PSU headroom.
It searches every combination, so it suits a small catalog. It does not check BIOS versions or part dimensions.

## Website
Open http://localhost:4000. The storefront and admin screens are plain HTML, CSS and JavaScript in `api/public`,
served by the API (this replaces the earlier Next.js plan; no build step).

Also available: GET /api/auth/me, /api/orders; POST /api/orders/:id/{pay,cancel}; POST /api/products/:id/reviews (delivered purchases only); GET /api/admin/{summary,products,orders,reviews,conversations}; customer and admin chat endpoints under /api/chat.

The storefront has separate `/login.html` and `/register.html` pages. Signed-in users can view account details from their profile link, update profile information from Settings with current-password verification, and change their password on a separate page. Staff use `/admin.html` for the dashboard, product catalog, fulfillment, feedback, and customer chat. Customer chat is available from the storefront after signing in; messages are stored in the database and refreshed by polling.

Forgot-password emails require SMTP configuration in `.env` (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, and `SMTP_FROM`) and a public `APP_BASE_URL`. Reset links are single-use and expire after 30 minutes. Without SMTP configured, the forgot-password form reports that email delivery is unavailable.

The demo catalog seeds 20 products in each of the seven PC component categories, plus 10 monitors, 10 mice, and 10 keyboards (170 products total). Manual PC builds also support optional monitors, mice, and keyboards.

## Not built yet
WebSocket push for chat (the current chat refreshes by polling), product detail pages and images, profile and saved addresses, server-side cart,
real payment gateway and webhook, automatic release of unpaid stock, status-change timestamps, category add/edit,
saved PC builds, Redis, HTTPS proxy, backup scripts, migrations tool.
