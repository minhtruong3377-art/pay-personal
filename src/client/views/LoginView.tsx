import React, { useEffect, useState } from 'react';
import {
  Lock,
  ShieldCheck,
  ArrowRight,
  Smartphone,
  QrCode,
  Bell,
  Eye,
  EyeOff,
  AlertTriangle,
  Sun,
  Moon,
} from 'lucide-react';
import { api } from '../api';
import { CopyButton, useToast } from '../components/Toast';

interface LoginViewProps {
  appTitle: string;
  passwordConfigured: boolean;
  generatedPassword?: string | null;
  theme?: 'light' | 'dark';
  onToggleTheme?: () => void;
  onSuccess: () => void;
}

export function LoginView({
  appTitle,
  passwordConfigured,
  generatedPassword = null,
  theme = 'light',
  onToggleTheme,
  onSuccess,
}: LoginViewProps) {
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const { notify } = useToast();

  useEffect(() => {
    if (generatedPassword) setPassword(generatedPassword);
  }, [generatedPassword]);

  const secretCmd = 'pnpm exec wrangler secret put ADMIN_PASSWORD';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password.trim()) return;
    setLoading(true);
    setError('');
    try {
      await api.login(password);
      notify('Đăng nhập thành công');
      onSuccess();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Mật khẩu chưa đúng hoặc kết nối mạng bị gián đoạn.',
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className="login-screen">
      <div className="login-shell">
        <section className="login-brand-pane" aria-label="Giới thiệu tính năng">
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 11, marginBottom: 18 }}>
              <span className="brand-mark" aria-hidden="true">
                <ShieldCheck size={19} strokeWidth={2.1} />
              </span>
              <div>
                <h1 style={{ margin: 0, fontSize: '18px', fontWeight: 700, color: '#ffffff' }}>
                  {appTitle}
                </h1>
                <div className="brand-sub">Quản lý biến động số dư &amp; báo đơn cá nhân</div>
              </div>
            </div>

            <p style={{ margin: '0 0 18px', fontSize: '13.5px', color: '#cbd5e1', lineHeight: 1.6 }}>
              Tự động ghi sổ mọi khoản tiền vào và tiền ra từ điện thoại hoặc Email ngân hàng trên tài khoản Cloudflare riêng của bạn — an toàn, miễn phí và không qua trung gian.
            </p>

            <div className="login-feature-list">
              <div className="login-feature-item">
                <span className="login-feature-icon" aria-hidden="true">
                  <Smartphone size={15} />
                </span>
                <div>
                  <strong>Nhận thông báo từ iPhone, Android &amp; Gmail</strong>
                  <span>Tự bóc tách số tiền, số dư cuối, mã giao dịch và nội dung chuyển khoản.</span>
                </div>
              </div>
              <div className="login-feature-item">
                <span className="login-feature-icon" aria-hidden="true">
                  <QrCode size={15} />
                </span>
                <div>
                  <strong>Tạo mã VietQR kèm mã đơn hàng</strong>
                  <span>Sao chép hoặc chia sẻ ảnh QR ngay cho khách qua Zalo, Messenger, Telegram.</span>
                </div>
              </div>
              <div className="login-feature-item">
                <span className="login-feature-icon" aria-hidden="true">
                  <Bell size={15} />
                </span>
                <div>
                  <strong>Báo tin Telegram &amp; xác nhận đơn Web tự động</strong>
                  <span>Tương thích chuẩn SePay cho WordPress/WooCommerce, n8n, Discord.</span>
                </div>
              </div>
            </div>
          </div>

          <div className="login-badge-strip" aria-label="Nền tảng vận hành">
            <span className="rail-pill">Riêng tư 100%</span>
            <span className="rail-pill">40+ Ngân hàng VN</span>
            <span className="rail-pill">Cloudflare D1</span>
          </div>
        </section>

        <section className="login-form-pane">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <h2>Đăng nhập quản lý</h2>
            {onToggleTheme && (
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={onToggleTheme}
                aria-label={theme === 'dark' ? 'Chuyển sang giao diện sáng' : 'Chuyển sang giao diện tối'}
                title={theme === 'dark' ? 'Giao diện sáng' : 'Giao diện tối'}
              >
                {theme === 'dark' ? <Sun size={15} aria-hidden="true" /> : <Moon size={15} aria-hidden="true" />}
              </button>
            )}
          </div>
          <p>Nhập mật khẩu quản trị của bạn để mở sổ giao dịch và cấu hình.</p>

          {generatedPassword && (
            <div className="notice notice-warning" style={{ flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700 }}>
                <AlertTriangle size={16} style={{ flexShrink: 0 }} aria-hidden="true" />
                <span>Mật khẩu quản trị được tạo sẵn</span>
              </div>
              <span style={{ fontSize: '12.5px', lineHeight: 1.45 }}>
                Chưa đặt ADMIN_PASSWORD nên hệ thống đã tạo mật khẩu này và lưu trong cơ sở dữ liệu. Ô mật khẩu đã được điền sẵn. Đặt secret trên Cloudflare khi muốn dùng mật khẩu riêng.
              </span>
              <div className="copy-row" style={{ width: '100%' }}>
                <input readOnly className="input mono" value={generatedPassword} aria-label="Mật khẩu quản trị được tạo" />
                <CopyButton value={generatedPassword} label="mật khẩu quản trị" text="Chép" size="sm" />
              </div>
            </div>
          )}

          {!passwordConfigured && !generatedPassword && (
            <div className="notice notice-warning" style={{ flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700 }}>
                <AlertTriangle size={16} style={{ flexShrink: 0 }} aria-hidden="true" />
                <span>Chưa đặt mật khẩu quản trị (ADMIN_PASSWORD)</span>
              </div>
              <span style={{ fontSize: '12.5px', lineHeight: 1.45 }}>
                Chạy lệnh sau trong thư mục dự án để đặt mật khẩu lần đầu trên Cloudflare:
              </span>
              <div className="copy-row" style={{ width: '100%' }}>
                <input readOnly className="input mono" value={secretCmd} aria-label="Lệnh cấu hình mật khẩu" />
                <CopyButton value={secretCmd} label="lệnh đặt mật khẩu" text="Chép" size="sm" />
              </div>
            </div>
          )}

          <form
            onSubmit={handleSubmit}
            autoComplete="on"
            style={{ display: 'flex', flexDirection: 'column', gap: 15 }}
          >
            <input
              type="text"
              name="username"
              autoComplete="username"
              defaultValue="admin"
              className="sr-only"
              tabIndex={-1}
              aria-hidden="true"
              readOnly
            />

            <div className="field">
              <label htmlFor="admin-password-input" className="field-label">
                Mật khẩu quản trị
              </label>
              <div className="input-with-action">
                <Lock size={15} className="input-leading-icon" aria-hidden="true" />
                <input
                  id="admin-password-input"
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  className="input"
                  style={{ paddingLeft: 34, paddingRight: 38 }}
                  placeholder="Nhập mật khẩu của bạn..."
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoFocus
                  required
                />
                <button
                  type="button"
                  className="input-trailing-btn"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
                  title={showPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
                >
                  {showPassword ? <EyeOff size={15} aria-hidden="true" /> : <Eye size={15} aria-hidden="true" />}
                </button>
              </div>
            </div>

            {error && (
              <div role="alert" className="notice notice-danger" style={{ marginBottom: 0, padding: '10px 12px' }}>
                <span style={{ fontSize: '13px', fontWeight: 500 }}>{error}</span>
              </div>
            )}

            <button
              type="submit"
              className="btn btn-primary"
              style={{ width: '100%', height: 42 }}
              disabled={loading || !passwordConfigured}
            >
              <span>{loading ? 'Đang đăng nhập...' : 'Vào trang quản lý'}</span>
              <ArrowRight size={15} aria-hidden="true" />
            </button>
          </form>
        </section>
      </div>
    </main>
  );
}
