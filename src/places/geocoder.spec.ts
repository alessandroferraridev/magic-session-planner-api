import { describe, expect, it, jest } from '@jest/globals';
import { checkText, isTimeZone } from '../common/validation/text-rules.js';
import {
  createGeocoder,
  GeoapifyGeocoder,
  GeocodingUnavailableError,
  UnavailableGeocoder,
} from './geocoder.js';

const respond = (status: number, body: unknown) =>
  jest.fn(
    async (_url: string) => new Response(JSON.stringify(body), { status }),
  );

describe('GeoapifyGeocoder', () => {
  it('searches with the key in the request and maps valid results only', async () => {
    const fetchImpl = respond(200, {
      results: [
        {
          formatted: 'Via Roma 1, Milan',
          lat: 45.47,
          lon: 9.18,
          country_code: 'it',
        },
        { formatted: 'No coordinates' },
        { formatted: 'No country', lat: 1, lon: 2 },
      ],
    });
    const geocoder = new GeoapifyGeocoder('key-1', fetchImpl as never);
    await expect(geocoder.search('via roma', 'it')).resolves.toEqual([
      {
        address: 'Via Roma 1, Milan',
        latitude: 45.47,
        longitude: 9.18,
        countryCode: 'IT',
      },
      { address: 'No country', latitude: 1, longitude: 2, countryCode: null },
    ]);
    const url = new URL(String(fetchImpl.mock.calls[0]?.[0]));
    expect(url.pathname).toBe('/v1/geocode/search');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      text: 'via roma',
      limit: '5',
      lang: 'it',
      format: 'json',
      apiKey: 'key-1',
    });
  });

  it('resolves the containing city with its centroid and timezone', async () => {
    const fetchImpl = respond(200, {
      results: [
        {
          place_id: 'p-1',
          city: 'Milano',
          country_code: 'it',
          lat: 45.46,
          lon: 9.19,
          timezone: { name: 'Europe/Rome' },
        },
      ],
    });
    const geocoder = new GeoapifyGeocoder('k', fetchImpl as never);
    await expect(geocoder.resolveCity(45.47, 9.18, 'it')).resolves.toEqual({
      provider: 'geoapify',
      providerPlaceId: 'p-1',
      name: 'Milano',
      countryCode: 'IT',
      latitude: 45.46,
      longitude: 9.19,
      timezone: 'Europe/Rome',
    });
    const url = new URL(String(fetchImpl.mock.calls[0]?.[0]));
    expect(url.pathname).toBe('/v1/geocode/reverse');
    expect(url.searchParams.get('type')).toBe('city');
  });

  it('returns null for missing or incomplete city results', async () => {
    const none = new GeoapifyGeocoder(
      'k',
      respond(200, { results: [] }) as never,
    );
    await expect(none.resolveCity(0, 0, 'en')).resolves.toBeNull();
    const noBody = new GeoapifyGeocoder('k', respond(200, {}) as never);
    await expect(noBody.resolveCity(0, 0, 'en')).resolves.toBeNull();
    const noTz = new GeoapifyGeocoder(
      'k',
      respond(200, {
        results: [
          { place_id: 'p', name: 'X', country_code: 'fr', lat: 1, lon: 2 },
        ],
      }) as never,
    );
    await expect(noTz.resolveCity(0, 0, 'en')).resolves.toBeNull();
    const noId = new GeoapifyGeocoder(
      'k',
      respond(200, { results: [{ name: 'X', lat: 1, lon: 2 }] }) as never,
    );
    await expect(noId.resolveCity(0, 0, 'en')).resolves.toBeNull();
  });

  it('reports provider errors and network failures as unavailable', async () => {
    const quota = new GeoapifyGeocoder('k', respond(429, {}) as never);
    await expect(quota.search('abc', 'en')).rejects.toEqual(
      new GeocodingUnavailableError('http-429'),
    );
    const offline = new GeoapifyGeocoder(
      'k',
      jest.fn(async () => {
        throw new TypeError('fetch failed');
      }) as never,
    );
    await expect(offline.resolveCity(1, 2, 'en')).rejects.toMatchObject({
      reason: 'network',
    });
  });

  it('is explicitly unavailable without a key', async () => {
    expect(createGeocoder('k')).toBeInstanceOf(GeoapifyGeocoder);
    const geocoder = createGeocoder(null);
    expect(geocoder).toBeInstanceOf(UnavailableGeocoder);
    await expect(geocoder.search('abc', 'en')).rejects.toMatchObject({
      reason: 'not-configured',
    });
    await expect(geocoder.resolveCity(1, 2, 'en')).rejects.toBeInstanceOf(
      GeocodingUnavailableError,
    );
  });
});

describe('text rules', () => {
  it('normalizes, trims and counts code points', () => {
    expect(checkText('  Café  ', 2, 4)).toEqual({ ok: true, value: 'Café' });
    expect(checkText('🃏🃏', 2, 2)).toEqual({ ok: true, value: '🃏🃏' });
    expect(checkText('a', 2, 4)).toEqual({ ok: false, reason: 'length' });
    expect(checkText('a​b', 1, 9)).toEqual({ ok: false, reason: 'characters' });
  });

  it('allows line breaks only in multi-line fields', () => {
    expect(checkText('a\r\nb', 1, 9, { multiline: true })).toEqual({
      ok: true,
      value: 'a\nb',
    });
    expect(checkText('a\nb', 1, 9)).toEqual({
      ok: false,
      reason: 'characters',
    });
    expect(checkText('a\tb', 1, 9, { multiline: true })).toEqual({
      ok: false,
      reason: 'characters',
    });
  });

  it('accepts only known IANA timezones', () => {
    expect(isTimeZone('Europe/Rome')).toBe(true);
    expect(isTimeZone('America/Argentina/Buenos_Aires')).toBe(true);
    expect(isTimeZone('Mars/Olympus')).toBe(false);
    expect(isTimeZone('../etc')).toBe(false);
  });
});
