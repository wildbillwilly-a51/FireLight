# Optional connections

FireLight can read the books you upload as soon as you sign in. The following
services are optional and can be managed by an administrator.

## Hardcover

Open **Library → More → Hardcover connection**. Enter a Hardcover API token
with read access to the catalog, public lists, and public prompts. FireLight
tests the token before saving it. One connection supplies the catalog for the
installation. Each reader's Saved list, library and reading progress live in
FireLight. Use **Discover** to browse the catalog.

Standard readers can use **Request book** from a book's details. Administrators
can review requests under **Library → More → Book requests**. When approving,
choose the requester’s library or **Shared library** if the requester has
access to it. With book search connected, **Approve and search** opens matching
releases. Chosen downloads go to the administrator’s Private library for
review. Select the correct edition in Book requests to deliver it to the
approved destination.

## Find books

Open **Library → More → Book search connections**. Enter the base addresses
and keys for NZBHydra2 and SABnzbd. Use the SABnzbd add-only NZB key from
**Config → General**. The addresses must be reachable from FireLight, and
SABnzbd must also be able to reach NZBHydra2. Use HTTPS for connections over an
untrusted network.

To send and import downloads, set up a folder shared between the two
containers. Create `jobs` and `inbox` under that folder. Set SABnzbd's
`firelight` category to finish in `jobs`. If you use another category for
manual imports, direct it to `inbox`.

Keep SABnzbd's separate job folders and unpacking-folder renaming enabled,
and turn off category sorting for these folders. A completed book must be
inside its job subfolder, such as `inbox/A completed release/book.epub`.
FireLight waits until each folder and its files have been stable for at least
two minutes. In-progress or failed job folders and loose files at the top of
`inbox` are skipped.

Add a separate `compose.downloads.yaml` file to your install folder. Replace
`./completed-downloads` with the folder that both apps can see.

```yaml
services:
  firelight:
    environment:
      FIRELIGHT_BOOK_DOWNLOADS_DIR: /downloads
    volumes:
      - ./completed-downloads:/downloads:ro
```

Apply the override with
`docker compose -f compose.yaml -f compose.downloads.yaml up -d --wait`.
Keep both files in future Compose commands. The intake folder must be
separate from your FireLight library and data. Use **Find books** to choose a
destination before sending a release to SABnzbd. Use **Import downloads** to
choose where to put completed manual downloads.

The settings screen can test and disconnect the two services. Your library
remains available after disconnecting.

### Search categories and results

Use a standard NZBHydra2 installation with your own indexers enabled for API
searches. FireLight uses the Newznab `/api` endpoint and requests categories
`7020` and `8010` for ebooks and `3030` for audiobooks. An indexer enabled
only for the Hydra web interface will only return results there. Verify the
indexer supports the requested category when results differ between the apps.
FireLight filters its own results and can retry Discover searches with the
title alone. The text you type into a manual search is sent as entered.

### Audiobook downloads

Set up **Book search connections** as above. In SABnzbd, create a separate
category named `firelight-audiobooks` with its own completed-download folder.
Keep unpacking and per-job folders enabled and turn off category sorting.
Create the folder on the Docker host and make the completed files readable
by UID 1000. Keep it separate from the ebook jobs and inbox, the FireLight
data volume, and any existing audiobook catalog.

Save this example as `compose.audiobook-downloads.yaml` beside `compose.yaml`.
Replace `./completed-audiobooks` with the completed folder for the SABnzbd
category.

```yaml
services:
  firelight:
    environment:
      FIRELIGHT_AUDIOBOOK_DOWNLOADS_DIR: /audiobook-downloads
    volumes:
      - type: bind
        source: ./completed-audiobooks
        target: /audiobook-downloads
        read_only: true
        bind:
          create_host_path: false
```

Add `-f compose.audiobook-downloads.yaml` to the Compose command, after
`-f compose.yaml` and any existing overrides. Run `up -d --wait` and keep
the same list of files for updates. An administrator can then open **Find
audiobooks** from **More** or search for an audiobook release from Discover.
FireLight imports one unencrypted AAC M4B per job after the folder settles
for two minutes. The recording appears in the requesting administrator's
library. The FireLight data volume and backups include imported recordings.
