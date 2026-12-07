/**
 * Sign-in providers supported by the code base (authentication.md). Which of
 * them a deployment accepts is configuration (AUTH_PROVIDERS), so Apple can be
 * enabled later without code changes once its registrations exist.
 */
export const IDENTITY_PROVIDER_IDS = ['google', 'apple'] as const;
export type IdentityProviderId = (typeof IDENTITY_PROVIDER_IDS)[number];

export const CLIENT_PLATFORMS = ['android', 'ios', 'web'] as const;
export type ClientPlatform = (typeof CLIENT_PLATFORMS)[number];
/**
 * native: in-app SDK; browser: system-browser authorization-code flow;
 * web: provider JavaScript library in the web app returning an ID token;
 * unavailable: the provider cannot be used on that platform (web.md).
 */
export const SIGN_IN_FLOWS = [
  'native',
  'browser',
  'web',
  'unavailable',
] as const;
export type SignInFlow = (typeof SIGN_IN_FLOWS)[number];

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
    // Web: Google Identity Services ID token through the same exchange.
    flows: { android: 'native', ios: 'native', web: 'web' },
  },
  apple: {
    id: 'apple',
    issuer: 'https://appleid.apple.com',
    jwksUri: 'https://appleid.apple.com/auth/keys',
    // Apple's Expo SDK is iOS-only; Android uses the browser callback flow.
    // Web stays unavailable until Apple is enabled (Sign in with Apple JS).
    flows: { android: 'browser', ios: 'native', web: 'unavailable' },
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
