import { describe, expect, it } from 'vitest';
import { crc16, generateVietQRPayload, buildVietQRImageUrl } from '../src/shared/vietqr';
import { findBank, VIETQR_BANKS } from '../src/shared/banks';

describe('VietQR & Banks Catalog', () => {
  it('resolves major Vietnamese banks by code, shortName, or BIN', () => {
    expect(VIETQR_BANKS.length).toBeGreaterThanOrEqual(35);
    expect(findBank('TPB')?.bin).toBe('970423');
    expect(findBank('Vietcombank')?.code).toBe('VCB');
    expect(findBank('970416')?.code).toBe('ACB');
    expect(findBank('Cake by VPBank')?.code).toBe('CAKE');
  });

  it('generates valid EMVCo NAPAS247 QR strings with accurate CRC16', () => {
    const dynamicQr = generateVietQRPayload({
      bin: '970423',
      accountNumber: '1234567890',
      amount: 150000,
      addInfo: 'DH1024',
    });
    expect(dynamicQr.startsWith('000201010212')).toBe(true);
    expect(dynamicQr).toContain('A000000727');
    expect(dynamicQr).toContain('1234567890');
    expect(dynamicQr).toContain('5406150000');
    expect(dynamicQr).toContain('0806DH1024');
    // Verify trailing CRC16 matches payload prefix including '6304'
    const bodyWithoutCrc = dynamicQr.slice(0, -4);
    const expectedCrc = crc16(bodyWithoutCrc);
    expect(dynamicQr.slice(-4)).toBe(expectedCrc);
  });

  it('generates static QR (tag 01 = 11) when amount is omitted or zero', () => {
    const staticQr = generateVietQRPayload({
      bin: '970416',
      accountNumber: '10203040',
    });
    expect(staticQr.startsWith('000201010211')).toBe(true);
  });

  it('builds VietQR image URL with query params', () => {
    const url = buildVietQRImageUrl({
      bankCode: 'ACB',
      accountNumber: '10203040',
      accountHolder: 'NGUYEN VAN A',
      amount: 50000,
      addInfo: 'DH999',
    });
    expect(url).toContain('https://img.vietqr.io/image/ACB-10203040-compact2.png');
    expect(url).toContain('amount=50000');
    expect(url).toContain('addInfo=DH999');
  });
});
