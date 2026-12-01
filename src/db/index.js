import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";

const connectionString = process.env.DATABASE_URL || process.env.POSTGRES_URL;
export const client = connectionString
  ? postgres(connectionString, { max: 2, idle_timeout: 20, connect_timeout: 10, prepare: false })
  : null;

export default client ? drizzle(client) : null;

let initialized;
export function ensureDatabase() {
  if (!client) throw new Error("DATABASE_URL is required");
  initialized ??= client.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(248589345)`;
    await tx`
      CREATE TABLE IF NOT EXISTS process (
        id text PRIMARY KEY, status text NOT NULL, status_details text NOT NULL,
        is_completed integer NOT NULL DEFAULT 0, service_name text NOT NULL,
        services text NOT NULL, name text, year integer, lang text,
        full_audio_tracks integer NOT NULL DEFAULT 0, trailer_page text,
        callback_url text, callback_error text, locked_until timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL
      )`;
    await tx`
      CREATE TABLE IF NOT EXISTS trailers (
        id text PRIMARY KEY, url text NOT NULL, thumbnail_url text NOT NULL,
        title text, process_id text NOT NULL REFERENCES process(id),
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL
      )`;
    await tx`
      CREATE TABLE IF NOT EXISTS subtitles (
        id text PRIMARY KEY, language text NOT NULL, trailer_id text NOT NULL REFERENCES trailers(id) ON DELETE CASCADE,
        url text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL
      )`;
    await tx`ALTER TABLE process ADD COLUMN IF NOT EXISTS season integer`;
    await tx`CREATE INDEX IF NOT EXISTS process_queue_idx ON process (updated_at) WHERE is_completed = 0`;
    await tx`CREATE INDEX IF NOT EXISTS trailers_process_idx ON trailers (process_id)`;
    await tx`CREATE INDEX IF NOT EXISTS subtitles_trailer_idx ON subtitles (trailer_id)`;
  }).catch((error) => {
    initialized = undefined;
    throw error;
  });
  return initialized;
}
