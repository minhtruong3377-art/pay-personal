import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { RotateCw, Save, Send, Eye, EyeOff, RotateCcw, Plus, X } from 'lucide-react';
import type { AppSettings } from '../../shared/types';
import { DEFAULT_AUTHORIZED_EMAIL_SENDERS } from '../../shared/banks';
import { api } from '../api';
import { CopyButton, useToast } from '../components/Toast';

export function SettingsView({ refreshTrigger = 0 }: { refreshTrigger?: number }) {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [prefixes, setPrefixes] = useState<string[]>(['DH', 'ORD', 'PAY']);
  const [newPrefixInput, setNewPrefixInput] = useState('');
  const [strictWhitelist, setStrictWhitelist] = useState(true);
  const [allowedSendersText, setAllowedSendersText] = useState('');
  const [teleEnabled, setTeleEnabled] = useState(false);
  const [teleToken, setTeleToken] = useState('');
  const [teleChatId, setTeleChatId] = useState('');
  const [saving, setSaving] = useState(false);
  const [testingTele, setTestingTele] = useState(false);

  const [showApiKey, setShowApiKey] = useState(false);
  const [showHmac, setShowHmac] = useState(false);
  const [showTeleToken, setShowTeleToken] = useState(false);
  const [confirmRotate, setConfirmRotate] = useState<'api_key' | 'hmac' | null>(null);
  const [rotating, setRotating] = useState(false);

  const { notify } = useToast();

  const applyLoaded = (s: AppSettings) => {
    setSettings(s);
    setPrefixes(s.order_prefixes);
    setStrictWhitelist(s.strict_email_whitelist);
    setAllowedSendersText(s.allowed_email_senders.join('\n'));
    setTeleEnabled(s.telegram_enabled);
    setTeleToken(s.telegram_bot_token);
    setTeleChatId(s.telegram_chat_id);
  };

  const load = useCallback(async () => {
    try {
      const res = await api.getSettings();
      applyLoaded(res.data);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Không thể tải trang cài đặt', 'error');
    }
  }, [notify]);

  useEffect(() => {
    void load();
  }, [load, refreshTrigger]);

  const parsedSenders = useMemo(
    () =>
      allowedSendersText
        .split(/\r?\n|,/)
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean),
    [allowedSendersText],
  );

  const isDirty = useMemo(() => {
    if (!settings) return false;
    return (
      prefixes.join(',') !== settings.order_prefixes.join(',') ||
      strictWhitelist !== settings.strict_email_whitelist ||
      parsedSenders.join('\n') !== settings.allowed_email_senders.join('\n') ||
      teleEnabled !== settings.telegram_enabled ||
      teleToken.trim() !== settings.telegram_bot_token ||
      teleChatId.trim() !== settings.telegram_chat_id
    );
  }, [settings, prefixes, strictWhitelist, parsedSenders, teleEnabled, teleToken, teleChatId]);

  const addPrefixTag = () => {
    const cleaned = newPrefixInput.replace(/[^A-Za-z0-9_-]/g, '').toUpperCase().trim();
    if (!cleaned) return;
    if (!prefixes.includes(cleaned)) {
      setPrefixes((prev) => [...prev, cleaned]);
    }
    setNewPrefixInput('');
  };

  const removePrefixTag = (target: string) => {
    setPrefixes((prev) => prev.filter((p) => p !== target));
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await api.updateSettings({
        order_prefixes: prefixes,
        strict_email_whitelist: strictWhitelist,
        allowed_email_senders: parsedSenders,
        telegram_enabled: teleEnabled,
        telegram_bot_token: teleToken.trim(),
        telegram_chat_id: teleChatId.trim(),
      });
      applyLoaded(res.data);
      notify('Đã lưu cài đặt thành công');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Lưu cài đặt thất bại', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleRotate = async (target: 'api_key' | 'hmac') => {
    setRotating(true);
    try {
      const res = await api.rotateKeys(target);
      applyLoaded(res.data);
      setConfirmRotate(null);
      notify(
        target === 'api_key'
          ? 'Đã tạo mới mã X-Api-Key (nhớ cập nhật lại trên iPhone / Android)'
          : 'Đã tạo mới mã HMAC Secret',
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Đổi khoá thất bại', 'error');
    } finally {
      setRotating(false);
    }
  };

  const handleTestTelegram = async () => {
    setTestingTele(true);
    try {
      const saved = await api.updateSettings({
        telegram_enabled: true,
        telegram_bot_token: teleToken.trim(),
        telegram_chat_id: teleChatId.trim(),
      });
      applyLoaded(saved.data);
      const res = await api.testTelegram();
      if (res.data.ok) notify('Đã gửi tin nhắn mẫu tới Telegram của bạn!');
      else notify(res.data.description || 'Gửi Telegram thất bại — hãy kiểm tra lại Token và Chat ID', 'error');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Lỗi kết nối Telegram', 'error');
    } finally {
      setTestingTele(false);
    }
  };

  const displayApiKey = settings?.ingest_api_key
    ? showApiKey
      ? settings.ingest_api_key
      : `${settings.ingest_api_key.slice(0, 8)}••••••••••••••••••••`
    : '';

  const displayHmac = settings?.ingest_hmac_secret
    ? showHmac
      ? settings.ingest_hmac_secret
      : `${settings.ingest_hmac_secret.slice(0, 8)}••••••••••••••••••••`
    : '';

  return (
    <div>
      <header className="page-header">
        <div>
          <h1>Cài đặt &amp; Cảnh báo Telegram</h1>
          <p>
            Bật nhận thông báo thu chi tức thì qua Telegram, chọn từ khoá mã đơn hàng và quản lý khoá bảo mật.
          </p>
        </div>
      </header>

      <form onSubmit={handleSave} style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
        {/* Group 1: Instant Telegram Bot Notification (Most popular user setting first!) */}
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2>Nhận tin báo thu chi qua Telegram</h2>
              <p className="panel-sub">
                Mỗi khi có tiền vào hoặc tiền ra, Bot sẽ nhắn ngay vào Telegram cá nhân hoặc nhóm làm việc của bạn.
              </p>
            </div>
            <span className={teleEnabled ? 'badge badge-success' : 'badge badge-neutral'}>
              {teleEnabled ? 'Đang bật' : 'Đang tắt'}
            </span>
          </div>

          <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 15 }}>
            <div className="flat-well" style={{ fontSize: '13px', color: 'var(--ink-secondary)', lineHeight: 1.55 }}>
              <strong>Cách lấy thông số trong 1 phút:</strong> Mở Telegram tìm{' '}
              <code className="mono">@BotFather</code> → gõ <code className="mono">/newbot</code> để nhận{' '}
              <strong>Bot Token</strong> (nhớ bấm <em>Start</em> với bot vừa tạo). Sau đó mở{' '}
              <code className="mono">@userinfobot</code> để lấy dãy số <strong>Chat ID</strong> của bạn.
            </div>

            <label className="switch-row" style={{ cursor: 'pointer' }}>
              <div className="switch-copy">
                <strong>Bật gửi tin nhắn báo biến động qua Telegram</strong>
                <span>Tự động gửi tóm tắt số tiền, ngân hàng, mã đơn và nội dung ngay khi ghi sổ.</span>
              </div>
              <input
                type="checkbox"
                checked={teleEnabled}
                onChange={(e) => setTeleEnabled(e.target.checked)}
              />
            </label>

            <div className="form-grid">
              <div className="field">
                <label htmlFor="tele-token-input" className="field-label">
                  Bot Token (lấy từ @BotFather)
                </label>
                <div className="input-with-action">
                  <input
                    id="tele-token-input"
                    type={showTeleToken ? 'text' : 'password'}
                    className="input mono"
                    style={{ paddingRight: 36 }}
                    placeholder="VD: 7123456789:AAH..."
                    value={teleToken}
                    onChange={(e) => setTeleToken(e.target.value)}
                  />
                  <button
                    type="button"
                    className="input-trailing-btn"
                    onClick={() => setShowTeleToken((v) => !v)}
                    aria-label={showTeleToken ? 'Ẩn Bot Token' : 'Hiện Bot Token'}
                  >
                    {showTeleToken ? <EyeOff size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />}
                  </button>
                </div>
              </div>

              <label className="field">
                <span className="field-label">Chat ID người nhận (hoặc ID nhóm có dấu trừ -)</span>
                <input
                  className="input mono"
                  placeholder="VD: 987654321 hoặc -100123456789"
                  value={teleChatId}
                  onChange={(e) => setTeleChatId(e.target.value)}
                />
              </label>
            </div>

            <div>
              <button
                type="button"
                className="btn btn-sm"
                disabled={testingTele || !teleToken.trim() || !teleChatId.trim()}
                onClick={() => void handleTestTelegram()}
              >
                <Send size={13} aria-hidden="true" />
                <span>{testingTele ? 'Đang gửi thử...' : 'Lưu & Gửi tin nhắn thử vào Telegram'}</span>
              </button>
            </div>
          </div>
        </section>

        {/* Group 2: Interactive Order Code Prefix Tags & Email Whitelist */}
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2>Từ khoá nhận diện mã đơn hàng &amp; Lọc Email</h2>
              <p className="panel-sub">
                Giúp hệ thống tự tách đúng mã đơn (như <code className="mono">DH1024</code>, <code className="mono">NAP88</code>) từ nội dung chuyển khoản của khách.
              </p>
            </div>
          </div>

          <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 15 }}>
            <div className="field">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span className="field-label">Các tiền tố mã đơn đang nhận diện</span>
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => setPrefixes(['DH', 'ORD', 'PAY', 'TT'])}
                >
                  Đặt lại mặc định
                </button>
              </div>

              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                {prefixes.map((p) => (
                  <span
                    key={p}
                    className="badge badge-brand mono"
                    style={{ padding: '4px 8px 4px 10px', gap: 6, fontSize: '12.5px' }}
                  >
                    <span>{p}*</span>
                    <button
                      type="button"
                      onClick={() => removePrefixTag(p)}
                      aria-label={`Xoá tiền tố ${p}`}
                      style={{
                        border: 'none',
                        background: 'transparent',
                        color: 'inherit',
                        padding: 0,
                        display: 'inline-flex',
                        cursor: 'pointer',
                      }}
                    >
                      <X size={13} aria-hidden="true" />
                    </button>
                  </span>
                ))}
              </div>

              <div className="copy-row" style={{ maxWidth: 460, marginTop: 4 }}>
                <input
                  className="input mono"
                  placeholder="Thêm tiền tố mới (VD: NAP, SHOP)..."
                  value={newPrefixInput}
                  onChange={(e) => setNewPrefixInput(e.target.value.toUpperCase())}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      addPrefixTag();
                    }
                  }}
                />
                <button type="button" className="btn" onClick={addPrefixTag}>
                  <Plus size={14} aria-hidden="true" />
                  <span>Thêm</span>
                </button>
              </div>
            </div>

            <hr className="section-divider" />

            <label className="switch-row" style={{ cursor: 'pointer' }}>
              <div className="switch-copy">
                <strong>Chỉ nhận Email gửi từ các địa chỉ ngân hàng chính thức bên dưới</strong>
                <span>Nên bật nếu bạn dùng tính năng chuyển tiếp Gmail để chặn thư rác hoặc thư giả mạo.</span>
              </div>
              <input
                type="checkbox"
                checked={strictWhitelist}
                onChange={(e) => setStrictWhitelist(e.target.checked)}
              />
            </label>

            {strictWhitelist && (
              <div className="field">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <label htmlFor="allowed-senders-textarea" className="field-label">
                    Danh sách Email ngân hàng cho phép ({parsedSenders.length} địa chỉ)
                  </label>
                  <button
                    type="button"
                    className="link-btn"
                    onClick={() => setAllowedSendersText(DEFAULT_AUTHORIZED_EMAIL_SENDERS.join('\n'))}
                  >
                    Khôi phục danh sách chuẩn
                  </button>
                </div>
                <textarea
                  id="allowed-senders-textarea"
                  className="textarea mono"
                  rows={5}
                  value={allowedSendersText}
                  onChange={(e) => setAllowedSendersText(e.target.value)}
                />
              </div>
            )}
          </div>
        </section>

        {/* Group 3: Inbound Authentication Keys */}
        <section className="panel">
          <div className="panel-header">
            <div>
              <h2>Khoá bảo mật kết nối điện thoại</h2>
              <p className="panel-sub">
                Nếu nghi ngờ lộ khoá API, bạn có thể bấm nút tạo lại khoá mới bất kỳ lúc nào.
              </p>
            </div>
          </div>

          <div className="panel-body">
            <div className="form-grid">
              <div className="field">
                <span className="field-label">Mã X-Api-Key (dùng trên Phím tắt iPhone / Android)</span>
                <div className="copy-row">
                  <div className="input-with-action" style={{ flex: 1 }}>
                    <input
                      readOnly
                      className="input mono"
                      style={{ paddingRight: 34 }}
                      value={displayApiKey}
                      aria-label="Mã X-Api-Key"
                    />
                    <button
                      type="button"
                      className="input-trailing-btn"
                      onClick={() => setShowApiKey((v) => !v)}
                      aria-label={showApiKey ? 'Ẩn API Key' : 'Hiện API Key'}
                    >
                      {showApiKey ? <EyeOff size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />}
                    </button>
                  </div>
                  <CopyButton value={settings?.ingest_api_key || ''} label="X-Api-Key" text="Chép" />
                  {confirmRotate !== 'api_key' ? (
                    <button
                      type="button"
                      className="btn"
                      onClick={() => setConfirmRotate('api_key')}
                      title="Đổi sang mã API Key mới"
                    >
                      <RotateCw size={14} aria-hidden="true" />
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="btn btn-danger btn-sm"
                        disabled={rotating}
                        onClick={() => void handleRotate('api_key')}
                      >
                        Đổi mã mới?
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => setConfirmRotate(null)}
                      >
                        Huỷ
                      </button>
                    </>
                  )}
                </div>
              </div>

              <div className="field">
                <span className="field-label">Mã HMAC Secret (X-Webhook-Signature)</span>
                <div className="copy-row">
                  <div className="input-with-action" style={{ flex: 1 }}>
                    <input
                      readOnly
                      className="input mono"
                      style={{ paddingRight: 34 }}
                      value={displayHmac}
                      aria-label="Mã HMAC Secret"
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
                  <CopyButton value={settings?.ingest_hmac_secret || ''} label="HMAC Secret" text="Chép" />
                  {confirmRotate !== 'hmac' ? (
                    <button
                      type="button"
                      className="btn"
                      onClick={() => setConfirmRotate('hmac')}
                      title="Đổi sang mã HMAC mới"
                    >
                      <RotateCw size={14} aria-hidden="true" />
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="btn btn-danger btn-sm"
                        disabled={rotating}
                        onClick={() => void handleRotate('hmac')}
                      >
                        Đổi mã mới?
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => setConfirmRotate(null)}
                      >
                        Huỷ
                      </button>
                    </>
                  )}
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Save Bar (Sticky when dirty!) */}
        <div className={isDirty ? 'sticky-save-bar' : 'panel'} style={isDirty ? undefined : { padding: '13px 18px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
          <span style={{ fontSize: '13px', color: isDirty ? 'var(--brand-ink)' : 'var(--ink-muted)', fontWeight: isDirty ? 600 : 500 }}>
            {isDirty
              ? 'Bạn có thay đổi chưa lưu — bấm Lưu cài đặt để áp dụng ngay.'
              : 'Tất cả cài đặt của bạn đã được lưu đồng bộ.'}
          </span>
          <div style={{ display: 'flex', gap: 8 }}>
            {isDirty && settings && (
              <button
                type="button"
                className="btn"
                onClick={() => applyLoaded(settings)}
              >
                <RotateCcw size={14} aria-hidden="true" />
                <span>Hoàn tác</span>
              </button>
            )}
            <button type="submit" className="btn btn-primary" disabled={saving}>
              <Save size={15} aria-hidden="true" />
              <span>{saving ? 'Đang lưu...' : 'Lưu cài đặt'}</span>
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
