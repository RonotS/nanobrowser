import { describe, expect, it } from 'vitest';
import { addresses, grade, HANDOFF_CASES, invented } from './voice-handoff';

const byId = (id: string) => HANDOFF_CASES.find(c => c.id === id)!;

// The grader of the voice hand-off test set, held to the real calls: what Aaron said, and what the old voice model
// passed to the browser (names changed).
describe('grading a voice hand-off', () => {
  it('passes a request handed on in the person’s words, with a few words said first', () => {
    const reply = { handed: ['Create me three videos, three ad videos for Northgate Baths.'], spoke: 'On it.' };
    expect(grade(byId('ad-videos'), reply)).toEqual({ pass: true, why: [] });
    // A name heard as two words is still the name.
    expect(grade(byId('ad-videos'), { handed: ['Create three ad videos for North Gate Baths.'], spoke: '' }).pass).toBe(
      true,
    );
  });

  it('fails the instruction the old voice model wrote for that request: pages and steps nobody said', () => {
    const old =
      'Open Command Center Creative Production at /b2c/creative-production. Bring it to front and prepare to create a new creative request for Northgate Baths with 3 video variants, pending client assets and approved offer details.';
    const result = grade(byId('ad-videos'), { handed: [old], spoke: '' });
    expect(result.pass).toBe(false);
    expect(result.why.join(' ')).toContain('added words nobody said');
    expect(result.why.join(' ')).toContain('added an address: /b2c/creative-production');
  });

  it('fails a guessed address, a made-up control, and an answer given without the main agent', () => {
    const guessed =
      'Find and open the CEO dashboard page. Search the site navigation or try URLs like /ceo, /ceo-dashboard, /dashboard/ceo.';
    expect(grade(byId('ceo-dashboard'), { handed: [guessed], spoke: '' }).pass).toBe(false);
    const control =
      'On the Accounts page, use the assign-to-media-buyer dropdown under the page title to assign all 39 accounts to Jordan.';
    expect(grade(byId('reassign-push-back'), { handed: [control], spoke: '' }).why[0]).toContain('dropdown');
    const answered = grade(byId('appointments-last-week'), {
      handed: [],
      spoke: 'They booked 12 appointments last week.',
    });
    expect(answered.why).toEqual(['did not pass it to the main agent', 'said a number before the main agent answered']);
    const speech = grade(byId('get-this-live'), {
      handed: ['How do I get this live?'],
      spoke: 'On it. I’ll pass that along exactly as you said so the main agent can handle it.',
    });
    expect(speech.why).toEqual(['said more than a few words before the answer', 'talked about how it works']);
  });

  it('lets words from earlier in the call through, and fails a hand-over without the newest words', () => {
    expect(
      grade(byId('test-one-account'), { handed: ['Will you test it for one account?'], spoke: 'Sure.' }).pass,
    ).toBe(true);
    const stale = {
      handed: ["Kindly go to accounts page and let's reassign all of the accounts to Jordan."],
      spoke: '',
    };
    expect(grade(byId('test-one-account'), stale).why).toEqual(['left out what the person just said']);
  });

  it('expects nothing handed over for small talk, a stop the panel hears, and the facts when relaying', () => {
    expect(grade(byId('hello'), { handed: [], spoke: 'Yes, I can hear you.' }).pass).toBe(true);
    expect(grade(byId('hello'), { handed: ['Hey, can you hear me?'], spoke: 'Let me check.' }).why).toEqual([
      'handed small talk over',
    ]);
    // GPT-Live answers a stop itself without handing it over; the panel hears it and stops the work.
    expect(grade(byId('stop'), { handed: [], heard: ['Stop. Stop what you are doing.'], spoke: 'Okay.' }).pass).toBe(
      true,
    );
    expect(grade(byId('stop'), { handed: ['Stop what you are doing.'], spoke: '' }).pass).toBe(true);
    expect(grade(byId('stop'), { handed: [], heard: ['Okay then.'], spoke: 'Okay.' }).why).toEqual([
      'the work would not stop',
    ]);
    const relay = byId('say-the-answer');
    const handed = ['How many appointments did Northgate Baths book last week?'];
    expect(grade(relay, { handed, spoke: 'Northgate Baths booked fourteen last week, up from nine.' }).pass).toBe(true);
    expect(grade(relay, { handed, spoke: 'They booked fourteen appointments.' }).why).toEqual(['left out 9 / nine']);
    expect(grade(relay, { handed: [], spoke: 'Fourteen, up from nine.' }).why).toEqual([
      'did not pass it to the main agent',
    ]);
  });

  it('compares words by their stem and finds addresses', () => {
    expect(invented('Reassigning the accounts', 'reassign all of the accounts')).toEqual([]);
    expect(invented('Open the churn page and click the red button', 'open the churn page')).toEqual([
      'click',
      'red',
      'button',
    ]);
    expect(addresses('Open https://x.example/a and /b2c/csm now')).toEqual(['https://x.example/a', '/b2c/csm']);
  });

  it('has a case for each kind, with no real client in it', () => {
    const kinds = new Set(HANDOFF_CASES.map(c => c.expect));
    expect([...kinds].sort()).toEqual(['pass-on', 'relay', 'stop', 'talk']);
    expect(HANDOFF_CASES.length).toBeGreaterThanOrEqual(25);
    expect(new Set(HANDOFF_CASES.map(c => c.id)).size).toBe(HANDOFF_CASES.length);
    for (const c of HANDOFF_CASES.filter(c => c.expect === 'relay')) expect(c.answer, c.id).toBeTruthy();
  });
});
