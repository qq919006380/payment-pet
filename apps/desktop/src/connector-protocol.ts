export interface PetMoney {
  currency: string;
  minorAmount: string;
  decimals: number;
}

export interface PetContext {
  apiOrigin: string;
  merchantId: string;
  environment: 'test' | 'prod';
}

export type PetStatus =
  | 'initializing'
  | 'watching'
  | 'recovering'
  | 'auth_required'
  | 'cli_missing'
  | 'cli_incompatible'
  | 'environment_unverified'
  | 'sleeping'
  | 'stopped';

export interface PetState {
  version: 1;
  type: 'state';
  generation: number;
  status: PetStatus;
  context: PetContext | null;
  message: string;
  checkedAt?: string;
}

export interface Celebration {
  version: 1;
  type: 'celebrate';
  generation: number;
  count: number;
  durationMs: number;
  amounts: PetMoney[];
  unavailableAmountCount: number;
  deliveryId?: string;
  expiresAt?: number;
}

export interface PetOperation {
  version: 1;
  type: 'operation';
  operation: 'environment';
  status: 'pending' | 'success' | 'error';
  message: string;
}

export type PetMessage = PetState | Celebration;

export function formatMoney(money: PetMoney): string {
  const digits = money.minorAmount.padStart(money.decimals + 1, '0');
  const number = money.decimals ? `${digits.slice(0, -money.decimals)}.${digits.slice(-money.decimals)}` : digits;
  const prefix = money.currency === 'USD' ? '$' : `${money.currency} `;
  return `+ ${prefix}${number}`;
}

const coinMarks: Readonly<Record<string, string>> = {
  AUD: 'A$',
  CAD: 'CA$',
  HKD: 'HK$',
  MXN: 'MX$',
  PEN: 'S/',
  SGD: 'S$',
  TWD: 'NT$',
};

/** Returns the payment currency's coin mark and uses the ISO code as the fallback. */
export function coinCurrencySymbol(currency: string): string {
  if (!/^[A-Za-z]{3}$/.test(currency)) return '';
  const code = currency.toUpperCase();
  const mark = coinMarks[code];
  if (mark) return mark;
  const localized = new Intl.NumberFormat('en', { style: 'currency', currency: code, currencyDisplay: 'narrowSymbol' });
  return localized.formatToParts(0).find(part => part.type === 'currency')?.value ?? code;
}
