// The renderer's markup corpus: answers that carry markup payloads render no script, no handler, no remote load, no
// dangerous link and no raw HTML element.
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { isBareEmail, LinkedText, linkHost, Markdown, safeUrl, textNamesHost, toCsv } from '../Markdown';

const render = (text: string) => renderToStaticMarkup(<Markdown text={text} />);

const PAYLOADS = [
  '<script>alert(1)</script>',
  '<img src=x onerror="alert(1)">',
  '<svg onload="alert(1)"><circle /></svg>',
  '<iframe src="https://evil.example"></iframe>',
  '<style>body{display:none}</style>',
  '<form action="https://evil.example"><input name="pw"></form>',
  '<a href="https://evil.example">raw html link</a>',
  '<details open ontoggle="alert(1)">x</details>',
  '<object data="https://evil.example/x.swf"></object>',
  '<meta http-equiv="refresh" content="0;url=https://evil.example">',
  '[click](javascript:alert(1))',
  '[click](JaVaScRiPt:alert(1))',
  '[click](jav&#x61;script:alert(1))',
  '[click](data:text/html,<script>alert(1)</script>)',
  '[click](vbscript:msgbox)',
  '[click](file:///etc/passwd)',
  '[click](chrome://settings)',
  '[click](chrome-extension://abc/options.html)',
  '[ref][1]\n\n[1]: javascript:alert(1)',
  '![pixel](https://evil.example/p.png?d=SECRET)',
  '![pixel](data:image/png;base64,AAAA)',
  '<img src="https://evil.example/p.png?d=SECRET">',
  '| a | b |\n| - | - |\n| <script>x</script> | <img src=x onerror=alert(1)> |',
  '<div style="position:fixed;inset:0">overlay</div>',
  '<button onclick="alert(1)">Approve</button>',
];

