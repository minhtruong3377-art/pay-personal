import React, { useCallback, useEffect, useState } from 'react';
import {
  LayoutDashboard,
  ListOrdered,
  Inbox,
  Mail,
  Webhook,
  QrCode,
  Settings,
  LogOut,
  Menu,
  X,
  ShieldCheck,
  RefreshCw,
  Database,
  Sun,
  Moon,
} from 'lucide-react';
import { api, setOnUnauthorized } from './api';
import { ToastProvider, useToast } from './components/Toast';
import { TransactionDetailDrawer } from './components/TransactionDetailDrawer';
import { LoginView } from './views/LoginView';
import { DashboardView } from './views/DashboardView';
import { TransactionsView } from './views/TransactionsView';
import { InboundView } from './views/InboundView';
import { MailboxView } from './views/MailboxView';
import { WebhooksView } from './views/WebhooksView';
import { VietQrView } from './views/VietQrView';
import { SettingsView } from './views/SettingsView';

export type ActiveTab = 'dashboard' | 'transactions' | 'vietqr' | 'inbound' | 'mailbox' | 'webhooks' | 'settings';

const VALID_TABS: readonly ActiveTab[] = [
  'dashboard',
  'transactions',
  'vietqr',
  'inbound',
  'mailbox',
  'webhooks',
  'settings',
];

const TAB_META: Record<ActiveTab, { label: string; shortDesc: string }> = {
  dashboard: { label: 'Tổng quan', shortDesc: 'Dòng tiền hôm nay & trạng thái hoạt động' },
  transactions: { label: 'Lịch sử giao dịch', shortDesc: 'Tra cứu tiền vào, tiền ra & xuất bảng kê CSV' },
  vietqr: { label: 'Tạo mã QR nhận tiền', shortDesc: 'Tạo ảnh VietQR nhanh kèm nội dung đơn hàng' },
  inbound: { label: 'Nguồn nhận thông báo', shortDesc: 'Kết nối iPhone, Gmail, Android & kiểm tra tin nhắn' },
  mailbox: { label: 'Hộp thư đến', shortDesc: 'Đọc email ngân hàng và thư chuyển tiếp vừa gửi vào' },
  webhooks: { label: 'Bắn đơn tự động', shortDesc: 'Báo giao dịch sang Web bán hàng, n8n, Discord' },
  settings: { label: 'Cài đặt & Telegram', shortDesc: 'Nhận tin báo Telegram, mã đơn & bảo mật' },
};

