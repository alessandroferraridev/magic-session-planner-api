/**
 * Worldwide address lookup and canonical city resolution (architecture.md
 * "Geographic search"). Production uses Geoapify Free with a server-side key;
 * tests and the device E2E server inject a controlled geocoder through the
 * GEOCODER token. Never logs queries, coordinates or the key.
 */
export const GEOCODER = Symbol('GEOCODER');

export interface AddressCandidate {
  /** Full formatted address as returned by the provider. */
  address: string;
  latitude: number;
  longitude: number;
  countryCode: string | null;
}

export interface CityCandidate {
  provider: 'geoapify' | 'controlled';
  providerPlaceId: string;
  name: string;
  /** ISO 3166-1 alpha-2, upper case. */
  countryCode: string;
  /** Shared city point used for discovery, never a street point. */
  latitude: number;
  longitude: number;
  /** IANA timezone of the city. */
  timezone: string;
}

export interface Geocoder {
  search(query: string, language: string): Promise<AddressCandidate[]>;
  /** The named city/locality containing a point; null when none is known. */
  resolveCity(
    latitude: number,
    longitude: number,
    language: string,
  ): Promise<CityCandidate | null>;
}

/** Provider missing, failing or out of quota: there is no paid fallback. */
export class GeocodingUnavailableError extends Error {
  constructor(readonly reason: string) {
    super(`Geocoding unavailable: ${reason}`);
    this.name = 'GeocodingUnavailableError';
  }
}

const BASE_URL = 'https://api.geoapify.com/v1/geocode';
const TIMEOUT_MS = 5000;

type GeoapifyResult = Record<string, unknown>;

const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
const num = (v: unknown) =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;

export class GeoapifyGeocoder implements Geocoder {
  constructor(
    private readonly apiKey: string,
    private readonly fetchImpl: typeof fetch = (...args) => fetch(...args),
  ) {}

  private async get(
    path: string,
    params: Record<string, string>,
  ): Promise<GeoapifyResult[]> {
    const url = new URL(`${BASE_URL}/${path}`);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    url.searchParams.set('format', 'json');
    url.searchParams.set('apiKey', this.apiKey);
    let response: Response;
    try {
      response = await this.fetchImpl(url.toString(), {
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new GeocodingUnavailableError('network');
    }
    if (!response.ok)
      throw new GeocodingUnavailableError(`http-${response.status}`);
    const body = (await response.json()) as { results?: unknown };
    return Array.isArray(body.results)
      ? (body.results as GeoapifyResult[])
      : [];
  }

  async search(query: string, language: string): Promise<AddressCandidate[]> {
    const results = await this.get('search', {
      text: query,
      limit: '5',
      lang: language,
    });
    return results.flatMap((r) => {
      const address = str(r.formatted);
      const latitude = num(r.lat);
      const longitude = num(r.lon);
      if (!address || latitude === null || longitude === null) return [];
      const country = str(r.country_code);
      return [
        {
          address,
          latitude,
          longitude,
          countryCode: country ? country.toUpperCase() : null,
        },
      ];
    });
  }

  async resolveCity(
    latitude: number,
    longitude: number,
    language: string,
  ): Promise<CityCandidate | null> {
    const [r] = await this.get('reverse', {
      lat: String(latitude),
      lon: String(longitude),
      type: 'city',
      lang: language,
    });
    if (!r) return null;
    const placeId = str(r.place_id);
    const name = str(r.city) ?? str(r.name);
    const country = str(r.country_code);
    const lat = num(r.lat);
    const lon = num(r.lon);
    const timezone = str((r.timezone as { name?: unknown } | undefined)?.name);
    if (!placeId || !name || !country || lat === null || lon === null)
      return null;
    if (!timezone) return null;
    return {
      provider: 'geoapify',
      providerPlaceId: placeId,
      name,
      countryCode: country.toUpperCase(),
      latitude: lat,
      longitude: lon,
      timezone,
    };
  }
}

/** Used without GEOAPIFY_API_KEY: every lookup is explicitly unavailable. */
export class UnavailableGeocoder implements Geocoder {
  search(): Promise<AddressCandidate[]> {
    return Promise.reject(new GeocodingUnavailableError('not-configured'));
  }
  resolveCity(): Promise<CityCandidate | null> {
    return Promise.reject(new GeocodingUnavailableError('not-configured'));
  }
}

export function createGeocoder(apiKey: string | null): Geocoder {
  return apiKey ? new GeoapifyGeocoder(apiKey) : new UnavailableGeocoder();
}
