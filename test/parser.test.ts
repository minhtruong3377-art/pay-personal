import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import PostalMime from 'postal-mime';
import { describe, expect, it } from 'vitest';
import {
  parseBankEmail,
  parseBankNotification,
  splitNotificationBatch,
  extractForwardConfirmation,
  extractOrderId,
} from '../src/worker/parser';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

describe('Unified Bank Email & Notification Parser', () => {
  it('parses Cake by VPBank .eml fixture accurately', async () => {
    const emlPath = path.resolve(__dirname, './fixtures/cake.eml');
    const raw = fs.readFileSync(emlPath);
    const mime = await new PostalMime().parse(raw);

    const result = parseBankEmail({
      from: mime.from?.address || '',
      subject: mime.subject || '',
      text: mime.text || '',
      html: mime.html || '',
    });

    expect(result.is_transaction).toBe(true);
    expect(result.bank_code).toBe('CAKE');
    expect(result.amount).toBe(5000);
    expect(result.transaction_type).toBe('credit');
    expect(result.account_number).toBe('0901234567');
    expect(result.sender_name).toBe('NGUYEN VAN A');
    expect(result.reference_code).toBe('490700001');
    expect(result.transaction_date).toBe('2026-08-31T23:15:51+07:00');
    expect(result.description).toBe('Chuyen khoan ca nhan');
    expect(result.order_id).toBeNull();
  });

  it('parses ACB HTML-only .eml fixture accurately via PostalMime', async () => {
    const emlPath = path.resolve(__dirname, './fixtures/acb.eml');
    const raw = fs.readFileSync(emlPath);
    const mime = await new PostalMime().parse(raw);

    const result = parseBankEmail({
      from: mime.from?.address || '',
      subject: mime.subject || '',
      text: mime.text || '',
      html: mime.html || '',
    });

    expect(result.is_transaction).toBe(true);
    expect(result.bank_code).toBe('ACB');
    expect(result.amount).toBe(10000);
    expect(result.balance_after).toBe(50000);
    expect(result.transaction_type).toBe('credit');
    expect(result.account_number).toBe('10203040');
    expect(result.sender_name).toBe('TRAN THI B');
    expect(result.reference_code).toBe('6259TESTREF00001');
    expect(result.transaction_date).toBe('2026-09-16T20:50:34+07:00');
    // Plain transfer with no order code must NOT mistake GD reference for merchant order_id
    expect(result.order_id).toBeNull();
  });

  it('parses Cake outgoing DEBIT emails keeping Cake owner account_number instead of recipient alias', () => {
    const debitHtml = `<table>
      <tr><td>Tài khoản chuyển</td><td>0901234567 - Tài khoản thanh toán</td></tr>
      <tr><td>Tài khoản nhận</td><td>VQRQDEMO0001</td></tr>
      <tr><td>Tên người nhận</td><td>LE VAN C</td></tr>
      <tr><td>Ngân hàng nhận</td><td>MBBank</td></tr>
      <tr><td>Loại giao dịch</td><td>Chuyển tiền ngoài CAKE</td></tr>
      <tr><td>Mã giao dịch</td><td>530300001</td></tr>
      <tr><td>Ngày giờ giao dịch</td><td>21/11/2026, 07:46:06</td></tr>
      <tr><td>Số tiền</td><td>-36.000 đ</td></tr>
      <tr><td>Phí giao dịch</td><td>0 đ</td></tr>
      <tr><td>Nội dung giao dịch</td><td>DYQKGEBZX</td></tr>
    </table>`;

    const res = parseBankEmail({
      from: 'no-reply@cake.vn',
      subject: '[CAKE] Thông báo giao dịch thành công',
      html: debitHtml,
    });

    expect(res.is_transaction).toBe(true);
    expect(res.bank_code).toBe('CAKE');
    expect(res.transaction_type).toBe('debit');
    expect(res.amount).toBe(36000);
    expect(res.account_number).toBe('0901234567');
    expect(res.sender_account).toBe('VQRQDEMO0001');
    expect(res.reference_code).toBe('530300001');
    expect(res.transaction_date).toBe('2026-11-21T07:46:06+07:00');
  });

  it('parses Cake interest payment email with single-digit amount and ISO date', () => {
    const interestHtml = `<table>
      <tr><td>Tài khoản</td><td>0901234567 - Tài khoản thanh toán</td></tr>
      <tr><td>Loại giao dịch</td><td>Trả lãi tài khoản thanh toán</td></tr>
      <tr><td>Mã giao dịch</td><td>520900001</td></tr>
      <tr><td>Ngày giờ giao dịch</td><td>2026-11-01 11:46:55</td></tr>
      <tr><td>Số tiền</td><td>+7 đ</td></tr>
      <tr><td>Nội dung giao dịch</td><td>Trả lãi tài khoản thanh toán</td></tr>
    </table>`;

    const res = parseBankEmail({
      from: 'no-reply@cake.vn',
      subject: 'Trả lãi tài khoản thanh toán',
      html: interestHtml,
    });

    expect(res.is_transaction).toBe(true);
    expect(res.bank_code).toBe('CAKE');
    expect(res.transaction_type).toBe('credit');
    expect(res.amount).toBe(7);
    expect(res.account_number).toBe('0901234567');
    expect(res.reference_code).toBe('520900001');
    expect(res.transaction_date).toBe('2026-11-01T11:46:55+07:00');
    expect(res.order_id).toBeNull();
  });

  it('extracts merchant order codes cleanly across interbank wrappers (MBVCB, ZP, O5, FT, IBFT, QR)', () => {
    const sampleDescriptions: Array<[string, string | null]> = [
      [
        'MBVCB.12345678901.6307BFTVGLFQJZ74.ORD247ZDD82VFGUU.CT tu 1012345678 NGUYEN VAN A toi 0901234567 TRAN THI B tai CAKE',
        'ORD247ZDD82VFGUU',
      ],
      ['ORD247KMEEBDJBKQ FT26324030740000', 'ORD247KMEEBDJBKQ'],
      ['ZP262880979081 PAY247ZID6479EIW', 'PAY247ZID6479EIW'],
      ['O5CH7KQFIG3E DH247570BH0BRO5', 'DH247570BH0BRO5'],
      ['IBFT SHOP2471ODW0JGU9I', 'SHOP2471ODW0JGU9I'],
      ['QR - INV247HHJBOGYE5O', 'INV247HHJBOGYE5O'],
      ['ORDER999888', 'ORDER999888'],
      ['NGUYEN VAN A chuyen tien', null],
      ['Chuyen khoan tu Cake', null],
      ['NAP SHOP', null],
    ];

    for (const [desc, expectedOrder] of sampleDescriptions) {
      expect(extractOrderId(desc)).toBe(expectedOrder);
    }
  });

  it('parses ACB balance alert email with GD reference and order code', () => {
    const result = parseBankEmail({
      from: 'mailalert@acb.com.vn',
      subject: 'ACB - Dich vu bao so du tu dong',
      text: 'Kính gửi Quý khách hàng. ACB trân trọng thông báo tài khoản 10203040 của Quý khách đã thay đổi số dư như sau: Số dư mới của tài khoản trên là: 50,000.00 VND tính đến 16/09/2026. Giao dịch mới nhất:Ghi có +10,000.00 VND. Nội dung giao dịch: TRAN THI B CHUYEN TIEN DH8899 GD 6259TESTREF00001 160926-20:50:34.',
      customPrefixes: ['DH'],
    });

    expect(result.is_transaction).toBe(true);
    expect(result.bank_code).toBe('ACB');
    expect(result.amount).toBe(10000);
    expect(result.transaction_type).toBe('credit');
    expect(result.account_number).toBe('10203040');
    expect(result.order_id).toBe('DH8899');
    expect(result.reference_code).toBe('6259TESTREF00001');
    expect(result.balance_after).toBe(50000);
  });

  it('parses ACB debit email (Ghi nợ) and rejects +84 phone numbers from inflating amount', () => {
    const debitAcb = parseBankEmail({
      from: 'mailalert@acb.com.vn',
      subject: 'ACB-Dich vu bao so du tu dong',
      text: 'ACB trân trọng thông báo tài khoản 10203040 đã thay đổi số dư. Số dư mới của tài khoản trên là: 40,000.00 VND. Giao dịch mới nhất:Ghi nợ -10,000.00 VND. Nội dung giao dịch: CHUYEN TIEN DEN +84988888888 GD 99887766AABB 261126-09:15:00.',
    });
    expect(debitAcb.is_transaction).toBe(true);
    expect(debitAcb.transaction_type).toBe('debit');
    expect(debitAcb.amount).toBe(10000);

    const phoneSms = parseBankNotification({
      sender: 'ACB',
      text: 'So dien thoai +84988888888 chuyen tien thanh toan 50.000 VND ND: DH10',
    });
    expect(phoneSms.amount).toBe(50000);
    expect(phoneSms.order_id).toBe('DH10');
  });

  it('parses Timo HTML email notification', () => {
    const timoHtml = `
      <div class="template__body">
        <p><span class="customer-name">Nguyen Van A</span> thân mến,</p>
        <p>Tài khoản Spend Account vừa tăng 125.000 VND vào 17/09/2026 07:30. Số dư hiện tại: 525.000 VND.</p>
        <p>Mô tả: ORD-20260917-8899 FT26253904002496.</p>
      </div>
    `;
    const result = parseBankEmail({
      from: 'support@timo.vn',
      subject: 'Thông báo biến động số dư Timo',
      html: timoHtml,
    });

    expect(result.is_transaction).toBe(true);
    expect(result.bank_code).toBe('TIMO');
    expect(result.amount).toBe(125000);
    expect(result.transaction_type).toBe('credit');
    expect(result.order_id).toBe('ORD-20260917-8899');
    expect(result.reference_code).toBe('FT26253904002496');
    expect(result.balance_after).toBe(525000);
  });

  it('parses generic SMS / app notifications across major VN banks without cross-bank hijacking', () => {
    const vcbWithCakeWord = parseBankNotification({
      sender: 'Vietcombank',
      text: 'VCB: So du TK 0071001234567 +250,000VND. ND: Mua banh sinh nhat cake ORD5566',
      customPrefixes: ['ORD'],
    });
    expect(vcbWithCakeWord.bank_code).toBe('VCB');
    expect(vcbWithCakeWord.amount).toBe(250000);
    expect(vcbWithCakeWord.order_id).toBe('ORD5566');

    const mbWithAcbWord = parseBankNotification({
      sender: 'MBBank',
      text: 'TK 0123456789|GD: +1,500,000VND 26/11/26 15:00|SD: 12,000,000VND|ND: Cafe can ACB DH202699',
      customPrefixes: ['DH'],
    });
    expect(mbWithAcbWord.bank_code).toBe('MB');
    expect(mbWithAcbWord.amount).toBe(1500000);
    expect(mbWithAcbWord.order_id).toBe('DH202699');
  });

  it('rejects marketing / promotional emails and empty Cake security probes', () => {
    const promo = parseBankEmail({
      from: 'newsletter@timo.vn',
      subject: 'Khám phá ưu đãi thẻ tín dụng mới tại Timo',
      text: 'Chào bạn, hãy mở thẻ tín dụng ngay hôm nay để nhận ưu đãi hoàn tiền lên đến 1.000.000 VND khi chi tiêu!',
    });
    expect(promo.is_transaction).toBe(false);

    const securityProbe = parseBankEmail({
      from: 'noreply@cake.vn',
      subject: 'Test Security',
      text: 'Test',
    });
    expect(securityProbe.is_transaction).toBe(false);
  });

  it('detects both legacy mail.google.com and mail-settings.google.com Gmail confirmation links', () => {
    const sampleConfirm = extractForwardConfirmation(
      'Nhóm Gmail <forwarding-noreply@google.com>',
      'Gmail Xác nhận chuyển tiếp – Nhận thư từ demo.user@gmail.com',
      'demo.user@gmail.com đã yêu cầu tự động chuyển tiếp thư đến địa chỉ email của bạn. Vui lòng nhấp vào đường liên kết bên dưới: https://mail-settings.google.com/mail/vf-sample-token-12345',
    );
    expect(sampleConfirm.isConfirmation).toBe(true);
    expect(sampleConfirm.requestedBy).toBe('demo.user@gmail.com');
    expect(sampleConfirm.confirmationLink).toBe(
      'https://mail-settings.google.com/mail/vf-sample-token-12345',
    );
  });

  it('parses iPhone Agribank and TPBank push notifications with glued lines and masked accounts', () => {
    const agribankOut = parseBankNotification({
      sender: 'Webhook',
      text: 'Agribank: 21:00 26/11/2026 Tài khoản 1900123456789: -20,000VND. Nội dung giao dịch: 777186-TPB;1234567890;NGUYEN VAN A chuyen tien. Số dư cuối: 56,056VND',
    });
    expect(agribankOut.is_transaction).toBe(true);
    expect(agribankOut.bank_code).toBe('VBA');
    expect(agribankOut.bank_name).toBe('Agribank');
    expect(agribankOut.transaction_type).toBe('debit');
    expect(agribankOut.amount).toBe(20000);
    expect(agribankOut.account_number).toBe('1900123456789');
    expect(agribankOut.balance_after).toBe(56056);
    expect(agribankOut.transaction_date).toBe('2026-11-26T21:00:00+07:00');
    expect(agribankOut.reference_code).toBe('777186');
    expect(agribankOut.description).toBe('777186-TPB;1234567890;NGUYEN VAN A chuyen tien');
    expect(agribankOut.order_id).toBeNull();

    const tpbankIn = parseBankNotification({
      sender: 'Webhook',
      text: '(TPBank): 26/11/26;21:00TK: xxxx4567890PS:+20.000VNDSD: 83.049VNDSD KHA DUNG: 83.049VNDND: TPB;1234567890;NGUYEN VAN A chuyen tienSO GD: 667ITC1260000011',
    });
    expect(tpbankIn.is_transaction).toBe(true);
    expect(tpbankIn.bank_code).toBe('TPB');
    expect(tpbankIn.bank_name).toBe('TPBank');
    expect(tpbankIn.transaction_type).toBe('credit');
    expect(tpbankIn.amount).toBe(20000);
    expect(tpbankIn.account_number).toBe('xxxx4567890');
    expect(tpbankIn.balance_after).toBe(83049);
    expect(tpbankIn.transaction_date).toBe('2026-11-26T21:00:00+07:00');
    expect(tpbankIn.reference_code).toBe('667ITC1260000011');
    expect(tpbankIn.description).toBe('TPB;1234567890;NGUYEN VAN A chuyen tien');
    expect(tpbankIn.order_id).toBeNull();

    const tpbankOrder = parseBankNotification({
      sender: 'Webhook',
      text: '(TPBank): 26/11/26;21:05TK: xxxx4567890PS:+150.000VNDSD: 233.049VNDSD KHA DUNG: 233.049VNDND: DH202699 thanh toan donSO GD: 667ITC1260000099',
      customPrefixes: ['DH'],
    });
    expect(tpbankOrder.amount).toBe(150000);
    expect(tpbankOrder.order_id).toBe('DH202699');
    expect(tpbankOrder.reference_code).toBe('667ITC1260000099');
    expect(tpbankOrder.description).toBe('DH202699 thanh toan don');

    const agribankIn = parseBankNotification({
      sender: 'Webhook',
      text: 'Agribank thông báoAgribank: 20:59 26/11/2026 Tài khoản 1900123456789: +20,000VND. Nội dung giao dịch: NGUYEN VAN A chuyen tien. Số dư cuối: 76,056VND',
    });
    expect(agribankIn.is_transaction).toBe(true);
    expect(agribankIn.bank_code).toBe('VBA');
    expect(agribankIn.transaction_type).toBe('credit');
    expect(agribankIn.amount).toBe(20000);
    expect(agribankIn.balance_after).toBe(76056);
    expect(agribankIn.transaction_date).toBe('2026-11-26T20:59:00+07:00');
    expect(agribankIn.description).toBe('NGUYEN VAN A chuyen tien');
  });

  it('splits concatenated iPhone notification blobs into distinct bank notification segments', () => {
    const rawIphoneBlob =
      'Agribank: 21:00 26/11/2026 Tài khoản 1900123456789: -20,000VND. Nội dung giao dịch: 777186-TPB;1234567890;NGUYEN VAN A chuyen tien. Số dư cuối: 56,056VND (TPBank): 26/11/26;21:00TK: xxxx4567890PS:+20.000VNDSD: 83.049VNDSD KHA DUNG: 83.049VNDND: TPB;1234567890;NGUYEN VAN A chuyen tienSO GD: 667ITC1260000011Agribank thông báoAgribank: 20:59 26/11/2026 Tài khoản 1900123456789: +20,000VND. Nội dung giao dịch: NGUYEN VAN A chuyen tien. Số dư cuối: 76,056VNDAgribank thông báoAgribank: 20:56 26/11/2026 Tài khoản 1900123456789: -10,000VND. Nội dung giao dịch: 978591-TPB;1234567890;NGUYEN VAN A chuyen tien. Số dư cuối: 66,056VND';

    const parts = splitNotificationBatch(rawIphoneBlob);
    expect(parts).toHaveLength(4);
    expect(parts[0]).toContain('Agribank: 21:00');
    expect(parts[1]).toContain('(TPBank): 26/11/26;21:00');
    expect(parts[2]).toContain('Agribank: 20:59');
    expect(parts[3]).toContain('Agribank: 20:56');
  });
});
