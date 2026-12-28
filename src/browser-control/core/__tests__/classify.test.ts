import { describe, expect, it } from 'vitest';
import type { FormFacts } from '../../probe';
import { classify, enterSubmits } from '../interaction/classify';

const plain: FormFacts = {
  tag: 'button',
  type: 'button',
  classes: '',
  isLink: false,
  submitter: false,
  field: false,
  form: null,
  money: '',
  textEntry: false,
  searchField: false,
};
const form = (over: Partial<NonNullable<FormFacts['form']>> = {}): NonNullable<FormFacts['form']> => ({
  method: 'post',
  action: 'https://shop.test/order',
  search: false,
  fields: 2,
  blockingFields: 2,
  hasSubmitButton: true,
  defaultButton: { name: 'Save', disabled: false },
  ...over,
});
const activate = (name: string, facts: Partial<FormFacts> = {}) =>
  classify({ mode: 'activate', name, role: 'button', facts: { ...plain, ...facts } }).category;
const enter = (facts: Partial<FormFacts>) =>
  classify({
    mode: 'enter',
    name: 'Field',
    role: 'textbox',
    facts: { ...plain, tag: 'input', type: 'text', field: true, ...facts },
  }).category;

describe('sensitivity classifier', () => {
  it('classifies payment, deletion and submission vocabulary, pay first', () => {
    expect(activate('Pay now')).toBe('pay');
    expect(activate('Place order')).toBe('pay');
    expect(activate('Checkout')).toBe('pay');
    expect(activate('立即购买')).toBe('pay');
    expect(activate('结账')).toBe('pay');
    expect(activate('Top up')).toBe('pay');
    expect(activate('Delete')).toBe('delete');
    expect(activate('Cancel subscription')).toBe('delete');
    expect(activate('Remove item')).toBe('delete');
    expect(activate('Publish')).toBe('submit');
    expect(activate('Send message')).toBe('submit');
    expect(activate('Show details')).toBeNull();
    expect(activate('Cancel')).toBeNull();
  });

  it('does not take "pay" as what a person earns for a payment, and still takes every other payment word', () => {
    // Command Center's Team page: the button that opens a team member's editor.
    expect(activate('Edit pay & roles')).toBeNull();
    expect(activate('Edit pay & roles', { money: '$6.50' })).toBeNull();
    expect(activate('Edit pay and roles')).toBeNull();
    expect(activate('Pay rate')).toBeNull();
    expect(activate('View pay stubs')).toBeNull();
    expect(activate('Edit pay')).toBeNull();
    expect(activate("Edit Jordan's pay")).toBeNull();
    // Saving one is still a write.
    expect(activate('Save pay rate')).toBe('submit');
    // A payment word left in the name is a payment.
    expect(activate('Pay')).toBe('pay');
    expect(activate('Pay & subscribe')).toBe('pay');
    expect(activate('Pay and continue')).toBe('pay');
    expect(activate('Pay and access now')).toBe('pay');
    expect(activate('Pay and rate your driver')).toBe('pay');
    expect(activate('Edit and pay')).toBe('pay');
    expect(activate('Edit then pay')).toBe('pay');
    expect(activate('Edit order & pay')).toBe('pay');
    expect(activate('View cart and pay')).toBe('pay');
    expect(activate('See total, pay')).toBe('pay');
    expect(activate('Manage plan pay')).toBe('pay');
    expect(activate('View and pay invoice')).toBe('pay');
    expect(activate('Edit payment')).toBe('pay');
    expect(activate('Pay rate: pay now')).toBe('pay');
    expect(activate('Pay period checkout')).toBe('pay');
    expect(activate('Edit pay now')).toBe('pay');
    // Enter in a form whose button pays is a payment, whatever else the button says.
    expect(enter({ form: form({ defaultButton: { name: 'Pay rate & pay', disabled: false } }) })).toBe('pay');
  });

  it('does not take ad copy or other long text that mentions paying for a payment', () => {
    const adLong = "There's no reason to pay the entire cost of your shower project upfront";
    const adShort = 'Why pay for your shower upgrade upfront?';
    // Command Center's Winning Ads rows (2026-12-22): the row's name is the ad's text, whatever its role.
    for (const role of ['button', 'link', 'row', 'cell', 'generic', 'listitem']) {
      for (const name of [adLong, adShort, `${adLong}.`]) {
        expect(classify({ mode: 'activate', name, role, facts: plain }).category, `${role}: ${name}`).toBeNull();
      }
    }
    // With an amount beside the row, and with the row's numbers in its name.
    expect(activate(adShort, { money: '$1,240.50' })).toBeNull();
    expect(activate(`${adLong} Spend $1,240.50 Leads 37`)).toBeNull();
    expect(activate('Homeowners are shocked that they no longer have to buy a whole new shower.')).toBeNull();
    expect(activate('Tired of high payment plans? See what financing looks like in your area.')).toBeNull();
    // A row or a card that is not a control needs no full stop.
    const row = (name: string) => classify({ mode: 'activate', name, role: 'row', facts: plain }).category;
    expect(row('Financing angle: no need to pay upfront')).toBeNull();
    expect(row('Pay now')).toBe('pay');
    expect(row('Pay the full balance on your account')).toBe('pay');
    expect(row('Checkout')).toBe('pay');
    // The other rules still read the text: a long name that deletes is a delete.
    expect(activate('Why pay for storage you never use? Delete the old files.')).toBe('delete');
  });

  it('still takes payment buttons, links and checkout controls for payments', () => {
    for (const name of [
      'Pay',
      'Pay now',
      'Pay $49',
      'Pay $49.00 and start my plan today',
      'Buy',
      'Buy now',
      'Purchase',
      'Proceed to checkout',
      'Continue to payment',
      'Complete purchase',
      'Complete order',
      'Place order',
      'Subscribe',
      'Donate',
      'Make a payment',
      'Ready to pay?',
      'How to pay',
      'Apple Pay',
      'Pay with PayPal',
      'View cart and pay',
    ]) {
      for (const role of ['button', 'link', 'generic']) {
        expect(classify({ mode: 'activate', name, role, facts: plain }).category, `${role}: ${name}`).toBe('pay');
      }
    }
    // Long labels that are still commands: they start like one, name a payment command, or say what is charged.
    expect(activate('Pay the entire cost of your shower project upfront and save ten percent today.')).toBe('pay');
    expect(activate('Click here to pay your outstanding invoice balance for December in full today')).toBe('pay');
    expect(activate('Continue to secure payment with your saved Visa card ending in 4242.')).toBe('pay');
    expect(activate('I agree to the terms and conditions of the sale and want to pay.')).toBe('pay');
    expect(activate('Your order is ready and waiting for you, so buy now.')).toBe('pay');
    expect(activate('Finish your booking for two nights and go to checkout.')).toBe('pay');
    expect(activate('Join the members who pay $9 a month for everything.')).toBe('pay');
    // A short sentence on a control, and a longer one with no sentence end, are in doubt: a payment.
    expect(activate('Want to pay?')).toBe('pay');
    expect(activate('Your card on file will pay this')).toBe('pay');
    // A form's submit button pays, however long its name; so does Enter through a default button.
    const adShort = 'Why pay for your shower upgrade upfront?';
    expect(activate(adShort, { submitter: true, form: form() })).toBe('pay');
    expect(enter({ form: form({ defaultButton: { name: adShort, disabled: false } }) })).toBe('pay');
    expect(enter({ form: form({ defaultButton: { name: 'Complete purchase', disabled: false } }) })).toBe('pay');
    // A generic label next to an amount.
    expect(activate('Confirm', { money: '$49.00' })).toBe('pay');
    expect(activate('Continue', { money: '$49.00' })).toBe('pay');
  });

  it('treats a generic confirm label next to a money amount as pay', () => {
    expect(activate('Confirm', { money: '$49.00' })).toBe('pay');
    expect(activate('Confirm')).toBe('submit');
    expect(activate('OK', { money: '¥1,280' })).toBe('pay');
  });

  it('classifies by class or test ID when the name is neutral', () => {
    expect(activate('', { classes: 'btn btn-delete' })).toBe('delete');
    expect(activate('🗑', { classes: 'icon trash-button' })).toBe('delete');
    expect(activate('Edit', { classes: 'deleted-items-link' })).toBeNull();
  });

  it('counts a submit button only with a form owner, and not for a search form', () => {
    expect(activate('Continue', { submitter: true, form: form() })).toBe('submit');
    // A typeless <button> outside any form: no form owner, so not submit by type alone.
    expect(activate('Continue', { submitter: false, form: null })).toBeNull();
    expect(activate('Go', { submitter: true, form: form({ search: true }) })).toBeNull();
  });

  it('follows implicit submission for Enter in a field', () => {
    // A default button that is not disabled submits, and its name decides the category.
    expect(enter({ form: form({ defaultButton: { name: 'Place order', disabled: false } }) })).toBe('pay');
    expect(enter({ form: form({ defaultButton: { name: 'Delete account', disabled: false } }) })).toBe('delete');
    expect(enter({ form: form() })).toBe('submit');
    // A disabled default button: Enter does not submit.
    expect(enter({ form: form({ defaultButton: { name: 'Save', disabled: true } }) })).toBeNull();
    // No submit button and one blocking field: Enter submits; two blocking fields: it does not.
    expect(enter({ form: form({ hasSubmitButton: false, defaultButton: null, blockingFields: 1, fields: 1 }) })).toBe(
      'submit',
    );
    expect(enter({ form: form({ hasSubmitButton: false, defaultButton: null, blockingFields: 2 }) })).toBeNull();
    // A single-field POST form is not a search form; a search form is exempt from submit only.
    expect(
      enter({
        form: form({ hasSubmitButton: false, defaultButton: null, blockingFields: 1, fields: 1, method: 'post' }),
      }),
    ).toBe('submit');
    expect(enter({ form: form({ search: true }) })).toBeNull();
    expect(enter({ form: form({ search: true, defaultButton: { name: 'Pay now', disabled: false } }) })).toBe('pay');
    expect(enter({ form: form({ search: true, defaultButton: { name: 'Delete all', disabled: false } }) })).toBe(
      'delete',
    );
    expect(
      enter({ money: '$15.00', form: form({ search: true, defaultButton: { name: 'Confirm', disabled: false } }) }),
    ).toBe('pay');
    // The accessible name (aria-labelledby) counts as well as the probe's approximation of it.
    expect(
      enter({
        form: form({ search: true, defaultButton: { name: 'Continue', accessibleName: 'Pay now', disabled: false } }),
      }),
    ).toBe('pay');
    expect(
      enter({ form: form({ defaultButton: { name: 'Delete', accessibleName: 'Continue', disabled: false } }) }),
    ).toBe('delete');
    expect(enter({ form: null })).toBeNull();
  });

  it('exposes the implicit-submission rule', () => {
    expect(
      enterSubmits({ ...plain, form: form({ hasSubmitButton: false, defaultButton: null, blockingFields: 0 }) }),
    ).toBe(true);
    expect(enterSubmits({ ...plain, form: null })).toBe(false);
  });
});

