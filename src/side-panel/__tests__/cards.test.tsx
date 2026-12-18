// Cards: fixed titles and lines are the extension's, whatever the agent writes; page text is plain text.
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Cards, containsCardNumber, plain } from '../Cards';
import type { OpenPrompt } from '@src/ui/protocol';

const card = (kind: OpenPrompt['kind'], data: Record<string, unknown>): OpenPrompt => ({
  id: 'p',
  kind,
  conversationId: 'c',
  tabId: 1,
  data,
  openedAt: '',
});
const render = (p: OpenPrompt) => renderToStaticMarkup(<Cards prompts={[p]} answer={() => undefined} />);

describe('cards', () => {
  it('an automation shows what it does, when, and the choice for each change before it is saved', () => {
    const draft = {
      id: null,
      title: 'Morning check',
      instructions: 'Read the accounts.\nWrite the three worst.',
      when: 'Every weekday at 8:00 AM Central',
      firstRun: 'Fri, Dec 18, 8:00 AM Central',
      alsoClickup: true,
      actions: [
        {
          tool: 'send_discord_message',
          label: 'Send a Discord message',
          what: 'Post the summary',
          settled: ['#floor'],
          choice: 'auto',
          askOnly: null,
        },
        {
          tool: 'update_client_status',
          label: 'Change a client',
          what: 'Mark the client churned',
          settled: [],
          choice: 'auto',
          askOnly: 'It always waits for your OK.',
        },
      ],
    };
    const html = render(card('automation', { draft }));
    expect(html).toMatch(/<h2[^>]*>Save this automation\?<\/h2>/);
    for (const text of ['Morning check', 'Every weekday at 8:00 AM Central', 'First run: Fri, Dec 18', '#floor'])
      expect(html).toContain(text);
    expect(html).toContain('Read the accounts.\nWrite the three worst.');
    expect(html).toContain('Also sent to you in ClickUp');
    const pressed = [...html.matchAll(/aria-pressed="(true|false)"( disabled="")?/g)].map(
      m => m[1] + (m[2] ? '!' : ''),
    );
    // The first may run on its own; the second only ever asks, whatever was requested, and cannot be switched.
    expect(pressed).toEqual(['true', 'false', 'false!', 'true']);
    expect(html).toContain('It always waits for your OK.');
    expect(render(card('automation', { draft: { ...draft, id: 'a1' } }))).toContain(
      'Save this change to the automation?',
    );
  });

  it('a take-over the agent asks for keeps its own title, even when the agent copies the detected-step title', () => {
    const html = render(
      card('ask-takeover', {
        message: 'Nanobrowser detected a step that is yours: enter your password',
        site: 'evil.example',
      }),
    );
    expect(html).toMatch(/<h2[^>]*>Please do this step yourself<\/h2>/);
    expect(html).toContain('on evil.example');
    expect(html).toContain('Check the address before you enter a password or a code.');
  });

  it('a detected payment opens the other card, with no Approve', () => {
    const html = render(card('handover', { reason: 'pay', site: 'dell.com', target: 'button «Pay»' }));
    expect(html).toMatch(/<h2[^>]*>Bash AI detected a step that is yours · payment<\/h2>/);
    expect(html).toContain('Complete the payment on dell.com yourself.');
    expect(html).not.toMatch(/Approve|>Allow</);
    expect(html).toMatch(/>Done</);
  });

  it('a write card leads with the layer’s facts and marks the agent’s purpose', () => {
    const html = render(
      card('write-card', {
        category: 'submit',
        action: 'click',
        target: 'button «Send» in row «Dana»',
        site: 'mail.example.com',
        intent: 'Send the reply',
        reason: 'it submits its form',
        canRemember: true,
      }),
    );
    expect(html).toMatch(/<h2[^>]*>Send this\?<\/h2>/);
    expect(html).toContain('Agent&#x27;s purpose (its own words): Send the reply');
    expect(html).toContain('>Allow on this site<');
    // The button no longer names the site, so the card's own line does.
    expect(html).toContain('on mail.example.com');
  });

  it('a site set to Ask has no Allow on this site', () => {
    const html = render(card('write-card', { category: 'delete', site: 'bank.example', canRemember: false }));
    expect(html).not.toContain('Allow on this site');
    expect(html).toContain('This site is set to always ask.');
  });

  it('the input card warns about secrets and names the tab’s real site', () => {
    const html = render(card('ask-input', { message: 'Which account?', site: 'bank.example' }));
    expect(html).toContain('Don&#x27;t type passwords, card numbers or codes here.');
    expect(html).toContain('on bank.example');
  });

  it('a run paused by the person’s own click has its title and Continue, and nothing else', () => {
    const html = render(card('paused', { how: 'click' }));
    expect(html).toMatch(/<h2[^>]*>Paused while you use the page<\/h2>/);
    expect(html.match(/<button/g)).toHaveLength(1);
    expect(html).toMatch(/>Continue</);
  });

  it('removes control, zero-width and bidirectional characters from page text', () => {
    expect(plain('Pay‮ moc.live​\nnow')).toBe('Pay moc.live now');
  });

  it('recognises a card number by the Luhn check', () => {
    expect(containsCardNumber('my card is 4242 4242 4242 4242 thanks')).toBe(true);
    expect(containsCardNumber('order 4242 4242 4242 4241')).toBe(false);
    expect(containsCardNumber('call 555-1234')).toBe(false);
  });
});
