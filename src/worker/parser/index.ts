import type { ForwardConfirmationResult, ParsedTransactionResult, TransactionDirection } from '../../shared/types';
import { findBank } from '../../shared/banks';

const BANK_REF_RE =
  /^(?:ft[0-9a-z]{6,}|zp\d{8,}|o5[0-9a-z]{6,}|mbvcb\b.*|ibft\w*|napas\w*|trace\d+|vqrq[0-9a-z]+|\d{4}[0-9a-z]*bftvg[0-9a-z]+)$/i;

const VIETNAMESE_STOP_WORDS =
  /^(giao|dich|chuyen|tien|nhan|khoan|thanh|toan|dong|ung|phi|stk|tai|cho|vay|tra|mua|ban|nap|shop|acc|nhanh|qua|lai|le|nguyen|tran|pham|hoang|vu|vo|dang|bui|do|ho|ngo|duong|ly|huynh|phan|trinh|ta|dinh|mai|dao|luong|truong|chau|ha|thai|doan|cao|trieu|phung|lam|van|thi|huu|duc|ngoc|minh|quang|xuan|anh|hai|ba|gia|kim|nhat|bao|tan|duy|quoc|chi|cafe|com|nuoc|cake|acb|vcb|tcb|tpb|vpb|bidv|mbb|ctg|timo)$/i;

export function decodeHtmlEntities(str: string): string {
  if (!str) return '';
  const entities: Record<string, string> = {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
    aacute: 'á', agrave: 'à', acirc: 'â', atilde: 'ã',
    eacute: 'é', egrave: 'è', ecirc: 'ê',
    iacute: 'í', igrave: 'ì', icirc: 'î',
    oacute: 'ó', ograve: 'ò', ocirc: 'ô', otilde: 'õ',
    uacute: 'ú', ugrave: 'ù', ucirc: 'û',
    yacute: 'ý', mdash: '—', ndash: '–', hellip: '…',
  };

  return str
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&([a-zA-Z]+);/g, (m, name) =>
      Object.prototype.hasOwnProperty.call(entities, name) ? entities[name] : m,
    );
}

export function htmlToCleanText(html: string): string {
  if (!html) return '';
  const cleaned = html
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<\/tr>/gi, '\n')
    .replace(/<\/td>/gi, '\t')
    .replace(/<\/(?:div|p|li|h[1-6])>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[ \t]+/g, ' ');

  return decodeHtmlEntities(cleaned)
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n');
}

export function normalizeKey(str: string): string {
  return str
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/[^a-z0-9]/g, '')
    .trim();
}

