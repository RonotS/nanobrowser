// The sensitivity classifier: deterministic, from the accessible name and structural facts.
// It answers what the action will do; for forms, whether it will submit one. It follows the ideas of huashu-chrome's
// payment gate (vocabulary, and a money amount next to a generic confirmation label), written independently, and is
// deliberately kept at that scope for the first version: vocabulary, money next to a generic label, form ownership
// and HTML implicit submission, with no wider heuristics (the user's direction, 2026-10-04).
// The vocabulary errs toward inclusion: a false positive costs one prompt, a false negative an irreversible action.
import type { SensitiveCategory } from '../../protocol/results';
import type { FormFacts } from '../../probe';
import { quote } from '../text';

/** Builds a case-insensitive matcher: English phrases match on word boundaries, Chinese phrases anywhere. */
function vocabulary(english: string[], chinese: string[]): RegExp {
  const words = english.map(w => w.trim().split(/\s+/).join('\\s*'));
  return new RegExp(`\\b(?:${words.join('|')})\\b|${chinese.join('|')}`, 'i');
}

export const PAY_WORDS = vocabulary(
  [
    'pay',
    'payment',
    'pay now',
    'buy',
    'buy now',
    'purchase',
    'checkout',
    'check out',
    'place order',
    'place the order',
    'order now',
    'complete order',
    'complete purchase',
    'complete booking',
    'book now',
    'subscribe',
    'donate',
    'confirm and pay',
    'transfer money',
    'top up',
  ],
  ['付款', '支付', '购买', '下单', '结账', '结算', '充值', '订阅', '转账', '捐款'],
);
/**
 * "Pay" as what a person earns, on a control that opens or shows it ("Edit pay & roles", "Pay rate", "View pay
 * stubs"): not a payment. Found on Command Center's Team page (2026-11-30): the agent could not open a team member's
 * editor, because its button "Edit pay & roles" was payment vocabulary and so the user's step. Only these phrases are
 * set aside; a payment word anywhere else in the name still makes it a payment ("Pay rate: pay now", "Edit and pay").
 */
