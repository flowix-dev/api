export const PRODUCTION_REQUIRED_SECRETS = [
  "WEBHOOK_SECRET",
  "WHATSAPP_VERIFY_TOKEN",
  "S3_ACCESS_KEY",
  "S3_SECRET_KEY",
] as const;

export const MIN_PRODUCTION_SECRET_LENGTH = 32;

type ProductionSecretName = (typeof PRODUCTION_REQUIRED_SECRETS)[number];

const LENGTH_CHECKED_SECRETS: ReadonlySet<ProductionSecretName> = new Set([
  "WEBHOOK_SECRET",
  "WHATSAPP_VERIFY_TOKEN",
  "S3_SECRET_KEY",
]);

const PLACEHOLDER_SECRETS = new Set([
  "test",
  "generate-a-strong-random-secret",
  "flowix-verify-token",
]);

export function validateProductionConfig(env: Record<string, string | undefined>): void {
  if (env.NODE_ENV !== "production") {
    return;
  }

  const invalid: string[] = [];
  for (const name of PRODUCTION_REQUIRED_SECRETS) {
    const value = (env[name] ?? "").trim();
    const isTooShort =
      LENGTH_CHECKED_SECRETS.has(name) && value.length < MIN_PRODUCTION_SECRET_LENGTH;
    if (value.length === 0 || isTooShort || PLACEHOLDER_SECRETS.has(value.toLowerCase())) {
      invalid.push(name);
    }
  }

  if (invalid.length > 0) {
    throw new Error(`Invalid production configuration: ${invalid.join(", ")}`);
  }
}
