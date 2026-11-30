import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Play,
  Send,
  Upload,
  RefreshCw,
  MailCheck,
  ExternalLink,
  Check,
  Eye,
  EyeOff,
  Inbox,
  Mail,
  FileCode2,
  Smartphone,
  Terminal,
  ArrowRight,
} from 'lucide-react';
import type {
  AppSettings,
  InboundEventRecord,
  ParsedTransactionResult,
  TransactionRecord,
} from '../../shared/types';
import { DEFAULT_AUTHORIZED_EMAIL_SENDERS } from '../../shared/banks';
import { formatVND } from '../../shared/vietqr';
import { api } from '../api';
import { CopyButton, CopyChip, useToast } from '../components/Toast';
import { BankBadge, formatShortDateTime, isTrustedGoogleConfirmUrl, StatusBadge } from './DashboardView';

interface SimulateResultPayload {
  status: string;
  message?: string;
  parsed?: ParsedTransactionResult;
  transaction?: TransactionRecord;
  batch_count?: number;
  processed_count?: number;
  duplicate_count?: number;
  batch_parsed?: ParsedTransactionResult[];
  results?: Array<{
    status: string;
    parsed?: ParsedTransactionResult;
    transaction?: TransactionRecord | null;
  }>;
}

const TEXT_SAMPLES = {
  iphoneBatch: {
    label: 'Mẫu iPhone (Agribank + TPBank)',
    text: 'Agribank: 21:00 26/11/2026 Tài khoản 1900123456789: -20,000VND. Nội dung giao dịch: 777186-TPB;1234567890;NGUYEN VAN A chuyen tien. Số dư cuối: 56,056VND\n(TPBank): 26/11/26;21:00TK: xxxx4567890PS:+20.000VNDSD: 83.049VNDSD KHA DUNG: 83.049VNDND: DH1024 NGUYEN VAN A chuyen tienSO GD: 667ITC1260000011',
  },
  smsMb: {
    label: 'SMS MBBank',
    text: 'TK 0123456789|GD: +350,000VND 26/11/26 17:15|SD: 8,350,000VND|ND: ORD7788 thanh toan don hang',
  },
  acbText: {
    label: 'Thông báo ACB',
    text: 'ACB trân trọng thông báo tài khoản 10203040 của Quý khách đã thay đổi số dư: Số dư mới là: 15,250,000.00 VND. Giao dịch mới nhất:Ghi có +250,000.00 VND. Nội dung giao dịch: NGUYEN VAN A CHUYEN TIEN DH202688 GD 6259TESTREF00001 261126-14:20:10.',
  },
  timoText: {
    label: 'Thông báo Timo',
    text: 'Tài khoản Spend Account vừa tăng 99.000 VND vào 26/11/2026 16:45. Số dư hiện tại: 2.099.000 VND. Mô tả: PAY7711 FT263309001122.',
  },
} as const;

const SEPAY_SAMPLE = {
  id: 881024,
  gateway: 'Vietcombank',
  transactionDate: '2026-11-26 17:10:00',
  accountNumber: '0071001234567',
  code: 'DH5501',
  content: 'DH5501 thanh toan hoa don',
  transferType: 'in',
  transferAmount: 450000,
  accumulated: 12500000,
  referenceCode: 'FT26330555666',
};

function friendlyEventExplanation(ev: InboundEventRecord): string {
  if (ev.transaction_id) return '';
  if (!ev.preview?.trim() && ev.status === 'skipped') {
    return 'Tin rỗng (không có văn bản thông báo)';
  }
  return ev.error_message || '—';
}

