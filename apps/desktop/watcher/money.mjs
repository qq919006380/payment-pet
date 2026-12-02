/** Reads a payment's snapshot amount with exact decimal arithmetic. */
export function expectedPaymentMoney(value) {
  if (!value || typeof value.currency !== 'string' || !/^[A-Za-z]{3}$/.test(value.currency)
    || typeof value.total !== 'string' || !/^\d{1,40}(\.\d{1,8})?$/.test(value.total)) return;
  const [whole, fraction = ''] = value.total.split('.');
  return {
    currency: value.currency.toUpperCase(),
    minorAmount: BigInt(whole + fraction).toString(),
    decimals: fraction.length,
  };
}

export function sumMoney(values) {
  const totals = new Map();
  for (const money of values) {
    const previous = totals.get(money.currency);
    const decimals = Math.max(previous?.decimals ?? 0, money.decimals);
    const amount = BigInt(money.minorAmount) * 10n ** BigInt(decimals - money.decimals)
      + (previous ? BigInt(previous.minorAmount) * 10n ** BigInt(decimals - previous.decimals) : 0n);
    totals.set(money.currency, { currency: money.currency, minorAmount: amount.toString(), decimals });
  }
  return [...totals.values()];
}
