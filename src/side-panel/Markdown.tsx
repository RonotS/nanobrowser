// Answers as sanitised Markdown. The renderer builds React elements and never sets markup: raw HTML is dropped, only
// http, https and mailto links survive, each shows its host unless its text already does, a remote image loads only when
// clicked, and a link opens in an ordinary tab outside the agent's group. An address written out in full is a link too:
// most answers give a page that way, and until Dec 17 2026 it stayed text that could only be copied.
import { Children, isValidElement, memo, useState } from 'react';
import type { ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import type { Components } from 'react-markdown';
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';
import remarkGfm from 'remark-gfm';
import { t } from '@src/ui/i18n';

const SCHEMES = new Set(['http:', 'https:', 'mailto:']);

/** The address a link or image may use, or '' when its scheme is not allowed. */
export function safeUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return SCHEMES.has(parsed.protocol) ? parsed.href : '';
  } catch {
    return '';
  }
}

/** The host a link shows (a non-ASCII host in its punycode form, as URL gives it). */
export function linkHost(href: string): string {
  try {
    const parsed = new URL(href);
    return parsed.protocol === 'mailto:' ? parsed.pathname : parsed.host;
  } catch {
    return '';
  }
}

function textOf(children: ReactNode): string {
  return Children.toArray(children)
    .map(child => {
      if (typeof child === 'string' || typeof child === 'number') return String(child);
      if (isValidElement<{ children?: ReactNode }>(child)) return textOf(child.props.children);
      return '';
    })
    .join('');
}

/** An email address written as itself, which stays text: it is there to be read or copied, not to open a mail program. */
export function isBareEmail(text: string, href: string): boolean {
  return /^mailto:/i.test(href) && text.trim().toLowerCase() === linkHost(href).toLowerCase();
}

/**
 * Whether the link's text already names its real host: the text is that host, or an address on it, written the way the
 * browser reads it. Text that merely contains the host ("paypal.com" for pal.com) does not count, nor a name before an @
 * (https://bank.example@evil.example) or letters that only look like it (аpple.example), so the host is shown.
 */
export function textNamesHost(text: string, host: string): boolean {
  const named = text
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .split(/[/?#\\]/)[0];
  return !!named && named === host.toLowerCase();
}

function openOutside(href: string): void {
  if (globalThis.chrome?.tabs) void chrome.tabs.create({ url: href, active: true });
  else window.open(href, '_blank', 'noopener,noreferrer');
}

/** A link that opens outside the panel, with its host after text that does not name it. */
function OutsideLink({ href, text, children }: { href: string; text: string; children: ReactNode }) {
  const host = linkHost(href);
  return (
    <a
      href={href}
      rel="noopener noreferrer"
      className="text-nb-link underline decoration-nb-link/40 underline-offset-2 hover:decoration-nb-link"
      onClick={e => {
        e.preventDefault();
        openOutside(href);
      }}>
      {children}
      {host && !textNamesHost(text, host) ? <span className="text-nb-muted"> ({host})</span> : null}
    </a>
  );
}

/** Plain text (what the user wrote) with the web addresses in it as links; nothing else in it is changed. */
export function LinkedText({ text }: { text: string }) {
  // The odd parts are the addresses. What ends a sentence or closes a bracket around one is not part of it.
  return text.split(/(https?:\/\/[^\s<>"]*[^\s<>"'.,;:!?)\]}*_])/i).map((part, i) => {
    const href = i % 2 ? safeUrl(part) : '';
    return href ? (
      <OutsideLink key={i} href={href} text={part}>
        {part}
      </OutsideLink>
    ) : (
      part
    );
  });
}

function RemoteImage({ src, alt }: { src: string; alt: string }) {
  const [shown, setShown] = useState(false);
  if (shown) return <img src={src} alt={alt} className="max-w-full rounded" referrerPolicy="no-referrer" />;
  return (
    <button
      type="button"
      className="rounded border border-dashed border-nb-border px-2 py-1 font-sans text-xs text-nb-muted hover:bg-nb-surface"
      onClick={() => setShown(true)}>
      {t('markdown.showImage', { host: linkHost(src) })}
      {alt ? ` · ${alt}` : ''}
    </button>
  );
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="rounded px-1.5 py-0.5 font-sans text-xs text-nb-muted hover:bg-nb-surface"
      onClick={() => {
        void navigator.clipboard.writeText(text).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        });
      }}>
      {copied ? t('markdown.copied') : label}
    </button>
  );
}

/** Rows of a rendered table, from its cells' text, for Copy and Save as CSV. */
function tableRows(node: HTMLTableElement | null): string[][] {
  if (!node) return [];
  return [...node.rows].map(row => [...row.cells].map(cell => cell.innerText.trim()));
}

export function toCsv(rows: string[][]): string {
  return rows.map(r => r.map(c => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(',')).join('\n');
}

function Table({ children }: { children?: ReactNode }) {
  const [node, setNode] = useState<HTMLTableElement | null>(null);
  const save = () => {
    const blob = new Blob([toCsv(tableRows(node))], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'table.csv';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <div className="my-2">
      <div className="nb-table-frame">
        <table ref={setNode} className="nb-table">
          {children}
        </table>
      </div>
      <div className="mt-1 flex gap-1 font-sans">
        <CopyButton
          text={tableRows(node)
            .map(r => r.join('\t'))
            .join('\n')}
          label={t('markdown.copy')}
        />
        <button
          type="button"
          className="rounded px-1.5 py-0.5 font-sans text-xs text-nb-muted hover:bg-nb-surface"
          onClick={save}>
          {t('markdown.saveCsv')}
        </button>
      </div>
    </div>
  );
}

const components: Components = {
  a({ href, children }) {
    const safe = href ? safeUrl(href) : '';
    const text = textOf(children);
    if (!safe || isBareEmail(text, safe)) return <span>{children}</span>;
    return (
      <OutsideLink href={safe} text={text}>
        {children}
      </OutsideLink>
    );
  },
  img({ src, alt }) {
    const safe = typeof src === 'string' ? safeUrl(src) : '';
    if (!safe) return <span>{alt ?? ''}</span>;
    return <RemoteImage src={safe} alt={alt ?? ''} />;
  },
  pre({ children }) {
    const code = textOf(children);
    return (
      <div className="group relative my-2">
        <pre className="overflow-x-auto rounded-lg border border-nb-border bg-nb-surface/60 p-3 text-xs">
          {children}
        </pre>
        <div className="absolute right-1 top-1 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100">
          <CopyButton text={code} label={t('markdown.copy')} />
        </div>
      </div>
    );
  },
  table: Table,
};

const schema = {
  ...defaultSchema,
  // Ids and names would let answers clobber the panel's own; the default prefixes them, and nothing needs them.
  clobberPrefix: 'md-',
  protocols: { href: ['http', 'https', 'mailto'], src: ['http', 'https'] },
};

const remarkPlugins = [remarkGfm];
const rehypePlugins: NonNullable<Parameters<typeof ReactMarkdown>[0]['rehypePlugins']> = [[rehypeSanitize, schema]];
const urlTransform = (url: string) => safeUrl(url);

/** Parsed again only when its text changes: a panel update leaves every earlier answer as it is. */
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="nb-markdown">
      <ReactMarkdown
        skipHtml
        remarkPlugins={remarkPlugins}
        rehypePlugins={rehypePlugins}
        urlTransform={urlTransform}
        components={components}>
        {text}
      </ReactMarkdown>
    </div>
  );
});
