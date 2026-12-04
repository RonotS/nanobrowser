// Markdown part way through its reveal shows as it will be: nothing held back flashes as raw syntax.
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { settleMarkdown } from '../settle-markdown';
import { Markdown } from '../Markdown';

const html = (text: string) => renderToStaticMarkup(<Markdown text={text} />);

describe('settleMarkdown', () => {
  it('leaves plain text as it is', () => {
    expect(settleMarkdown('Hello world.')).toBe('Hello world.');
    expect(settleMarkdown('One.\n\nTwo')).toBe('One.\n\nTwo');
    expect(settleMarkdown('')).toBe('');
  });

  it('holds back a table until its |---| row is in and the next row has begun', () => {
    expect(settleMarkdown('Results:\n\n| Name | Count |')).toBe('Results:');
    expect(settleMarkdown('Results:\n\n| Name | Count |\n|---|--')).toBe('Results:');
    expect(settleMarkdown('Results:\n\n| Name | Count |\n|---|---|\n')).toBe('Results:');
    const started = 'Results:\n\n| Name | Count |\n|---|---|\n| Al';
    expect(settleMarkdown(started)).toBe(started);
    expect(html(settleMarkdown(started))).toContain('<table');
    expect(html(settleMarkdown('Results:\n\n| Name | Count |'))).not.toContain('|');
  });

  it('closes an open code block, and waits for its opening line and a closing fence part way', () => {
    expect(settleMarkdown('Run:\n\n```bash\nnpm i')).toBe('Run:\n\n```bash\nnpm i\n```');
    expect(settleMarkdown('Run:\n\n```bash\nnpm i\n')).toBe('Run:\n\n```bash\nnpm i\n```');
    expect(settleMarkdown('Run:\n\n```ba')).toBe('Run:');
    expect(settleMarkdown('```\ncode\n``')).toBe('```\ncode\n```');
    // Inside code nothing is closed or cut.
    expect(settleMarkdown('```\na **b [c')).toBe('```\na **b [c\n```');
    expect(settleMarkdown('```\ndone\n```\n\nAfter **x')).toBe('```\ndone\n```\n\nAfter **x**');
    expect(html(settleMarkdown('Run:\n\n```bash\nnpm i'))).not.toContain('```');
  });

  it('hides a link until its address has all arrived', () => {
    expect(settleMarkdown('See [the docs')).toBe('See');
    expect(settleMarkdown('See [the docs]')).toBe('See');
    expect(settleMarkdown('See [the docs](https://exa')).toBe('See');
    expect(settleMarkdown('Look: ![chart](https://ex')).toBe('Look:');
    const whole = 'See [the docs](https://example.com) now';
    expect(settleMarkdown(whole)).toBe(whole);
    expect(settleMarkdown('A [x](https://a.com) and [y')).toBe('A [x](https://a.com) and');
    expect(settleMarkdown('- [ ] Do it')).toBe('- [ ] Do it');
  });

  it('closes bold, italic and inline code, and drops a lone marker at the end', () => {
    expect(settleMarkdown('This is **bol')).toBe('This is **bol**');
    expect(settleMarkdown('This is **bol ')).toBe('This is **bol**');
    expect(settleMarkdown('This is **')).toBe('This is');
    expect(settleMarkdown('This is **bold**')).toBe('This is **bold**');
    expect(settleMarkdown('a *b')).toBe('a *b*');
    expect(settleMarkdown('***both')).toBe('***both***');
    expect(settleMarkdown('**a** and *b')).toBe('**a** and *b*');
    expect(settleMarkdown('Use `npm')).toBe('Use `npm`');
    expect(settleMarkdown('Use `')).toBe('Use');
    expect(settleMarkdown('Use ``a`b')).toBe('Use ``a`b``');
    expect(settleMarkdown('**Note `x')).toBe('**Note `x`**');
    // Not emphasis: spaced stars, escaped stars, stars in code, a bullet.
    expect(settleMarkdown('2 * 3 = 6')).toBe('2 * 3 = 6');
    expect(settleMarkdown('\\*not')).toBe('\\*not');
    expect(settleMarkdown('`a*b')).toBe('`a*b`');
    expect(settleMarkdown('* item')).toBe('* item');
    expect(settleMarkdown('snake_case_')).toBe('snake_case');
    expect(html(settleMarkdown('This is **bol'))).toContain('<strong>bol</strong>');
    expect(html(settleMarkdown('Use `npm'))).toContain('<code>npm</code>');
  });

  it('holds back a line that is only the start of a block', () => {
    expect(settleMarkdown('List:\n-')).toBe('List:');
    expect(settleMarkdown('List:\n- ')).toBe('List:');
    expect(settleMarkdown('Title\n=')).toBe('Title');
    expect(settleMarkdown('Title\n--')).toBe('Title');
    expect(settleMarkdown('Intro\n\n#')).toBe('Intro');
    expect(settleMarkdown('Intro\n\n1.')).toBe('Intro');
    expect(settleMarkdown('Intro\n\n>')).toBe('Intro');
    expect(settleMarkdown('Steps\n\n- [ ]')).toBe('Steps');
    // "Title\n-" would show as a heading for a moment.
    expect(html(settleMarkdown('Title\n-'))).not.toContain('<h2');
  });
});
