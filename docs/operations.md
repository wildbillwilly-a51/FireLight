# FireLight operations

Keep the Compose project name and its two volumes across updates. The data
volume holds the library and reader data. The settings volume holds the setup
code and the key that protects optional connections.

## Withdraw a book

In **Edit library**, open a book’s removal dialog and select **Withdraw from
FireLight**. Readers can withdraw their own Private books. An administrator
can withdraw Shared books. Downloads are removed when each device next syncs.
Use **Withdrawn books** in **Edit library** to restore a book and its saved
places. FireLight keeps the original in its storage and backups for recovery.

## HTTPS and other devices

The supplied Compose file listens on the Docker host's loopback interface.
To reach FireLight from a phone or tablet, give it an HTTPS address. For
example, use Caddy on the same host and point a domain you control to that host.
Set firewall access for the devices you want to reach the proxy; keep FireLight's
port bound to loopback. In your Caddyfile, replace the example domain with yours.

```caddyfile
reader.example.com {
    reverse_proxy 127.0.0.1:8080
}
```

Use the resulting HTTPS address on your phone. Use a certificate trusted by
the device for sign-in and offline support. If you use another reverse proxy,
preserve the original Host and forward X-Forwarded-Proto.

## Update

Make a backup first. Load the new release image with `docker image load`.
Replace the release's Compose file in the same folder, then run
`docker compose up -d --wait`. Keep any optional Compose overrides. Keep the
backup until you have opened a book and checked your reading places.

## Back up

Create a restricted folder named `backups` beside the Compose file. It needs to
be writable by the container's user, UID 1000. Run the backup tool while
FireLight is running. Use a new folder name for each backup.

```sh
docker compose run --rm --no-deps --volume "$PWD/backups:/backups" \
  --entrypoint node firelight /app/scripts/firelight-backup.mjs \
  backup /data /backups/library-backup
```

Keep the entire resulting folder in a safe location. It contains private books,
reader accounts, and reading data. Back up any separately mounted books folders
as well. If you use Hardcover or book search, plan to enter the connections
again after a restore. The backup contains the library and original files.

## Restore

Use the same FireLight release or a newer one. Use a new Compose project name
so it gets a fresh data volume. Restore before its first start. Keep the old
project and volume until you have checked the recovered library.

In a new folder containing the release `compose.yaml`, create a file named
`.env` with these two lines. Choose an unused port if 8081 is already occupied.
Keep this file beside `compose.yaml` so Docker Compose always opens the
recovered library from that folder.

```dotenv
COMPOSE_PROJECT_NAME=firelight-recovery
FIRELIGHT_PORT=8081
```

Put the backup in `backups/library-backup` under the new folder. Run these
commands from that folder after loading the release image.

```sh
docker compose run --rm --no-deps \
  --volume "$PWD/backups:/backups:ro" --entrypoint node firelight \
  /app/scripts/firelight-backup.mjs restore /backups/library-backup /data
docker compose up -d --wait
```

Open `http://localhost:8081` and sign in with an existing account from the
backup. Reading places, bookmarks, and library access recover with the
database. Each reader signs in again. Use these instructions for a backup
from a local-account FireLight installation. The same procedure works on a new
host when the original installation is unavailable. Point your HTTPS reverse
proxy to the recovered port when you are ready to use its usual address again.

## Recover an administrator password

Run the recovery command on the Docker host. Replace `admin-name` with your
existing administrator username. The first example uses Bash.

```bash
read -rsp 'New password: ' password
printf '\n'
printf '%s' "$password" | docker compose exec -T firelight \
  node /app/admin/accounts/recovery.ts admin-name
unset password
```

In PowerShell 7, use:

```powershell
$password = Read-Host 'New password' -MaskInput
$password | docker compose exec -T firelight node /app/admin/accounts/recovery.ts admin-name
Remove-Variable password
```

Use at least 12 characters. A successful recovery signs that account out
everywhere. Sign in again with the new password.
