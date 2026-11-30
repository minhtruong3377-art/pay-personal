export interface Env {
  DB: D1Database;
  ASSETS?: Fetcher;
  ADMIN_PASSWORD?: string;
  SESSION_SECRET?: string;
  INGEST_SECRET?: string;
  APP_TITLE?: string;
  ALLOW_LOCAL_WEBHOOKS?: string;
}
