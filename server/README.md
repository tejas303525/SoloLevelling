# Ascend server

The central server for Ascend: accounts, sync between devices, parties and admin tools.

- **API:** FastAPI on an **Ubuntu Server 24.04** image (`Dockerfile`), running as a non-root user.
- **Database:** PostgreSQL 16 in its own container. It has no published port, so only the API can reach it.
- **Run with:** Docker Compose on your PC or home server.

The app works without the server. The server adds logins, sync and parties.

## Security model

| Area | How it works |
|---|---|
| Sign-up | Invite-only. An admin creates single-use codes that expire (72 h by default). |
| Passwords | Argon2id hashes, at least 10 characters. The account locks for 15 min after 5 wrong attempts. Auth endpoints are limited to 20 requests per minute per IP. |
| Sessions | Access token: JWT, 15 min. Refresh token: random, stored hashed, 30 days, rotated on every use. Reusing an old refresh token ends **all** of that user's sessions (theft detection). |
| Logout | "Log out" ends this device's session. Changing your password, "Log out all devices", an admin reset or being disabled ends every session immediately. |
| Own data only | Quests, points, rewards and face scans are only reachable through `/me/...`, scoped to the logged-in user. |
| Admin | Can create invites, disable or enable users and issue password-reset codes. **No endpoint returns another user's game state or face scans.** |
| Parties | Members see each other's level, XP and stats. Points, quests, rewards and face data stay private. Non-members get 404, so party IDs can't be probed. Only the owner can rotate the join code, remove members or delete the party. |
| Network | The API listens on `127.0.0.1` only. CORS allows only the app's origin. API docs are off by default. |

## Run it on your PC

You need Docker Desktop (Windows or macOS) or Docker Engine (Linux).

```bash
cd server
cp .env.example .env
# Fill in POSTGRES_PASSWORD and JWT_SECRET with long random values:
python3 -c "import secrets; print(secrets.token_urlsafe(48))"

docker compose up -d --build
docker compose ps                     # api and db should both be "healthy"
curl http://127.0.0.1:8000/health     # {"status":"ok"}
```

Create your admin account (it asks for a password):

```bash
docker compose exec api python -m app.cli create-admin tejas
```

Make an invite code for a friend. You can also do this from the app's **Party → Admin** panel.

```bash
docker compose exec api python -m app.cli invite            # normal user
docker compose exec api python -m app.cli invite --admin    # another admin
```

## Reach it from your phone (HTTPS required)

The app is served over **https** (GitHub Pages), so browsers only let it call an **https** server. Your PC's `127.0.0.1:8000` needs a secure tunnel. Pick one:

### Option A: Tailscale Funnel (free, no domain needed)

1. Install Tailscale on the PC and sign in: https://tailscale.com/download
2. Turn on HTTPS and Funnel for your tailnet in the Tailscale admin console.
3. Run:
   ```bash
   tailscale funnel --bg 8000
   ```
4. It prints a URL like `https://my-pc.tail1234.ts.net`. Put that in the app under **Party → Server URL**.

### Option B: Cloudflare Tunnel (needs a domain on Cloudflare)

1. In Cloudflare Zero Trust, go to Networks → Tunnels → Create a tunnel. Add a public hostname such as `ascend.yourdomain.com`, with the service `http://api:8000`.
2. Copy the tunnel token into `.env` as `CLOUDFLARE_TUNNEL_TOKEN=...`
3. Start it:
   ```bash
   docker compose --profile tunnel up -d
   ```

Either way, the server only works while the PC is on and Docker is running.

## Use it in the app

1. Open the app → **Party** tab.
2. Enter the server URL, your username and your password → **Log in**. On a new device, choose whether to keep the account's data or upload this device's data.
3. Changes then sync automatically, about 2 seconds after each change and whenever the app comes back to the foreground. If two devices edit at once, the newest change wins.

Friends tap **Sign up with invite**, entering the invite code, a username and a password.

## Backups

All data is in the `pgdata` Docker volume. Back it up regularly:

```bash
docker compose exec -T db pg_dump -U ascend ascend > ascend-backup-$(date +%F).sql
# restore into a fresh stack:
docker compose exec -T db psql -U ascend ascend < ascend-backup-YYYY-MM-DD.sql
```

## Update

```bash
git pull
docker compose up -d --build
```

## Run the tests

The tests run against a throwaway PostgreSQL:

```bash
docker run -d --rm --name ascend-testdb -e POSTGRES_USER=ascend -e POSTGRES_PASSWORD=test \
  -e POSTGRES_DB=ascend_test -p 127.0.0.1:55432:5432 postgres:16
python3 -m venv .venv && .venv/bin/pip install -r requirements-dev.txt
.venv/bin/python -m pytest -q
docker stop ascend-testdb
```

## Environment variables

| Name | Default | Purpose |
|---|---|---|
| `POSTGRES_PASSWORD` | (required) | Database password |
| `JWT_SECRET` | (required, 32+ chars) | Signs access tokens. Changing it logs everyone out. |
| `ALLOWED_ORIGINS` | `https://tejas303525.github.io` | Comma-separated web origins allowed to call the API |
| `API_PORT` | `8000` | Port on 127.0.0.1 |
| `DOCS_ENABLED` | `false` | `true` serves interactive API docs at `/docs` |
| `CLOUDFLARE_TUNNEL_TOKEN` | (empty) | Only for the `tunnel` profile |

## Known limits

- Tables are created on start-up. If the schema changes later, add Alembic migrations.
- The per-IP rate limit is held in memory, which suits a single API container.
- Tokens are stored in the browser's localStorage. The app loads no third-party scripts and escapes everything it displays, which keeps the XSS risk low, but this is still weaker than httpOnly cookies.
