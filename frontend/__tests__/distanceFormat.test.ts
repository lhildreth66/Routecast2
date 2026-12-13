import { formatDistanceMiles } from '../app/utils/distanceFormat';

describe('formatDistanceMiles — short routes never read as zero miles (item 66)', () => {
  it('shows a sub-mile route in tenths instead of rounding it to 0', () => {
    expect(formatDistanceMiles(0.4)).toBe('0.4 mi');
    expect(formatDistanceMiles(0.26)).toBe('0.3 mi');
  });

  it('shows feet for a route under a tenth of a mile', () => {
    expect(formatDistanceMiles(0.05)).toBe('260 ft');
    expect(formatDistanceMiles(0.02)).toBe('110 ft');
  });

  it('never shows less than 50 ft for a real (non-zero) route', () => {
    expect(formatDistanceMiles(0.001)).toBe('50 ft');
  });

  it('uses one decimal for short trips and whole miles for long ones', () => {
    expect(formatDistanceMiles(3.24)).toBe('3.2 mi');
    expect(formatDistanceMiles(9.96)).toBe('10 mi');
    expect(formatDistanceMiles(47.6)).toBe('48 mi');
    expect(formatDistanceMiles(1234.4)).toBe('1234 mi');
  });

  it('shows a placeholder for missing, zero or invalid input rather than "0 mi"', () => {
    expect(formatDistanceMiles(0)).toBe('--');
    expect(formatDistanceMiles(null)).toBe('--');
    expect(formatDistanceMiles(undefined)).toBe('--');
    expect(formatDistanceMiles(NaN)).toBe('--');
    expect(formatDistanceMiles(-3)).toBe('--');
  });
});
