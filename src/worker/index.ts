import { findBank } from '../shared/banks';
import {
  generateRandomSecret,
  signAdminSession,
  timingSafeEqualStr,
  verifyAdminSession,
  verifyWebhookSignature,
} from './crypto';
import {
  checkLoginRateLimit,
  clearLoginFailures,
  createWebhook,
  ensureSchema,
  exportTransactionsCsv,
  getDashboardSummary,
  getInboundEvent,
  getSettings,
  getTransactionDetail,
  getWebhookById,
  listBankAccounts,
  listDeliveries,
  listInboundEvents,
  listTransactions,
  listWebhooks,
  recordLoginFailure,
  resolveRuntimeSecrets,
  updateSettings,
  updateWebhook,
  type RuntimeSecrets,
} from './db';
import {
  assertAllowedWebhookUrl,
  dispatchWebhooksForTransaction,
  executeDeliveryById,
  normalizeWebhookMethod,
  retryDueDeliveries,
  sendTelegramTransactionAlert,
  sendTestWebhook,
} from './dispatcher';
import { parseStoredMail } from '../shared/mail';
import type { Env } from './env';
import { htmlToCleanText, parseBankEmail, parseBankNotification, splitNotificationBatch } from './parser';
import { ingestJsonEmail, ingestRawMimeEmail, ingestWebhookJson, parseWebhookPayload } from './pipeline';

const SESSION_COOKIE = 'pp_session';
const MAX_JSON_BYTES = 256 * 1024;
const MAX_EMAIL_BYTES = 2 * 1024 * 1024;

const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob: https://cdn.vietqr.io https://img.vietqr.io https://vietqr.net; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
};

class HttpError extends Error {
  status: number;
  extraHeaders?: Record<string, string>;
  constructor(status: number, message: string, extraHeaders?: Record<string, string>) {
    super(message);
    this.status = status;
    this.extraHeaders = extraHeaders;
  }
}

function withSecurityHeaders(res: Response): Response {
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
    if (!headers.has(k)) headers.set(k, v);
  }
  return new Response(res.body, {
    status: res.status,
    statusText: res.statusText,
    headers,
  });
}

function json(data: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...SECURITY_HEADERS,
      ...extraHeaders,
    },
  });
}

async function readBoundedBuffer(request: Request, maxBytes: number): Promise<ArrayBuffer> {
  const declared = Number(request.headers.get('content-length') || 0);
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new HttpError(413, 'Kích thước dữ liệu gửi lên vượt quá giới hạn cho phép');
  }
  const buf = await request.arrayBuffer();
  if (buf.byteLength > maxBytes) {
    throw new HttpError(413, 'Kích thước dữ liệu gửi lên vượt quá giới hạn cho phép');
  }
  return buf;
}

async function readBoundedText(request: Request, maxBytes = MAX_JSON_BYTES): Promise<string> {
  const buf = await readBoundedBuffer(request, maxBytes);
  return new TextDecoder().decode(buf);
}

async function readJsonBody<T = Record<string, unknown>>(
  request: Request,
  maxBytes = MAX_JSON_BYTES,
): Promise<T> {
  const raw = await readBoundedText(request, maxBytes);
  if (!raw.trim()) return {} as T;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new HttpError(400, 'Dữ liệu JSON phải là một đối tượng hợp lệ');
    }
    return parsed as T;
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(400, 'Dữ liệu JSON gửi lên không hợp lệ');
  }
}

function isSameOriginMutation(request: Request, expectedOrigin: string): boolean {
  const method = request.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return true;
  const origin = request.headers.get('origin');
  if (origin && origin !== expectedOrigin) return false;
  const fetchSite = request.headers.get('sec-fetch-site')?.toLowerCase();
  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') return false;
  return true;
}

