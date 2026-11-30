import type {
  AppSettings,
  BankAccountRecord,
  DashboardSummary,
  InboundEventRecord,
  TransactionRecord,
  WebhookDeliveryRecord,
  WebhookRule,
} from '../shared/types';
import { DEFAULT_AUTHORIZED_EMAIL_SENDERS } from '../shared/banks';
import { generateRandomSecret } from './crypto';
import type { Env } from './env';

const initializedDbs = new WeakSet<object>();

const BOOTSTRAP_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS inbound_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    channel TEXT NOT NULL,
    external_event_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    sender TEXT,
    recipient TEXT,
    subject TEXT,
    preview TEXT,
    payload_json TEXT,
    error_message TEXT,
    transaction_id INTEGER,
    received_at TEXT NOT NULL,
    processed_at TEXT,
    UNIQUE(channel, external_event_id)
  )`,
  `CREATE TABLE IF NOT EXISTS transactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id TEXT,
    reference_code TEXT,
    amount INTEGER NOT NULL,
    bank_code TEXT NOT NULL,
    bank_name TEXT NOT NULL,
    account_number TEXT,
    sender_name TEXT,
    transaction_type TEXT NOT NULL DEFAULT 'credit',
    transaction_date TEXT NOT NULL,
    description TEXT,
    balance_after INTEGER,
    source TEXT NOT NULL DEFAULT 'email',
    webhook_status TEXT NOT NULL DEFAULT 'pending',
    raw_data TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS webhooks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    url TEXT NOT NULL,
    http_method TEXT NOT NULL DEFAULT 'POST',
    payload_format TEXT NOT NULL DEFAULT 'sepay',
    auth_type TEXT NOT NULL DEFAULT 'hmac',
    secret_key TEXT,
    api_key TEXT,
    extra_headers TEXT,
    custom_template TEXT,
    filter_type TEXT NOT NULL DEFAULT 'credit',
    filter_banks TEXT NOT NULL DEFAULT '[]',
    filter_account TEXT,
    code_prefixes TEXT NOT NULL DEFAULT '[]',
    only_with_code INTEGER NOT NULL DEFAULT 0,
    min_amount INTEGER NOT NULL DEFAULT 0,
    require_sepay_ack INTEGER NOT NULL DEFAULT 0,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS webhook_deliveries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    transaction_id INTEGER,
    webhook_id INTEGER NOT NULL,
    webhook_name TEXT NOT NULL,
    url TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    request_headers_json TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    response_code INTEGER,
    response_body TEXT,
    response_time_ms INTEGER,
    error_code TEXT,
    error_message TEXT,
    attempt_number INTEGER NOT NULL DEFAULT 0,
    next_attempt_at TEXT NOT NULL,
    last_attempt_at TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS bank_accounts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    bank_code TEXT NOT NULL,
    bank_bin TEXT NOT NULL,
    bank_name TEXT NOT NULL,
    account_number TEXT NOT NULL,
    account_holder TEXT NOT NULL,
    default_prefix TEXT NOT NULL DEFAULT 'DH',
    is_default INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS auth_rate_limits (
    ip TEXT PRIMARY KEY,
    fail_count INTEGER NOT NULL DEFAULT 0,
    window_start INTEGER NOT NULL
  )`,
];

const LOGIN_WINDOW_SEC = 15 * 60;
const LOGIN_MAX_FAILS = 8;

export async function checkLoginRateLimit(
  db: D1Database,
  ip: string,
): Promise<{ allowed: boolean; retryAfterSec: number }> {
  await ensureSchema(db);
  const nowSec = Math.floor(Date.now() / 1000);
  const row = await db
    .prepare('SELECT fail_count, window_start FROM auth_rate_limits WHERE ip = ?')
    .bind(ip)
    .first<{ fail_count: number; window_start: number }>();
  if (!row) return { allowed: true, retryAfterSec: 0 };
  const elapsed = nowSec - Number(row.window_start || 0);
  if (elapsed >= LOGIN_WINDOW_SEC) return { allowed: true, retryAfterSec: 0 };
  if (Number(row.fail_count || 0) >= LOGIN_MAX_FAILS) {
    return { allowed: false, retryAfterSec: Math.max(1, LOGIN_WINDOW_SEC - elapsed) };
  }
  return { allowed: true, retryAfterSec: 0 };
}

export async function recordLoginFailure(db: D1Database, ip: string): Promise<void> {
  await ensureSchema(db);
  const nowSec = Math.floor(Date.now() / 1000);
  await db
    .prepare(
      `INSERT INTO auth_rate_limits (ip, fail_count, window_start)
       VALUES (?, 1, ?)
       ON CONFLICT(ip) DO UPDATE SET
         fail_count = CASE
           WHEN excluded.window_start - auth_rate_limits.window_start >= ? THEN 1
           ELSE auth_rate_limits.fail_count + 1
         END,
         window_start = CASE
           WHEN excluded.window_start - auth_rate_limits.window_start >= ? THEN excluded.window_start
           ELSE auth_rate_limits.window_start
         END`,
    )
    .bind(ip, nowSec, LOGIN_WINDOW_SEC, LOGIN_WINDOW_SEC)
    .run();

  await db
    .prepare('DELETE FROM auth_rate_limits WHERE window_start < ?')
    .bind(nowSec - LOGIN_WINDOW_SEC * 2)
    .run();
}

export async function clearLoginFailures(db: D1Database, ip: string): Promise<void> {
  await ensureSchema(db);
  await db.prepare('DELETE FROM auth_rate_limits WHERE ip = ?').bind(ip).run();
}

export async function ensureSchema(db: D1Database): Promise<void> {
  if (initializedDbs.has(db as unknown as object)) return;
  await db.batch(BOOTSTRAP_STATEMENTS.map((sql) => db.prepare(sql)));
  initializedDbs.add(db as unknown as object);
}

function parseJsonArray(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map(String);
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.map(String) : [];
    } catch {
      return [];
    }
  }
  return [];
}

function mapWebhookRow(row: Record<string, unknown>): WebhookRule {
  return {
    id: Number(row.id),
    name: String(row.name || ''),
    url: String(row.url || ''),
    http_method: String(row.http_method || 'POST'),
    payload_format: (row.payload_format as WebhookRule['payload_format']) || 'sepay',
    auth_type: (row.auth_type as WebhookRule['auth_type']) || 'hmac',
    secret_key: row.secret_key ? String(row.secret_key) : null,
    api_key: row.api_key ? String(row.api_key) : null,
    extra_headers: row.extra_headers ? String(row.extra_headers) : null,
    custom_template: row.custom_template ? String(row.custom_template) : null,
    filter_type: (row.filter_type as WebhookRule['filter_type']) || 'credit',
    filter_banks: parseJsonArray(row.filter_banks),
    filter_account: row.filter_account ? String(row.filter_account) : null,
    code_prefixes: parseJsonArray(row.code_prefixes),
    only_with_code: Boolean(Number(row.only_with_code)),
    min_amount: Number(row.min_amount || 0),
    require_sepay_ack: Boolean(Number(row.require_sepay_ack)),
    is_active: Boolean(Number(row.is_active)),
    created_at: String(row.created_at || ''),
    updated_at: String(row.updated_at || ''),
  };
}

function mapTransactionRow(row: Record<string, unknown>): TransactionRecord {
  return {
    id: Number(row.id),
    order_id: row.order_id ? String(row.order_id) : null,
    reference_code: row.reference_code ? String(row.reference_code) : null,
    amount: Number(row.amount || 0),
    bank_code: String(row.bank_code || 'OTHER'),
    bank_name: String(row.bank_name || 'Ngân hàng'),
    account_number: row.account_number ? String(row.account_number) : null,
    sender_name: row.sender_name ? String(row.sender_name) : null,
    transaction_type: row.transaction_type === 'debit' ? 'debit' : 'credit',
    transaction_date: String(row.transaction_date || ''),
    description: row.description ? String(row.description) : null,
    balance_after: row.balance_after !== null && row.balance_after !== undefined ? Number(row.balance_after) : null,
    source: String(row.source || 'email'),
    webhook_status: String(row.webhook_status || 'pending'),
    raw_data: row.raw_data ? String(row.raw_data) : null,
    created_at: String(row.created_at || ''),
  };
}

function mapDeliveryRow(row: Record<string, unknown>): WebhookDeliveryRecord {
  return {
    id: Number(row.id),
    transaction_id: row.transaction_id !== null && row.transaction_id !== undefined ? Number(row.transaction_id) : null,
    webhook_id: Number(row.webhook_id),
    webhook_name: String(row.webhook_name || ''),
    url: String(row.url || ''),
    payload_json: String(row.payload_json || '{}'),
    request_headers_json: row.request_headers_json ? String(row.request_headers_json) : null,
    status: (row.status as WebhookDeliveryRecord['status']) || 'pending',
    response_code: row.response_code !== null && row.response_code !== undefined ? Number(row.response_code) : null,
    response_body: row.response_body ? String(row.response_body) : null,
    response_time_ms: row.response_time_ms !== null && row.response_time_ms !== undefined ? Number(row.response_time_ms) : null,
    error_code: row.error_code ? String(row.error_code) : null,
    error_message: row.error_message ? String(row.error_message) : null,
    attempt_number: Number(row.attempt_number || 0),
    next_attempt_at: String(row.next_attempt_at || ''),
    last_attempt_at: row.last_attempt_at ? String(row.last_attempt_at) : null,
    created_at: String(row.created_at || ''),
  };
}

export interface RuntimeSecrets {
  adminPassword: string;
  sessionSecret: string;
  adminPasswordGenerated: boolean;
}

async function readOrCreateSetting(db: D1Database, key: string, create: () => string): Promise<string> {
  const existing = await db.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first<string>('value');
  if (existing) return existing;
  const created = create();
  const now = new Date().toISOString();
  await db
    .prepare('INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
    .bind(key, created, now)
    .run();
  const stored = await db.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first<string>('value');
  return stored || created;
}

/** Admin password and session key: env when set, otherwise generated once and kept in D1. */
export async function resolveRuntimeSecrets(db: D1Database, env: Env): Promise<RuntimeSecrets> {
  await ensureSchema(db);
  const envAdmin = env.ADMIN_PASSWORD?.trim() || '';
  const envSession = env.SESSION_SECRET?.trim() || '';
  if (envAdmin) {
    return {
      adminPassword: envAdmin,
      sessionSecret: envSession || envAdmin,
      adminPasswordGenerated: false,
    };
  }

  const adminPassword = await readOrCreateSetting(db, 'generated_admin_password', () =>
    generateRandomSecret('pp_', 12),
  );
  const sessionSecret =
    envSession || (await readOrCreateSetting(db, 'generated_session_secret', () => generateRandomSecret('', 32)));
  return {
    adminPassword,
    sessionSecret,
    adminPasswordGenerated: true,
  };
}

export async function getSettings(db: D1Database, env: Env): Promise<AppSettings> {
  await ensureSchema(db);
  const { results } = await db.prepare('SELECT key, value FROM settings').all<{ key: string; value: string }>();
  const map = new Map<string, string>();
  for (const r of results) map.set(r.key, r.value);

  const now = new Date().toISOString();
  let apiKey = map.get('ingest_api_key');
  let hmacSecret = map.get('ingest_hmac_secret');

  if (!apiKey) {
    apiKey = env.INGEST_SECRET?.trim() || generateRandomSecret('pp_live_', 16);
    await db
      .prepare('INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
      .bind('ingest_api_key', apiKey, now)
      .run();
    const stored = await db.prepare('SELECT value FROM settings WHERE key = ?').bind('ingest_api_key').first<string>('value');
    if (stored) apiKey = stored;
  }

  if (!hmacSecret) {
    hmacSecret = env.INGEST_SECRET?.trim() || generateRandomSecret('whsec_', 16);
    await db
      .prepare('INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
      .bind('ingest_hmac_secret', hmacSecret, now)
      .run();
    const stored = await db.prepare('SELECT value FROM settings WHERE key = ?').bind('ingest_hmac_secret').first<string>('value');
    if (stored) hmacSecret = stored;
  }

  const prefixes = map.has('order_prefixes')
    ? parseJsonArray(map.get('order_prefixes'))
    : ['DH', 'ORD', 'PAY', 'TT'];

  const allowedSenders = map.has('allowed_email_senders')
    ? parseJsonArray(map.get('allowed_email_senders'))
    : [...DEFAULT_AUTHORIZED_EMAIL_SENDERS];

  return {
    ingest_api_key: apiKey,
    ingest_hmac_secret: hmacSecret,
    order_prefixes: prefixes.length > 0 ? prefixes : ['DH'],
    strict_email_whitelist: map.has('strict_email_whitelist')
      ? map.get('strict_email_whitelist') === 'true'
      : true,
    allowed_email_senders: allowedSenders,
    telegram_bot_token: map.get('telegram_bot_token') || '',
    telegram_chat_id: map.get('telegram_chat_id') || '',
    telegram_enabled: map.get('telegram_enabled') === 'true',
  };
}

export async function updateSettings(
  db: D1Database,
  patch: Partial<AppSettings>,
  env: Env,
): Promise<AppSettings> {
  await ensureSchema(db);
  const now = new Date().toISOString();
  const entries: Array<[string, string]> = [];

  if (patch.ingest_api_key !== undefined) {
    if (typeof patch.ingest_api_key !== 'string') {
      throw new Error('Khoá X-Api-Key không hợp lệ');
    }
    const cleanKey = patch.ingest_api_key.trim();
    if (cleanKey.length < 12) {
      throw new Error('Khoá X-Api-Key phải có ít nhất 12 ký tự để đảm bảo an toàn');
    }
    entries.push(['ingest_api_key', cleanKey]);
  }
  if (patch.ingest_hmac_secret !== undefined) {
    if (typeof patch.ingest_hmac_secret !== 'string') {
      throw new Error('Khoá HMAC Secret không hợp lệ');
    }
    const cleanSecret = patch.ingest_hmac_secret.trim();
    if (cleanSecret.length < 12) {
      throw new Error('Khoá HMAC Secret phải có ít nhất 12 ký tự để đảm bảo an toàn');
    }
    entries.push(['ingest_hmac_secret', cleanSecret]);
  }
  if (patch.order_prefixes !== undefined) {
    if (!Array.isArray(patch.order_prefixes)) {
      throw new Error('Danh sách tiền tố mã đơn phải là một mảng');
    }
    const clean = patch.order_prefixes.map((p) => String(p).trim().toUpperCase()).filter(Boolean);
    entries.push(['order_prefixes', JSON.stringify(clean)]);
  }
  if (patch.strict_email_whitelist !== undefined) {
    entries.push(['strict_email_whitelist', patch.strict_email_whitelist ? 'true' : 'false']);
  }
  if (patch.allowed_email_senders !== undefined) {
    if (!Array.isArray(patch.allowed_email_senders)) {
      throw new Error('Danh sách email cho phép phải là một mảng');
    }
    const clean = patch.allowed_email_senders.map((s) => String(s).trim().toLowerCase()).filter(Boolean);
    entries.push(['allowed_email_senders', JSON.stringify(clean)]);
  }
  if (patch.telegram_bot_token !== undefined) {
    if (typeof patch.telegram_bot_token !== 'string') {
      throw new Error('Telegram Bot Token không hợp lệ');
    }
    const cleanToken = patch.telegram_bot_token.trim();
    if (cleanToken && !/^\d{5,20}:[A-Za-z0-9_-]{20,100}$/.test(cleanToken)) {
      throw new Error('Telegram Bot Token không đúng định dạng từ @BotFather');
    }
    entries.push(['telegram_bot_token', cleanToken]);
  }
  if (patch.telegram_chat_id !== undefined) {
    if (typeof patch.telegram_chat_id !== 'string') {
      throw new Error('Telegram Chat ID không hợp lệ');
    }
    entries.push(['telegram_chat_id', patch.telegram_chat_id.trim()]);
  }
  if (patch.telegram_enabled !== undefined) {
    entries.push(['telegram_enabled', patch.telegram_enabled ? 'true' : 'false']);
  }

  if (entries.length > 0) {
    await db.batch(
      entries.map(([k, v]) =>
        db
          .prepare(
            'INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
          )
          .bind(k, v, now),
      ),
    );
  }

  return getSettings(db, env);
}

export interface TransactionQueryFilters {
  page?: number;
  limit?: number;
  search?: string;
  bank_code?: string;
  type?: string;
  source?: string;
  webhook_status?: string;
  date_from?: string;
  date_to?: string;
}

function vnDateStartUtcIso(ymd: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd.trim())) return null;
  const d = new Date(`${ymd.trim()}T00:00:00.000+07:00`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function vnDateEndUtcIso(ymd: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd.trim())) return null;
  const d = new Date(`${ymd.trim()}T23:59:59.999+07:00`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function buildTransactionWhere(filters: TransactionQueryFilters): { whereSql: string; params: unknown[] } {
  const clauses: string[] = [];
  const params: unknown[] = [];

  if (filters.bank_code) {
    clauses.push('bank_code = ?');
    params.push(filters.bank_code.toUpperCase());
  }
  if (filters.type === 'credit' || filters.type === 'debit') {
    clauses.push('transaction_type = ?');
    params.push(filters.type);
  }
  if (filters.source) {
    clauses.push('source = ?');
    params.push(filters.source);
  }
  if (filters.webhook_status) {
    clauses.push('webhook_status = ?');
    params.push(filters.webhook_status);
  }
  if (filters.date_from) {
    const startIso = vnDateStartUtcIso(filters.date_from) || `${filters.date_from}T00:00:00.000Z`;
    clauses.push('transaction_date >= ?');
    params.push(startIso);
  }
  if (filters.date_to) {
    const endIso = vnDateEndUtcIso(filters.date_to) || `${filters.date_to}T23:59:59.999Z`;
    clauses.push('transaction_date <= ?');
    params.push(endIso);
  }
  if (filters.search?.trim()) {
    const like = `%${filters.search.trim()}%`;
    clauses.push('(order_id LIKE ? OR description LIKE ? OR account_number LIKE ? OR reference_code LIKE ? OR sender_name LIKE ?)');
    params.push(like, like, like, like, like);
  }

  return {
    whereSql: clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '',
    params,
  };
}

export async function listTransactions(
  db: D1Database,
  filters: TransactionQueryFilters,
): Promise<{ data: TransactionRecord[]; total: number; page: number; limit: number }> {
  await ensureSchema(db);
  const page = Math.max(1, Number(filters.page || 1));
  const limit = Math.min(200, Math.max(1, Number(filters.limit || 30)));
  const offset = (page - 1) * limit;
  const { whereSql, params } = buildTransactionWhere(filters);

  const countRow = await db
    .prepare(`SELECT COUNT(*) AS cnt FROM transactions ${whereSql}`)
    .bind(...params)
    .first<{ cnt: number }>();

  const { results } = await db
    .prepare(`SELECT * FROM transactions ${whereSql} ORDER BY transaction_date DESC, id DESC LIMIT ? OFFSET ?`)
    .bind(...params, limit, offset)
    .all<Record<string, unknown>>();

  return {
    data: results.map(mapTransactionRow),
    total: Number(countRow?.cnt || 0),
    page,
    limit,
  };
}

export async function getTransactionDetail(db: D1Database, id: number): Promise<TransactionRecord | null> {
  await ensureSchema(db);
  const row = await db.prepare('SELECT * FROM transactions WHERE id = ?').bind(id).first<Record<string, unknown>>();
  if (!row) return null;
  const tx = mapTransactionRow(row);
  const { results } = await db
    .prepare('SELECT * FROM webhook_deliveries WHERE transaction_id = ? ORDER BY id DESC')
    .bind(id)
    .all<Record<string, unknown>>();
  tx.deliveries = results.map(mapDeliveryRow);
  return tx;
}

export async function exportTransactionsCsv(db: D1Database, filters: TransactionQueryFilters): Promise<string> {
  await ensureSchema(db);
  const { whereSql, params } = buildTransactionWhere(filters);
  const { results } = await db
    .prepare(`SELECT * FROM transactions ${whereSql} ORDER BY transaction_date DESC, id DESC LIMIT 5000`)
    .bind(...params)
    .all<Record<string, unknown>>();

  const escapeCsv = (val: unknown) => {
    if (val === null || val === undefined) return '';
    if (typeof val === 'number' && Number.isFinite(val)) return String(val);
    let str = String(val);
    // Neutralize spreadsheet formula execution (=, +, -, @, leading tab/CR) when opened in Excel / Calc
    if (/^[\t\r ]*[=+\-@]/.test(str) || /^[\t\r]/.test(str)) {
      str = `'${str}`;
    }
    if (/[",\r\n]/.test(str)) return `"${str.replace(/"/g, '""')}"`;
    return str;
  };

  const headers = [
    'ID',
    'Thời gian',
    'Ngân hàng',
    'Số tài khoản',
    'Loại',
    'Số tiền (VND)',
    'Mã đơn',
    'Mã tham chiếu',
    'Người gửi',
    'Nội dung',
    'Nguồn',
    'Trạng thái Webhook',
  ];

  const lines = [headers.join(',')];
  for (const r of results) {
    const tx = mapTransactionRow(r);
    lines.push(
      [
        tx.id,
        tx.transaction_date,
        tx.bank_code,
        tx.account_number || '',
        tx.transaction_type,
        tx.amount,
        tx.order_id || '',
        tx.reference_code || '',
        tx.sender_name || '',
        tx.description || '',
        tx.source,
        tx.webhook_status,
      ]
        .map(escapeCsv)
        .join(','),
    );
  }
  return `\uFEFF${lines.join('\r\n')}`;
}

function getVietnamDateString(date: Date): string {
  const vn = new Date(date.getTime() + 7 * 3600 * 1000);
  return vn.toISOString().slice(0, 10);
}

export async function getDashboardSummary(db: D1Database): Promise<DashboardSummary> {
  await ensureSchema(db);
  const now = new Date();
  const todayVn = getVietnamDateString(now);
  const sevenDaysAgo = new Date(now.getTime() - 6 * 24 * 3600 * 1000);
  const sevenDaysYmd = getVietnamDateString(sevenDaysAgo);
  const sevenDaysStartIso = vnDateStartUtcIso(sevenDaysYmd) || `${sevenDaysYmd}T00:00:00.000Z`;

  const [totalRow, activeWhRow, recentRows, weekRows, confirmationRows] = await Promise.all([
    db
      .prepare(
        `SELECT
          COUNT(*) AS total_count,
          SUM(CASE WHEN webhook_status = 'success' THEN 1 ELSE 0 END) AS wh_ok,
          SUM(CASE WHEN webhook_status IN ('failed', 'dead', 'partial') THEN 1 ELSE 0 END) AS wh_fail
         FROM transactions`,
      )
      .first<Record<string, unknown>>(),
    db.prepare('SELECT COUNT(*) AS cnt FROM webhooks WHERE is_active = 1').first<{ cnt: number }>(),
    db.prepare('SELECT * FROM transactions ORDER BY transaction_date DESC, id DESC LIMIT 10').all<Record<string, unknown>>(),
    db
      .prepare('SELECT amount, transaction_type, transaction_date FROM transactions WHERE transaction_date >= ?')
      .bind(sevenDaysStartIso)
      .all<{ amount: number; transaction_type: string; transaction_date: string }>(),
    db
      .prepare("SELECT * FROM inbound_events WHERE status = 'forward_confirmation' ORDER BY id DESC LIMIT 5")
      .all<InboundEventRecord>(),
  ]);

  const seriesMap = new Map<string, { date: string; credit: number; debit: number; count: number }>();
  for (let i = 6; i >= 0; i--) {
    const d = getVietnamDateString(new Date(now.getTime() - i * 24 * 3600 * 1000));
    seriesMap.set(d, { date: d, credit: 0, debit: 0, count: 0 });
  }

  let todayCredit = 0;
  let todayDebit = 0;
  let todayCount = 0;

  for (const r of weekRows.results) {
    const parsedDate = new Date(r.transaction_date);
    const dayStr = Number.isNaN(parsedDate.getTime())
      ? String(r.transaction_date).slice(0, 10)
      : getVietnamDateString(parsedDate);
    const bucket = seriesMap.get(dayStr);
    const amt = Number(r.amount || 0);
    if (bucket) {
      if (r.transaction_type === 'debit') bucket.debit += amt;
      else bucket.credit += amt;
      bucket.count += 1;
    }
    if (dayStr === todayVn) {
      if (r.transaction_type === 'debit') todayDebit += amt;
      else todayCredit += amt;
      todayCount += 1;
    }
  }

  const whOk = Number(totalRow?.wh_ok || 0);
  const whFail = Number(totalRow?.wh_fail || 0);
  const whDenom = whOk + whFail;
  const successRate = whDenom > 0 ? Math.round((whOk / whDenom) * 100) : 100;

  return {
    today_credit: todayCredit,
    today_debit: todayDebit,
    today_count: todayCount,
    total_count: Number(totalRow?.total_count || 0),
    webhook_success_count: whOk,
    webhook_failed_count: whFail,
    webhook_success_rate: successRate,
    active_webhooks_count: Number(activeWhRow?.cnt || 0),
    daily_series: Array.from(seriesMap.values()),
    pending_confirmations: confirmationRows.results,
    recent_transactions: recentRows.results.map(mapTransactionRow),
  };
}

export async function listWebhooks(db: D1Database, onlyActive = false): Promise<WebhookRule[]> {
  await ensureSchema(db);
  const sql = onlyActive
    ? 'SELECT * FROM webhooks WHERE is_active = 1 ORDER BY id ASC'
    : 'SELECT * FROM webhooks ORDER BY id DESC';
  const { results } = await db.prepare(sql).all<Record<string, unknown>>();
  return results.map(mapWebhookRow);
}

export async function getWebhookById(db: D1Database, id: number): Promise<WebhookRule | null> {
  await ensureSchema(db);
  const row = await db.prepare('SELECT * FROM webhooks WHERE id = ?').bind(id).first<Record<string, unknown>>();
  return row ? mapWebhookRow(row) : null;
}

const VALID_PAYLOAD_FORMATS = new Set(['sepay', 'standard', 'custom']);
const VALID_AUTH_TYPES = new Set(['hmac', 'api_key', 'bearer', 'none']);
const VALID_FILTER_TYPES = new Set(['credit', 'debit', 'both']);

function sanitizeStringArray(val: unknown, fieldName: string): string[] {
  if (val === undefined || val === null) return [];
  if (!Array.isArray(val)) throw new Error(`Trường ${fieldName} phải là một mảng chuỗi`);
  return val.map((s) => String(s).trim().toUpperCase()).filter(Boolean);
}

export async function createWebhook(db: D1Database, input: Partial<WebhookRule>): Promise<WebhookRule> {
  await ensureSchema(db);
  const now = new Date().toISOString();
  const payloadFormat = input.payload_format || 'sepay';
  const authType = input.auth_type || 'hmac';
  const filterType = input.filter_type || 'credit';
  if (!VALID_PAYLOAD_FORMATS.has(payloadFormat)) throw new Error('Định dạng payload_format không hợp lệ');
  if (!VALID_AUTH_TYPES.has(authType)) throw new Error('Loại xác thực auth_type không hợp lệ');
  if (!VALID_FILTER_TYPES.has(filterType)) throw new Error('Loại lọc filter_type không hợp lệ');
  const filterBanks = sanitizeStringArray(input.filter_banks, 'filter_banks');
  const codePrefixes = sanitizeStringArray(input.code_prefixes, 'code_prefixes');
  const rawMinAmt = Number(input.min_amount || 0);
  const minAmount = Number.isFinite(rawMinAmt) ? Math.max(0, rawMinAmt) : 0;

  const res = await db
    .prepare(
      `INSERT INTO webhooks (
        name, url, http_method, payload_format, auth_type, secret_key, api_key,
        extra_headers, custom_template, filter_type, filter_banks, filter_account,
        code_prefixes, only_with_code, min_amount, require_sepay_ack, is_active,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      String(input.name || 'Webhook').trim(),
      String(input.url || '').trim(),
      String(input.http_method || 'POST').toUpperCase(),
      payloadFormat,
      authType,
      input.secret_key ?? null,
      input.api_key ?? null,
      input.extra_headers ?? null,
      input.custom_template ?? null,
      filterType,
      JSON.stringify(filterBanks),
      typeof input.filter_account === 'string' ? input.filter_account.trim() || null : null,
      JSON.stringify(codePrefixes),
      input.only_with_code ? 1 : 0,
      minAmount,
      input.require_sepay_ack ? 1 : 0,
      input.is_active === undefined ? 1 : input.is_active ? 1 : 0,
      now,
      now,
    )
    .run();
  const created = await getWebhookById(db, Number(res.meta.last_row_id));
  if (!created) throw new Error('Không thể tạo webhook');
  return created;
}

export async function updateWebhook(
  db: D1Database,
  id: number,
  patch: Partial<WebhookRule>,
): Promise<WebhookRule | null> {
  const existing = await getWebhookById(db, id);
  if (!existing) return null;
  const merged = { ...existing, ...patch };
  if (!VALID_PAYLOAD_FORMATS.has(merged.payload_format)) throw new Error('Định dạng payload_format không hợp lệ');
  if (!VALID_AUTH_TYPES.has(merged.auth_type)) throw new Error('Loại xác thực auth_type không hợp lệ');
  if (!VALID_FILTER_TYPES.has(merged.filter_type)) throw new Error('Loại lọc filter_type không hợp lệ');
  const filterBanks = sanitizeStringArray(merged.filter_banks, 'filter_banks');
  const codePrefixes = sanitizeStringArray(merged.code_prefixes, 'code_prefixes');
  const rawMinAmt = Number(merged.min_amount || 0);
  const minAmount = Number.isFinite(rawMinAmt) ? Math.max(0, rawMinAmt) : 0;
  const now = new Date().toISOString();

  await db
    .prepare(
      `UPDATE webhooks SET
        name = ?, url = ?, http_method = ?, payload_format = ?, auth_type = ?,
        secret_key = ?, api_key = ?, extra_headers = ?, custom_template = ?,
        filter_type = ?, filter_banks = ?, filter_account = ?, code_prefixes = ?,
        only_with_code = ?, min_amount = ?, require_sepay_ack = ?, is_active = ?, updated_at = ?
       WHERE id = ?`,
    )
    .bind(
      String(merged.name).trim(),
      String(merged.url).trim(),
      String(merged.http_method || 'POST').toUpperCase(),
      merged.payload_format,
      merged.auth_type,
      merged.secret_key ?? null,
      merged.api_key ?? null,
      merged.extra_headers ?? null,
      merged.custom_template ?? null,
      merged.filter_type,
      JSON.stringify(filterBanks),
      typeof merged.filter_account === 'string' ? merged.filter_account.trim() || null : null,
      JSON.stringify(codePrefixes),
      merged.only_with_code ? 1 : 0,
      minAmount,
      merged.require_sepay_ack ? 1 : 0,
      merged.is_active ? 1 : 0,
      now,
      id,
    )
    .run();

  return getWebhookById(db, id);
}

export async function listDeliveries(
  db: D1Database,
  limit = 50,
  status?: string,
): Promise<WebhookDeliveryRecord[]> {
  await ensureSchema(db);
  const capped = Math.min(200, Math.max(1, limit));
  if (status) {
    const { results } = await db
      .prepare('SELECT * FROM webhook_deliveries WHERE status = ? ORDER BY id DESC LIMIT ?')
      .bind(status, capped)
      .all<Record<string, unknown>>();
    return results.map(mapDeliveryRow);
  }
  const { results } = await db
    .prepare('SELECT * FROM webhook_deliveries ORDER BY id DESC LIMIT ?')
    .bind(capped)
    .all<Record<string, unknown>>();
  return results.map(mapDeliveryRow);
}

function mapInboundRow(row: Record<string, unknown>, includePayload: boolean): InboundEventRecord {
  const payload = row.payload_json == null || row.payload_json === '' ? null : String(row.payload_json);
  const hasBodyFlag = row.has_body == null ? null : Number(row.has_body) === 1;
  return {
    id: Number(row.id),
    channel: String(row.channel || ''),
    external_event_id: String(row.external_event_id || ''),
    status: String(row.status || ''),
    sender: row.sender == null ? null : String(row.sender),
    recipient: row.recipient == null ? null : String(row.recipient),
    subject: row.subject == null ? null : String(row.subject),
    preview: row.preview == null ? null : String(row.preview),
    payload_json: includePayload ? payload : null,
    has_body: hasBodyFlag ?? Boolean(payload && payload.length > 2),
    error_message: row.error_message == null ? null : String(row.error_message),
    transaction_id: row.transaction_id == null ? null : Number(row.transaction_id),
    received_at: String(row.received_at || ''),
    processed_at: row.processed_at == null ? null : String(row.processed_at),
  };
}

export async function listInboundEvents(
  db: D1Database,
  filters: { channel?: string; status?: string; limit?: number; includePayload?: boolean } = {},
): Promise<InboundEventRecord[]> {
  await ensureSchema(db);
  const includePayload = filters.includePayload !== false;
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (filters.channel) {
    clauses.push('channel = ?');
    params.push(filters.channel);
  }
  if (filters.status) {
    clauses.push('status = ?');
    params.push(filters.status);
  }
  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const limit = Math.min(200, Math.max(1, Number(filters.limit || 50)));
  const columns = includePayload
    ? '*'
    : `id, channel, external_event_id, status, sender, recipient, subject, preview, error_message, transaction_id, received_at, processed_at,
       CASE WHEN payload_json IS NOT NULL AND length(payload_json) > 2 THEN 1 ELSE 0 END AS has_body`;
  const { results } = await db
    .prepare(`SELECT ${columns} FROM inbound_events ${whereSql} ORDER BY id DESC LIMIT ?`)
    .bind(...params, limit)
    .all<Record<string, unknown>>();
  return results.map((row) => mapInboundRow(row, includePayload));
}

export async function getInboundEvent(db: D1Database, id: number): Promise<InboundEventRecord | null> {
  await ensureSchema(db);
  const row = await db.prepare('SELECT * FROM inbound_events WHERE id = ?').bind(id).first<Record<string, unknown>>();
  return row ? mapInboundRow(row, true) : null;
}

export async function listBankAccounts(db: D1Database): Promise<BankAccountRecord[]> {
  await ensureSchema(db);
  const { results } = await db
    .prepare('SELECT * FROM bank_accounts ORDER BY is_default DESC, id ASC')
    .all<Record<string, unknown>>();
  return results.map((r) => ({
    id: Number(r.id),
    bank_code: String(r.bank_code),
    bank_bin: String(r.bank_bin),
    bank_name: String(r.bank_name),
    account_number: String(r.account_number),
    account_holder: String(r.account_holder),
    default_prefix: String(r.default_prefix || 'DH'),
    is_default: Boolean(Number(r.is_default)),
    created_at: String(r.created_at || ''),
  }));
}

export { mapDeliveryRow, mapTransactionRow, mapWebhookRow };
