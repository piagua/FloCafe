import { useTranslations } from 'use-intl';

/** Translate built-in tenders only for display. Preserve custom names and ledger keys. */
export function useReportPaymentLabel() {
  const pos = useTranslations('pos');
  const credit = useTranslations('customerCredit');
  const settings = useTranslations('settings');
  return (method: string | null | undefined) => {
    switch (method?.toLowerCase()) {
      case 'cash':
        return pos('methodCash');
      case 'card':
        return pos('methodCard');
      case 'wallet':
        return pos('methodWallet');
      case 'upi':
        return settings('paymentMethodUpi');
      case 'customer_credit':
        return credit('title');
      default:
        return method ?? '-';
    }
  };
}
