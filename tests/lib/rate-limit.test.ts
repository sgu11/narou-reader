import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';

let trustForwardedIp = false;
vi.mock('@/lib/env', () => ({
  env: {
    get TRUST_FORWARDED_IP() {
      return trustForwardedIp;
    },
  },
}));

const { __getClientIpForTest } = await import('@/lib/rate-limit');

function makeReq(headers: Record<string, string>) {
  return {
    headers: new Headers(headers),
  } as unknown as import('next/server').NextRequest;
}

describe('getClientIp', () => {
  beforeEach(() => {
    trustForwardedIp = false;
  });

  afterEach(() => {
    trustForwardedIp = false;
  });

  describe('TRUST_FORWARDED_IP=true (proxy owns the headers)', () => {
    beforeEach(() => {
      trustForwardedIp = true;
    });

    it('prefers x-real-ip', () => {
      expect(__getClientIpForTest(makeReq({ 'x-real-ip': '1.2.3.4' }))).toBe('1.2.3.4');
    });

    it('uses first x-forwarded-for entry (leftmost = original client)', () => {
      expect(
        __getClientIpForTest(makeReq({ 'x-forwarded-for': '1.2.3.4, 198.51.100.1, 198.51.100.2' }))
      ).toBe('1.2.3.4');
    });

    it('trims whitespace in forwarded-for', () => {
      expect(
        __getClientIpForTest(makeReq({ 'x-forwarded-for': '  5.6.7.8  , 198.51.100.1' }))
      ).toBe('5.6.7.8');
    });

    it("falls back to 'unknown' when no headers set", () => {
      expect(__getClientIpForTest(makeReq({}))).toBe('unknown');
    });
  });

  describe('TRUST_FORWARDED_IP=false (default — untrusted)', () => {
    beforeEach(() => {
      trustForwardedIp = false;
    });

    it("ignores x-real-ip and returns 'unknown'", () => {
      expect(__getClientIpForTest(makeReq({ 'x-real-ip': '1.2.3.4' }))).toBe('unknown');
    });

    it("ignores x-forwarded-for and returns 'unknown'", () => {
      expect(__getClientIpForTest(makeReq({ 'x-forwarded-for': '1.2.3.4, 198.51.100.1' }))).toBe(
        'unknown'
      );
    });

    it("returns 'unknown' and never leaks a spoofed value", () => {
      expect(
        __getClientIpForTest(makeReq({ 'x-real-ip': '9.9.9.9', 'x-forwarded-for': '1.2.3.4' }))
      ).toBe('unknown');
      expect(__getClientIpForTest(makeReq({ 'x-real-ip': '9.9.9.9' }))).not.toBe('9.9.9.9');
    });
  });
});
