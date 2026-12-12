import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatElapsed, resetServerTimeSync, syncServerTime, syncedNow } from './time';

describe('time utils (FR-2.1)', () => {
  afterEach(() => {
    vi.useRealTimers();
    resetServerTimeSync();
  });

  it('formats elapsed duration and clamps negative values to 00:00', () => {
    expect(formatElapsed(5000, 4000)).toBe('00:00');
    expect(formatElapsed(0, 65_000)).toBe('01:05');
    expect(formatElapsed(0, 3_661_000)).toBe('01:01:01');
  });

  it('compensates client clock skew using serverTime', () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    // Server is 120s ahead of client clock
    syncServerTime(1_120_000);
    expect(syncedNow()).toBe(1_120_000);
    vi.advanceTimersByTime(5_000);
    expect(syncedNow()).toBe(1_125_000);
    expect(formatElapsed(1_060_000, syncedNow())).toBe('01:05');
  });
});
