# Production deployment on Ubuntu

The production Compose file keeps PostgreSQL and the API off the public host ports. Choose exactly one reverse proxy profile: Caddy (recommended) or Nginx. Both proxies run on the Compose frontend network at `172.30.0.2`; the API trusts that address by default.

## 1. Prepare the VPS

Use Ubuntu 22.04 or 24.04, point the domain's DNS `A` record to the VPS IPv4 address, and ensure inbound TCP ports 80 and 443 (and UDP 443 for Caddy HTTP/3) are reachable. Do not publish PostgreSQL port 5432 or API port 4000. The Compose stack only publishes the reverse-proxy ports.

If UFW is enabled, allow SSH before enabling it, then open only the proxy ports:

```sh
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw allow 443/udp
sudo ufw enable
sudo ufw status
```

Install Docker Engine and the Compose plugin from Docker's official Ubuntu repository:

```sh
sudo apt-get update
sudo apt-get install -y ca-certificates curl
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "${UBUNTU_CODENAME:-$VERSION_CODENAME}") stable" | sudo tee /etc/apt/sources.list.d/docker.list >/dev/null
sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo systemctl enable --now docker
```

Clone the repository (replace the example URL with your repository), then create a private environment file:

```sh
git clone https://github.com/your-org/voltforge.git voltforge
cd voltforge/WebSite
cp .env.example .env
chmod 600 .env
openssl rand -hex 32
openssl rand -hex 48
```

Edit `.env` and set:

```dotenv
DOMAIN=shop.example.com
POSTGRES_PASSWORD=<first-generated-value>
JWT_SECRET=<second-generated-value>
CORS_ORIGIN=https://shop.example.com
APP_BASE_URL=https://shop.example.com
TRUST_PROXY=172.30.0.2/32
```

Use the real domain and generated secrets; do not commit `.env`. Configure Stripe and SMTP values if those features are enabled. Set `NODE_ENV=production` in Compose (already configured). The fresh database seeds demo accounts (`admin` / `12345678` and `customer@voltforge.test` / `Customer123!`); change the admin password immediately and remove or disable demo accounts before accepting customer traffic. For local development without a proxy, set `TRUST_PROXY=false`.

If `172.30.0.0/24` conflicts with an existing Docker/VPS network, set `PROXY_SUBNET` to an unused subnet, set `PROXY_IP` to an unused address inside it, and set `TRUST_PROXY` to that exact address with `/32` (or `/128` for IPv6).

## 2. Deploy with Caddy (recommended)

Caddy obtains and renews HTTPS certificates automatically. With DNS set and ports 80/443 reachable:

```sh
docker compose --profile caddy up -d --build
docker compose ps
docker compose logs -f api caddy
```

The API health check must pass before Caddy starts routing traffic. Verify `https://shop.example.com` and `https://shop.example.com/health`. On future updates, run `git pull` followed by `docker compose --profile caddy up -d --build`.

## 3. Alternative: deploy with Nginx

Choose this instead of the Caddy profile; do not start both profiles because both bind ports 80/443.

Obtain a certificate before starting the Nginx profile. Install Certbot on the VPS and request a standalone certificate while ports 80/443 are free:

```sh
sudo apt-get install -y certbot
sudo certbot certonly --standalone --agree-tos --no-eff-email \
  --email admin@example.com -d shop.example.com
```

Copy and edit the example config, replacing every `example.com` with the deployed domain:

```sh
cp deploy/nginx/voltforge.conf.example deploy/nginx/voltforge.conf
```

Then start the Nginx profile:

```sh
docker compose --profile nginx up -d --build
docker compose ps
docker compose logs -f api nginx
```

For Nginx certificate renewal, install a Certbot pre-hook that stops the `nginx` Compose service and a post-hook that starts it, so standalone renewal can bind port 80. The config also serves ACME webroot challenges from `deploy/certbot/www` if you choose to configure Certbot's webroot authenticator instead.

For example, after replacing `/path/to/voltforge/WebSite` with the checkout path, run renewal with:

```sh
sudo certbot renew \
  --pre-hook "cd /path/to/voltforge/WebSite && docker compose --profile nginx stop nginx" \
  --post-hook "cd /path/to/voltforge/WebSite && docker compose --profile nginx start nginx"
```

## Operations

Use `docker compose logs -f api` for application/migration errors. Back up the `pgdata` and `uploads` Docker volumes and keep `.env` secure. To stop the stack without deleting persistent data, run `docker compose down`; do not use `down -v` unless you intend to delete the database, uploaded images, and proxy state.
