import { describe, expect, it } from 'vitest';
import { fromTimestamp, toTimestamp } from './time';

describe('timestamps', () => {
  it('renders non-negative whole-second timestamps', () => {
    expect(toTimestamp(3723.9)).toBe('01:02:03');
    expect(toTimestamp(-10)).toBe('00:00:00');
  });

  it('parses a valid timestamp', () => {
    expect(fromTimestamp('01:02:03')).toBe(3723);
  });

  it.each(['00:60:00', '00:00:60', '-1:00:00', 'not-a-time'])('rejects %s', (value) => {
    expect(() => fromTimestamp(value)).toThrow('Invalid timestamp');
  });
});