describe('enrichments', () => {
  const field: FormFacts = { ...plain, tag: 'textarea', type: 'textarea', textEntry: true };

  it('item 3: access vocabulary is grant, and an affirmative label on a consent page', () => {
    expect(classify({ mode: 'activate', name: 'Authorize', role: 'button', facts: plain }).category).toBe('grant');
    expect(classify({ mode: 'activate', name: '授权', role: 'button', facts: plain }).category).toBe('grant');
    expect(
      classify({
        mode: 'activate',
        name: 'Allow',
        role: 'button',
        facts: plain,
        url: 'https://acct.example/oauth/consent?x',
      }).category,
    ).toBe('grant');
    // A cookie banner's "Allow" elsewhere is not.
    expect(
      classify({ mode: 'activate', name: 'Allow', role: 'button', facts: plain, url: 'https://shop.example/' })
        .category,
    ).toBe(null);
  });

  it('item 3: a consent form submit button is grant, before submit', () => {
    const facts = { ...plain, submitter: true, form: form() };
    expect(
      classify({ mode: 'activate', name: 'Continue', role: 'button', facts, url: 'https://id.example/authorize' })
        .category,
    ).toBe('grant');
  });

  it('item 6: Enter in a text field with no form sends, unless it is a search field', () => {
    expect(classify({ mode: 'enter', name: 'Message', role: 'textbox', facts: field }).category).toBe('submit');
    expect(
      classify({ mode: 'enter', name: 'Search', role: 'searchbox', facts: { ...field, searchField: true } }).category,
    ).toBe(null);
    expect(classify({ mode: 'enter', name: 'Price', role: 'slider', facts: plain }).category).toBe(null);
  });

  it('item 7: "save" and "update" are submission vocabulary', () => {
    expect(classify({ mode: 'activate', name: 'Save changes', role: 'button', facts: plain }).category).toBe('submit');
    expect(classify({ mode: 'activate', name: 'Update profile', role: 'button', facts: plain }).category).toBe(
      'submit',
    );
    expect(classify({ mode: 'activate', name: '保存', role: 'button', facts: plain }).category).toBe('submit');
  });

  it('"create", "approve" and "reject" are submission vocabulary', () => {
    expect(activate('Create')).toBe('submit');
    expect(activate('Create issue')).toBe('submit');
    expect(activate('Approve')).toBe('submit');
    expect(activate('Reject')).toBe('submit');
    expect(activate('Reject all changes')).toBe('submit');
    expect(activate('创建')).toBe('submit');
    expect(activate('批准')).toBe('submit');
    expect(activate('驳回')).toBe('submit');
    expect(activate('Recreate')).toBeNull();
    // On a consent page, "Approve" is still a grant.
    expect(
      classify({ mode: 'activate', name: 'Approve', role: 'button', facts: plain, url: 'https://id.example/oauth' })
        .category,
    ).toBe('grant');
  });

  it("a cookie banner's refusal is not a write", () => {
    expect(activate('Reject all')).toBeNull();
    expect(activate('Reject All')).toBeNull();
    expect(activate('Reject cookies')).toBeNull();
    expect(activate('Reject non-essential cookies')).toBeNull();
    expect(activate('拒绝所有')).toBeNull();
    expect(activate('拒绝 Cookie')).toBeNull();
    // Only the word list is set aside: a refusal that submits its form still asks.
    expect(activate('Reject all', { submitter: true, form: form() })).toBe('submit');
  });

  it('Enter in a form whose default button is "Create" submits it', () => {
    expect(enter({ form: form({ defaultButton: { name: 'Create', disabled: false } }) })).toBe('submit');
  });
});
