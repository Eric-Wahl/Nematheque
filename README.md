# Nêmathèque

A self-hosted filament inventory for 3D printing. Pick a spool, type the weight of the print, done.

- Inventory as a list, a grid or your real racks, with drag and drop
- 17,000 filaments from 187 brands built in, with colors and print settings when the source has them
- Search and sort by color, and find what goes with a color among the spools you own
- Wishlist
- Share a selection as a read-only link or as numbered images
- Several users, each with a private inventory
- REST API with tokens, documented with Swagger at `/docs`

It is one static binary in an empty (`scratch`) image, next to PostgreSQL.

## Install

You need Docker with Compose. The server only needs two files from this repository, `docker-compose.yml` and `.env.example`, in the same folder.

```bash
cp .env.example .env
```

Put a password in `.env` (`openssl rand -hex 24` makes a good one), then start:

```bash
docker compose up -d
```

To build from source instead, clone the repository and run `docker compose up -d --build`.

Open `http://<your server>:8080`. The setup asks for a code, so that nobody else can claim a new server first. It is in the logs:

```bash
docker compose logs app
```

The setup creates the admin account, sets the public URL used in share links, and asks whether people can create their own account. You can change the last two later in Settings.

## Put it behind HTTPS

Use any reverse proxy (Caddy, Traefik, Nginx Proxy Manager) and forward to port 8080. Then:

- set `NEMATHEQUE_TRUST_PROXY=true` in `.env`, so that sign-in limits apply to each visitor and not to the proxy. Leave it `false` when the app is reached directly, since anyone could then forge that header;
- pass `X-Forwarded-Proto` and `X-Forwarded-For` (most proxies do it by default) and keep the original `Host`;
- set the public URL in Settings.

Installing the app on a phone, the copy button and the system share menu all need HTTPS. That is a browser rule.

## Configuration

Set these in `.env`, next to `docker-compose.yml`:

| Variable                 | Default  |                                                                                                    |
| ------------------------ | -------- | -------------------------------------------------------------------------------------------------- |
| `POSTGRES_PASSWORD`      | required | Database password. Letters and digits only. It is only read when the database is first created     |
| `NEMATHEQUE_VERSION`     | `latest` | Image tag to run: `latest`, an exact version such as `1.0.0`, or `edge`. See [Releases](#releases) |
| `NEMATHEQUE_PORT`        | `8080`   | Port on the host                                                                                   |
| `NEMATHEQUE_TRUST_PROXY` | `false`  | Read the visitor address from `X-Forwarded-For`                                                    |

The app itself also reads these. To change them, add them under `environment` in `docker-compose.yml`:

| Variable                | Default  |                                                                   |
| ----------------------- | -------- | ----------------------------------------------------------------- |
| `DATABASE_URL`          | required | PostgreSQL connection string. Set for you by `docker-compose.yml` |
| `NEMATHEQUE_ADDR`       | `:8080`  | Listen address                                                    |
| `NEMATHEQUE_SETUP_CODE` | random   | Choose the setup code yourself                                    |

To use a PostgreSQL server you already run, remove the `db` service and set `DATABASE_URL`.

## Maintenance

Update:

```bash
docker compose pull && docker compose up -d
```

Back up:

```bash
docker compose exec -T db pg_dump -U nematheque -Fc nematheque > nematheque.dump
```

Restore, with the app stopped:

```bash
docker compose exec -T db pg_restore -U nematheque -d nematheque --clean --if-exists < nematheque.dump
```

Reset a forgotten password:

```bash
docker compose exec app /nematheque reset-password <username>
```

Refresh the filament data: Settings, Catalog, "Update the catalog". Entries edited by an admin are never overwritten.

## API

Create a token in Settings and send it as `Authorization: Bearer nmt_...`. A token is read-only or read and write, and can never manage accounts or the server.

For example,
A connected scale only needs one call. `gross_g` is what the scale reads with the spool on it:

```bash
curl -X POST https://filament.example.com/api/v1/spools/12/weigh -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"gross_g": 812}'
```

The OpenAPI document is at `/api/openapi.json`.

## Development

Go 1.26, Node 24 and a PostgreSQL server.

```bash
cd web && npm ci && npm run build
```

```bash
DATABASE_URL=postgres://localhost/nematheque go run .
```

For the interface with live reload, also run `npm run dev` in `web/`. `go run ./cmd/catalog` rebuilds the filament data that ships inside the binary.

Empty spool weights that prefill the weighing form are in `internal/catalog/spoolweights.go`, one line per brand.

### Releases

Versions follow [semantic versioning](https://semver.org): `v1.2.1` for a fix, `v1.3.0` for a feature, `v2.0.0` when an update needs manual work.

## Credits

Filament data comes from the [Open Filament Database](https://openfilamentdatabase.org), completed with [SpoolmanDB](https://github.com/Donkie/SpoolmanDB). Both are MIT licensed. Interface font: [Hanken Grotesk](https://github.com/marcologous/hanken-grotesk), OFL. Icons: [Lucide](https://lucide.dev), ISC.
