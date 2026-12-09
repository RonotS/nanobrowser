import { describe, expect, it } from 'vitest';
import { dataUrlBytes, pageKeyOf } from '../page-comments';

describe('pageKeyOf', () => {
  it('is the host and the path, without the query', () => {
    expect(pageKeyOf('https://App.Example.test/reports/?tab=week&from=2026-12-01')).toBe('app.example.test/reports');
    expect(pageKeyOf('https://app.example.test')).toBe('app.example.test/');
  });

  it('counts a hash that is a route, and no other hash', () => {
    expect(pageKeyOf('https://app.example.test/app#/details/?x=1')).toBe('app.example.test/app#/details');
    expect(pageKeyOf('https://app.example.test/app#section-2')).toBe('app.example.test/app');
  });

  it("keeps the ad account on Meta's Ads Manager, where every account has the same path", () => {
    const campaigns = 'https://adsmanager.facebook.com/adsmanager/manage/campaigns';
    const one = pageKeyOf(`${campaigns}?act=1111222233334444&nav_source=no_referrer&date=2026-12-01`);
    const other = pageKeyOf(`${campaigns}?date=2026-12-08&act=5555666677778888`);
    expect(one).toBe('adsmanager.facebook.com/adsmanager/manage/campaigns?act=1111222233334444');
    expect(other).toBe('adsmanager.facebook.com/adsmanager/manage/campaigns?act=5555666677778888');
    // The business is the page when no ad account is named; the account wins when both are.
    expect(pageKeyOf('https://business.facebook.com/latest/home?business_id=9001&asset_id=7')).toBe(
      'business.facebook.com/latest/home?business_id=9001',
    );
    expect(pageKeyOf('https://business.facebook.com/adsmanager/manage/ads?business_id=9001&act=42')).toBe(
      'business.facebook.com/adsmanager/manage/ads?act=42',
    );
    // A value that is not an id is left out, and so is the same key on any other site.
    expect(pageKeyOf('https://www.facebook.com/adsmanager/manage/campaigns?act=4%2F2')).toBe(
      'www.facebook.com/adsmanager/manage/campaigns',
    );
    expect(pageKeyOf('https://notfacebook.com/page?act=42')).toBe('notfacebook.com/page');
    expect(pageKeyOf('https://app.example.test/page?act=42')).toBe('app.example.test/page');
  });

  it('is null for what is not a web page', () => {
    expect(pageKeyOf('chrome://extensions')).toBeNull();
    expect(pageKeyOf('about:blank')).toBeNull();
    expect(pageKeyOf('not an address')).toBeNull();
    expect(pageKeyOf(undefined)).toBeNull();
  });
});

describe('dataUrlBytes', () => {
  it('gives the bytes a data URL holds', () => {
    expect([...dataUrlBytes(`data:image/jpeg;base64,${btoa('\xff\xd8\xff\xe0')}`)]).toEqual([0xff, 0xd8, 0xff, 0xe0]);
  });
});
