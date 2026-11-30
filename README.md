# Trailers API

A API that downloads movie and tv shows trailers in high resolution from
services like Netflix, Apple TV, Prime Video and more. All this without any API
key or login credentials!

## Features

- [x] Download trailers in high resolution
- [x] Support for multiple languages
- [x] Support for multiple platforms
- [x] Webhook support
- [x] Web application

## Links

- [x] [Web Application](https://trailersdownload.download)
- [x] [Swagger UI](https://api.trailersdownload.download/docs)

## Vercel backend

Deploy the repository root as an Other project. The Next.js frontend in `web/`
is separate. Its browser requests require a server-side proxy if you choose to
use it with this authenticated backend.

- Connect a Postgres database (`DATABASE_URL` or `POSTGRES_URL`). Tables are
  created on first use. The upstream SQLite database is a separate data source.
- Connect a dedicated public Vercel Blob store (`BLOB_READ_WRITE_TOKEN`).
  Downloaded trailers, thumbnails and subtitles are published to that store.
- Set `TRAILER_API_KEY` and `CRON_SECRET` to separately generated secret values
  in Production. Pass the API key as an Authorization bearer token for
  `/process` and `/trailers/feed` requests.
- For title-based search configure an existing Google Programmable Search API
  key and engine ID. The by-trailer-page endpoint accepts a supported provider
  page without that search configuration.
- Set `TRAILER_CALLBACK_URL` only if using the optional webhook. The API only
  accepts that configured HTTPS destination.

The database stores job status and leases. Vercel Queues wakes the worker and
retries delivery. A daily Hobby-compatible cron re-enqueues stale jobs after
publication failures or expired messages. The worker keeps media scratch files
in `/tmp` for the duration of each job and sends completed assets to Blob.
`GET /health` checks required settings and the database connection.