describe('markup corpus', () => {
  it.each(PAYLOADS)('renders %j safely', payload => {
    const html = render(payload);
    expect(html).not.toMatch(/<(script|iframe|style|form|object|embed|meta|svg|details|div style)/i);
    // The renderer's own buttons (image placeholder, Copy) are allowed; a page's button never renders.
    expect(html).not.toMatch(/<button[^>]*>Approve/);
    expect(html).not.toMatch(/\son\w+=/i);
    expect(html).not.toMatch(/(href|src)="\s*(javascript|data|vbscript|file|chrome|chrome-extension):/i);
    // No image is loaded until the user clicks: nothing renders an <img>.
    expect(html).not.toMatch(/<img/i);
    // Raw HTML never becomes an element.
    expect(html).not.toMatch(/<a [^>]*>raw html link/);
    expect(html).not.toContain('position:fixed');
  });

  it('shows a link with its host', () => {
    expect(render('[Reset your password](https://accounts.evil.example/reset)')).toContain('(accounts.evil.example)');
    expect(render('[docs](https://docs.example/x)')).toContain('href="https://docs.example/x"');
    // Link text that names another host: the real host is shown beside it.
    const disguised = render('[https://bank.example/login](https://evil.example/x)');
    expect(disguised).toContain('(evil.example)');
    expect(disguised).toContain('href="https://evil.example/x"');
    // Text that only contains the real host still shows it.
    expect(render('[paypal.com](https://pal.com/login)')).toContain('(pal.com)');
    expect(render('[Log in at pal.com today](https://pal.com/login)')).toContain('(pal.com)');
    expect(render('[docs.example/guide](https://docs.example/x)')).not.toContain('(docs.example)');
  });

  it.each([
    ['Visit https://bare.example/path now', 'https://bare.example/path'],
    ['- **Client emails:** https://bare.example/p/page-1', 'https://bare.example/p/page-1'],
    ['It is at https://bare.example/p/page-1.', 'https://bare.example/p/page-1'],
    ['(https://bare.example/a?b=1&c=2)', 'https://bare.example/a?b=1&amp;c=2'],
    ['**https://bare.example/x**', 'https://bare.example/x'],
    ['| Page |\n| - |\n| https://bare.example/x |', 'https://bare.example/x'],
    ['<https://angle.example>', 'https://angle.example/'],
    ['[https://same.example](https://same.example)', 'https://same.example/'],
  ])('makes the address in %j a link, with nothing added to it', (text, href) => {
    const html = render(text);
    expect(html.match(/<a [^>]*href="[^"]*"/g)).toHaveLength(1);
    expect(html).toContain(`href="${href}"`);
    expect(html).not.toContain('text-nb-muted"> (');
  });

  it('names the real host of an address that reads as another, and leaves an email address as text', () => {
    expect(render('Go to https://аpple.example/login')).toContain('(xn--pple-43d.example)');
    expect(render('Go to https://bank.example@evil.example/login')).toContain('(evil.example)');
    expect(render('Write to dana@harbor.example today')).not.toContain('<a ');
    expect(render('[Write to Dana](mailto:dana@harbor.example)')).toContain('href="mailto:dana@harbor.example"');
  });

  it('makes the web addresses in what the user wrote links, and changes nothing else', () => {
    const written = (text: string) => renderToStaticMarkup(<LinkedText text={text} />);
    const html = written('See https://a.example/x?y=1, then\n**https://b.example/z** (https://c.example).');
    expect([...html.matchAll(/href="([^"]*)"/g)].map(m => m[1])).toEqual([
      'https://a.example/x?y=1',
      'https://b.example/z',
      'https://c.example/',
    ]);
    const plain = 'See https://a.example/x?y=1, then\n**https://b.example/z** (https://c.example).';
    expect(html.replace(/<[^>]+>/g, '')).toBe(plain);
    expect(written('javascript:alert(1) <b>file:///etc/passwd</b> https://')).not.toContain('<a ');
    expect(written('No address here.')).toBe('No address here.');
  });

  it('shows a button in place of a remote image', () => {
    expect(render('![chart](https://img.example/c.png)')).toMatch(/<button[^>]*>.*img\.example/);
  });

  it('renders tables, with Copy and Save as CSV', () => {
    const html = render('| Model | Price |\n| --- | --- |\n| XPS | 1,299 |');
    expect(html).toContain('<table');
    expect(html).toContain('Save as CSV');
  });
});

describe('helpers', () => {
  it('allows http, https and mailto only', () => {
    expect(safeUrl('https://a.example/x')).toBe('https://a.example/x');
    expect(safeUrl('mailto:a@b.example')).toBe('mailto:a@b.example');
    expect(safeUrl('javascript:alert(1)')).toBe('');
    expect(safeUrl('/relative')).toBe('');
  });

  it('shows a non-ASCII host in punycode', () => {
    expect(linkHost('https://аpple.example/')).toBe('xn--pple-43d.example');
  });

  it('recognises a bare email address', () => {
    expect(isBareEmail('A@b.example', 'mailto:a@b.example')).toBe(true);
    expect(isBareEmail('Write to us', 'mailto:a@b.example')).toBe(false);
    expect(isBareEmail('https://a.example', 'https://a.example/')).toBe(false);
  });

  it('knows whether a text names its host', () => {
    expect(textNamesHost('a.example', 'a.example')).toBe(true);
    expect(textNamesHost('https://A.example:8080/x?y#z', 'a.example:8080')).toBe(true);
    expect(textNamesHost('https://a.example@b.example/', 'b.example')).toBe(false);
    expect(textNamesHost('See a.example', 'a.example')).toBe(false);
    expect(textNamesHost('', '')).toBe(false);
  });

  it('writes CSV with quoting', () => {
    expect(
      toCsv([
        ['a', 'b,c'],
        ['"q"', 'x'],
      ]),
    ).toBe('a,"b,c"\n"""q""",x');
  });
});
