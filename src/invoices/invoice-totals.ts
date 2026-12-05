/**
 * Invoice arithmetic in integer cents (bigint), so totals never suffer from floating point.
 *
 *   line_total   = quantity × unit_price − line discount
 *   subtotal     = Σ line_total
 *   taxable      = subtotal − invoice discount
 *   tax_amount   = round_half_up(taxable × tax_rate / 100)
 *   grand_total  = taxable + tax_amount + shipping_cost   (shipping is not taxed)
 */

export interface TotalsLineInput {
  quantity: number;
  unitPrice: number;
  discountAmount: number;
}

export interface TotalsInput {
  items: TotalsLineInput[];
  discountTotal: number;
  taxRate: number;
  shippingCost: number;
}

export interface InvoiceTotals {
  lineTotals: string[];
  subtotal: string;
  discountTotal: string;
  taxRate: string;
  taxAmount: string;
  shippingCost: string;
  grandTotal: string;
}

export class InvoiceTotalsError extends Error {
  constructor(
    message: string,
    readonly field: string,
  ) {
    super(message);
  }
}

/** Rupiah amount with at most two decimals → integer cents. */
export function toCents(amount: number): bigint {
  if (!Number.isFinite(amount) || amount < 0) throw new RangeError(`Invalid amount: ${amount}`);
  return BigInt(Math.round(amount * 100));
}

/** Integer cents → NUMERIC text such as "1250000.50". */
export function formatCents(cents: bigint): string {
  const negative = cents < 0n;
  const abs = negative ? -cents : cents;
  const whole = abs / 100n;
  const frac = (abs % 100n).toString().padStart(2, '0');
  return `${negative ? '-' : ''}${whole}.${frac}`;
}

/** Percentage with at most two decimals → basis points (11.5 % → 1150). */
function toBasisPoints(rate: number): bigint {
  if (!Number.isFinite(rate) || rate < 0 || rate > 100) throw new RangeError(`Invalid tax rate: ${rate}`);
  return BigInt(Math.round(rate * 100));
}

/** Half-up division for non-negative bigints. */
function divRoundHalfUp(numerator: bigint, denominator: bigint): bigint {
  return (numerator * 2n + denominator) / (denominator * 2n);
}

export function calculateInvoiceTotals(input: TotalsInput): InvoiceTotals {
  const lineTotals: bigint[] = input.items.map((item, index) => {
    const gross = BigInt(item.quantity) * toCents(item.unitPrice);
    const discount = toCents(item.discountAmount);
    if (discount > gross) {
      throw new InvoiceTotalsError(`Diskon item #${index + 1} melebihi nilai item`, `items.${index}.discountAmount`);
    }
    return gross - discount;
  });

  const subtotal = lineTotals.reduce((sum, value) => sum + value, 0n);
  const discountTotal = toCents(input.discountTotal);
  if (discountTotal > subtotal) {
    throw new InvoiceTotalsError('Diskon invoice melebihi subtotal', 'discountTotal');
  }
  const taxable = subtotal - discountTotal;
  const basisPoints = toBasisPoints(input.taxRate);
  const taxAmount = divRoundHalfUp(taxable * basisPoints, 10_000n);
  const shipping = toCents(input.shippingCost);

  return {
    lineTotals: lineTotals.map(formatCents),
    subtotal: formatCents(subtotal),
    discountTotal: formatCents(discountTotal),
    taxRate: formatCents(basisPoints),
    taxAmount: formatCents(taxAmount),
    shippingCost: formatCents(shipping),
    grandTotal: formatCents(taxable + taxAmount + shipping),
  };
}
