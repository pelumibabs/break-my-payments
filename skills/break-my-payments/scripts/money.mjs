// Amounts are whole numbers of the smallest unit. Currencies are never mixed.
export const sum = (list) => list.reduce((total, n) => total + Number(n), 0);

export function format(amount, currency, provider = 'stripe') {
  const digits = decimals(currency.toUpperCase(), provider);
  const [whole, part] = (Math.abs(amount) / 10 ** digits).toFixed(digits).split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${amount < 0 ? '-' : ''}${grouped}${part ? `.${part}` : ''} ${currency.toUpperCase()}`;
}

// Stripe takes ISK and UGX with two decimals although neither has any.
// Paystack takes every currency multiplied by 100.
function decimals(currency, provider) {
  if (provider === 'paystack' || currency === 'ISK' || currency === 'UGX') return 2;
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits;
  } catch { return 2; }
}