function readCookie(request: Request, name: string): string | null {
  const raw = request.headers.get('cookie');
  if (!raw) return null;
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0 && part.slice(0, idx).trim() === name) {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

async function isAdminAuthenticated(request: Request, env: Env, secrets: RuntimeSecrets): Promise<boolean> {
  const secret = secrets.sessionSecret;
  if (!secret || !secrets.adminPassword) return false;

  const authHeader = request.headers.get('authorization') || '';
  if (/^Bearer\s+/i.test(authHeader)) {
    const bearer = authHeader.replace(/^Bearer\s+/i, '').trim();
    if (await verifyAdminSession(bearer, secret)) return true;
  }

  const cookieToken = readCookie(request, SESSION_COOKIE);
  if (cookieToken && (await verifyAdminSession(cookieToken, secret))) {
    const url = new URL(request.url);
    if (!isSameOriginMutation(request, url.origin)) {
      return false;
    }
    return true;
  }
  return false;
}

async function verifyIngestAuth(
  request: Request,
  rawBody: string,
  env: Env,
): Promise<{ ok: boolean; reason?: string }> {
  const settings = await getSettings(env.DB, env);

  // 1. Check API Key header (X-Api-Key or Authorization: Bearer/Apikey)
  const suppliedKey =
    request.headers.get('x-api-key')?.trim() ||
    request.headers
      .get('authorization')
      ?.replace(/^(?:Bearer|Apikey)\s+/i, '')
      .trim() ||
    '';

  if (suppliedKey && (await timingSafeEqualStr(suppliedKey, settings.ingest_api_key))) {
    return { ok: true };
  }

  // 2. Check HMAC-SHA256 signature header (X-Webhook-Signature or X-SePay-Signature)
  const sigHeader =
    request.headers.get('x-webhook-signature') ||
    request.headers.get('x-sepay-signature') ||
    request.headers.get('x-signature');
  const tsHeader = request.headers.get('x-sepay-timestamp');

  if (sigHeader) {
    const valid = await verifyWebhookSignature(settings.ingest_hmac_secret, rawBody, sigHeader, tsHeader);
    if (valid) return { ok: true };
    return { ok: false, reason: 'Chữ ký HMAC không hợp lệ' };
  }

  return { ok: false, reason: 'Thiếu hoặc sai X-Api-Key / X-Webhook-Signature' };
}

function parseInboundWebhookBody(rawBody: string, contentType: string): Record<string, unknown> | null {
  const trimmed = rawBody.trim();
  if (!trimmed) return null;

  const ct = contentType.toLowerCase();
  if (ct.includes('application/x-www-form-urlencoded')) {
    return Object.fromEntries(new URLSearchParams(rawBody).entries());
  }

  if (trimmed.startsWith('{') || ct.includes('application/json')) {
    try {
      const parsed = JSON.parse(rawBody) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
      if (typeof parsed === 'string') return { message: parsed };
    } catch {
      // Salvage iOS Shortcuts JSON templates containing raw unescaped newlines inside string values
      if (trimmed.startsWith('{')) {
        try {
          const salvaged = JSON.parse(rawBody.replace(/\r?\n/g, '\\n')) as unknown;
          if (salvaged && typeof salvaged === 'object' && !Array.isArray(salvaged)) {
            return salvaged as Record<string, unknown>;
          }
        } catch {
          return null;
        }
      }
      if (ct.includes('application/json')) return null;
    }
  }

  if (ct.includes('text/plain') || !ct) {
    return { message: rawBody };
  }

  return null;
}

async function handleApiRequest(
  request: Request,
  env: Env,
  ctx?: ExecutionContext,
): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();
  const waitUntil = ctx ? (p: Promise<unknown>) => ctx.waitUntil(p) : undefined;

  // ─── Public Health & Auth Routes ─────────────────────────────────────────
  if (method === 'GET' && path === '/api/health') {
    return json({
      ok: true,
      service: 'pay-personal',
      app_title: env.APP_TITLE || 'Pay Personal',
      password_configured: Boolean(env.ADMIN_PASSWORD?.trim()),
    });
  }

  if (method === 'GET' && path === '/api/auth/me') {
    const secrets = await resolveRuntimeSecrets(env.DB, env);
    const authenticated = await isAdminAuthenticated(request, env, secrets);
    return json({
      authenticated,
      app_title: env.APP_TITLE || 'Pay Personal',
      password_configured: Boolean(secrets.adminPassword),
      generated_admin_password:
        !authenticated && secrets.adminPasswordGenerated ? secrets.adminPassword : null,
    });
  }

  if (method === 'POST' && path === '/api/auth/login') {
    const secrets = await resolveRuntimeSecrets(env.DB, env);
    const adminPass = secrets.adminPassword;
    if (!adminPass) {
      return json(
        { error: 'Chưa cấu hình ADMIN_PASSWORD trên Worker (chạy wrangler secret put ADMIN_PASSWORD)' },
        503,
      );
    }
    const clientIp = request.headers.get('cf-connecting-ip')?.trim() || 'local';
    const rate = await checkLoginRateLimit(env.DB, clientIp);
    if (!rate.allowed) {
      return json(
        { error: `Đăng nhập sai quá nhiều lần. Vui lòng thử lại sau ${rate.retryAfterSec} giây.` },
        429,
        { 'Retry-After': String(rate.retryAfterSec) },
      );
    }

    const body = await readJsonBody<{ password?: string }>(request, 16 * 1024);
    const supplied = String(body.password || '');
    if (!(await timingSafeEqualStr(supplied, adminPass))) {
      await recordLoginFailure(env.DB, clientIp);
      return json({ error: 'Mật khẩu quản trị không chính xác' }, 401);
    }
    await clearLoginFailures(env.DB, clientIp);
    const token = await signAdminSession(secrets.sessionSecret);
    const isSecure = url.protocol === 'https:';
    const cookie = `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${7 * 86400}${isSecure ? '; Secure' : ''}`;
    return json({ ok: true }, 200, { 'Set-Cookie': cookie });
  }

  if (method === 'POST' && path === '/api/auth/logout') {
    if (!isSameOriginMutation(request, url.origin)) {
      return json({ error: 'Yêu cầu đăng xuất chéo nguồn bị từ chối' }, 403);
    }
    const isSecure = url.protocol === 'https:';
    return json({ ok: true }, 200, {
      'Set-Cookie': `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${isSecure ? '; Secure' : ''}`,
    });
  }

  // ─── Inbound Gateways (Email HTTP & Webhook HTTP) ────────────────────────
  if (method === 'POST' && path === '/api/ingest/webhook') {
    const rawBody = await readBoundedText(request, MAX_JSON_BYTES);
    const auth = await verifyIngestAuth(request, rawBody, env);
    if (!auth.ok) return json({ error: auth.reason || 'Unauthorized' }, 401);

    const parsedBody = parseInboundWebhookBody(rawBody, request.headers.get('content-type') || '');
    if (!parsedBody) {
      return json({ error: 'Payload không phải JSON hoặc văn bản thông báo hợp lệ' }, 400);
    }

    const outcome = await ingestWebhookJson({
      db: env.DB,
      env,
      rawBody,
      body: parsedBody,
      waitUntil,
    });
    return json({ success: true, ...outcome });
  }

  if (method === 'POST' && path === '/api/ingest/email') {
    const contentType = (request.headers.get('content-type') || '').toLowerCase();
    if (contentType.includes('application/json')) {
      const rawBody = await readBoundedText(request, MAX_EMAIL_BYTES);
      const auth = await verifyIngestAuth(request, rawBody, env);
      if (!auth.ok) return json({ error: auth.reason || 'Unauthorized' }, 401);
      let body: Record<string, string>;
      try {
        const parsed = JSON.parse(rawBody) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return json({ error: 'Payload JSON email không hợp lệ' }, 400);
        }
        body = parsed as Record<string, string>;
      } catch {
        return json({ error: 'Payload JSON email không hợp lệ' }, 400);
      }
      const outcome = await ingestJsonEmail({ db: env.DB, env, body, waitUntil });
      return json({ success: true, ...outcome });
    } else {
      const rawBuffer = await readBoundedBuffer(request, MAX_EMAIL_BYTES);
      const rawText = new TextDecoder().decode(rawBuffer);
      const auth = await verifyIngestAuth(request, rawText, env);
      if (!auth.ok) return json({ error: auth.reason || 'Unauthorized' }, 401);
      const outcome = await ingestRawMimeEmail({ db: env.DB, env, rawBuffer, waitUntil });
      return json({ success: true, ...outcome });
    }
  }

  // ─── Admin Authentication Gate for all remaining /api/* routes ───────────
  const adminSecrets = await resolveRuntimeSecrets(env.DB, env);
  if (!(await isAdminAuthenticated(request, env, adminSecrets))) {
    return json({ error: 'Phiên đăng nhập hết hạn hoặc chưa xác thực' }, 401);
  }

  await ensureSchema(env.DB);
  const allowLocal = env.ALLOW_LOCAL_WEBHOOKS === 'true';

  // Dashboard
  if (method === 'GET' && path === '/api/dashboard') {
    return json({ data: await getDashboardSummary(env.DB) });
  }

  // Transactions
  if (method === 'GET' && path === '/api/transactions') {
    const result = await listTransactions(env.DB, {
      page: Number(url.searchParams.get('page') || 1),
      limit: Number(url.searchParams.get('limit') || 30),
      search: url.searchParams.get('search') || undefined,
      bank_code: url.searchParams.get('bank_code') || undefined,
      type: url.searchParams.get('type') || undefined,
      source: url.searchParams.get('source') || undefined,
      webhook_status: url.searchParams.get('webhook_status') || undefined,
      date_from: url.searchParams.get('date_from') || undefined,
      date_to: url.searchParams.get('date_to') || undefined,
    });
    return json(result);
  }

  if (method === 'GET' && path === '/api/transactions/export.csv') {
    const csv = await exportTransactionsCsv(env.DB, {
      search: url.searchParams.get('search') || undefined,
      bank_code: url.searchParams.get('bank_code') || undefined,
      type: url.searchParams.get('type') || undefined,
      source: url.searchParams.get('source') || undefined,
      webhook_status: url.searchParams.get('webhook_status') || undefined,
      date_from: url.searchParams.get('date_from') || undefined,
      date_to: url.searchParams.get('date_to') || undefined,
    });
    return new Response(csv, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="transactions_export.csv"',
        'Cache-Control': 'no-store',
        ...SECURITY_HEADERS,
      },
    });
  }

  if (method === 'POST' && path === '/api/transactions/bulk-delete') {
    const body = await readJsonBody<{ ids?: number[] }>(request);
    const ids = (Array.isArray(body.ids) ? body.ids : [])
      .map(Number)
      .filter((n) => Number.isInteger(n) && n > 0)
      .slice(0, 500);
    if (ids.length > 0) {
      await env.DB.batch([
        ...ids.map((id) => env.DB.prepare('DELETE FROM webhook_deliveries WHERE transaction_id = ?').bind(id)),
        ...ids.map((id) => env.DB.prepare('DELETE FROM transactions WHERE id = ?').bind(id)),
      ]);
    }
    return json({ ok: true, deleted: ids.length });
  }

  const txIdMatch = path.match(/^\/api\/transactions\/(\d+)(?:\/(retry))?$/);
  if (txIdMatch) {
    const txId = Number(txIdMatch[1]);
    const action = txIdMatch[2];
    if (method === 'GET' && !action) {
      const detail = await getTransactionDetail(env.DB, txId);
      if (!detail) return json({ error: 'Không tìm thấy giao dịch' }, 404);
      return json({ data: detail });
    }
    if (method === 'DELETE' && !action) {
      await env.DB.batch([
        env.DB.prepare('DELETE FROM webhook_deliveries WHERE transaction_id = ?').bind(txId),
        env.DB.prepare('DELETE FROM transactions WHERE id = ?').bind(txId),
      ]);
      return json({ ok: true });
    }
    if (method === 'POST' && action === 'retry') {
      const detail = await getTransactionDetail(env.DB, txId);
      if (!detail) return json({ error: 'Không tìm thấy giao dịch' }, 404);
      const settings = await getSettings(env.DB, env);
      const existingFailed = (detail.deliveries || []).filter((d) => d.status !== 'success');
      if (existingFailed.length > 0) {
        await Promise.allSettled(
          existingFailed.map(async (d) => {
            await env.DB
              .prepare("UPDATE webhook_deliveries SET status = 'pending', attempt_number = 0 WHERE id = ?")
              .bind(d.id)
              .run();
            await executeDeliveryById(env.DB, d.id, allowLocal);
          }),
        );
      } else {
        await dispatchWebhooksForTransaction(env.DB, detail, settings, allowLocal);
      }
      return json({ ok: true, data: await getTransactionDetail(env.DB, txId) });
    }
  }

  // Inbound Events
  if (method === 'GET' && path === '/api/inbound-events') {
    const summary = url.searchParams.get('view') === 'summary';
    const data = await listInboundEvents(env.DB, {
      channel: url.searchParams.get('channel') || undefined,
      status: url.searchParams.get('status') || undefined,
      limit: Number(url.searchParams.get('limit') || 60),
      includePayload: !summary,
    });
    return json({ data });
  }

  const inboundReadMatch = path.match(/^\/api\/inbound-events\/(\d+)$/);
  if (method === 'GET' && inboundReadMatch) {
    const row = await getInboundEvent(env.DB, Number(inboundReadMatch[1]));
    if (!row) return json({ error: 'Không tìm thấy thư' }, 404);
    const mail = row.channel === 'email' ? parseStoredMail(row.payload_json) : null;
    return json({ data: row, mail });
  }

  const dismissMatch = path.match(/^\/api\/inbound-events\/(\d+)\/dismiss$/);
  if (method === 'POST' && dismissMatch) {
    await env.DB
      .prepare("UPDATE inbound_events SET status = 'confirmed' WHERE id = ?")
      .bind(Number(dismissMatch[1]))
      .run();
    return json({ ok: true });
  }

  // Outbound Webhooks CRUD & Live Test
  if (path === '/api/webhooks') {
    if (method === 'GET') {
      return json({ data: await listWebhooks(env.DB) });
    }
    if (method === 'POST') {
      const body = await readJsonBody<Record<string, unknown>>(request);
      if (!body.name || !body.url) return json({ error: 'Tên và URL là bắt buộc' }, 400);
      try {
        assertAllowedWebhookUrl(String(body.url), allowLocal);
        body.http_method = normalizeWebhookMethod(body.http_method as string | undefined);
        const created = await createWebhook(env.DB, body);
        return json({ data: created }, 201);
      } catch (err) {
        return json({ error: err instanceof Error ? err.message : 'Cấu hình Webhook không hợp lệ' }, 400);
      }
    }
  }

  const whMatch = path.match(/^\/api\/webhooks\/(\d+)(?:\/(test))?$/);
  if (whMatch) {
    const whId = Number(whMatch[1]);
    const sub = whMatch[2];
    if (method === 'PUT' && !sub) {
      const body = await readJsonBody<Record<string, unknown>>(request);
      try {
        if (body.url !== undefined) assertAllowedWebhookUrl(String(body.url), allowLocal);
        if (body.http_method !== undefined) {
          body.http_method = normalizeWebhookMethod(body.http_method as string | undefined);
        }
        const updated = await updateWebhook(env.DB, whId, body);
        if (!updated) return json({ error: 'Webhook không tồn tại' }, 404);
        return json({ data: updated });
      } catch (err) {
        return json({ error: err instanceof Error ? err.message : 'Cấu hình Webhook không hợp lệ' }, 400);
      }
    }
    if (method === 'DELETE' && !sub) {
      await env.DB.batch([
        env.DB.prepare('DELETE FROM webhook_deliveries WHERE webhook_id = ?').bind(whId),
        env.DB.prepare('DELETE FROM webhooks WHERE id = ?').bind(whId),
      ]);
      return json({ ok: true });
    }
    if (method === 'POST' && sub === 'test') {
      const rule = await getWebhookById(env.DB, whId);
      if (!rule) return json({ error: 'Webhook không tồn tại' }, 404);
      const overrides = await readJsonBody<Record<string, unknown>>(request);
      const result = await sendTestWebhook(rule, overrides, allowLocal);
      return json({ data: result });
    }
  }

  // Deliveries
  if (method === 'GET' && path === '/api/deliveries') {
    const data = await listDeliveries(
      env.DB,
      Number(url.searchParams.get('limit') || 60),
      url.searchParams.get('status') || undefined,
    );
    return json({ data });
  }

  const delivMatch = path.match(/^\/api\/deliveries\/(\d+)\/retry$/);
  if (method === 'POST' && delivMatch) {
    const delivId = Number(delivMatch[1]);
    await env.DB
      .prepare("UPDATE webhook_deliveries SET status = 'pending', attempt_number = 0 WHERE id = ?")
      .bind(delivId)
      .run();
    const updated = await executeDeliveryById(env.DB, delivId, allowLocal);
    if (!updated) return json({ error: 'Không tìm thấy bản ghi gửi Webhook' }, 404);
    return json({ data: updated });
  }

  // Bank Accounts (for VietQR)
  if (path === '/api/bank-accounts') {
    if (method === 'GET') {
      return json({ data: await listBankAccounts(env.DB) });
    }
    if (method === 'POST') {
      const body = await readJsonBody<{
        bank_code?: string;
        account_number?: string;
        account_holder?: string;
        default_prefix?: string;
        is_default?: boolean;
      }>(request);
      const bank = findBank(body.bank_code);
      if (!bank || !body.account_number?.trim() || !body.account_holder?.trim()) {
        return json({ error: 'Vui lòng chọn ngân hàng, số tài khoản và tên chủ tài khoản' }, 400);
      }
      if (body.is_default) {
        await env.DB.prepare('UPDATE bank_accounts SET is_default = 0').run();
      }
      const nowIso = new Date().toISOString();
      await env.DB
        .prepare(
          `INSERT INTO bank_accounts (
            bank_code, bank_bin, bank_name, account_number, account_holder, default_prefix, is_default, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          bank.code,
          bank.bin,
          bank.shortName,
          body.account_number.trim(),
          body.account_holder.trim().toUpperCase(),
          (body.default_prefix || 'DH').trim().toUpperCase(),
          body.is_default ? 1 : 0,
          nowIso,
        )
        .run();
      return json({ data: await listBankAccounts(env.DB) }, 201);
    }
  }

  const bankAccMatch = path.match(/^\/api\/bank-accounts\/(\d+)$/);
  if (method === 'DELETE' && bankAccMatch) {
    await env.DB.prepare('DELETE FROM bank_accounts WHERE id = ?').bind(Number(bankAccMatch[1])).run();
    return json({ ok: true });
  }

  // Settings
  if (path === '/api/settings') {
    if (method === 'GET') {
      return json({ data: await getSettings(env.DB, env) });
    }
    if (method === 'PUT') {
      const body = await readJsonBody<Record<string, unknown>>(request);
      try {
        return json({ data: await updateSettings(env.DB, body, env) });
      } catch (err) {
        return json({ error: err instanceof Error ? err.message : 'Cập nhật cài đặt không hợp lệ' }, 400);
      }
    }
  }

  if (method === 'POST' && path === '/api/settings/rotate-keys') {
    const body = await readJsonBody<{ target?: 'api_key' | 'hmac' | 'both' }>(request);
    const target = body.target || 'both';
    const patch: Record<string, string> = {};
    if (target === 'api_key' || target === 'both') patch.ingest_api_key = generateRandomSecret('pp_live_', 16);
    if (target === 'hmac' || target === 'both') patch.ingest_hmac_secret = generateRandomSecret('whsec_', 16);
    return json({ data: await updateSettings(env.DB, patch, env) });
  }

  if (method === 'POST' && path === '/api/settings/test-telegram') {
    const settings = await getSettings(env.DB, env);
    const sampleTx = {
      id: 999999,
      order_id: `${settings.order_prefixes[0] || 'DH'}8888`,
      reference_code: 'FT260000111222',
      amount: 150000,
      bank_code: 'ACB',
      bank_name: 'ACB',
      account_number: '1234567890',
      sender_name: 'TEST PAY PERSONAL',
      transaction_type: 'credit' as const,
      transaction_date: new Date().toISOString(),
      description: `${settings.order_prefixes[0] || 'DH'}8888 kiem tra ket noi Telegram`,
      balance_after: 5000000,
      source: 'webhook',
      webhook_status: 'success',
      raw_data: null,
      created_at: new Date().toISOString(),
    };
    const res = await sendTelegramTransactionAlert(settings, sampleTx);
    return json({ data: res }, res.ok ? 200 : 400);
  }

  // Admin Parser Sandbox & Simulator
  if (method === 'POST' && path === '/api/sandbox/simulate') {
    const contentType = (request.headers.get('content-type') || '').toLowerCase();
    const commit = url.searchParams.get('commit') === 'true';
    const settings = await getSettings(env.DB, env);

    if (!contentType.includes('application/json')) {
      const rawBuffer = await readBoundedBuffer(request, MAX_EMAIL_BYTES);
      if (commit) {
        const outcome = await ingestRawMimeEmail({ db: env.DB, env, rawBuffer, waitUntil });
        return json({ data: outcome });
      }
      // Dry-run parse .eml
      const PostalMime = (await import('postal-mime')).default;
      const mime = await new PostalMime().parse(rawBuffer);
      const parsed = parseBankEmail({
        from: mime.from?.address || '',
        subject: mime.subject || '',
        text: mime.text || '',
        html: mime.html || '',
        customPrefixes: settings.order_prefixes,
      });
      return json({ data: { status: 'dry_run', parsed } });
    }

    const body = await readJsonBody<{
      mode?: 'email' | 'webhook';
      commit?: boolean;
      from?: string;
      subject?: string;
      text?: string;
      html?: string;
      webhook_payload?: Record<string, unknown>;
    }>(request, MAX_EMAIL_BYTES);
    const shouldCommit = Boolean(body.commit || commit);

    if (body.mode === 'webhook' && body.webhook_payload) {
      if (shouldCommit) {
        const rawStr = JSON.stringify(body.webhook_payload);
        const outcome = await ingestWebhookJson({
          db: env.DB,
          env,
          rawBody: rawStr,
          body: body.webhook_payload,
          waitUntil,
        });
        return json({ data: outcome });
      }
      const wp = body.webhook_payload;
      const freeText = String(wp.message || wp.text || wp.body || wp.content || wp.description || '');
      const isBatchCandidate =
        !wp.transaction && wp.transferAmount === undefined && wp.gateway === undefined && wp.amount === undefined;
      const segments = isBatchCandidate ? splitNotificationBatch(freeText) : [];
      if (segments.length > 1) {
        const titleHint = String(wp.title || wp.subject || '');
        const sender = String(wp.sender || wp.appName || wp.bank || wp.from || titleHint || 'Webhook');
        const batchParsed = segments.map((seg) =>
          parseBankNotification({
            sender,
            subject: titleHint,
            text: seg,
            customPrefixes: settings.order_prefixes,
          }),
        );
        return json({
          data: {
            status: 'dry_run',
            message: `Tách được ${batchParsed.length} thông báo từ chuỗi gộp`,
            parsed: batchParsed[0],
            batch_count: batchParsed.length,
            batch_parsed: batchParsed,
          },
        });
      }
      const { parsed } = parseWebhookPayload(body.webhook_payload, settings.order_prefixes);
      return json({ data: { status: 'dry_run', parsed, batch_count: 1 } });
    }

    if (shouldCommit) {
      const outcome = await ingestJsonEmail({
        db: env.DB,
        env,
        body: {
          from: body.from,
          subject: body.subject,
          text: body.text,
          html: body.html,
        },
        waitUntil,
      });
      return json({ data: outcome });
    }

    const parsed = parseBankEmail({
      from: body.from || '',
      subject: body.subject || '',
      text: body.text || htmlToCleanText(body.html || ''),
      html: body.html || '',
      customPrefixes: settings.order_prefixes,
    });
    return json({ data: { status: 'dry_run', parsed } });
  }

  return json({ error: 'API endpoint không tồn tại' }, 404);
}

export default {
  async fetch(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      try {
        return await handleApiRequest(request, env, ctx);
      } catch (err) {
        if (err instanceof HttpError) {
          return json({ error: err.message }, err.status, err.extraHeaders);
        }
        console.error('[pay-personal] Unhandled API error:', err);
        return json({ error: 'Lỗi máy chủ nội bộ' }, 500);
      }
    }

    if (env.ASSETS) {
      const assetRes = await env.ASSETS.fetch(request);
      return withSecurityHeaders(assetRes);
    }

    return json({
      service: 'pay-personal',
      message: 'Worker đang chạy. Biên dịch giao diện React bằng pnpm build để phục vụ Admin UI.',
    });
  },

  async email(message: ForwardableEmailMessage, env: Env, ctx: ExecutionContext): Promise<void> {
    try {
      const rawBuffer = await new Response(message.raw).arrayBuffer();
      if (rawBuffer.byteLength > MAX_EMAIL_BYTES) {
        console.warn('[pay-personal] Rejected oversized inbound email:', rawBuffer.byteLength);
        return;
      }
      await ingestRawMimeEmail({
        db: env.DB,
        env,
        rawBuffer,
        envelopeFrom: message.from,
        envelopeTo: message.to,
        trustedAuthResults: message.headers?.get('authentication-results') || undefined,
        waitUntil: (p) => ctx.waitUntil(p),
      });
    } catch (err) {
      console.error('[pay-personal] Error processing inbound email:', err);
    }
  },

  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    const allowLocal = env.ALLOW_LOCAL_WEBHOOKS === 'true';
    ctx.waitUntil(retryDueDeliveries(env.DB, allowLocal));
  },
} satisfies ExportedHandler<Env>;
