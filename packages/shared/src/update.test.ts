import { describe, expect, it } from 'vitest';
import { compareVersions, parseVersion } from './update';

describe('версии', () => {
  it('тег и строка версии', () => {
    expect(parseVersion('v0.7.0')).toEqual([0, 7, 0]);
    expect(parseVersion('1.10.2')).toEqual([1, 10, 2]);
    expect(parseVersion('0.7')).toBeNull();
    expect(parseVersion('v0.7.0-beta')).toBeNull();
  });

  it('сравнение по числам, а не по строкам', () => {
    expect(compareVersions('0.10.0', '0.9.9')).toBeGreaterThan(0);
    expect(compareVersions('v0.6.0', '0.6.0')).toBe(0);
    expect(compareVersions('0.6.0', '0.7.0')).toBeLessThan(0);
    expect(compareVersions('мусор', '0.0.1')).toBeLessThan(0);
  });
});
