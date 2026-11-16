import { Language, LocalizedText } from "../interfaces/LocalizedText";

export function resolveLocalizedText(
  value: LocalizedText | string | null | undefined,
  language: Language = "en"
): string {
  if (!value) {
    return "";
  }
  if (typeof value === "string") {
    return value;
  }
  return value[language] || value.en || value.es || "";
}