export function stripNoiseForBankParsing(text: string): string {
  if (!text) return '';
  return text
    .replace(/!\[.*?\]\([^)]*\)/gi, ' ')
    .replace(/\[https?:\/\/[^\]]*\]/gi, ' ')
    .replace(/\[.*?\]\((?:https?:\/\/|\/)[^)]*\)/gi, ' ')
    .replace(/https?:\/\/[^\s<>"'\])]+/gi, ' ')
    .replace(/\b[A-Za-z0-9_-]{45,}\b/g, ' ');
}

export function extractHtmlTableKeyValues(html: string): Record<string, string> {
  const fields: Record<string, string> = {};
  if (!html) return fields;
  const rowRegex = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
  let rowMatch: RegExpExecArray | null;
  while ((rowMatch = rowRegex.exec(html)) !== null) {
    const cellRegex = /<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi;
    const cells: string[] = [];
    let cellMatch: RegExpExecArray | null;
    while ((cellMatch = cellRegex.exec(rowMatch[1])) !== null) {
      const textCell = decodeHtmlEntities(
        cellMatch[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
      );
      if (textCell) cells.push(textCell);
    }
    if (cells.length >= 2 && cells[0].length < 80) {
      fields[cells[0]] = cells.slice(1).join(' - ');
    }
  }
  return fields;
}

export function parseNumericVnd(raw: string | null | undefined): {
  amount: number;
  direction: 'credit' | 'debit' | null;
} {
  if (!raw) return { amount: 0, direction: null };
  const trimmed = raw.trim();
  let direction: 'credit' | 'debit' | null = null;
  if (trimmed.startsWith('+') || /t[aă]ng|nh[aậ]n|c[oộ]ng|ghi\s*c[oó]|credit|\+/i.test(trimmed)) {
    direction = 'credit';
  } else if (trimmed.startsWith('-') || /gi[aả]m|tr[uừ]|ghi\s*n[oợ]|debit|-/i.test(trimmed)) {
    direction = 'debit';
  }

  let numStr = trimmed.replace(/[^0-9.,]/g, '');
  if (!numStr) return { amount: 0, direction };

  if (numStr.includes('.') && numStr.includes(',')) {
    const lastDot = numStr.lastIndexOf('.');
    const lastComma = numStr.lastIndexOf(',');
    if (lastDot > lastComma) {
      numStr = numStr.replace(/,/g, '').split('.')[0];
    } else {
      numStr = numStr.replace(/\./g, '').split(',')[0];
    }
  } else if (numStr.includes('.')) {
    const parts = numStr.split('.');
    if (parts.length === 2 && parts[1].length <= 2) {
      numStr = parts[0];
    } else {
      numStr = parts.join('');
    }
  } else if (numStr.includes(',')) {
    const parts = numStr.split(',');
    if (parts.length === 2 && parts[1].length <= 2) {
      numStr = parts[0];
    } else {
      numStr = parts.join('');
    }
  }

  const amount = Number.parseInt(numStr.replace(/[^0-9]/g, ''), 10) || 0;
  return { amount, direction };
}

function parseVnDateTimeToIso(val: string | null | undefined): string | null {
  if (!val) return null;
  // Format 1: YYYY-MM-DD HH:mm:ss (must run BEFORE 2-digit year DD-MM-YY so "2026-11-01" is never sliced as "26-11-01")
  const ymd = val.match(/(?<!\d)(\d{4})-(\d{2})-(\d{2})[T\s]+(\d{2}):(\d{2})(?::(\d{2}))?/);
  if (ymd) {
    const [, yyyy, mm, dd, hh, mi, ss = '00'] = ymd;
    return `${yyyy}-${mm}-${dd}T${hh}:${mi}:${ss}+07:00`;
  }
  // Format 2: DD/MM/YYYY, HH:mm(:ss) or DD/MM/YY;HH:mm (TPBank, MBBank, Cake)
  const dmy = val.match(/(?<!\d)(\d{1,2})[/-](\d{1,2})[/-](\d{4}|\d{2})[,;\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (dmy) {
    const [, dd, mm, rawYear, hh, mi, ss = '00'] = dmy;
    const yyyy = rawYear.length === 2 ? `20${rawYear}` : rawYear;
    return `${yyyy}-${mm.padStart(2, '0')}-${dd.padStart(2, '0')}T${hh.padStart(2, '0')}:${mi.padStart(2, '0')}:${ss.padStart(2, '0')}+07:00`;
  }
  // Format 3: HH:mm(:ss) DD/MM/YYYY (Agribank notifications: "21:00 26/11/2026")
  const hmdmy = val.match(/(?<!\d)(\d{1,2}):(\d{2})(?::(\d{2}))?[,\s;]+(\d{1,2})[/-](\d{1,2})[/-](\d{4}|\d{2})(?!\d)/);
  if (hmdmy) {
    const [, hh, mi, ss = '00', dd, mm, rawYear] = hmdmy;
    const yyyy = rawYear.length === 2 ? `20${rawYear}` : rawYear;
    return `${yyyy}-${mm.padStart(2, '0')}-${dd.padStart(2, '0')}T${hh.padStart(2, '0')}:${mi.padStart(2, '0')}:${ss.padStart(2, '0')}+07:00`;
  }
  return null;
}

const NOTIF_BOUNDARY_RE =
  /(?=Agribank\s*:\s*\d{1,2}:\d{2}|(?:\(TPBank\)|TPBank)\s*:\s*\d{1,2}[/-]\d{1,2}|(?:Vietcombank|VCB|MBBank|Techcombank|TCB|BIDV|ACB|VPBank|VietinBank|Sacombank)\s*:\s*(?:S[oố]\s+d[uư]|So\s+du|SD\s+TK|TK|STK|T[aà]i\s+kho[aả]n|\d{1,2}[/-]\d{1,2}|\d{1,2}:\d{2}|[+-]))/gi;

export function splitNotificationBatch(raw: string): string[] {
  if (!raw || !raw.trim()) return [];
  const preCleaned = raw.replace(/Agribank\s+th[oô]ng\s+b[aá]o\s*(?=Agribank\s*:)/gi, '\n');
  const parts = preCleaned
    .split(NOTIF_BOUNDARY_RE)
    .map((s) => s.trim())
    .filter(Boolean);
  return parts.length > 0 ? parts : [raw.trim()];
}

export function normalizePushNotificationText(text: string): string {
  if (!text) return '';
  return text
    .replace(/Agribank\s+th[oô]ng\s+b[aá]o\s*(?=Agribank\s*:)/gi, '')
    .replace(/(\d{1,2}:\d{2}(?::\d{2})?)(?=(?:TK|STK)\s*:)/gi, '$1\n')
    .replace(/([xX*0-9]{6,20})(?=(?:PS|GD|SD)\s*:)/g, '$1\n')
    .replace(
      /(VND|vnd|đ|Đ)(?=(?:SD(?:\s+KHA\s+DUNG|\s+KH[AẢ]\s+D[UỤ]NG)?|ND|N[oộ]i\s+dung|SO\s+GD|S[oố]\s+GD|M[aã]\s+GD|Ref)\s*:)/g,
      '$1\n',
    )
    .replace(/\s*(?=(?:SO\s+GD|S[oố]\s+GD|M[aã]\s+GD)\s*:)/gi, '\n')
    .replace(
      /\.\s*(?=(?:S[oố]\s+d[uư](?:\s+cu[oố]i|\s+m[oớ]i|\s+hi[eệ]n\s+t[aạ]i)?|So\s+du(?:\s+cuoi|\s+moi|\s+hien\s+tai)?)\s*:)/gi,
      '\n',
    );
}

/**
 * Unwraps interbank Napas / Vietcombank / ZaloPay transfer envelopes to expose the customer's actual note.
 * Example VCB -> Cake:
 *   "MBVCB.12345678901.6307BFTVGLFQJZ74.ORD2026001.CT tu 1012345678 NGUYEN VAN A toi 0901234567..."
 *   -> "ORD2026001"
 */
function stripInterbankWrapperNoise(raw: string): string {
  let s = stripNoiseForBankParsing(raw);

  // Unwrap MBVCB.<trace>.<bftvg_ref>.<customer_note>.CT tu ...
  const mbvcbMatch = s.match(/\bMBVCB\.\d+\.[A-Za-z0-9]+\.([^.\n\r]+)(?:\.CT\s+tu\b.*)?/i);
  if (mbvcbMatch && mbvcbMatch[1].trim()) {
    s = mbvcbMatch[1].trim();
  }

  return s
    // Strip ACB GD reference + DDMMYY-HH:mm:ss timestamp
    .replace(/\bGD\s+[0-9A-Za-z]{8,30}\b/gi, ' ')
    .replace(/\b\d{6}-\d{2}:\d{2}:\d{2}\b/g, ' ')
    // Strip FT..., ZP..., O5..., BFTVG..., IBFT, QR - prefixes/suffixes
    .replace(/\bFT[0-9A-Za-z]{8,40}\b/gi, ' ')
    .replace(/\bZP\d{8,30}\b/gi, ' ')
    .replace(/\bO5[0-9A-Za-z]{6,30}\b/gi, ' ')
    .replace(/\b\d{4}[0-9A-Za-z]*BFTVG[0-9A-Za-z]+\b/gi, ' ')
    .replace(/\b(?:IBFT|MBVCB)\b/gi, ' ')
    .replace(/^\s*QR\s*[-:]\s*/i, ' ')
    .replace(/\bCT\s+tu\s+\d+.*$/i, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractOrderId(
  text: string | null | undefined,
  customPrefixes: string[] = ['DH', 'ORD', 'PAY'],
  parserHint?: string | null,
): string | null {
  if (
    parserHint &&
    parserHint.trim() &&
    !BANK_REF_RE.test(parserHint.trim()) &&
    !/^\d{5,30}$/.test(parserHint.trim())
  ) {
    return parserHint.trim();
  }
  if (!text) return null;

  // Narrow to ND / Nội dung / Mô tả clause if present, then strip interbank wrappers
  const rawClean = normalizePushNotificationText(stripNoiseForBankParsing(text));
  const ndMatch = rawClean.match(
    /(?:\bND\b|\bNoiDung\b|ma don|don hang|m[oô]\s*t[aả]|description|n[oộ]i dung(?: giao d[iị]ch)?|noi dung(?: giao dich)?)[:\s\t-]+([^\n\r|]+)/i,
  );
  const candidateSource = ndMatch ? ndMatch[1].trim() : rawClean;
  const cleaned = stripInterbankWrapperNoise(candidateSource);
  if (!cleaned) return null;

  // 1. User-configured custom prefixes first (e.g. DH1024, SHOP88123, PAY247...)
  for (const rawPrefix of customPrefixes) {
    const p = rawPrefix.trim().slice(0, 24);
    if (!p) continue;
    const escaped = p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`\\b(${escaped}[-_]?[0-9A-Za-z_-]{2,32})\\b`, 'i');
    const m = cleaned.match(re);
    if (m && /\d/.test(m[1]) && !BANK_REF_RE.test(m[1])) {
      return m[1].toUpperCase();
    }
  }

  // 2. Built-in common VN merchant prefixes (TT, ORDER, BILL, INV, HD, DH, ORD, PAY)
  const builtinMatch = cleaned.match(
    /\b((?:TT|ORDER|BILL|INV|HD|DH|ORD|PAY)[-_]?[0-9A-Za-z_-]{3,36})\b/i,
  );
  if (builtinMatch && /\d/.test(builtinMatch[1]) && !BANK_REF_RE.test(builtinMatch[1])) {
    return builtinMatch[1].replace(/\s+/g, '');
  }

  // 3. Alphanumeric merchant order token starting with 2-8 letters and containing digits (e.g. ABC247XYZ, ORD5566)
  const tokenMatches = cleaned.matchAll(/\b([A-Za-z]{2,8}[-_]?[0-9]{2,12}[A-Za-z0-9]{0,16})\b/g);
  for (const m of tokenMatches) {
    const candidate = m[1];
    if (
      !BANK_REF_RE.test(candidate) &&
      !/^(?:VND|USD|ACB|VCB|TCB|TPB|VPB|BIDV|TIMO|CAKE|MBB|CTG|STB|VIB|MSB|HDB)$/i.test(candidate) &&
      !/-3d$/i.test(candidate)
    ) {
      return candidate.toUpperCase();
    }
  }

  return null;
}

function emptyResult(bankCode = 'OTHER', bankName = 'Ngân hàng'): ParsedTransactionResult {
  return {
    is_transaction: false,
    bank_code: bankCode,
    bank_name: bankName,
    amount: 0,
    transaction_type: 'credit',
    order_id: null,
    reference_code: null,
    account_number: null,
    sender_name: null,
    sender_account: null,
    sender_bank: null,
    transaction_date: null,
    balance_after: null,
    description: null,
    raw_fields: {},
  };
}

function cleanOwnerAccount(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const stripped = raw.replace(/\s*[-–].*$/, '').trim();
  const digits = stripped.match(/^[0-9]{6,18}$/);
  return digits ? digits[0] : stripped || null;
}

function parseCakeEmail(
  html: string,
  text: string,
  customPrefixes?: string[],
): ParsedTransactionResult {
  const res = emptyResult('CAKE', 'Cake by VPBank');
  const cleanText = text ? decodeHtmlEntities(text) : htmlToCleanText(html);
  const tableFields = extractHtmlTableKeyValues(html);
  res.raw_fields = { ...tableFields };

  let rawAmount: string | null = null;
  let rawBalance: string | null = null;
  let recvAcc: string | null = null;
  let sendAcc: string | null = null;
  let genericAcc: string | null = null;
  let senderName: string | null = null;
  let receiverName: string | null = null;
  let senderBank: string | null = null;
  let txTypeLabel: string | null = null;

  for (const [rawKey, val] of Object.entries(tableFields)) {
    const k = normalizeKey(rawKey);
    if (k.includes('sotien') || k === 'amount') {
      rawAmount = val;
    } else if (k.includes('sotaikhoannhan') || k.includes('taikhoannhan') || k === 'tknhan') {
      recvAcc = val.trim();
    } else if (k.includes('sotaikhoanchuyen') || k.includes('taikhoanchuyen') || k === 'tkchuyen') {
      sendAcc = val.trim();
    } else if (k === 'taikhoan' || k === 'sotaikhoan') {
      genericAcc = val.trim();
    } else if (k.includes('tennguoichuyen') || k === 'nguoichuyen') {
      senderName = val.trim();
    } else if (k.includes('tennguoinhan') || k === 'nguoinhan') {
      receiverName = val.trim();
    } else if (k.includes('nganhangchuyen') || k.includes('nganhangnhan')) {
      senderBank = val.trim();
    } else if (k.includes('loaigiaodich')) {
      txTypeLabel = val.trim();
    } else if (k.includes('magiaodich') || k === 'magd' || k === 'refno') {
      const m = val.match(/[0-9A-Za-z_-]{4,30}/);
      res.reference_code = m ? m[0] : val.trim();
    } else if (k.includes('ngaygiogiaodich') || k.includes('thoigian') || k.includes('ngaygiaodich')) {
      res.transaction_date = parseVnDateTimeToIso(val);
    } else if (k.includes('noidunggiao') || k.includes('noidung') || k.includes('loinhan') || k.includes('mota')) {
      res.description = val.trim();
    } else if (k.includes('sodumoi') || k.includes('soduhientai') || k.includes('sodusaugiaodich')) {
      rawBalance = val;
    }
  }

  // Plain-text / multiline label\nvalue fallbacks when HTML table is absent
  if (!recvAcc) {
    const m = cleanText.match(/(?:tài khoản nhận|tai khoan nhan)[:\t ]*\r?\n?\s*([^\n\r]+)/i);
    if (m) recvAcc = m[1].trim();
  }
  if (!sendAcc) {
    const m = cleanText.match(/(?:tài khoản chuyển|tai khoan chuyen)[:\t ]*\r?\n?\s*([^\n\r]+)/i);
    if (m) sendAcc = m[1].trim();
  }
  if (!genericAcc && !recvAcc && !sendAcc) {
    const m = cleanText.match(/(?:tài khoản|tai khoan)(?:\s+thanh\s+toán|\s+thanh\s+toan)?[:\t ]*\r?\n?\s*([0-9]{6,16})/i);
    if (m) genericAcc = m[1].trim();
  }
  if (!senderName) {
    const m = cleanText.match(/(?:tên người chuyển|ten nguoi chuyen)[:\t ]*\r?\n?\s*([^\n\r]+)/i);
    if (m) senderName = m[1].trim();
  }
  if (!rawAmount) {
    const m =
      cleanText.match(
        /(?:số tiền(?: giao dịch)?|so tien(?: giao dich)?)[:\t ]*\r?\n?\s*([+-]?\s*[0-9.,]{1,20}\s*(?:đ|vnd|d)?)/i,
      ) ||
      cleanText.match(
        /(?<![0-9A-Za-z])([+-]\s*[0-9]{1,3}(?:[.,][0-9]{3})+|[+-]\s*[0-9]{1,6})\s*(?:đ|vnd|\s+d)\b/i,
      );
    if (m) rawAmount = m[1];
  }
  if (!res.description) {
    const m = cleanText.match(/(?:nội dung giao dịch|noi dung giao dich|nội dung|noi dung)[:\t ]*\r?\n?\s*([^\n\r]+)/i);
    if (m) res.description = m[1].trim();
  }
  if (!res.reference_code) {
    const m = cleanText.match(/(?:mã giao dịch|ma giao dich|ma gd)[:\t ]*\r?\n?\s*([0-9A-Za-z_-]{4,30})/i);
    if (m) res.reference_code = m[1];
  }
  if (!res.transaction_date) {
    const m = cleanText.match(/(?:ngày giờ giao dịch|ngay gio giao dich)[:\t ]*\r?\n?\s*([^\n\r]+)/i);
    if (m) res.transaction_date = parseVnDateTimeToIso(m[1]);
  }

  const parsedAmt = parseNumericVnd(rawAmount);
  const parsedBal = parseNumericVnd(rawBalance);
  res.amount = parsedAmt.amount;
  res.balance_after = parsedBal.amount > 0 ? parsedBal.amount : null;

  if (parsedAmt.direction) {
    res.transaction_type = parsedAmt.direction;
  } else if (
    (txTypeLabel && /thanh toán|rút tiền/i.test(txTypeLabel) && !/trả lãi/i.test(txTypeLabel)) ||
    (/chuyển tiền đến|chuyển tiền đi|rút tiền|ghi nợ/i.test(cleanText) && rawAmount?.includes('-'))
  ) {
    res.transaction_type = 'debit';
  } else {
    res.transaction_type = 'credit';
  }

  // Cake owner-account mapping:
  // - On CREDIT (+): 'Tài khoản nhận' (or 'Tài khoản' on interest emails) is the Cake owner's account.
  // - On DEBIT  (-): 'Tài khoản chuyển' ('0901234567 - Tài khoản thanh toán') is the Cake owner's account,
  //                  while 'Tài khoản nhận' (external alias/account) is the recipient.
  if (res.transaction_type === 'debit') {
    res.account_number = cleanOwnerAccount(sendAcc || genericAcc);
    res.sender_account = recvAcc ? recvAcc.replace(/\s*[-–].*$/, '').trim() : null;
    res.sender_name = receiverName || senderName;
  } else {
    res.account_number = cleanOwnerAccount(recvAcc || genericAcc);
    res.sender_account = sendAcc ? sendAcc.replace(/\s*[-–].*$/, '').trim() : null;
    res.sender_name = senderName;
  }
  res.sender_bank = senderBank;

  res.order_id = extractOrderId(res.description || cleanText, customPrefixes);
  res.is_transaction = res.amount > 0;
  return res;
}

function parseAcbEmail(
  html: string,
  text: string,
  customPrefixes?: string[],
): ParsedTransactionResult {
  const res = emptyResult('ACB', 'ACB');
  const cleanText = text ? decodeHtmlEntities(text) : htmlToCleanText(html);
  const tableFields = extractHtmlTableKeyValues(html);
  res.raw_fields = { ...tableFields };

  let rawAmount: string | null = null;
  let rawBalance: string | null = null;
  let directionHint: TransactionDirection | null = null;

  for (const [rawKey, val] of Object.entries(tableFields)) {
    const k = normalizeKey(rawKey);
    if (k.includes('giaodichmoinhat') || k.includes('latesttransaction')) {
      rawAmount = val;
      if (/ghi có|credit/i.test(val)) directionHint = 'credit';
      else if (/ghi nợ|debit/i.test(val)) directionHint = 'debit';
    } else if (k.includes('noidung') || k.includes('content')) {
      res.description = val.trim();
    } else if (k.includes('sodumoi') || k.includes('updatedaccountbalance')) {
      rawBalance = val;
    }
  }

  if (!rawAmount) {
    const m = cleanText.match(
      /(?:giao d[iị]ch m[oớ]i nh[aấ]t|latest transaction)[:\s]*(?:ghi c[oó]|ghi n[oợ]|credit|debit)?[:\s]*([+-]?\s*[0-9.,]{1,20}\s*(?:đ|vnd|d)?)/i,
    );
    if (m) rawAmount = m[1];
  }
  if (!directionHint) {
    if (/ghi c[oó]|credit/i.test(cleanText)) directionHint = 'credit';
    else if (/ghi n[oợ]|debit/i.test(cleanText)) directionHint = 'debit';
  }
  if (!rawBalance) {
    const m = cleanText.match(
      /(?:s[oố] d[uư] m[oớ]i(?: c[uủ]a t[aà]i kho[aả]n tr[eê]n)? l[aà]|updated account balance)[:\s]*([0-9.,]{1,20}\s*(?:đ|vnd|d)?)/i,
    );
    if (m) rawBalance = m[1];
  }
  if (!res.description) {
    const m = cleanText.match(/(?:n[oộ]i dung giao d[iị]ch|content)[^\n\r:]{0,10}[:\t]([^\n\r]+)/i);
    if (m) res.description = m[1].replace(/\s*\.\s*$/, '').trim();
  }

  const accMatch =
    cleanText.match(/(?:t[aà]i kho[aả]n|tai khoan|account|updates your)\s*(?:s[oố]|no\.?)?[:\s]*([0-9]{6,16})/i) ||
    cleanText.match(/([0-9]{6,16})\s*(?:account|c[uủ]a Qu[yý] kh[aá]ch)/i);
  if (accMatch) res.account_number = accMatch[1].trim();

  const gdMatch = (res.description || cleanText).match(/\bGD\s+([0-9A-Za-z]{6,30})\b/);
  if (gdMatch) res.reference_code = gdMatch[1];

  const timeMatch = (res.description || cleanText).match(/\b(\d{2})(\d{2})(\d{2})-(\d{2}):(\d{2}):(\d{2})\b/);
  if (timeMatch) {
    const [, p1, p2, p3, hh, mm, ss] = timeMatch;
    let day = Number(p1);
    let month = Number(p2);
    const year = 2000 + Number(p3);
    if (month > 12 && day <= 12) [day, month] = [month, day];
    res.transaction_date = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}T${hh}:${mm}:${ss}+07:00`;
  }

  if (res.description) {
    const senderMatch = res.description.match(/^([A-Z\s]{3,35}?)\s+(?:CHUYEN TIEN|CHUYEN KHOAN|CK|THANH TOAN|GD)\b/i);
    if (senderMatch && !/^(ACB|MB|VCB|TCB|TPB|VPB|BIDV|TIMO|NGAN HANG)$/i.test(senderMatch[1].trim())) {
      res.sender_name = senderMatch[1].trim();
    }
  }

  const parsedAmt = parseNumericVnd(rawAmount);
  const parsedBal = parseNumericVnd(rawBalance);
  res.amount = parsedAmt.amount;
  res.balance_after = parsedBal.amount > 0 ? parsedBal.amount : null;
  res.transaction_type = directionHint || parsedAmt.direction || 'credit';
  res.order_id = extractOrderId(res.description || cleanText, customPrefixes);
  res.is_transaction = res.amount > 0;
  return res;
}

function parseTimoEmail(
  html: string,
  text: string,
  customPrefixes?: string[],
): ParsedTransactionResult {
  const res = emptyResult('TIMO', 'Timo');
  const cleanText = text ? decodeHtmlEntities(text) : htmlToCleanText(html);

  const accMatch =
    cleanText.match(/(?:T[aà]i kho[aả]n|Tai khoan)\s+([A-Za-z0-9\s]{3,25}?)\s+v[uừ]a\s+(?:t[aă]ng|gi[aả]m)/i) ||
    cleanText.match(/(?:TK|T[aà]i kho[aả]n|Tai khoan)[:\s]*([0-9]{6,16})/i);
  if (accMatch) res.account_number = accMatch[1].trim();

  const timoAmountMatch =
    cleanText.match(/(?:v[uừ]a\s+)?t[aă]ng\s+([+-]?\s*[0-9.,]{1,20}\s*(?:đ|vnd|d)?)\b/i) ||
    cleanText.match(/(?:v[uừ]a\s+)?(?:gi[aả]m|tr[uừ])\s+([+-]?\s*[0-9.,]{1,20}\s*(?:đ|vnd|d)?)\b/i) ||
    cleanText.match(/(?:s[oố] ti[eề]n|amount)[:\s]*([+-]?\s*[0-9.,]{1,20}\s*(?:đ|vnd|d)?)/i);

  if (!timoAmountMatch) {
    return res;
  }

  const parsedAmt = parseNumericVnd(timoAmountMatch[1]);
  res.amount = parsedAmt.amount;
  res.transaction_type = /gi[aả]m|tr[uừ]/i.test(timoAmountMatch[0])
    ? 'debit'
    : parsedAmt.direction || 'credit';

  const balMatch = cleanText.match(/(?:s[oố] d[uư] hi[eệ]n t[aạ]i|s[oố] d[uư] sau giao d[iị]ch)[:\s]*([0-9.,]{1,20}\s*(?:đ|vnd|d)?)/i);
  if (balMatch) {
    const pb = parseNumericVnd(balMatch[1]);
    res.balance_after = pb.amount > 0 ? pb.amount : null;
  }

  const descMatch = cleanText.match(/(?:m[oô] t[aả]|mo ta|n[oộ]i dung giao d[iị]ch|n[oộ]i dung|l[oờ]i nh[aắ]n)[^\n\r:]{0,10}[:\t]([^\n\r]+)/i);
  if (descMatch) {
    res.description = descMatch[1].replace(/\s*\.\s*$/, '').trim();
  }

  const ftMatch = (res.description || cleanText).match(/\b(FT[A-Z0-9]{6,40})\b/i);
  if (ftMatch) res.reference_code = ftMatch[1];

  const timeMatch = cleanText.match(
    /\b(?:v[aà]o|vao)\s+(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?:[\s,]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/i,
  );
  if (timeMatch) {
    const [, dd, mm, yyyy, hh = '00', mi = '00', ss = '00'] = timeMatch;
    res.transaction_date = `${yyyy}-${mm.padStart(2, '0')}-${dd.padStart(2, '0')}T${hh.padStart(2, '0')}:${mi.padStart(2, '0')}:${ss.padStart(2, '0')}+07:00`;
  }

  res.order_id = extractOrderId(res.description || cleanText, customPrefixes);
  res.is_transaction = res.amount > 0;
  return res;
}

function detectGenericBank(sender: string, subject: string, text: string): { code: string; name: string } {
  const headerProbe = `${sender} ${subject}`;

  const patterns: Array<[RegExp, string, string]> = [
    [/\b(VCB|VIETCOMBANK)\b/i, 'VCB', 'Vietcombank'],
    [/\b(MBBANK|MB BANK|\bMB\b)\b/i, 'MB', 'MBBank'],
    [/\b(TCB|TECHCOMBANK)\b/i, 'TCB', 'Techcombank'],
    [/\b(ACB)\b/i, 'ACB', 'ACB'],
    [/\b(TPB|TPBANK)\b/i, 'TPB', 'TPBank'],
    [/\b(VPB|VPBANK)\b/i, 'VPB', 'VPBank'],
    [/\b(BIDV)\b/i, 'BIDV', 'BIDV'],
    [/\b(ICB|VTB|CTG|VIETINBANK)\b/i, 'ICB', 'VietinBank'],
    [/\b(STB|SACOMBANK)\b/i, 'STB', 'Sacombank'],
    [/\b(VIB)\b/i, 'VIB', 'VIB'],
    [/\b(MSB)\b/i, 'MSB', 'MSB'],
    [/\b(HDB|HDBANK)\b/i, 'HDB', 'HDBank'],
    [/\b(SHB)\b/i, 'SHB', 'SHB'],
    [/\b(VBA|AGRIBANK)\b/i, 'VBA', 'Agribank'],
    [/\b(OCB)\b/i, 'OCB', 'OCB'],
    [/\b(LPB|LPBANK|LIENVIETPOSTBANK)\b/i, 'LPB', 'LPBank'],
    [/\b(SEAB|SEABANK)\b/i, 'SEAB', 'SeABank'],
    [/\b(EIB|EXIMBANK)\b/i, 'EIB', 'Eximbank'],
  ];

  for (const [re, code, name] of patterns) {
    if (re.test(headerProbe)) return { code, name };
  }

  // Match the bank appearing earliest BEFORE transfer description so recipient banks in ND: (e.g. "-TPB;") never hijack sender bank
  const preDescProbe = text.split(/(?:\|ND|\bND|N[oộ]i\s+dung|Noi\s+dung|M[oô]\s+t[aả])\s*:/i)[0] || text;
  for (const probe of [preDescProbe, text]) {
    let bestHit: { idx: number; code: string; name: string } | null = null;
    for (const [re, code, name] of patterns) {
      const m = re.exec(probe);
      if (m && (bestHit === null || m.index < bestHit.idx)) {
        bestHit = { idx: m.index, code, name };
      }
    }
    if (bestHit) return { code: bestHit.code, name: bestHit.name };
  }

  const found = findBank(sender);
  if (found) return { code: found.code, name: found.shortName };
  return { code: 'OTHER', name: sender || 'Ngân hàng' };
}

function parseGenericBankContent(
  sender: string,
  subject: string,
  html: string,
  text: string,
  customPrefixes?: string[],
): ParsedTransactionResult {
  const rawClean = text ? decodeHtmlEntities(text) : htmlToCleanText(html);
  const clean = normalizePushNotificationText(stripNoiseForBankParsing(rawClean));
  const { code, name } = detectGenericBank(sender, subject, clean);
  const res = emptyResult(code, name);
  const tableFields = extractHtmlTableKeyValues(html);
  res.raw_fields = { ...tableFields };

  if (
    /ưu đãi|khuyến mãi|mở thẻ|hoàn tiền lên đến|không phải giao dịch/i.test(clean) &&
    !/(?:SD TK|GD:|số dư mới|giao dịch mới nhất|[+-]\s*[0-9]{1,3}(?:[.,][0-9]{3})+\s*(?:VND|đ))/i.test(clean)
  ) {
    return res;
  }

  let rawAmount: string | null = null;
  let rawBalance: string | null = null;

  for (const [rawKey, val] of Object.entries(tableFields)) {
    const k = normalizeKey(rawKey);
    if (k.includes('sotien') && !k.includes('sotienphi')) rawAmount = val;
    else if (k.includes('taikhoannhan') || k.includes('taikhoannguon') || k.includes('sotaikhoan')) {
      const m = val.match(/[0-9]{6,16}/);
      if (m) res.account_number = m[0];
    } else if (k.includes('magiaodich') || k.includes('solenhgiaodich') || k === 'refno') {
      res.reference_code = val.trim();
    } else if (k.includes('noidung') || k.includes('mota') || k === 'content') {
      res.description = val.trim();
    } else if (k.includes('sodu')) {
      rawBalance = val;
    }
  }

  if (!rawAmount) {
    const m =
      // 1. Explicit labeled transaction amount
      clean.match(
        /(?:GD(?:\s+m[oớ]i)?|PS|so tien|s[oố] ti[eề]n|bi[eế]n d[oộ]ng|bien dong|giao d[iị]ch m[oớ]i nh[aấ]t|giao dich moi nhat)[:\s]*([+-]?\s*(?:[0-9]{1,3}(?:[.,][0-9]{3})+(?:[.,][0-9]{1,2})?|[0-9]{4,12}(?:[.,][0-9]{1,2})?))\s*(?:VND|vnd|đ|Đ|d)?(?![A-Za-z0-9_=-])/i,
      ) ||
      // 2. Signed amount with mandatory currency or thousand-separators (never matches +84988888888 phone numbers or -3D tokens)
      clean.match(
        /(?<![A-Za-z0-9_=-])([+-]\s*(?:[0-9]{1,3}(?:[.,][0-9]{3})+(?:[.,][0-9]{1,2})?|[0-9]{4,12}(?:[.,][0-9]{1,2})?))\s*(?:VND|vnd|đ|Đ|\s+d)(?![A-Za-z0-9_=-])/i,
      ) ||
      clean.match(
        /(?<![A-Za-z0-9_=-])([+-]\s*[0-9]{1,3}(?:[.,][0-9]{3})+(?:[.,][0-9]{1,2})?)(?![0-9.,A-Za-z_=-])/i,
      ) ||
      // 3. Unsigned formatted VND amount with explicit currency (e.g. "thanh toan 50.000 VND")
      clean.match(
        /(?<![A-Za-z0-9_=-])([0-9]{1,3}(?:[.,][0-9]{3})+(?:[.,][0-9]{1,2})?)\s*(?:VND|vnd|đ|Đ)(?![A-Za-z0-9_=-])/i,
      );
    if (m) rawAmount = m[1];
  }

  if (!rawBalance) {
    const bm = clean.match(
      /(?:SD|s[oố]\s*d[uư](?:\s+cu[oố]i|\s+m[oớ]i|\s+hi[eệ]n\s+t[aạ]i|\s+sau\s+giao\s+d[iị]ch)?|so\s*du(?:\s+cuoi|\s+moi|\s+hien\s+tai)?)[:\s]*([0-9]{1,3}(?:[.,][0-9]{3})+)\s*(?:VND|vnd|đ|d)?/i,
    );
    if (bm) rawBalance = bm[1];
  }

  if (!res.account_number) {
    const am = clean.match(
      /(?:SD\s+TK|TK|STK|T[aà]i\s+kho[aả]n|Tai\s+khoan|account)[:\s]*([xX*]{2,12}[0-9]{3,12}|[0-9]{6,18})/i,
    );
    if (am) res.account_number = am[1];
  }

  if (!res.description) {
    const dm =
      clean.match(/(?:\|ND|\bND|N[oộ]i dung(?: giao d[iị]ch)?|Noi dung|M[oô] t[aả]|L[yý] do)[:\s]+([^\n\r|]+)/i) ||
      clean.match(/\bRef\s+[A-Za-z0-9.]+\.([^\n\r]+)/i);
    if (dm) res.description = dm[1].replace(/\s*\.\s*$/, '').trim();
  }

  if (!res.reference_code) {
    const rm =
      clean.match(/\b(FT[0-9A-Za-z]{6,30})\b/i) ||
      clean.match(/\bRef[:\s]+([A-Za-z0-9._-]{4,30})/i) ||
      clean.match(/\b(?:S[oố]\s+GD|SO\s+GD|M[aã]\s+GD|Ma\s+GD|GD)[:\s]+([A-Za-z0-9_-]{5,30})/i) ||
      (res.description ? res.description.match(/^(\d{5,12})-[A-Z]{2,10};/) : null);
    if (rm) res.reference_code = rm[1].replace(/\.$/, '');
  }

  if (!res.transaction_date) {
    res.transaction_date = parseVnDateTimeToIso(clean);
  }

  const parsedAmt = parseNumericVnd(rawAmount);
  const parsedBal = parseNumericVnd(rawBalance);
  res.amount = parsedAmt.amount;
  res.balance_after = parsedBal.amount > 0 ? parsedBal.amount : null;

  if (parsedAmt.direction) {
    res.transaction_type = parsedAmt.direction;
  } else if (/ghi n[oợ]|debit|r[uú]t ti[eề]n|tr[uừ] ti[eề]n|chuy[eể]n ti[eề]n [đd]i|ph[ií] d[iị]ch v[uụ]/i.test(clean) && !clean.includes('+')) {
    res.transaction_type = 'debit';
  } else {
    res.transaction_type = 'credit';
  }

  if (res.amount > 0 && !res.description) {
    res.description = clean.replace(/\s+/g, ' ').trim().slice(0, 300);
  }
  res.order_id = extractOrderId(res.description || clean, customPrefixes);
  res.is_transaction = res.amount > 0;
  return res;
}

export function parseBankEmail(input: {
  from: string;
  subject: string;
  text?: string;
  html?: string;
  customPrefixes?: string[];
}): ParsedTransactionResult {
  const from = input.from || '';
  const subject = input.subject || '';
  const html = input.html || '';
  const text = input.text || '';
  const headerProbe = `${from} ${subject}`.toLowerCase();
  const bodyProbe = (text || htmlToCleanText(html)).slice(0, 800).toLowerCase();

  if (headerProbe.includes('cake.vn') || headerProbe.includes('[cake]') || bodyProbe.includes('cake by vpbank')) {
    const cakeRes = parseCakeEmail(html, text, input.customPrefixes);
    if (cakeRes.is_transaction) return cakeRes;
  }
  if (headerProbe.includes('acb.com.vn') || /\bacb\b/.test(headerProbe) || bodyProbe.includes('acb trân trọng thông báo')) {
    const acbRes = parseAcbEmail(html, text, input.customPrefixes);
    if (acbRes.is_transaction) return acbRes;
  }
  if (headerProbe.includes('timo.vn') || /\btimo\b/.test(headerProbe) || bodyProbe.includes('timo digital bank')) {
    const timoRes = parseTimoEmail(html, text, input.customPrefixes);
    if (timoRes.is_transaction) return timoRes;
  }

  return parseGenericBankContent(from, subject, html, text, input.customPrefixes);
}

export function parseBankNotification(input: {
  sender: string;
  subject?: string;
  text: string;
  customPrefixes?: string[];
}): ParsedTransactionResult {
  return parseBankEmail({
    from: input.sender,
    subject: input.subject || '',
    text: input.text,
    html: '',
    customPrefixes: input.customPrefixes,
  });
}

export function extractForwardConfirmation(
  sender: string,
  subject: string | null,
  text: string,
): ForwardConfirmationResult {
  const rawSender = sender || '';
  const addrMatch =
    rawSender.match(/<([^>]+)>/) ||
    rawSender.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/);
  const cleanSender = (addrMatch ? addrMatch[1] : rawSender).trim().toLowerCase();
  const isGoogleSender =
    cleanSender === 'forwarding-noreply@google.com' ||
    cleanSender === 'noreply@google.com' ||
    cleanSender.endsWith('.google.com') ||
    cleanSender.endsWith('@google.com');

  const combined = `${cleanSender} ${subject || ''} ${text}`.toLowerCase();
  const hasConfirmSignal =
    combined.includes('forwarding-noreply@google.com') ||
    combined.includes('xác nhận chuyển tiếp') ||
    combined.includes('gmail forwarding confirmation') ||
    combined.includes('mail.google.com/mail/vf-') ||
    combined.includes('mail-settings.google.com/mail/vf-');

  if (!isGoogleSender || !hasConfirmSignal) {
    return { isConfirmation: false, requestedBy: null, confirmationCode: null, confirmationLink: null };
  }

  // Strictly allow official Google Mail verification links only (blocks phishing URL injection)
  const linkMatch = text.match(/(https:\/\/mail(?:-settings)?\.google\.com\/mail\/vf-[A-Za-z0-9_%+-]+)/i);
  const codeMatch =
    text.match(/(?:mã xác nhận|confirmation code|mã xác minh|verification code)[\s:]+([a-zA-Z0-9]{4,16})/i) ||
    subject?.match(/#([0-9]{3,12})/);
  const emailMatch =
    text.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})\s+(?:đã yêu cầu|has requested)/i) ||
    subject?.match(/(?:từ|from)\s+([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/i);

  return {
    isConfirmation: true,
    requestedBy: emailMatch ? emailMatch[1].toLowerCase() : null,
    confirmationCode: codeMatch ? codeMatch[1] : null,
    confirmationLink: linkMatch ? linkMatch[1] : null,
  };
}
