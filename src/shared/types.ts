export type TransactionDirection = 'credit' | 'debit';
export type WebhookPayloadFormat = 'sepay' | 'standard' | 'custom';
export type WebhookAuthType = 'hmac' | 'api_key' | 'bearer' | 'none';
export type InboundChannel = 'email' | 'webhook';

export interface ParsedTransactionResult {
  is_transaction: boolean;
  bank_code: string;
  bank_name: string;
  amount: number;
  transaction_type: TransactionDirection;
  order_id: string | null;
  reference_code: string | null;
  account_number: string | null;
  sender_name: string | null;
  sender_account: string | null;
  sender_bank: string | null;
  transaction_date: string | null;
  balance_after: number | null;
  description: string | null;
  raw_fields: Record<string, string>;
}

export interface ForwardConfirmationResult {
  isConfirmation: boolean;
  requestedBy: string | null;
  confirmationCode: string | null;
  confirmationLink: string | null;
}

export interface TransactionRecord {
  id: number;
  order_id: string | null;
  reference_code: string | null;
  amount: number;
  bank_code: string;
  bank_name: string;
  account_number: string | null;
  sender_name: string | null;
  transaction_type: TransactionDirection;
  transaction_date: string;
  description: string | null;
  balance_after: number | null;
  source: string;
  webhook_status: string;
  raw_data: string | null;
  created_at: string;
  deliveries?: WebhookDeliveryRecord[];
}

export interface InboundEventRecord {
  id: number;
  channel: string;
  external_event_id: string;
  status: string;
  sender: string | null;
  recipient: string | null;
  subject: string | null;
  preview: string | null;
  payload_json: string | null;
  has_body?: boolean;
  error_message: string | null;
  transaction_id: number | null;
  received_at: string;
  processed_at: string | null;
}

export interface WebhookRule {
  id: number;
  name: string;
  url: string;
  http_method: string;
  payload_format: WebhookPayloadFormat;
  auth_type: WebhookAuthType;
  secret_key: string | null;
  api_key: string | null;
  extra_headers: string | null;
  custom_template: string | null;
  filter_type: 'credit' | 'debit' | 'both';
  filter_banks: string[];
  filter_account: string | null;
  code_prefixes: string[];
  only_with_code: boolean;
  min_amount: number;
  require_sepay_ack: boolean;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface WebhookDeliveryRecord {
  id: number;
  transaction_id: number | null;
  webhook_id: number;
  webhook_name: string;
  url: string;
  payload_json: string;
  request_headers_json: string | null;
  status: 'pending' | 'success' | 'failed' | 'dead';
  response_code: number | null;
  response_body: string | null;
  response_time_ms: number | null;
  error_code: string | null;
  error_message: string | null;
  attempt_number: number;
  next_attempt_at: string;
  last_attempt_at: string | null;
  created_at: string;
}

export interface BankAccountRecord {
  id: number;
  bank_code: string;
  bank_bin: string;
  bank_name: string;
  account_number: string;
  account_holder: string;
  default_prefix: string;
  is_default: boolean;
  created_at: string;
}

export interface AppSettings {
  ingest_api_key: string;
  ingest_hmac_secret: string;
  order_prefixes: string[];
  strict_email_whitelist: boolean;
  allowed_email_senders: string[];
  telegram_bot_token: string;
  telegram_chat_id: string;
  telegram_enabled: boolean;
}

export interface DashboardSummary {
  today_credit: number;
  today_debit: number;
  today_count: number;
  total_count: number;
  webhook_success_count: number;
  webhook_failed_count: number;
  webhook_success_rate: number;
  active_webhooks_count: number;
  daily_series: Array<{
    date: string;
    credit: number;
    debit: number;
    count: number;
  }>;
  pending_confirmations: InboundEventRecord[];
  recent_transactions: TransactionRecord[];
}
