// Fixture geocoder for the device E2E server: a few worldwide addresses and
// their canonical cities, no network and no API key. The HTTP E2E suite uses
// the equivalent test/support/controlled-geocoder.ts.

const CITIES = [
  {
    provider: 'controlled',
    providerPlaceId: 'city-milan',
    name: 'Milan',
    countryCode: 'IT',
    latitude: 45.4642,
    longitude: 9.19,
    timezone: 'Europe/Rome',
  },
  {
    provider: 'controlled',
    providerPlaceId: 'city-tokyo',
    name: 'Tokyo',
    countryCode: 'JP',
    latitude: 35.6762,
    longitude: 139.6503,
    timezone: 'Asia/Tokyo',
  },
];

const ADDRESSES = [
  {
    address: 'Via Roma 1, 20121 Milan, Italy',
    latitude: 45.4701,
    longitude: 9.1872,
    countryCode: 'IT',
  },
  {
    address: 'Corso Como 10, 20154 Milan, Italy',
    latitude: 45.4823,
    longitude: 9.1866,
    countryCode: 'IT',
  },
  {
    address: '1-1 Shibuya, Tokyo, Japan',
    latitude: 35.6595,
    longitude: 139.7005,
    countryCode: 'JP',
  },
];

const km = (a, b) => {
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

export const e2eGeocoder = {
  async search(query) {
    const q = query.toLowerCase();
    return ADDRESSES.filter((a) => a.address.toLowerCase().includes(q));
  },
  async resolveCity(latitude, longitude) {
    const nearest = CITIES.map((c) => ({ c, d: km(c, { latitude, longitude }) }))
      .sort((x, y) => x.d - y.d)[0];
    return nearest && nearest.d <= 30 ? nearest.c : null;
  },
};
