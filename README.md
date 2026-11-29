# FireLight

FireLight is a self-hosted ebook reader for the browser. Add your own books,
read online or offline, and sync reading places and bookmarks across devices.
Readers can keep books private or add them to the shared library.

## Start with Docker

This beta download targets Docker on Linux x86-64 (amd64), including Docker
Desktop running Linux containers on an x86-64 computer. Docker Compose v2 is
required. Put the beta image archive and release `compose.yaml` in one folder.
Run these commands from that folder.

```sh
docker image load -i firelight-0.1.0-beta.1-linux-amd64.tar.gz
docker compose up -d --wait
docker compose exec firelight cat /config/setup-code
```

Open [http://localhost:8080](http://localhost:8080) on the Docker host. Use the
setup code to create your administrator account. Choose **Library → More →
Add books** and select an EPUB, MOBI, AZW3, RTF, TXT, or a PDF with selectable text.
Choose **Private** or **Shared library**, then click **Add to library**.

The local login and uploads work on their own. The admin can add more people
under **Library → More → Reader settings**. Open a book while online to make it
available for offline reading on that device.

See [Operations](docs/operations.md) for HTTPS access from phones, updates,
backups, and password recovery. See [Optional connections](docs/connections.md)
to enable book discovery or downloads.

## Build from source

To build a FireLight image from this source, run
`docker build -t firelight:0.1.0-beta.1 .` from this repository. Then follow the
Docker startup steps beginning with `docker compose up`.

FireLight is licensed under the [MIT License](LICENSE).
See [third-party notices](NOTICE).
