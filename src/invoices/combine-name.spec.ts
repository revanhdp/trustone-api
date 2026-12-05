import { combineNameAndCompany } from './invoices.service.js';

describe('combineNameAndCompany', () => {
  it('appends the company to the name', () => {
    expect(combineNameAndCompany('Budi', 'PT Maju')).toBe('Budi / PT Maju');
  });

  it('keeps the name when there is no company or it is already included', () => {
    expect(combineNameAndCompany('Budi', null)).toBe('Budi');
    expect(combineNameAndCompany('Budi', '  ')).toBe('Budi');
    expect(combineNameAndCompany('Budi / PT Maju', 'pt maju')).toBe('Budi / PT Maju');
  });
});
