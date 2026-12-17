import { describe, expect, it } from 'vitest';
import { headsetStatusSchema } from '../src/types/headset';

const status = { enabled: true, addresses: [], pairing: null, devices: [], usb: false };

describe('headset addresses from the server', () => {
  it('accepts HTTPS network and loopback addresses with their actual ports', () => {
    const addresses = ['https://192.168.1.20:8443', 'https://127.0.0.1:18443', 'https://[::1]:8443'];
    expect(headsetStatusSchema.parse({ ...status, addresses }).addresses).toEqual(addresses);
  });

  it('rejects malformed and non-HTTPS addresses before they can become open links', () => {
    for (const address of ['192.168.1.20:8443', 'http://192.168.1.20:8443', 'javascript:alert(1)', 'https://']) {
      expect(headsetStatusSchema.safeParse({ ...status, addresses: [address] }).success, address).toBe(false);
    }
  });
});
