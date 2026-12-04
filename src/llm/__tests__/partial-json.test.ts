import { describe, expect, it } from 'vitest';
import { partialStringField } from '../partial-json';

describe('partialStringField', () => {
  it('reads a string field as far as it has arrived', () => {
    expect(partialStringField('', 'summary')).toBeNull();
    expect(partialStringField('{', 'summary')).toBeNull();
    expect(partialStringField('{"summ', 'summary')).toBeNull();
    expect(partialStringField('{"summary"', 'summary')).toBeNull();
    expect(partialStringField('{"summary":', 'summary')).toBeNull();
    expect(partialStringField('{"summary": "', 'summary')).toBe('');
    expect(partialStringField('{"summary": "The ans', 'summary')).toBe('The ans');
    expect(partialStringField('{"summary": "The answer."}', 'summary')).toBe('The answer.');
  });

  it('finds the field before or after the others, whatever they hold', () => {
    expect(partialStringField('{"outcome":"success","summary":"Done', 'summary')).toBe('Done');
    expect(partialStringField('{"summary":"Done","outcome":"succ', 'summary')).toBe('Done');
    expect(partialStringField('{ "n": 12, "ok": true, "x": null, "summary": "A', 'summary')).toBe('A');
    expect(partialStringField('{"meta":{"summary":"inner","list":["}",{"a":"]"}]},"summary":"outer', 'summary')).toBe(
      'outer',
    );
    expect(partialStringField('{"note":"has \\"summary\\": \\"no\\"","summary":"yes', 'summary')).toBe('yes');
  });

  it('is null while another field before it is still arriving, or when the value is not a string', () => {
    expect(partialStringField('{"outcome":"succ', 'summary')).toBeNull();
    expect(partialStringField('{"meta":{"a":1', 'summary')).toBeNull();
    expect(partialStringField('{"n":12', 'summary')).toBeNull();
    expect(partialStringField('{"summary":42}', 'summary')).toBeNull();
    expect(partialStringField('{"summary":["a"]}', 'summary')).toBeNull();
    expect(partialStringField('["summary"]', 'summary')).toBeNull();
  });

  it('decodes escapes, and leaves out one cut off at the end', () => {
    expect(partialStringField('{"summary":"a\\nb\\tc \\"q\\" \\\\ \\/ \\r\\b\\f', 'summary')).toBe(
      'a\nb\tc "q" \\ / \r\b\f',
    );
    expect(partialStringField('{"summary":"caf\\u00e9', 'summary')).toBe('café');
    expect(partialStringField('{"summary":"line\\', 'summary')).toBe('line');
    expect(partialStringField('{"summary":"caf\\u00', 'summary')).toBe('caf');
    expect(partialStringField('{"summary":"caf\\u', 'summary')).toBe('caf');
  });

  it('waits for both halves of an escaped surrogate pair', () => {
    expect(partialStringField('{"summary":"ok \\ud83d', 'summary')).toBe('ok ');
    expect(partialStringField('{"summary":"ok \\ud83d\\ude00', 'summary')).toBe('ok 😀');
    expect(partialStringField('{"summary":"ok 😀 raw', 'summary')).toBe('ok 😀 raw');
  });
});
