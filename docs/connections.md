# Optional connections

FireLight can read the books you upload as soon as you sign in. The following
services are optional and can be managed by an administrator.

## Hardcover

Open **Library → More → Hardcover connection**. Enter a Hardcover API token
with read access to the catalog, public lists, and public prompts. FireLight
tests the token before saving it. Use **Discover** to browse the catalog.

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