export const WAGE_PHRASES =
  /\bpay\s*(?:(?:&|and)\s*roles?|rates?|structures?|periods?|stubs?|scales?|grades?)\b|^\s*(?:edit|view|see|show|manage)\s+(?:(?:\w+['’]s|team|staff|their|member)\s+)?pay\s*$/gi;
/**
 * Payment phrases that are a command wherever they stand ("Pay now", "Checkout", "Place order"). The other payment
 * words (pay, payment, buy, purchase, check out, subscribe, donate) are also ordinary words of a sentence.
 */
const PAY_COMMANDS = vocabulary(
  [
    'pay now',
    'buy now',
    'checkout',
    'place order',
    'place the order',
    'order now',
    'complete order',
    'complete purchase',
    'complete booking',
    'book now',
    'confirm and pay',
    'transfer money',
    'top up',
  ],
  ['付款', '支付', '购买', '下单', '结账', '结算', '充值', '订阅', '转账', '捐款'],
);
/** A name that starts the way a control's label does: a payment word, a confirmation, or an instruction. */
const COMMAND_LEAD =
  /^(?:pay|payment|buy|purchase|check\s*out|subscribe|donate|confirm|ok|okay|continue|next|proceed|agree|submit|yes|click|tap|press|go|review|finish|complete|make|add|enter|use|select|choose|send|view|see|manage|edit|update|set|secure|securely|please|quick|express|i\s+(?:agree|accept|want|wish|authori[sz]e|consent))\b/i;
/** A payment word with an amount right after it ("pay $49", "buy for only €9.99"): what a control says it charges. */
const PAY_AMOUNT =
  /\b(?:pay|payment|buy|purchase|subscribe|donate)\b(?:\s+(?:only|just|for|of))*\s*(?:[$€£¥₱]|(?:USD|EUR|GBP|PHP|CAD|AUD)\s?)\s?\d/i;
/** The end of a sentence: at the end of the name, or inside it before more words. */
const SENTENCE_END = /[.?!…]["'”’)]*\s*$|[.?!…]\s+\S/;
/** Roles of controls, whose names are labels. Any other role (a row, a cell, a card, plain text) holds content. */
const CONTROL_ROLES = new Set([
  'button',
  'link',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'tab',
  'option',
  'checkbox',
  'radio',
  'switch',
  'textbox',
  'searchbox',
  'combobox',
]);
/** Words from which a name can be a sentence, and from which it is one whatever its role or punctuation. */
const PROSE_WORDS = 6;
const LONG_PROSE_WORDS = 12;

/**
 * Whether a name with a payment word in it is text that mentions paying, not a control that pays. Found on Command
 * Center's Winning Ads page (2026-12-22): a row's name is the ad's own text, and "Why pay for your shower upgrade
 * upfront?" was a payment, the user's step in every mode, so the agent could not open the ad.
 *
 * It is content only when everything says so; any doubt leaves it a payment:
 * - it is not a form's submit button;
 * - it holds none of the phrases that are a command anywhere, and no amount after a payment word;
 * - it does not start like a label (a payment word, a confirmation, an instruction such as "Click here to pay…");
 * - it is long enough to be a sentence: 12 words or more, or 6 or more that end a sentence (. ? !) or are the name
 *   of something that is not a control.
 * `cleaned` is the name without the wage phrases.
 */
export function mentionsPaying(cleaned: string, role: string, facts: FormFacts): boolean {
  if (facts.submitter) return false;
  if (PAY_COMMANDS.test(cleaned) || PAY_AMOUNT.test(cleaned)) return false;
  const text = cleaned.trim().replace(/^[^\p{L}\p{N}]+/u, '');
  if (COMMAND_LEAD.test(text)) return false;
  const words = text.split(/\s+/).filter(w => /[\p{L}\p{N}]/u.test(w)).length;
  if (words >= LONG_PROSE_WORDS) return true;
  if (words < PROSE_WORDS) return false;
  return SENTENCE_END.test(text) || !CONTROL_ROLES.has(role.toLowerCase());
}

export const DELETE_WORDS = vocabulary(
  [
    'delete',
    'remove',
    'discard',
    'deactivate',
    'destroy',
    'erase',
    'purge',
    'trash',
    'unsubscribe',
    'cancel subscription',
    'cancel my subscription',
    'cancel account',
    'cancel membership',
    'cancel order',
    'close account',
  ],
  ['删除', '移除', '清空', '注销', '取消订阅'],
);
export const SUBMIT_WORDS = vocabulary(
  [
    'submit',
    'send',
    'publish',
    'post',
    'confirm',
    'apply',
    'sign up',
    'register',
    'save',
    'update',
    'create',
    'approve',
    'reject',
  ],
  ['提交', '发送', '发布', '确认', '保存', '更新', '创建', '批准', '拒绝', '驳回'],
);
/** A cookie banner's refusal ("Reject all", "Reject cookies"), which is not a write although "reject" is. */
export const COOKIE_REJECT = /cookie|^reject\s+all$|^(?:拒绝所有|全部拒绝|拒绝全部)$/i;
/** Granting access: protected, like a payment. */
export const GRANT_WORDS = vocabulary(
  ['authorize', 'authorise', 'allow access', 'grant access', 'give access'],
  ['授权', '允许访问', '授予访问'],
);
/** An affirmative label, which grants access on a consent page; "Allow" alone elsewhere is a cookie banner's. */
export const AFFIRMATIVE = /^(?:allow|continue|accept|approve|agree|yes|允许|继续|接受|同意|批准)(?:\b|$)/i;
/** The address path of a consent page. */
const CONSENT_PATH = /oauth|authori[sz]e|consent/i;

function onConsentPage(url: string | undefined): boolean {
  if (!url) return false;
  try {
    return CONSENT_PATH.test(new URL(url).pathname);
  } catch {
    return false;
  }
}
/** A generic confirmation label: pay when a money amount is next to it. */
export const GENERIC_CONFIRM =
  /^(?:confirm|ok|okay|continue|next|proceed|agree|submit|yes|确认|确定|继续|下一步)(?:\b|$)/i;
const DELETE_CLASSES = /(^|[\s_-])(delete|remove|destroy|trash|discard)([\s_-]|$)/i;

export interface ClassifyInput {
  /** activate: a click, or Enter/Space on a focused button or link; enter: Enter in a field or submit:true. */
  mode: 'activate' | 'enter';
  /** The accessible name read during revalidation. */
  name: string;
  role: string;
  facts: FormFacts;
  /** The address of the frame the element is in, for the consent-page rule of `grant`. */
  url?: string;
}

export interface Classification {
  category: SensitiveCategory | null;
  reason: string;
}

/**
 * `content` is given only for the element being activated: its role and facts, by which a long sentence that mentions
 * paying is told from a control. A form's default button (Enter) is always read as a label.
 */
function byName(
  name: string,
  money: string,
  url?: string,
  content?: { role: string; facts: FormFacts },
): Classification | null {
  const cleaned = name.replace(WAGE_PHRASES, ' ');
  if (PAY_WORDS.test(cleaned) && !(content && mentionsPaying(cleaned, content.role, content.facts))) {
    return { category: 'pay', reason: `the name ${quote(name)} is payment vocabulary` };
  }
  // Grant before submit, so a consent form's submit button is a grant.
  if (GRANT_WORDS.test(name)) return { category: 'grant', reason: `the name ${quote(name)} grants access` };
  if (AFFIRMATIVE.test(name.trim()) && onConsentPage(url)) {
    return { category: 'grant', reason: `${quote(name)} on a consent page` };
  }
  if (GENERIC_CONFIRM.test(name.trim()) && money) {
    return { category: 'pay', reason: `${quote(name)} next to the amount ${quote(money, 40)}` };
  }
  if (DELETE_WORDS.test(name))
    return { category: 'delete', reason: `the name ${quote(name)} is destructive vocabulary` };
  return null;
}

/**
 * Whether Enter in a field submits its form owner (HTML implicit submission): the form has a default button that is
 * not disabled, or no submit button at all and at most one field that blocks implicit submission.
 */
export function enterSubmits(facts: FormFacts): boolean {
  const form = facts.form;
  if (!form) return false;
  if (form.defaultButton) return !form.defaultButton.disabled;
  return !form.hasSubmitButton && form.blockingFields <= 1;
}

export function classify(input: ClassifyInput): Classification {
  const { facts } = input;
  const name = input.name.trim();
  if (input.mode === 'enter') {
    // Enter in a text field with no form sends what it holds in chat, comment and message boxes (item 6).
    if (!facts.form && facts.textEntry && !facts.searchField) {
      return {
        category: 'submit',
        reason: 'Enter in a text field with no form (a chat or comment box sends on Enter)',
      };
    }
    if (!facts.form || !enterSubmits(facts)) return { category: null, reason: 'Enter does not submit a form here' };
    // The default button's name says what the submission does; a search form is exempt from submit only, so pay
    // and delete still need the user, as they would for a click on that button. Both its accessible name and the
    // probe's approximation are checked: either one is enough.
    const names = [facts.form.defaultButton?.accessibleName, facts.form.defaultButton?.name].filter(
      (n): n is string => !!n,
    );
    for (const button of names) {
      const named = byName(button, facts.money, input.url);
      if (named) return { ...named, reason: `Enter submits the form through ${quote(button)}: ${named.reason}` };
    }
    if (facts.form.search) return { category: null, reason: 'a search form' };
    return {
      category: 'submit',
      reason: `Enter submits the form (${facts.form.method.toUpperCase()} ${quote(facts.form.action)})`,
    };
  }
  const named = byName(name, facts.money, input.url, { role: input.role, facts });
  if (named) return named;
  if (DELETE_CLASSES.test(facts.classes))
    return { category: 'delete', reason: `its class or test ID (${quote(facts.classes, 80)}) is destructive` };
  if (facts.submitter && facts.form && !facts.form.search) {
    return {
      category: 'submit',
      reason: `it submits its form (${facts.form.method.toUpperCase()} ${quote(facts.form.action)})`,
    };
  }
  if (SUBMIT_WORDS.test(name) && !facts.form?.search && !COOKIE_REJECT.test(name))
    return { category: 'submit', reason: `the name ${quote(name)} is submission vocabulary` };
  return { category: null, reason: 'not submit, pay or delete' };
}
