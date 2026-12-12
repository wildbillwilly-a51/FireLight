# FireLight

FireLight is a self-hosted ebook reader for the browser with optional audiobook
support. Add your own ebooks, read online or offline, and sync reading places
and bookmarks across devices. Readers can keep ebooks private or add them to
the shared library. Use My Reads to track books, keep a Want to Read list,
and set a yearly reading goal.

## Start with Docker

This beta download targets Docker on Linux x86-64 (amd64), including Docker
Desktop running Linux containers on an x86-64 computer.

1. Check that `docker compose version` reports Compose v2 or newer.
2. Download the install ZIP and Linux amd64 image from the same release.
   Extract the install ZIP and move the image archive next to `compose.yaml`.
3. Open a terminal in that folder and run the following commands.

```sh
docker image load -i firelight-0.1.0-beta.3-linux-amd64.tar.gz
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

You can use FireLight right away. To reach it from other devices, see
[HTTPS access](docs/operations.md#https-and-other-devices). For routine
maintenance, see [backup and restore](docs/operations.md#back-up),
[updates](docs/operations.md#update), and
[administrator password recovery](docs/operations.md#recover-an-administrator-password).
To add Discover or Find books, see [optional connections](docs/connections.md).

## Build from source

To build a FireLight image from this source, run
`docker build -t firelight:0.1.0-beta.3 .` from this repository. Then follow the
Docker startup steps beginning with `docker compose up`.

FireLight is licensed under the [MIT License](LICENSE).
See [third-party notices](NOTICE).