export function InboundView({
  onTransactionCreated,
  onNavigate,
  onOpenMail,
  refreshTrigger = 0,
}: {
  onTransactionCreated: () => void;
  onNavigate?: (tab: string) => void;
  onOpenMail?: (id?: number) => void;
  refreshTrigger?: number;
}) {
  const [subTab, setSubTab] = useState<'guide' | 'sandbox' | 'events'>('guide');
  const [guideClient, setGuideClient] = useState<'iphone' | 'gmail' | 'macrodroid' | 'json'>('iphone');
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [pendingConfirms, setPendingConfirms] = useState<InboundEventRecord[]>([]);
  const [events, setEvents] = useState<InboundEventRecord[]>([]);
  const [eventsLoading, setEventsLoading] = useState(false);
  const [eventChannelFilter, setEventChannelFilter] = useState('');
  const [eventStatusFilter, setEventStatusFilter] = useState('');

  const [showApiKey, setShowApiKey] = useState(false);
  const [showHmac, setShowHmac] = useState(false);

  // Friendly Sandbox state: plain notification text first!
  const [simMode, setSimMode] = useState<'text' | 'email' | 'json'>('text');
  const [activeSample, setActiveSample] = useState<string>('iphoneBatch');
  const [simPlainText, setSimPlainText] = useState<string>(TEXT_SAMPLES.iphoneBatch.text);
  const [simFrom, setSimFrom] = useState('no-reply@cake.vn');
  const [simSubject, setSimSubject] = useState('[CAKE] Thông báo giao dịch thành công');
  const [simEmailBody, setSimEmailBody] = useState(
    `<table>\n  <tr><td>Tài khoản nhận</td><td>0901234567 - Tài khoản thanh toán</td></tr>\n  <tr><td>Tên người chuyển</td><td>NGUYEN VAN A</td></tr>\n  <tr><td>Mã giao dịch</td><td>499881122</td></tr>\n  <tr><td>Số tiền</td><td>+180.000 đ</td></tr>\n  <tr><td>Nội dung giao dịch</td><td>DH9012 thanh toan don hang</td></tr>\n</table>`,
  );
  const [simWebhookJson, setSimWebhookJson] = useState(JSON.stringify(SEPAY_SAMPLE, null, 2));
  const [simResult, setSimResult] = useState<SimulateResultPayload | null>(null);
  const [simRunning, setSimRunning] = useState(false);

  const { notify } = useToast();
  const origin =
    typeof window !== 'undefined' ? window.location.origin : 'https://your-worker.workers.dev';

  const loadMeta = useCallback(async () => {
    try {
      const [settingsRes, confirmRes] = await Promise.all([
        api.getSettings(),
        api.listInboundEvents({ status: 'forward_confirmation', limit: 10 }),
      ]);
      setSettings(settingsRes.data);
      setPendingConfirms(confirmRes.data);
    } catch {
      // non-fatal
    }
  }, []);

  const loadEvents = useCallback(async () => {
    setEventsLoading(true);
    try {
      const res = await api.listInboundEvents({
        channel: eventChannelFilter || undefined,
        status: eventStatusFilter || undefined,
        limit: 100,
      });
      setEvents(res.data);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Lỗi tải lịch sử tin nhận', 'error');
    } finally {
      setEventsLoading(false);
    }
  }, [eventChannelFilter, eventStatusFilter, notify]);

  useEffect(() => {
    void loadMeta();
  }, [loadMeta, refreshTrigger]);

  useEffect(() => {
    if (subTab === 'events') void loadEvents();
  }, [subTab, loadEvents, refreshTrigger]);

  const handleDismissConfirm = async (id: number) => {
    try {
      await api.dismissInboundEvent(id);
      notify('Đã ẩn thông báo xác nhận Gmail');
      void loadMeta();
      if (subTab === 'events') void loadEvents();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Lỗi cập nhật trạng thái', 'error');
    }
  };

  const runSimulate = async (commit: boolean) => {
    setSimRunning(true);
    setSimResult(null);
    try {
      if (simMode === 'text') {
        const res = await api.simulateJson({
          mode: 'webhook',
          commit,
          webhook_payload: {
            title: 'Kiểm tra trực tiếp',
            message: simPlainText,
          },
        });
        setSimResult(res.data as SimulateResultPayload);
      } else if (simMode === 'json') {
        const parsedJson = JSON.parse(simWebhookJson) as Record<string, unknown>;
        const res = await api.simulateJson({
          mode: 'webhook',
          commit,
          webhook_payload: parsedJson,
        });
        setSimResult(res.data as SimulateResultPayload);
      } else {
        const isHtml = /<[a-z][\s\S]*>/i.test(simEmailBody);
        const res = await api.simulateJson({
          mode: 'email',
          commit,
          from: simFrom,
          subject: simSubject,
          text: isHtml ? undefined : simEmailBody,
          html: isHtml ? simEmailBody : undefined,
        });
        setSimResult(res.data as SimulateResultPayload);
      }

      if (commit) {
        notify('Đã lưu giao dịch vào sổ & kích hoạt bắn đơn tự động');
        onTransactionCreated();
      } else {
        notify('Đã tách thử nội dung thành công');
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Không thể phân tích (kiểm tra cú pháp JSON)', 'error');
    } finally {
      setSimRunning(false);
    }
  };

  const handleEmlUpload = async (e: React.ChangeEvent<HTMLInputElement>, commit: boolean) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setSimRunning(true);
    try {
      const buf = await file.arrayBuffer();
      const res = await api.simulateRawEml(buf, commit);
      setSimResult(res.data as SimulateResultPayload);
      notify(commit ? `Đã lưu giao dịch từ file ${file.name}` : `Đã tách thử file ${file.name}`);
      if (commit) onTransactionCreated();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Lỗi đọc file .eml', 'error');
    } finally {
      setSimRunning(false);
      e.target.value = '';
    }
  };

  const webhookEndpoint = `${origin}/api/ingest/webhook`;
  const emailHttpEndpoint = `${origin}/api/ingest/email`;
  const apiKey = settings?.ingest_api_key || '<INGEST_API_KEY>';
  const hmacSecret = settings?.ingest_hmac_secret || '';

  const maskedKey = settings?.ingest_api_key
    ? showApiKey
      ? settings.ingest_api_key
      : `${settings.ingest_api_key.slice(0, 8)}••••••••••••••••`
    : 'Đang tải...';

  const maskedHmac = hmacSecret
    ? showHmac
      ? hmacSecret
      : `${hmacSecret.slice(0, 8)}••••••••••••••••`
    : 'Đang tải...';

  const buildCurlSms = (keyVal: string) => `curl -X POST "${webhookEndpoint}" \\
  -H "Content-Type: application/json" \\
  -H "X-Api-Key: ${keyVal}" \\
  -d '{"title":"iPhone","message":"Agribank: 20:59 26/11/2026 Tài khoản 1900123456789: +20,000VND. Nội dung giao dịch: DH1024 chuyen tien. Số dư cuối: 76,056VND"}'`;

  const buildCurlIphonePlain = (keyVal: string) => `curl -X POST "${webhookEndpoint}" \\
  -H "Content-Type: text/plain; charset=utf-8" \\
  -H "X-Api-Key: ${keyVal}" \\
  --data-raw "(TPBank): 26/11/26;21:00TK: xxxx4567890PS:+20.000VNDSD: 83.049VNDND: DH1024 chuyen tienSO GD: 667ITC1260000011"`;

  const curlSmsExample = buildCurlSms(apiKey);
  const curlIphoneExample = buildCurlIphonePlain(apiKey);
  const curlIphoneDisplay = buildCurlIphonePlain(settings?.ingest_api_key ? maskedKey : apiKey);

  const jsonBodyExample = JSON.stringify(
    {
      title: 'iPhone',
      message:
        'Agribank: 20:59 26/11/2026 Tài khoản 1900123456789: +20,000VND. Nội dung giao dịch: DH1024 chuyen tien. Số dư cuối: 76,056VND',
    },
    null,
    2,
  );

  const jsonResponseExample = JSON.stringify(
    {
      success: true,
      status: 'processed',
      message: 'Đã xử lý cụm 2 thông báo (2 mới, 0 trùng lặp)',
      duplicate: false,
      batch_count: 2,
      processed_count: 2,
      duplicate_count: 0,
    },
    null,
    2,
  );

  const macroNotifBody = 'title={not_app_name}&body={notification}';
  const macroSmsBody = 'sender={sms_number}&message={sms_message}';

  const emlDryInputRef = useRef<HTMLInputElement>(null);
  const emlPersistInputRef = useRef<HTMLInputElement>(null);

  const parsedItemsList: ParsedTransactionResult[] = (() => {
    if (!simResult) return [];
    if (simResult.batch_parsed && simResult.batch_parsed.length > 0) return simResult.batch_parsed;
    if (simResult.results && simResult.results.length > 0) {
      return simResult.results.map((r) => r.parsed).filter((p): p is ParsedTransactionResult => Boolean(p));
    }
    return simResult.parsed ? [simResult.parsed] : [];
  })();

  const activeAllowedSenders =
    settings?.allowed_email_senders && settings.allowed_email_senders.length > 0
      ? settings.allowed_email_senders
      : [...DEFAULT_AUTHORIZED_EMAIL_SENDERS];
  const gmailFilterQuery = `from:(${activeAllowedSenders.join(' OR ')})`;

  return (
    <div>
      <header className="page-header">
        <div>
          <h1>Nguồn nhận thông báo</h1>
          <p>
            Kết nối thông báo từ Phím tắt iPhone, Gmail hoặc Android vào sổ thu chi tự động của bạn.
          </p>
        </div>
        <div className="segmented" role="tablist" aria-label="Các mục nguồn nhận">
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'guide'}
            className={subTab === 'guide' ? 'is-active' : ''}
            onClick={() => setSubTab('guide')}
          >
            Hướng dẫn kết nối
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'sandbox'}
            className={subTab === 'sandbox' ? 'is-active' : ''}
            onClick={() => setSubTab('sandbox')}
          >
            Dán thử thông báo
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'events'}
            className={subTab === 'events' ? 'is-active' : ''}
            onClick={() => setSubTab('events')}
          >
            Nhật ký tin đến
          </button>
        </div>
      </header>

      {/* Active Gmail Forwarding Verification Banner */}
      {pendingConfirms.map((ev) => {
        let meta: { confirmationCode?: string; confirmationLink?: string; requestedBy?: string } = {};
        try {
          meta = JSON.parse(ev.payload_json || '{}');
        } catch {
          // ignore
        }
        return (
          <div key={ev.id} className="notice notice-warning">
            <div style={{ display: 'flex', gap: 11, alignItems: 'flex-start' }}>
              <MailCheck size={20} style={{ flexShrink: 0, marginTop: 2 }} aria-hidden="true" />
              <div>
                <div style={{ fontWeight: 700, fontSize: '14px' }}>
                  Cần xác nhận chuyển tiếp Gmail tự động
                  {meta.requestedBy ? ` từ ${meta.requestedBy}` : ''}
                </div>
                <div
                  style={{
                    fontSize: '13px',
                    marginTop: 5,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    flexWrap: 'wrap',
                  }}
                >
                  {meta.confirmationCode && (
                    <>
                      <span>Mã xác nhận Gmail:</span>
                      <CopyChip value={meta.confirmationCode} label="mã xác nhận Gmail" />
                    </>
                  )}
                  {isTrustedGoogleConfirmUrl(meta.confirmationLink) && (
                    <a
                      href={meta.confirmationLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      style={{ fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 4 }}
                    >
                      <span>Mở liên kết xác nhận Google</span>
                      <ExternalLink size={13} aria-hidden="true" />
                    </a>
                  )}
                </div>
              </div>
            </div>
            <button type="button" className="btn btn-sm" onClick={() => void handleDismissConfirm(ev.id)}>
              <Check size={14} aria-hidden="true" />
              <span>Đã xác nhận</span>
            </button>
          </div>
        );
      })}

      {subTab === 'guide' && (
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2>Chọn cách nhận thông báo phù hợp với bạn</h2>
              <p className="panel-sub">
                Bấm chọn thiết bị bạn đang dùng để xem đúng từng ô cần điền (URL, Khóa bảo mật và Nội dung).
              </p>
            </div>
            <div className="segmented" role="tablist" aria-label="Chọn thiết bị kết nối">
              <button
                type="button"
                role="tab"
                aria-selected={guideClient === 'iphone'}
                className={guideClient === 'iphone' ? 'is-active' : ''}
                onClick={() => setGuideClient('iphone')}
              >
                Phím tắt iPhone
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={guideClient === 'gmail'}
                className={guideClient === 'gmail' ? 'is-active' : ''}
                onClick={() => setGuideClient('gmail')}
              >
                Tự động qua Gmail
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={guideClient === 'macrodroid'}
                className={guideClient === 'macrodroid' ? 'is-active' : ''}
                onClick={() => setGuideClient('macrodroid')}
              >
                Android MacroDroid
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={guideClient === 'json'}
                className={guideClient === 'json' ? 'is-active' : ''}
                onClick={() => setGuideClient('json')}
              >
                JSON / API / SePay
              </button>
            </div>
          </div>

          <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
            {/* Shared URL & Key Box for Webhook Clients */}
            {guideClient !== 'gmail' && (
              <div className="flat-well" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span className="badge badge-brand mono">POST</span>
                    <strong style={{ fontSize: '14px', color: 'var(--ink-primary)' }}>
                      Địa chỉ URL &amp; Mã khoá bảo mật của riêng bạn (bấm Chép để dán)
                    </strong>
                  </div>
                </div>

                <div className="form-grid">
                  <div className="field">
                    <span className="field-label">1. Đường dẫn URL nhận thông báo</span>
                    <div className="copy-row">
                      <input readOnly className="input mono" value={webhookEndpoint} aria-label="Webhook URL" />
                      <CopyButton value={webhookEndpoint} label="URL nhận thông báo" text="Chép URL" />
                    </div>
                  </div>

                  <div className="field">
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <span className="field-label">2. Khoá bảo mật Header: X-Api-Key</span>
                      <CopyChip value="X-Api-Key" label="tên khóa X-Api-Key" />
                    </div>
                    <div className="copy-row">
                      <div className="input-with-action" style={{ flex: 1 }}>
                        <input
                          readOnly
                          className="input mono"
                          style={{ paddingRight: 34 }}
                          value={maskedKey}
                          aria-label="Mã X-Api-Key"
                        />
                        <button
                          type="button"
                          className="input-trailing-btn"
                          onClick={() => setShowApiKey((v) => !v)}
                          aria-label={showApiKey ? 'Ẩn mã khóa' : 'Hiện mã khóa'}
                        >
                          {showApiKey ? <EyeOff size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />}
                        </button>
                      </div>
                      <CopyButton value={settings?.ingest_api_key || ''} label="mã X-Api-Key" text="Chép mã" />
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Tab 1: iPhone Shortcuts */}
            {guideClient === 'iphone' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <Smartphone size={17} style={{ color: 'var(--brand-ink)', flexShrink: 0 }} aria-hidden="true" />
                    <strong style={{ fontSize: '14.5px', color: 'var(--ink-primary)' }}>
                      Điền vào mục &ldquo;Lấy nội dung của URL&rdquo; trên ứng dụng Phím tắt (iPhone)
                    </strong>
                  </div>
                  <span className="badge badge-success">Tự tách gộp nhiều thông báo &amp; chống trùng</span>
                </div>

                <div className="notice notice-info" style={{ marginBottom: 0 }}>
                  <div style={{ fontSize: '13px', lineHeight: 1.55 }}>
                    <strong>Lưu ý để chạy mượt nhất trên iPhone:</strong> Chọn phần Nội dung yêu cầu là{' '}
                    <strong>Biểu mẫu (Form)</strong> như bảng dưới đây. Trước bước gửi URL, bạn có thể bọc thêm lệnh{' '}
                    <em>&ldquo;Nếu [Văn bản thông báo] có bất kỳ giá trị nào&rdquo;</em> để điện thoại không gửi gói tin trống khi màn hình không có thông báo.
                  </div>
                </div>

                <div className="table-wrap" style={{ border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-md)' }}>
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Mục trên Phím tắt iPhone</th>
                        <th>Kiểu mục</th>
                        <th>Khóa (Key) nhập vào</th>
                        <th>Giá trị (Value) điền vào</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        <td><strong>URL</strong></td>
                        <td>Đường dẫn</td>
                        <td><span style={{ color: 'var(--ink-muted)' }}>—</span></td>
                        <td><CopyChip value={webhookEndpoint} label="URL nhận thông báo" /></td>
                      </tr>
                      <tr>
                        <td><strong>Phương thức</strong></td>
                        <td>Chọn sẵn</td>
                        <td><span style={{ color: 'var(--ink-muted)' }}>—</span></td>
                        <td><span className="badge badge-brand mono">POST</span></td>
                      </tr>
                      <tr>
                        <td><strong>Tiêu đề (Headers)</strong></td>
                        <td>Văn bản</td>
                        <td><CopyChip value="X-Api-Key" label="tên X-Api-Key" /></td>
                        <td>Dán <strong>mã X-Api-Key</strong> đã chép ở ô số 2 phía trên</td>
                      </tr>
                      <tr>
                        <td><strong>Nội dung yêu cầu → Biểu mẫu</strong></td>
                        <td>Văn bản</td>
                        <td><CopyChip value="message" label="khóa message" /></td>
                        <td>
                          Chọn biến <strong>Văn bản thông báo</strong> / <strong>Đầu vào phím tắt</strong>{' '}
                          <span style={{ color: 'var(--ink-muted)' }}>(cũng chấp nhận tên khóa <code className="mono">body</code>)</span>
                        </td>
                      </tr>
                      <tr>
                        <td><strong>Nội dung yêu cầu → Biểu mẫu</strong></td>
                        <td>Văn bản</td>
                        <td><CopyChip value="title" label="khóa title" /></td>
                        <td>
                          Gõ <code className="mono">iPhone</code>{' '}
                          <span style={{ color: 'var(--ink-muted)' }}>(tuỳ chọn — bỏ trống vẫn tự nhận đúng Agribank, TPBank, VCB...)</span>
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                <details className="raw-details">
                  <summary>
                    <span>Cách thay thế: Gửi văn bản thô trực tiếp (Content-Type: text/plain)</span>
                  </summary>
                  <div className="raw-details-body" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <span style={{ fontSize: '13px', color: 'var(--ink-secondary)' }}>
                      Nếu trong Phím tắt bạn chọn Nội dung yêu cầu là <strong>Tệp (File)</strong> thay vì Biểu mẫu, chỉ cần thêm tiêu đề <code className="mono">Content-Type: text/plain; charset=utf-8</code> và truyền thẳng biến Văn bản vào:
                    </span>
                    <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                      <CopyButton value={curlIphoneExample} label="cURL text/plain" text="Chép cURL mẫu" size="sm" />
                    </div>
                    <pre className="code-block">{curlIphoneDisplay}</pre>
                  </div>
                </details>
              </div>
            )}

            {/* Tab 2: Gmail Auto-Forwarding */}
            {guideClient === 'gmail' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <div className="notice notice-info" style={{ marginBottom: 0 }}>
                  <div style={{ display: 'flex', gap: 9, alignItems: 'flex-start' }}>
                    <MailCheck size={17} style={{ flexShrink: 0, marginTop: 2 }} aria-hidden="true" />
                    <div style={{ fontSize: '13px', lineHeight: 1.55 }}>
                      <strong>Ưu điểm khi dùng Email ngân hàng (Cake, ACB, Timo, VCB...):</strong> Hoạt động hoàn toàn tự động 24/7 trên mây kể cả khi điện thoại tắt máy hoặc hết pin. Mã xác nhận của Gmail sẽ tự động hiện ngay trên đầu trang này để bạn bấm duyệt. Thư đã gửi vào được đọc lại trong <strong>Hộp thư đến</strong>.
                    </div>
                  </div>
                </div>

                <ol
                  style={{
                    margin: 0,
                    paddingLeft: 20,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10,
                    fontSize: '13.5px',
                    color: 'var(--ink-secondary)',
                    lineHeight: 1.6,
                  }}
                >
                  <li>
                    Mở <strong>Cloudflare Dashboard</strong> → chọn tên miền của bạn → <strong>Email</strong> →{' '}
                    <strong>Email Routing</strong> → tab <strong>Routing Rules</strong>.
                  </li>
                  <li>
                    Bấm <strong>Create address</strong> → đặt một địa chỉ nhận riêng (ví dụ{' '}
                    <code className="mono">pay@tenmien-cua-ban.com</code>) → chọn Action{' '}
                    <strong>Send to a Worker</strong> → chọn <strong>pay-personal</strong>.
                  </li>
                  <li>
                    Mở <strong>Gmail cá nhân</strong> trên máy tính → <em>Cài đặt → Chuyển tiếp và POP/IMAP</em> → bấm{' '}
                    <strong>Thêm địa chỉ chuyển tiếp</strong> → nhập địa chỉ vừa tạo rồi quay lại trang này lấy mã xác nhận Google.{' '}
                    <strong>Không bật chuyển tiếp toàn bộ hộp thư</strong> (giữ tắt mục chuyển tiếp chung để tránh lộ thư cá nhân).
                  </li>
                  <li>
                    Vào <em>Cài đặt Gmail → Bộ lọc và địa chỉ bị chặn → Tạo bộ lọc mới</em>, dán chuỗi sau vào ô <strong>Từ (From)</strong> rồi chọn hành động <strong>Chuyển tiếp đến</strong> địa chỉ Cloudflare ở bước 2:{' '}
                    <CopyChip
                      value={gmailFilterQuery}
                      displayValue={`from:(${activeAllowedSenders.slice(0, 3).join(' OR ')}${activeAllowedSenders.length > 3 ? ` ... +${activeAllowedSenders.length - 3}` : ''})`}
                      label="bộ lọc Gmail theo danh sách ngân hàng"
                      className="code-chip-neutral"
                    />
                  </li>
                </ol>

                <div className="flat-well" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <strong style={{ fontSize: '13.5px', color: 'var(--ink-primary)' }}>
                        Danh sách Email ngân hàng đang cho phép xử lý ({activeAllowedSenders.length})
                      </strong>
                      <span className={settings?.strict_email_whitelist === false ? 'badge badge-warning' : 'badge badge-success'}>
                        {settings?.strict_email_whitelist === false ? 'Đang tắt lọc chặt' : 'Đang bật lọc chặt'}
                      </span>
                    </div>
                    {onNavigate && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => onNavigate('settings')}
                      >
                        <span>Thêm / sửa danh sách Email</span>
                        <ArrowRight size={13} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {activeAllowedSenders.map((addr) => (
                      <span key={addr} className="badge badge-neutral mono">
                        {addr}
                      </span>
                    ))}
                  </div>
                  <span style={{ fontSize: '12.5px', color: 'var(--ink-muted)', lineHeight: 1.5 }}>
                    Mọi email gửi từ địa chỉ ngoài danh sách trên hoặc sai xác thực SPF/DKIM/DMARC sẽ tự động bị bỏ qua/chặn. Nếu ngân hàng của bạn dùng địa chỉ khác, hãy bấm nút trên để thêm vào trong phần <strong>Cài đặt</strong> — bộ lọc Gmail mẫu sẽ tự cập nhật theo.
                  </span>
                </div>

                <hr className="section-divider" />

                <div className="field">
                  <span className="field-label">
                    Tuỳ chọn nâng cao: Đường dẫn đẩy Email qua Google Apps Script (dùng cùng mã X-Api-Key)
                  </span>
                  <div className="copy-row">
                    <input readOnly className="input mono" value={emailHttpEndpoint} aria-label="Email HTTP Endpoint" />
                    <CopyButton value={emailHttpEndpoint} label="URL nhận Email HTTP" text="Chép URL" />
                  </div>
                </div>
              </div>
            )}

            {/* Tab 3: Android MacroDroid */}
            {guideClient === 'macrodroid' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <div>
                  <strong style={{ fontSize: '14.5px', color: 'var(--ink-primary)' }}>
                    Cài đặt ứng dụng MacroDroid trên điện thoại Android
                  </strong>
                  <p className="panel-sub">
                    Tạo Macro mới → <strong>Triggers</strong>: chọn <em>Notification Received</em> (chọn app ngân hàng) → <strong>Actions</strong>: chọn <em>HTTP Request</em> và điền đúng bảng sau:
                  </p>
                </div>

                <div className="table-wrap" style={{ border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-md)' }}>
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Tab trong MacroDroid</th>
                        <th>Mục cấu hình</th>
                        <th>Giá trị điền vào</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        <td><strong>Request Settings</strong></td>
                        <td>Method &amp; URL</td>
                        <td>
                          <span className="badge badge-brand mono" style={{ marginRight: 8 }}>POST</span>
                          <CopyChip value={webhookEndpoint} label="URL MacroDroid" />
                        </td>
                      </tr>
                      <tr>
                        <td><strong>Header Params</strong></td>
                        <td>Header Name / Value</td>
                        <td>
                          <CopyChip value="X-Api-Key" label="Header X-Api-Key" /> = mã X-Api-Key ở ô số 2
                        </td>
                      </tr>
                      <tr>
                        <td><strong>Content Body</strong></td>
                        <td>Content Type</td>
                        <td><CopyChip value="application/x-www-form-urlencoded" label="Content-Type" /></td>
                      </tr>
                      <tr>
                        <td><strong>Content Body (Đọc thông báo App)</strong></td>
                        <td>Text Body</td>
                        <td><CopyChip value={macroNotifBody} label="chuỗi body thông báo MacroDroid" /></td>
                      </tr>
                      <tr>
                        <td><strong>Content Body (Đọc tin nhắn SMS)</strong></td>
                        <td>Text Body</td>
                        <td><CopyChip value={macroSmsBody} label="chuỗi body SMS MacroDroid" /></td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Tab 4: JSON / Custom API / SePay */}
            {guideClient === 'json' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <Terminal size={17} style={{ color: 'var(--brand-ink)', flexShrink: 0 }} aria-hidden="true" />
                    <strong style={{ fontSize: '14.5px', color: 'var(--ink-primary)' }}>
                      Gửi gói tin JSON trực tiếp (<code className="mono">Content-Type: application/json</code>)
                    </strong>
                  </div>
                </div>

                <div className="table-wrap" style={{ border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-md)' }}>
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Tên trường</th>
                        <th>Tên thay thế được hỗ trợ</th>
                        <th>Bắt buộc</th>
                        <th>Ý nghĩa</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        <td><CopyChip value="message" label="trường message" /></td>
                        <td className="mono" style={{ fontSize: '12.5px', color: 'var(--ink-secondary)' }}>body, text, content, description</td>
                        <td><span className="badge badge-success">Bắt buộc</span></td>
                        <td>Nội dung thông báo ngân hàng / SMS (1 tin lẻ hoặc nhiều tin gộp chung).</td>
                      </tr>
                      <tr>
                        <td><CopyChip value="sender" label="trường sender" /></td>
                        <td className="mono" style={{ fontSize: '12.5px', color: 'var(--ink-secondary)' }}>title, appName, bank, from</td>
                        <td><span className="badge badge-neutral">Tuỳ chọn</span></td>
                        <td>Tên ngân hàng hoặc thiết bị gửi.</td>
                      </tr>
                      <tr>
                        <td><CopyChip value="event_id" label="trường event_id" /></td>
                        <td className="mono" style={{ fontSize: '12.5px', color: 'var(--ink-secondary)' }}>reference_code, transaction_id</td>
                        <td><span className="badge badge-neutral">Tuỳ chọn</span></td>
                        <td>Mã định danh chống trùng riêng (nếu bỏ trống hệ thống tự sinh).</td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                <div className="form-grid">
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                      <span className="field-label">Mẫu JSON gửi lên</span>
                      <CopyButton value={jsonBodyExample} label="JSON Body mẫu" text="Chép JSON" size="sm" variant="ghost" />
                    </div>
                    <pre className="code-block">{jsonBodyExample}</pre>
                  </div>
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                      <span className="field-label">Kết quả JSON phản hồi (HTTP 200)</span>
                      <CopyButton value={curlSmsExample} label="lệnh cURL JSON" text="Chép cURL" size="sm" variant="ghost" />
                    </div>
                    <pre className="code-block">{jsonResponseExample}</pre>
                  </div>
                </div>

                <details className="raw-details">
                  <summary>
                    <span>Xem khoá ký chữ ký HMAC-SHA256 (X-Webhook-Signature — dành cho server đối tác)</span>
                  </summary>
                  <div className="raw-details-body">
                    <div className="copy-row" style={{ marginTop: 4 }}>
                      <div className="input-with-action" style={{ flex: 1 }}>
                        <input
                          readOnly
                          className="input mono"
                          style={{ paddingRight: 34 }}
                          value={maskedHmac}
                          aria-label="HMAC Secret"
                        />
                        <button
                          type="button"
                          className="input-trailing-btn"
                          onClick={() => setShowHmac((v) => !v)}
                          aria-label={showHmac ? 'Ẩn HMAC Secret' : 'Hiện HMAC Secret'}
                        >
                          {showHmac ? <EyeOff size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />}
                        </button>
                      </div>
                      <CopyButton value={hmacSecret} label="HMAC Secret" text="Chép Secret" />
                    </div>
                  </div>
                </details>
              </div>
            )}

            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                paddingTop: 12,
                borderTop: '1px solid var(--border-subtle)',
                flexWrap: 'wrap',
              }}
            >
              <span style={{ fontSize: '13px', color: 'var(--ink-muted)' }}>
                Bạn muốn dán thử một tin nhắn ngân hàng trên điện thoại xem máy hiểu chính xác chưa?
              </span>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() => {
                  setSimMode('text');
                  setSimResult(null);
                  setSubTab('sandbox');
                }}
              >
                <Play size={13} aria-hidden="true" />
                <span>Dán thử thông báo ngay</span>
                <ArrowRight size={13} aria-hidden="true" />
              </button>
            </div>
          </div>
        </section>
      )}

      {/* Sub-tab 2: Friendly Plain-Text Notification Tester */}
      {subTab === 'sandbox' && (
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2>Dán thử thông báo ngân hàng</h2>
              <p className="panel-sub">
                Sao chép bất kỳ thông báo biến động nào từ điện thoại dán vào ô bên dưới để xem kết quả tách số tiền, ngân hàng và mã đơn.
              </p>
            </div>

            <div className="segmented" role="group" aria-label="Loại dữ liệu kiểm tra">
              <button
                type="button"
                aria-pressed={simMode === 'text'}
                className={simMode === 'text' ? 'is-active' : ''}
                onClick={() => {
                  setSimMode('text');
                  setSimResult(null);
                }}
              >
                Dán tin nhắn / thông báo
              </button>
              <button
                type="button"
                aria-pressed={simMode === 'email'}
                className={simMode === 'email' ? 'is-active' : ''}
                onClick={() => {
                  setSimMode('email');
                  setSimResult(null);
                }}
              >
                Email / File .eml
              </button>
              <button
                type="button"
                aria-pressed={simMode === 'json'}
                className={simMode === 'json' ? 'is-active' : ''}
                onClick={() => {
                  setSimMode('json');
                  setSimResult(null);
                }}
              >
                JSON nâng cao
              </button>
            </div>
          </div>

          <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            {simMode === 'text' && (
              <>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                  <span className="field-label">Chọn nhanh mẫu thử hoặc tự dán nội dung của bạn:</span>
                  <div className="chip-group" role="group" aria-label="Mẫu thông báo ngân hàng">
                    {(Object.entries(TEXT_SAMPLES) as Array<[keyof typeof TEXT_SAMPLES, { label: string; text: string }]>).map(
                      ([key, sample]) => (
                        <button
                          key={key}
                          type="button"
                          className={`filter-chip${activeSample === key ? ' is-active' : ''}`}
                          onClick={() => {
                            setActiveSample(key);
                            setSimPlainText(sample.text);
                            setSimResult(null);
                          }}
                        >
                          {sample.label}
                        </button>
                      ),
                    )}
                  </div>
                </div>

                <label className="field">
                  <span className="field-label">Nội dung thông báo (hỗ trợ dán 1 tin lẻ hoặc nhiều thông báo dính liền)</span>
                  <textarea
                    className="textarea mono"
                    rows={5}
                    placeholder="Dán nội dung thông báo Agribank, TPBank, VCB, MBBank, ACB..."
                    value={simPlainText}
                    onChange={(e) => setSimPlainText(e.target.value)}
                  />
                </label>
              </>
            )}

            {simMode === 'email' && (
              <>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span className="field-label">Nhập nội dung thư hoặc tải file .eml gốc từ máy tính:</span>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <input
                      ref={emlDryInputRef}
                      type="file"
                      accept=".eml,message/rfc822"
                      className="sr-only"
                      tabIndex={-1}
                      aria-hidden="true"
                      onChange={(e) => void handleEmlUpload(e, false)}
                    />
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={simRunning}
                      onClick={() => emlDryInputRef.current?.click()}
                    >
                      <Upload size={13} aria-hidden="true" />
                      <span>Xem thử file .eml</span>
                    </button>
                    <input
                      ref={emlPersistInputRef}
                      type="file"
                      accept=".eml,message/rfc822"
                      className="sr-only"
                      tabIndex={-1}
                      aria-hidden="true"
                      onChange={(e) => void handleEmlUpload(e, true)}
                    />
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={simRunning}
                      onClick={() => emlPersistInputRef.current?.click()}
                    >
                      <Upload size={13} aria-hidden="true" />
                      <span>Nạp .eml &amp; Lưu sổ</span>
                    </button>
                  </div>
                </div>

                <div className="form-grid">
                  <label className="field">
                    <span className="field-label">Địa chỉ người gửi (From)</span>
                    <input
                      className="input mono"
                      value={simFrom}
                      onChange={(e) => setSimFrom(e.target.value)}
                    />
                  </label>
                  <label className="field">
                    <span className="field-label">Tiêu đề Email (Subject)</span>
                    <input
                      className="input"
                      value={simSubject}
                      onChange={(e) => setSimSubject(e.target.value)}
                    />
                  </label>
                </div>
                <label className="field">
                  <span className="field-label">Nội dung Email (văn bản hoặc HTML)</span>
                  <textarea
                    className="textarea mono"
                    rows={6}
                    value={simEmailBody}
                    onChange={(e) => setSimEmailBody(e.target.value)}
                  />
                </label>
              </>
            )}

            {simMode === 'json' && (
              <label className="field">
                <span className="field-label">Gói tin JSON (chuẩn SePay, Nested JSON hoặc Custom JSON)</span>
                <textarea
                  className="textarea mono"
                  rows={8}
                  value={simWebhookJson}
                  onChange={(e) => setSimWebhookJson(e.target.value)}
                />
              </label>
            )}

            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn"
                disabled={simRunning}
                onClick={() => void runSimulate(false)}
              >
                <Play size={14} aria-hidden="true" />
                <span>{simRunning ? 'Đang tách thử...' : 'Xem kết quả tách (Không lưu)'}</span>
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={simRunning}
                onClick={() => void runSimulate(true)}
              >
                <Send size={14} aria-hidden="true" />
                <span>Lưu thật vào sổ &amp; Bắn đơn</span>
              </button>
            </div>

            {/* Visual Breakdown of All Parsed Items */}
            {simResult && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                {parsedItemsList.map((item, idx) => (
                  <div key={idx} className="parser-result-box">
                    <div className="parser-result-head">
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <strong style={{ fontSize: '13.5px' }}>
                          {parsedItemsList.length > 1
                            ? `Giao dịch tách được #${idx + 1}/${parsedItemsList.length}`
                            : 'Kết quả bóc tách'}
                        </strong>
                        <StatusBadge status={item.is_transaction ? simResult.status : 'skipped'} />
                        {idx === 0 && simResult.transaction && (
                          <span className="badge badge-success mono">Đã lưu GD #{simResult.transaction.id}</span>
                        )}
                      </div>
                      {idx === 0 && simResult.message && (
                        <span style={{ fontSize: '12.5px', color: 'var(--ink-muted)' }}>{simResult.message}</span>
                      )}
                    </div>

                    <div className="parser-grid">
                      <div className="parser-cell">
                        <span className="parser-cell-label">Ngân hàng</span>
                        <div className="parser-cell-val">
                          <BankBadge code={item.bank_code} name={item.bank_name} />
                        </div>
                      </div>

                      <div className="parser-cell">
                        <span className="parser-cell-label">Số tiền &amp; Chiều giao dịch</span>
                        <div
                          className={`parser-cell-val ${item.transaction_type === 'debit' ? 'amount-debit' : 'amount-credit'}`}
                          style={{ fontSize: '16px' }}
                        >
                          {item.transaction_type === 'debit' ? '-' : '+'}
                          {formatVND(item.amount)}
                        </div>
                      </div>

                      <div className="parser-cell">
                        <span className="parser-cell-label">Mã đơn hàng</span>
                        <div className="parser-cell-val">
                          {item.order_id ? (
                            <CopyChip value={item.order_id} label="mã đơn" />
                          ) : (
                            <span style={{ color: 'var(--ink-muted)', fontSize: '12.5px' }}>
                              Không có mã đơn
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="parser-cell">
                        <span className="parser-cell-label">Số tài khoản</span>
                        <div className="parser-cell-val mono">{item.account_number || '—'}</div>
                      </div>

                      <div className="parser-cell">
                        <span className="parser-cell-label">Mã giao dịch ngân hàng</span>
                        <div className="parser-cell-val mono">{item.reference_code || '—'}</div>
                      </div>

                      <div className="parser-cell">
                        <span className="parser-cell-label">Số dư cuối</span>
                        <div className="parser-cell-val mono">
                          {item.balance_after !== null && item.balance_after !== undefined
                            ? formatVND(item.balance_after)
                            : item.sender_name || '—'}
                        </div>
                      </div>
                    </div>

                    <div
                      style={{
                        padding: '10px 14px',
                        borderTop: '1px solid var(--border-subtle)',
                        background: 'var(--bg-surface)',
                        fontSize: '13px',
                      }}
                    >
                      <span style={{ color: 'var(--ink-muted)', marginRight: 8 }}>Nội dung sạch:</span>
                      <span className="mono">{item.description || '—'}</span>
                    </div>
                  </div>
                ))}

                <details className="raw-details">
                  <summary>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <FileCode2 size={14} aria-hidden="true" />
                      <span>Xem dữ liệu JSON chi tiết từ máy chủ</span>
                    </span>
                  </summary>
                  <div className="raw-details-body">
                    <pre className="code-block">{JSON.stringify(simResult, null, 2)}</pre>
                  </div>
                </details>
              </div>
            )}
          </div>
        </section>
      )}

      {/* Sub-tab 3: Inbound Audit Log */}
      {subTab === 'events' && (
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2>Nhật ký tin nhận vào</h2>
              <p className="panel-sub">Mọi thông báo từ điện thoại và Email đi vào cổng nhận đều được ghi lại tại đây để bạn tiện kiểm tra.</p>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <select
                className="select"
                style={{ width: 146, height: 34, fontSize: '12.5px', padding: '4px 8px' }}
                aria-label="Lọc kênh nhận"
                value={eventChannelFilter}
                onChange={(e) => setEventChannelFilter(e.target.value)}
              >
                <option value="">Mọi nguồn</option>
                <option value="webhook">Điện thoại / Webhook</option>
                <option value="email">Email ngân hàng</option>
              </select>

              <select
                className="select"
                style={{ width: 162, height: 34, fontSize: '12.5px', padding: '4px 8px' }}
                aria-label="Lọc trạng thái xử lý"
                value={eventStatusFilter}
                onChange={(e) => setEventStatusFilter(e.target.value)}
              >
                <option value="">Mọi trạng thái</option>
                <option value="processed">Đã ghi sổ</option>
                <option value="duplicate">Trùng lặp</option>
                <option value="forward_confirmation">Xác nhận Gmail</option>
                <option value="rejected_spoof">Chặn giả mạo</option>
                <option value="skipped">Bỏ qua (tin rỗng / quảng cáo)</option>
              </select>

              {onOpenMail ? (
                <button type="button" className="btn btn-sm" onClick={() => onOpenMail()}>
                  <Mail size={13} aria-hidden="true" />
                  <span>Mở hộp thư</span>
                </button>
              ) : null}
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => void loadEvents()}
                disabled={eventsLoading}
              >
                <RefreshCw size={13} className={eventsLoading ? 'spin-icon' : ''} aria-hidden="true" />
                <span>Làm mới</span>
              </button>
            </div>
          </div>

          {eventsLoading && !events.length ? (
            <div style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div className="skeleton" style={{ height: 38 }} />
              <div className="skeleton" style={{ height: 38 }} />
              <div className="skeleton" style={{ height: 38 }} />
            </div>
          ) : !events.length ? (
            <div className="empty-state">
              <div className="empty-state-icon" aria-hidden="true">
                <Inbox size={20} />
              </div>
              <h3>Chưa có tin nhận nào khớp bộ lọc</h3>
              <p>Khi điện thoại hoặc Gmail đẩy thông báo vào, bản ghi gốc sẽ hiển thị ngay tại đây.</p>
            </div>
          ) : (
            <>
              <div className="mobile-tx-list">
                {events.map((ev) => {
                  const dt = formatShortDateTime(ev.received_at);
                  return (
                    <div key={ev.id} className="mobile-tx-item" style={{ cursor: 'default' }}>
                      <div className="mobile-tx-left">
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <span className={ev.channel === 'email' ? 'badge badge-brand' : 'badge badge-neutral'}>
                            {ev.channel === 'email' ? 'Email' : 'Điện thoại'}
                          </span>
                          <strong style={{ fontSize: '13px' }}>{ev.sender || '—'}</strong>
                        </div>
                        <div className="mobile-tx-desc">{ev.preview || friendlyEventExplanation(ev)}</div>
                        <div className="mobile-tx-meta mono">
                          <span>{dt.time} · {dt.date}</span>
                        </div>
                      </div>
                      <div className="mobile-tx-right">
                        <StatusBadge status={ev.status} />
                        {ev.transaction_id && (
                          <span className="badge badge-success mono">GD #{ev.transaction_id}</span>
                        )}
                        {ev.channel === 'email' && onOpenMail ? (
                          <button type="button" className="btn btn-sm" onClick={() => onOpenMail(ev.id)}>
                            Đọc thư
                          </button>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="table-wrap desktop-table-only">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Thời gian nhận</th>
                      <th>Nguồn</th>
                      <th>Thiết bị / Người gửi</th>
                      <th>Nội dung thông báo nhận được</th>
                      <th>Trạng thái</th>
                      <th>Kết quả</th>
                    </tr>
                  </thead>
                  <tbody>
                    {events.map((ev) => {
                      const dt = formatShortDateTime(ev.received_at);
                      return (
                        <tr key={ev.id}>
                          <td className="mono" style={{ fontSize: '12.5px', whiteSpace: 'nowrap' }}>
                            <div>{dt.date}</div>
                            <div style={{ color: 'var(--ink-muted)' }}>{dt.time}</div>
                          </td>
                          <td>
                            <span className={ev.channel === 'email' ? 'badge badge-brand' : 'badge badge-neutral'}>
                              {ev.channel === 'email' ? 'Email' : 'Điện thoại'}
                            </span>
                          </td>
                          <td className="mono" style={{ fontSize: '12.5px', maxWidth: 180, wordBreak: 'break-word' }}>
                            {ev.sender || '—'}
                          </td>
                          <td style={{ maxWidth: 380, fontSize: '13px', color: 'var(--ink-secondary)' }}>
                            <div
                              style={{
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                                maxWidth: 370,
                              }}
                            >
                              {ev.preview || <span style={{ color: 'var(--ink-muted)' }}>(Không có nội dung văn bản)</span>}
                            </div>
                          </td>
                          <td>
                            <StatusBadge status={ev.status} />
                          </td>
                          <td style={{ fontSize: '12.5px', color: 'var(--ink-muted)' }}>
                            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 6 }}>
                              {ev.transaction_id ? (
                                <span className="badge badge-success mono">Đã tạo GD #{ev.transaction_id}</span>
                              ) : (
                                friendlyEventExplanation(ev)
                              )}
                              {ev.channel === 'email' && onOpenMail ? (
                                <button type="button" className="btn btn-sm" onClick={() => onOpenMail(ev.id)}>
                                  Đọc thư
                                </button>
                              ) : null}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </section>
      )}
    </div>
  );
}