function readLocationHash(): { tab: ActiveTab; mailId: number | null } {
  const raw = window.location.hash.replace(/^#\/?/, '');
  const [path, query = ''] = raw.split('?');
  const tab = VALID_TABS.includes(path as ActiveTab) ? (path as ActiveTab) : 'dashboard';
  const id = Number(new URLSearchParams(query).get('id'));
  const mailId = tab === 'mailbox' && Number.isInteger(id) && id > 0 ? id : null;
  return { tab, mailId };
}

function readInitialTheme(): 'light' | 'dark' {
  try {
    const saved = window.localStorage.getItem('pp_theme');
    if (saved === 'dark' || saved === 'light') return saved;
  } catch {
    // ignore storage errors
  }
  return 'light';
}

function normalizeDisplayTitle(raw?: string): string {
  return raw?.trim() || 'Pay Personal';
}

function formatClock(date: Date): string {
  return date.toLocaleTimeString('vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function WorkspaceShell() {
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [authenticated, setAuthenticated] = useState(false);
  const [appTitle, setAppTitle] = useState('Pay Personal');
  const [passwordConfigured, setPasswordConfigured] = useState(true);
  const [generatedPassword, setGeneratedPassword] = useState<string | null>(null);
  const [runtimeOnline, setRuntimeOnline] = useState(true);
  const [theme, setTheme] = useState<'light' | 'dark'>(() => readInitialTheme());

  const [tab, setTab] = useState<ActiveTab>(() => readLocationHash().tab);
  const [openMailId, setOpenMailId] = useState<number | null>(() => readLocationHash().mailId);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [inspectTxId, setInspectTxId] = useState<number | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const [lastSyncClock, setLastSyncClock] = useState<string>(() => formatClock(new Date()));

  const { notify } = useToast();

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      window.localStorage.setItem('pp_theme', theme);
    } catch {
      // ignore
    }
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', theme === 'dark' ? '#09101d' : '#0b1426');
    }
  }, [theme]);

  const toggleTheme = () => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  };

  const checkSession = useCallback(async () => {
    setCheckingAuth(true);
    try {
      const res = await api.authMe();
      setAuthenticated(res.authenticated);
      setAppTitle(normalizeDisplayTitle(res.app_title));
      setPasswordConfigured(res.password_configured);
      setGeneratedPassword(res.generated_admin_password || null);
      setRuntimeOnline(true);
      setLastSyncClock(formatClock(new Date()));
    } catch {
      setAuthenticated(false);
      setRuntimeOnline(false);
    } finally {
      setCheckingAuth(false);
    }
  }, []);

  useEffect(() => {
    setOnUnauthorized(() => setAuthenticated(false));
    void checkSession();
    return () => setOnUnauthorized(null);
  }, [checkSession]);

  useEffect(() => {
    const onHash = () => {
      const next = readLocationHash();
      setTab(next.tab);
      setOpenMailId(next.mailId);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    if (!sidebarOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSidebarOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [sidebarOpen]);

  const openMailbox = (id?: number | null) => {
    const mailId = id && id > 0 ? id : null;
    window.location.hash = mailId ? `mailbox?id=${mailId}` : 'mailbox';
    setTab('mailbox');
    setOpenMailId(mailId);
    setSidebarOpen(false);
    window.scrollTo({ top: 0, behavior: 'auto' });
  };

  const navigate = (next: string) => {
    if (next === 'mailbox') {
      openMailbox(null);
      return;
    }
    const safe = VALID_TABS.includes(next as ActiveTab) ? (next as ActiveTab) : 'dashboard';
    window.location.hash = safe;
    setTab(safe);
    setOpenMailId(null);
    setSidebarOpen(false);
    window.scrollTo({ top: 0, behavior: 'auto' });
  };

  const triggerManualRefresh = async () => {
    setSyncing(true);
    try {
      const me = await api.authMe();
      setRuntimeOnline(true);
      if (!me.authenticated) {
        setAuthenticated(false);
        return;
      }
      setRefreshTick((n) => n + 1);
      setLastSyncClock(formatClock(new Date()));
      notify('Đã cập nhật dữ liệu mới nhất', 'info');
    } catch {
      setRuntimeOnline(false);
      notify('Không thể kết nối tới máy chủ Cloudflare Worker', 'error');
    } finally {
      setSyncing(false);
    }
  };

  const handleLogout = async () => {
    await api.logout();
    setAuthenticated(false);
    notify('Đã đăng xuất tài khoản quản trị');
  };

  if (checkingAuth) {
    return (
      <main className="login-screen" aria-busy="true" aria-label="Đang kiểm tra phiên đăng nhập">
        <div className="auth-loading-card">
          <div className="skeleton" style={{ width: 180, height: 22 }} />
          <div className="skeleton" style={{ width: '100%', height: 42, marginTop: 18 }} />
          <div className="skeleton" style={{ width: '76%', height: 16, marginTop: 12 }} />
        </div>
      </main>
    );
  }

  if (!authenticated) {
    return (
      <LoginView
        appTitle={appTitle}
        passwordConfigured={passwordConfigured}
        generatedPassword={generatedPassword}
        theme={theme}
        onToggleTheme={toggleTheme}
        onSuccess={() => void checkSession()}
      />
    );
  }

  const navItems: Array<{ key: ActiveTab; label: string; icon: React.ReactNode }> = [
    { key: 'dashboard', label: 'Tổng quan', icon: <LayoutDashboard size={17} strokeWidth={1.85} aria-hidden="true" /> },
    { key: 'transactions', label: 'Lịch sử giao dịch', icon: <ListOrdered size={17} strokeWidth={1.85} aria-hidden="true" /> },
    { key: 'vietqr', label: 'Tạo mã QR nhận tiền', icon: <QrCode size={17} strokeWidth={1.85} aria-hidden="true" /> },
    { key: 'inbound', label: 'Nguồn nhận thông báo', icon: <Inbox size={17} strokeWidth={1.85} aria-hidden="true" /> },
    { key: 'mailbox', label: 'Hộp thư đến', icon: <Mail size={17} strokeWidth={1.85} aria-hidden="true" /> },
    { key: 'webhooks', label: 'Bắn đơn tự động', icon: <Webhook size={17} strokeWidth={1.85} aria-hidden="true" /> },
    { key: 'settings', label: 'Cài đặt & Telegram', icon: <Settings size={17} strokeWidth={1.85} aria-hidden="true" /> },
  ];

  const activeMeta = TAB_META[tab];

  return (
    <div className="app-shell">
      <a href="#main-workspace" className="skip-link">
        Chuyển tới nội dung chính
      </a>

      <div
        className={`sidebar-backdrop${sidebarOpen ? ' is-open' : ''}`}
        onClick={() => setSidebarOpen(false)}
        aria-hidden="true"
      />

      <aside
        id="primary-sidebar"
        className={`sidebar${sidebarOpen ? ' is-open' : ''}`}
        aria-label="Điều hướng chính"
      >
        <div className="sidebar-brand">
          <span className="brand-mark" aria-hidden="true">
            <ShieldCheck size={18} strokeWidth={2.1} />
          </span>
          <div className="brand-copy">
            <div className="brand-title">{appTitle}</div>
            <div className="brand-sub">Sổ thu chi &amp; Báo đơn tự động</div>
          </div>
          <button
            type="button"
            className="sidebar-mobile-close"
            onClick={() => setSidebarOpen(false)}
            aria-label="Đóng menu điều hướng"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <nav className="sidebar-nav" aria-label="Danh mục chức năng">
          {navItems.map((item) => {
            const active = tab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                className={`nav-btn${active ? ' is-active' : ''}`}
                aria-current={active ? 'page' : undefined}
                onClick={() => navigate(item.key)}
              >
                {item.icon}
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="sidebar-footer">
          <div className="rail-runtime-box">
            <div className="rail-runtime-row">
              <Database size={14} aria-hidden="true" />
              <span>Cloudflare cá nhân</span>
            </div>
            <div className="rail-runtime-meta">Dữ liệu riêng tư trên D1 của bạn</div>
          </div>
          <button type="button" className="nav-btn nav-btn-logout" onClick={() => void handleLogout()}>
            <LogOut size={16} strokeWidth={1.85} aria-hidden="true" />
            <span>Đăng xuất</span>
          </button>
        </div>
      </aside>

      <div className="main-area">
        <header className="workspace-topbar">
          <div className="topbar-left">
            <button
              type="button"
              className="btn btn-sm mobile-menu-trigger"
              onClick={() => setSidebarOpen(true)}
              aria-expanded={sidebarOpen}
              aria-controls="primary-sidebar"
              aria-label="Mở menu điều hướng"
            >
              <Menu size={16} aria-hidden="true" />
              <span>Menu</span>
            </button>
            <div className="topbar-context">
              <span className="topbar-section-name">{activeMeta.label}</span>
              <span className="topbar-sep" aria-hidden="true">/</span>
              <span className="topbar-section-desc">{activeMeta.shortDesc}</span>
            </div>
          </div>

          <div className="topbar-right">
            <div
              className={`runtime-pill${runtimeOnline ? ' is-online' : ' is-offline'}`}
              title="Trạng thái kết nối máy chủ Cloudflare"
            >
              <span className="status-dot" aria-hidden="true" />
              <span>{runtimeOnline ? 'Đang hoạt động' : 'Mất kết nối'}</span>
              <span className="runtime-clock mono">{lastSyncClock}</span>
            </div>

            <button
              type="button"
              className="btn btn-sm"
              onClick={toggleTheme}
              aria-label={theme === 'dark' ? 'Chuyển sang giao diện sáng' : 'Chuyển sang giao diện tối'}
              title={theme === 'dark' ? 'Chuyển sang giao diện sáng' : 'Chuyển sang giao diện tối'}
            >
              {theme === 'dark' ? <Sun size={14} aria-hidden="true" /> : <Moon size={14} aria-hidden="true" />}
            </button>

            <button
              type="button"
              className="btn btn-sm topbar-refresh-btn"
              onClick={() => void triggerManualRefresh()}
              disabled={syncing}
              aria-label={syncing ? 'Đang tải lại dữ liệu' : 'Làm mới dữ liệu'}
              title="Tải lại dữ liệu giao dịch mới nhất"
            >
              <RefreshCw size={14} className={syncing ? 'spin-icon' : ''} aria-hidden="true" />
              <span>{syncing ? 'Đang tải...' : 'Làm mới'}</span>
            </button>
          </div>
        </header>

        <main id="main-workspace" className="page-container" tabIndex={-1}>
          {tab === 'dashboard' && (
            <DashboardView
              refreshTrigger={refreshTick}
              onNavigate={navigate}
              onInspectTransaction={(id) => setInspectTxId(id)}
            />
          )}
          {tab === 'transactions' && (
            <TransactionsView
              refreshTrigger={refreshTick}
              onInspectTransaction={(id) => setInspectTxId(id)}
            />
          )}
          {tab === 'inbound' && (
            <InboundView
              refreshTrigger={refreshTick}
              onNavigate={navigate}
              onOpenMail={(id) => openMailbox(id)}
              onTransactionCreated={() => {
                setRefreshTick((n) => n + 1);
                setLastSyncClock(formatClock(new Date()));
              }}
            />
          )}
          {tab === 'mailbox' && (
            <MailboxView
              refreshTrigger={refreshTick}
              selectedId={openMailId}
              onSelectMail={(id) => openMailbox(id)}
              onInspectTransaction={(id) => setInspectTxId(id)}
              onNavigate={navigate}
            />
          )}
          {tab === 'webhooks' && <WebhooksView refreshTrigger={refreshTick} />}
          {tab === 'vietqr' && <VietQrView appTitle={appTitle} refreshTrigger={refreshTick} />}
          {tab === 'settings' && <SettingsView refreshTrigger={refreshTick} />}
        </main>
      </div>

      {/* Thumb-friendly Bottom Tab Bar on Mobile / iPhone */}
      <nav className="mobile-bottom-nav" aria-label="Điều hướng nhanh trên điện thoại">
        <button
          type="button"
          className={`mobile-tab-btn${tab === 'dashboard' ? ' is-active' : ''}`}
          aria-current={tab === 'dashboard' ? 'page' : undefined}
          onClick={() => navigate('dashboard')}
        >
          <LayoutDashboard size={18} strokeWidth={1.9} aria-hidden="true" />
          <span>Tổng quan</span>
        </button>
        <button
          type="button"
          className={`mobile-tab-btn${tab === 'transactions' ? ' is-active' : ''}`}
          aria-current={tab === 'transactions' ? 'page' : undefined}
          onClick={() => navigate('transactions')}
        >
          <ListOrdered size={18} strokeWidth={1.9} aria-hidden="true" />
          <span>Giao dịch</span>
        </button>
        <button
          type="button"
          className={`mobile-tab-btn${tab === 'vietqr' ? ' is-active' : ''}`}
          aria-current={tab === 'vietqr' ? 'page' : undefined}
          onClick={() => navigate('vietqr')}
        >
          <QrCode size={18} strokeWidth={1.9} aria-hidden="true" />
          <span>Tạo QR</span>
        </button>
        <button
          type="button"
          className={`mobile-tab-btn${tab === 'inbound' ? ' is-active' : ''}`}
          aria-current={tab === 'inbound' ? 'page' : undefined}
          onClick={() => navigate('inbound')}
        >
          <Inbox size={18} strokeWidth={1.9} aria-hidden="true" />
          <span>Nguồn nhận</span>
        </button>
        <button
          type="button"
          className={`mobile-tab-btn${tab === 'webhooks' || tab === 'settings' || tab === 'mailbox' ? ' is-active' : ''}`}
          aria-expanded={sidebarOpen}
          onClick={() => setSidebarOpen(true)}
        >
          <Menu size={18} strokeWidth={1.9} aria-hidden="true" />
          <span>Thêm</span>
        </button>
      </nav>

      <TransactionDetailDrawer
        transactionId={inspectTxId}
        onClose={() => setInspectTxId(null)}
        onNavigate={navigate}
        onChanged={() => {
          setRefreshTick((n) => n + 1);
          setLastSyncClock(formatClock(new Date()));
        }}
      />
    </div>
  );
}

export default function App() {
  return (
    <ToastProvider>
      <WorkspaceShell />
    </ToastProvider>
  );
}
