// The picker's effort row, as a pure function of capability and value.
import { describe, expect, it } from 'vitest';
import { effortRow } from '../ModelMenu';

describe('the effort row', () => {
  it('is not shown for a model with no effort choice', () => {
    expect(effortRow('none', 'low')).toBeNull();
  });

  it('offers all five for a model that takes None, and for an unknown one', () => {
    const all = ['none', 'low', 'medium', 'high', 'xhigh'];
    expect(effortRow('optional', 'none')).toEqual({ pills: all, shown: 'none' });
    expect(effortRow(undefined, 'high')).toEqual({ pills: all, shown: 'high' });
  });

  it('offers Low to Extra high for a model that cannot stop, and shows None as Low', () => {
    expect(effortRow('always', 'none')).toEqual({ pills: ['low', 'medium', 'high', 'xhigh'], shown: 'low' });
    expect(effortRow('always', 'medium')?.shown).toBe('medium');
    expect(effortRow('always', 'xhigh')?.shown).toBe('xhigh');
  });
});
