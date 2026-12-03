/**
 * Sign-in providers supported by the code base (authentication.md). Which of
 * them a deployment accepts is configuration (AUTH_PROVIDERS), so Apple can be
 * enabled later without code changes once its registrations exist.
 */
export const IDENTITY_PROVIDER_IDS = ['google', 'apple'] as const;
export type IdentityProviderId = (typeof IDENTITY_PROVIDER_IDS)[number];

export type ClientPlatform = 'android' | 'ios';
/** native: in-app SDK; browser: system-browser authorization-code flow. */
export type SignInFlow = 'native' | 'browser';

export interface IdentityProviderDefinition {
  readonly id: IdentityProviderId;
  /** Expected `iss` of verified provider ID tokens. */
  readonly issuer: string;
  /** Public keys used to verify provider ID tokens. */
  readonly jwksUri: string;
  readonly flows: Readonly<Record<ClientPlatform, SignInFlow>>;
}

export const IDENTITY_PROVIDERS: Readonly<
  Record<IdentityProviderId, IdentityProviderDefinition>
> = {
  google: {
    id: 'google',
    issuer: 'https://accounts.google.com',
    jwksUri: 'https://www.googleapis.com/oauth2/v3/certs',
    flows: { android: 'native', ios: 'native' },
  },
  apple: {
    id: 'apple',
    issuer: 'https://appleid.apple.com',
    jwksUri: 'https://appleid.apple.com/auth/keys',
    // Apple's Expo SDK is iOS-only; Android uses the browser callback flow.
    flows: { android: 'browser', ios: 'native' },
  },
};

export function isIdentityProviderId(
  value: unknown,
): value is IdentityProviderId {
  return (
    typeof value === 'string' &&
    (IDENTITY_PROVIDER_IDS as readonly string[]).includes(value)
  );
}
