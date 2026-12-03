import type {
  AddressCandidate,
  CityCandidate,
  Geocoder,
} from '../../src/places/geocoder.js';
import {
  GEOCODER,
  GeocodingUnavailableError,
} from '../../src/places/geocoder.js';

/** Fixture cities: centroid points are deliberately not the venue points. */
export const CITIES = {
  milan: {
    provider: 'controlled',
    providerPlaceId: 'city-milan',
    name: 'Milan',
    countryCode: 'IT',
    latitude: 45.4642,
    longitude: 9.19,
    timezone: 'Europe/Rome',
  },
  monza: {
    provider: 'controlled',
    providerPlaceId: 'city-monza',
    name: 'Monza',
    countryCode: 'IT',
    latitude: 45.5845,
    longitude: 9.2744,
    timezone: 'Europe/Rome',
  },
  tokyo: {
    provider: 'controlled',
    providerPlaceId: 'city-tokyo',
    name: 'Tokyo',
    countryCode: 'JP',
    latitude: 35.6762,
    longitude: 139.6503,
    timezone: 'Asia/Tokyo',
  },
  // Discovery geography: southern hemisphere, high latitude, antimeridian.
  sydney: {
    provider: 'controlled',
    providerPlaceId: 'city-sydney',
    name: 'Sydney',
    countryCode: 'AU',
    latitude: -33.8688,
    longitude: 151.2093,
    timezone: 'Australia/Sydney',
  },
  parramatta: {
    provider: 'controlled',
    providerPlaceId: 'city-parramatta',
    name: 'Parramatta',
    countryCode: 'AU',
    latitude: -33.815,
    longitude: 151.0011,
    timezone: 'Australia/Sydney',
  },
  longyearbyen: {
    provider: 'controlled',
    providerPlaceId: 'city-longyearbyen',
    name: 'Longyearbyen',
    countryCode: 'NO',
    latitude: 78.2232,
    longitude: 15.6267,
    timezone: 'Arctic/Longyearbyen',
  },
  barentsburg: {
    provider: 'controlled',
    providerPlaceId: 'city-barentsburg',
    name: 'Barentsburg',
    countryCode: 'NO',
    latitude: 78.0648,
    longitude: 14.2335,
    timezone: 'Arctic/Longyearbyen',
  },
  datelineEast: {
    provider: 'controlled',
    providerPlaceId: 'city-dateline-east',
    name: 'Taveuni East',
    countryCode: 'FJ',
    latitude: -16.85,
    longitude: 179.95,
    timezone: 'Pacific/Fiji',
  },
  datelineWest: {
    provider: 'controlled',
    providerPlaceId: 'city-dateline-west',
    name: 'Taveuni West',
    countryCode: 'FJ',
    latitude: -16.85,
    longitude: -179.95,
    timezone: 'Pacific/Fiji',
  },
} satisfies Record<string, CityCandidate>;

export const ADDRESSES: AddressCandidate[] = [
  {
    address: 'Via Roma 1, 20121 Milan, Italy',
    latitude: 45.4701,
    longitude: 9.1872,
    countryCode: 'IT',
  },
  {
    address: 'Via Roma 1, 20900 Monza, Italy',
    latitude: 45.5831,
    longitude: 9.2729,
    countryCode: 'IT',
  },
  {
    address: '1-1 Shibuya, Tokyo, Japan',
    latitude: 35.6595,
    longitude: 139.7005,
    countryCode: 'JP',
  },
];

const km = (a: { latitude: number; longitude: number }, b: typeof a) => {
  const rad = Math.PI / 180;
  const dLat = (b.latitude - a.latitude) * rad;
  const dLon = (b.longitude - a.longitude) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.latitude * rad) *
      Math.cos(b.latitude * rad) *
      Math.sin(dLon / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
};

/**
 * Deterministic geocoder for tests: substring address search and the
 * nearest fixture city within 30 km (null elsewhere, e.g. open sea).
 */
export class ControlledGeocoder implements Geocoder {
  unavailable = false;
  calls = 0;

  search(query: string): Promise<AddressCandidate[]> {
    this.calls += 1;
    if (this.unavailable)
      return Promise.reject(new GeocodingUnavailableError('test'));
    const q = query.toLowerCase();
    return Promise.resolve(
      ADDRESSES.filter((a) => a.address.toLowerCase().includes(q)),
    );
  }

  resolveCity(
    latitude: number,
    longitude: number,
  ): Promise<CityCandidate | null> {
    this.calls += 1;
    if (this.unavailable)
      return Promise.reject(new GeocodingUnavailableError('test'));
    const nearest = Object.values(CITIES)
      .map((c) => ({ c, d: km(c, { latitude, longitude }) }))
      .sort((x, y) => x.d - y.d)[0];
    return Promise.resolve(nearest && nearest.d <= 30 ? nearest.c : null);
  }

  get provider() {
    return { provide: GEOCODER, useValue: this as Geocoder };
  }
}
