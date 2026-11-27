export type AskPiLocale = "en" | "zh";

export function defaultAskPiLocale(): AskPiLocale {
	return "en";
}

export function detectAskPiLocale(text?: string, fallback = defaultAskPiLocale()): AskPiLocale {
	const content = text?.trim() ?? "";
	if (/[\u3400-\u9fff]/.test(content)) return "zh";
	if (/[A-Za-z]/.test(content)) return "en";
	return fallback;
}

export function localized(locale: AskPiLocale, en: string, zh: string): string {
	return locale === "zh" ? zh : en;
}
