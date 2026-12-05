import { calculateInvoiceTotals, formatCents, InvoiceTotalsError, toCents } from './invoice-totals.js';

describe('toCents / formatCents', () => {
  it('round-trips two-decimal amounts without floating point drift', () => {
    expect(toCents(0.1 + 0.2)).toBe(30n);
    expect(toCents(1_250_000.5)).toBe(125_000_050n);
    expect(formatCents(125_000_050n)).toBe('1250000.50');
    expect(formatCents(5n)).toBe('0.05');
    expect(formatCents(0n)).toBe('0.00');
  });

  it('rejects negative and non-finite amounts', () => {
    expect(() => toCents(-1)).toThrow(RangeError);
    expect(() => toCents(Number.NaN)).toThrow(RangeError);
  });
});

describe('calculateInvoiceTotals', () => {
  it('computes line totals, discount, tax and shipping', () => {
    const totals = calculateInvoiceTotals({
      items: [
        { quantity: 10, unitPrice: 85_000, discountAmount: 50_000 },
        { quantity: 3, unitPrice: 1_200_000, discountAmount: 0 },
      ],
      discountTotal: 100_000,
      taxRate: 11,
      shippingCost: 75_000,
    });
    expect(totals.lineTotals).toEqual(['800000.00', '3600000.00']);
    expect(totals.subtotal).toBe('4400000.00');
    expect(totals.discountTotal).toBe('100000.00');
    expect(totals.taxRate).toBe('11.00');
    expect(totals.taxAmount).toBe('473000.00');
    expect(totals.shippingCost).toBe('75000.00');
    expect(totals.grandTotal).toBe('4848000.00');
  });

  it('rounds tax half-up to the cent', () => {
    // 333.33 × 1.5 % = 4.99995 → 5.00
    const totals = calculateInvoiceTotals({
      items: [{ quantity: 1, unitPrice: 333.33, discountAmount: 0 }],
      discountTotal: 0,
      taxRate: 1.5,
      shippingCost: 0,
    });
    expect(totals.taxAmount).toBe('5.00');
    expect(totals.grandTotal).toBe('338.33');
  });

  it('returns zeros for an invoice without prices yet', () => {
    const totals = calculateInvoiceTotals({ items: [{ quantity: 4, unitPrice: 0, discountAmount: 0 }], discountTotal: 0, taxRate: 0, shippingCost: 0 });
    expect(totals.grandTotal).toBe('0.00');
  });

  it('rejects a line discount larger than the line', () => {
    expect(() =>
      calculateInvoiceTotals({ items: [{ quantity: 1, unitPrice: 100, discountAmount: 101 }], discountTotal: 0, taxRate: 0, shippingCost: 0 }),
    ).toThrow(InvoiceTotalsError);
  });

  it('rejects an invoice discount larger than the subtotal', () => {
    try {
      calculateInvoiceTotals({ items: [{ quantity: 1, unitPrice: 100, discountAmount: 0 }], discountTotal: 150, taxRate: 0, shippingCost: 0 });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(InvoiceTotalsError);
      expect((error as InvoiceTotalsError).field).toBe('discountTotal');
    }
  });
});
