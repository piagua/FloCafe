import { createHash } from 'crypto';
import type { Request } from 'express';
import { getCurrencyMinorUnitFactor, getCurrencyFractionDigits } from '../countries';

const MAX_IDEMPOTENCY_KEY_LENGTH = 128;

export function canonicalizePaymentRequest(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalizePaymentRequest).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value as Record<string, unknown>)
      .sort()
      .map(
        (key) =>
          `${JSON.stringify(key)}:${canonicalizePaymentRequest((value as Record<string, unknown>)[key])}`,
      )
      .join(',')}}`;
  }
  if (value === undefined) return 'undefined';
  return JSON.stringify(value);
}

export function paymentRequestHash(billId: string, payments: unknown, customerId: unknown): string {
  return createHash('sha256')
    .update(canonicalizePaymentRequest({ billId, payments, customer_id: customerId }))
    .digest('hex');
}

export function paymentIdempotencyKey(req: Request): string | null {
  const supplied = req.get('Idempotency-Key')?.trim();
  if (!supplied) return null;
  if (supplied.length > MAX_IDEMPOTENCY_KEY_LENGTH || !/^[\x21-\x7e]+$/.test(supplied)) {
    throw Object.assign(new Error('Idempotency-Key is invalid or too long'), { statusCode: 400 });
  }
  return supplied;
}

export function paymentAmountMinorUnits(
  value: unknown,
  currency: string,
  label = 'Payment amount',
): number {
  if (typeof value !== 'number' && typeof value !== 'string') {
    throw Object.assign(new Error(`${label} must be a finite number greater than zero`), {
      statusCode: 400,
    });
  }
  const decimals = getCurrencyFractionDigits(currency);
  const factor = getCurrencyMinorUnitFactor(currency);
  const text = String(value).trim();
  const pattern = decimals === 0 ? /^\d+$/ : new RegExp(`^\\d+(?:\\.\\d{1,${decimals}})?$`);
  if (!pattern.test(text)) {
    const decDesc = decimals === 0 ? 'without decimals' : `with at most ${decimals} decimal places`;
    throw Object.assign(
      new Error(`${label} must be a finite number greater than zero ${decDesc}`),
      { statusCode: 400 },
    );
  }
  const parsed = Number(text);
  const minorUnits = Math.round(parsed * factor);
  if (!Number.isFinite(parsed) || parsed <= 0 || !Number.isSafeInteger(minorUnits)) {
    throw Object.assign(new Error(`${label} must be a finite number greater than zero`), {
      statusCode: 400,
    });
  }
  return minorUnits;
}

export function paymentAmountCents(value: unknown, label = 'Payment amount'): number {
  return paymentAmountMinorUnits(value, 'USD', label);
}
