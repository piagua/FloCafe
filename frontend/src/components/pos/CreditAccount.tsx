'use client';
import { useEffect, useRef, useState } from 'react';
import { useTranslations, useLocale } from 'use-intl';
import api from '@/lib/api';
import { useFormatCurrency } from '@/hooks/useFormatCurrency';

type Account = {
  customer: string;
  currency: string;
  factor: number;
  canCharge: boolean;
  canConfigure: boolean;
  canCollect: boolean;
  canApprove: boolean;
  row: null | {
    status: string;
    limit_minor: number;
    balance_minor: number;
    revision: number;
    grace_days: number;
  };
  quote: null | {
    availableMinor: number;
    overdueMinor: number;
    due: string;
    reason: string | null;
  };
  history: Array<{
    id: number;
    factor: number;
    payment_method: string;
    amount_minor: number;
    balance_after_minor: number;
    business_date: string;
    receipt_ref: string;
    reversed: string | null;
  }>;
  requests: Array<{
    id: string;
    repayment_id: number;
    reason: string;
    independent: number;
    decision: null | 'approve' | 'reject';
  }>;
};
export function useCredit(customer: string, refresh = 0) {
  const [result, setResult] = useState<{ data: Account; revision: number } | null>(null);
  useEffect(() => {
    let live = true;
    if (customer)
      api
        .get('/bills/credit/' + encodeURIComponent(customer))
        .then((r) => {
          if (live) setResult({ data: r.data, revision: refresh });
        })
        .catch(() => {
          if (live) setResult(null);
        });
    return () => {
      live = false;
    };
  }, [customer, refresh]);
  return result?.data.customer === customer && result.revision === refresh ? result.data : null;
}
function minor(value: string, factor: number) {
  const [whole, fraction = ''] = value.trim().split('.');
  const precision = Math.log10(factor);
  if (!/^\d+(\.\d+)?$/.test(value.trim()) || fraction.length > precision) throw Error();
  const result = Number(whole + fraction.padEnd(precision, '0'));
  if (!Number.isSafeInteger(result)) throw Error();
  return result;
}
export function CreditAccount({ customer, name }: { customer: string; name: string }) {
  const t = useTranslations('customerCredit');
  const [show, setShow] = useState(false);
  const [refresh, reload] = useState(0);
  const data = useCredit(show ? customer : '', refresh);
  const ref = useRef<HTMLDialogElement>(null);
  const fmt = useFormatCurrency();
  const locale = useLocale();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const url = '/bills/credit/' + encodeURIComponent(customer);
  const attempt = useRef<{ fingerprint: string; key: string } | null>(null);
  const [method, setMethod] = useState('cash');
  async function act(fn: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setMessage('');
    try {
      await fn();
      reload((v) => v + 1);
      setMessage(t('saved'));
    } catch {
      setMessage(t('failed'));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button
        type="button"
        className="min-h-11 min-w-11 rounded-lg border px-2 py-1 text-sm text-brand"
        onClick={() => {
          reload((v) => v + 1);
          setShow(true);
          setMessage('');
          ref.current?.showModal();
        }}
      >
        {t('title')}
      </button>
      <dialog
        ref={ref}
        onClose={() => setShow(false)}
        className="m-auto max-h-[85vh] w-[min(94vw,32rem)] overflow-auto [overflow-wrap:anywhere] rounded-2xl bg-card p-5 text-start text-foreground shadow-xl backdrop:bg-black/50"
      >
        <div className="mb-4 flex items-center justify-between gap-2">
          <h2 className="min-w-0 font-semibold">
            {t('title')} · <bdi>{name}</bdi>
          </h2>
          <button
            type="button"
            className="min-h-11 min-w-11 shrink-0 rounded-lg border px-3 py-2"
            onClick={() => ref.current?.close()}
          >
            {t('close')}
          </button>
        </div>
        {message && (
          <p role="status" className="my-2 text-sm">
            {message}
          </p>
        )}
        {!data ? (
          <p>{t('unavailable')}</p>
        ) : (
          <div className="space-y-4">
            <div className="rounded-xl bg-muted p-3 text-sm">
              <div>
                {t('balance')}{' '}
                <bdi className="font-semibold">
                  {fmt((data.row?.balance_minor || 0) / data.factor)}
                </bdi>
              </div>
              {data.canCharge && data.quote && (
                <div>
                  {t('available')} <bdi>{fmt(data.quote.availableMinor / data.factor)}</bdi>
                </div>
              )}
              {data.canCharge && !!data.quote?.overdueMinor && (
                <div>
                  {t('overdue')} <bdi>{fmt(data.quote.overdueMinor / data.factor)}</bdi>
                </div>
              )}
              {data.row?.status === 'suspended' && <strong>{t('suspended')}</strong>}
            </div>
            {data.canConfigure && (
              <form
                key={data.row?.revision}
                className="grid grid-cols-1 gap-3"
                onSubmit={(event) => {
                  event.preventDefault();
                  const fields = new FormData(event.currentTarget);
                  void act(async () => {
                    await api.post(url + '/policy', {
                      currency: data.currency,
                      limitMinor: minor(String(fields.get('limit')), data.factor),
                      graceDays: Number(fields.get('days')),
                      status: fields.get('enabled') ? 'active' : 'suspended',
                      expectedRevision: data.row?.revision || 0,
                    });
                  });
                }}
              >
                <label>
                  {t('limit')} ({data.currency})
                  <input
                    required
                    type="number"
                    dir="ltr"
                    min="0"
                    step={1 / data.factor}
                    name="limit"
                    defaultValue={(data.row?.limit_minor || 0) / data.factor}
                    className="min-h-11 w-full rounded-lg border bg-background p-2"
                  />
                </label>
                <label>
                  {t('days')}
                  <input
                    name="days"
                    required
                    type="number"
                    dir="ltr"
                    step="1"
                    min="0"
                    defaultValue={data.row?.grace_days || 0}
                    className="min-h-11 w-full rounded-lg border bg-background p-2"
                  />
                </label>
                <label>
                  <input
                    type="checkbox"
                    name="enabled"
                    defaultChecked={data.row?.status === 'active'}
                  />{' '}
                  {t('active')}
                </label>
                <button disabled={busy} className="min-h-11 rounded-lg border p-2 font-semibold">
                  {t('save')}
                </button>
              </form>
            )}
            {data.canCollect && data.row && data.row.balance_minor > 0 && (
              <form
                className="grid grid-cols-1 gap-2 border-t pt-3"
                onSubmit={(event) => {
                  event.preventDefault();
                  const fields = new FormData(event.currentTarget);
                  void act(async () => {
                    const payload = {
                      amountMinor: minor(String(fields.get('amount')), data.factor),
                      currency: data.currency,
                      method: fields.get('method'),
                      reference: fields.get('ref'),
                    };
                    const fingerprint = JSON.stringify(payload);
                    if (!attempt.current || attempt.current.fingerprint !== fingerprint)
                      attempt.current = { fingerprint, key: crypto.randomUUID() };
                    await api.post(url + '/collect', payload, {
                      headers: { 'Idempotency-Key': attempt.current.key },
                    });
                    attempt.current = null;
                  });
                }}
              >
                <h3 className="font-semibold">{t('repayment')}</h3>
                <label>
                  {t('amount')}
                  <input
                    type="number"
                    dir="ltr"
                    name="amount"
                    required
                    step={1 / data.factor}
                    min={1 / data.factor}
                    max={data.row.balance_minor / data.factor}
                    className="min-h-11 w-full rounded-lg border bg-background p-2"
                  />
                </label>
                <select
                  aria-label={t('repayment')}
                  className="min-h-11 min-w-11 rounded-lg border bg-background p-2"
                  name="method"
                  value={method}
                  onChange={(e) => setMethod(e.target.value)}
                >
                  <option value="cash">{t('cash')}</option>
                  <option value="transfer">{t('transfer')}</option>
                </select>
                {method === 'transfer' && (
                  <label>
                    {t('reference')}
                    <input
                      name="ref"
                      dir="ltr"
                      required
                      maxLength={100}
                      className="min-h-11 w-full rounded-lg border bg-background p-2"
                    />
                  </label>
                )}
                <button
                  disabled={busy}
                  className="min-h-11 rounded-lg bg-brand p-2 font-semibold text-white"
                >
                  {t('confirm')}
                </button>
              </form>
            )}
            {data.history.map((r) => (
              <article key={r.id} className="space-y-2 border-t pt-3 text-sm">
                <div className="space-y-1" data-credit-receipt="">
                  <strong>
                    {t('receipt')} · {t('repayment')} {r.reversed && t('reversed')}
                  </strong>
                  <div>
                    <bdi>{name}</bdi> ·{' '}
                    <bdi>
                      {new Intl.DateTimeFormat(locale, { timeZone: 'UTC' }).format(
                        new Date(r.business_date + 'T00:00:00Z'),
                      )}
                    </bdi>
                  </div>
                  <div>
                    {r.payment_method === 'cash' ? t('cash') : t('transfer')}{' '}
                    <bdi>{fmt(r.amount_minor / r.factor)}</bdi> · {t('afterRepayment')}{' '}
                    <bdi>{fmt(r.balance_after_minor / r.factor)}</bdi>
                  </div>
                  <div className="break-all font-mono text-xs text-start" dir="ltr">
                    {r.receipt_ref}
                  </div>
                </div>
                <button
                  type="button"
                  className="min-h-11 min-w-11 rounded-lg border px-3 py-1"
                  onClick={(e) => {
                    const receipt = e.currentTarget.previousElementSibling;
                    if (!receipt) return;
                    const frame = document.createElement('iframe');
                    frame.style.cssText = 'position:fixed;width:1px;height:1px;inset:0;border:0';
                    document.body.append(frame);
                    const doc = frame.contentDocument;
                    if (!doc) {
                      frame.remove();
                      return;
                    }
                    doc.documentElement.dir = document.documentElement.dir;
                    doc.documentElement.lang = locale;
                    doc.body.style.overflowWrap = 'anywhere';
                    doc.body.append(receipt.cloneNode(true));
                    frame.contentWindow?.addEventListener('afterprint', () => frame.remove(), {
                      once: true,
                    });
                    frame.contentWindow?.print();
                  }}
                >
                  {t('print')}
                </button>
                {!r.reversed &&
                  data.canCollect &&
                  !data.requests.some((x) => x.repayment_id === r.id && !x.decision) && (
                    <form
                      className="flex flex-col gap-2 sm:flex-row"
                      onSubmit={(event) => {
                        event.preventDefault();
                        const reason = new FormData(event.currentTarget).get('reason');
                        void act(async () => {
                          await api.post(url + '/request', { id: r.id, reason });
                        });
                      }}
                    >
                      <input
                        className="min-w-0 flex-1 rounded-lg border bg-background p-2"
                        name="reason"
                        dir="auto"
                        aria-label={t('reason')}
                        placeholder={t('reason')}
                        required
                        maxLength={240}
                      />
                      <button disabled={busy} className="min-h-11 min-w-11 rounded-lg border p-2">
                        {t('request')}
                      </button>
                    </form>
                  )}
                {data.requests
                  .filter((x) => x.repayment_id === r.id)
                  .map((x) => (
                    <div key={x.id} className="rounded-lg bg-muted p-2">
                      <bdi>{x.reason}</bdi> ·{' '}
                      {t(
                        x.decision === 'approve'
                          ? 'approved'
                          : x.decision === 'reject'
                            ? 'rejected'
                            : 'pending',
                      )}
                      {!x.decision && data.canApprove && !!x.independent && (
                        <div className="mt-2 flex flex-wrap gap-3">
                          {(['approve', 'reject'] as const).map((decision) => (
                            <button
                              type="button"
                              key={decision}
                              disabled={busy}
                              className="min-h-11 min-w-11 rounded-lg border bg-background p-2"
                              onClick={() =>
                                void act(async () => {
                                  await api.post(url + '/decision', { id: x.id, decision });
                                })
                              }
                            >
                              {t(decision)}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
              </article>
            ))}
          </div>
        )}
      </dialog>
    </>
  );
}

export function CreditQuote({
  credit,
  minorFactor,
}: {
  credit: Account | null;
  minorFactor: number;
}) {
  const currencyFmt = useFormatCurrency();
  const creditT = useTranslations('customerCredit');
  const creditLocale = useLocale();
  return (
    <div
      role="status"
      className="text-xs text-muted-foreground [overflow-wrap:anywhere]"
      data-testid="credit-quote"
    >
      {credit?.quote ? creditT('available') : creditT('unavailable')}{' '}
      {credit?.quote && <bdi>{currencyFmt(credit.quote.availableMinor / minorFactor)}</bdi>}
      {credit?.quote && (
        <>
          {' '}
          · {creditT('due')}{' '}
          <bdi>
            {new Intl.DateTimeFormat(creditLocale, { timeZone: 'UTC' }).format(
              new Date(credit.quote.due + 'T00:00:00Z'),
            )}
          </bdi>
        </>
      )}
      {credit?.row?.status === 'suspended' && ' · ' + creditT('suspended')}
      {!!credit?.quote?.overdueMinor && ' · ' + creditT('overdue')}
    </div>
  );
}
