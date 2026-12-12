export const FAMILY_SOURCE = "uploads_family";
export const DELIVERY_SOURCE_PREFIX = "uploads_request_";

export const MANAGED_PROFILES = {
  child: "Managed child",
  teen: "Managed teen",
  guest: "Read-only guest",
} as const;

export type ManagedProfile = keyof typeof MANAGED_PROFILES;
export type ManagedReader = {
  profile: ManagedProfile;
  library: boolean;
  catalog: boolean;
  requests: boolean;
};

export function isManagedProfile(value: unknown): value is ManagedProfile {
  return typeof value === "string" && Object.hasOwn(MANAGED_PROFILES, value);
}

export function managedDefaults(profile: ManagedProfile): ManagedReader {
  return { profile, library: true, catalog: profile === "teen", requests: profile !== "guest" };
}

export function canRequestBooks(admin: boolean, managed?: ManagedReader | null): boolean {
  return !admin && (managed?.requests ?? true);
}
