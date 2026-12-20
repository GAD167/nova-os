import type { TranslationEntry } from '../types/nova';

export const TRANSLATOR_LANGUAGES = [
  { code: 'en-US', label: 'English' },
  { code: 'ta-IN', label: 'Tamil (தமிழ்)' },
  { code: 'hi-IN', label: 'Hindi (हिन्दी)' },
  { code: 'ja-JP', label: 'Japanese (日本語)' },
  { code: 'ko-KR', label: 'Korean (한국어)' },
  { code: 'fr-FR', label: 'French' },
  { code: 'es-ES', label: 'Spanish' },
  { code: 'de-DE', label: 'German' },
  { code: 'ar-SA', label: 'Arabic' },
] as const;

export function languageLabel(code: string): string {
  return TRANSLATOR_LANGUAGES.find((l) => l.code === code)?.label ?? code;
}

export class TranslatorSession {
  active = false;
  sourceLang = 'ta-IN';
  targetLang = 'en-US';
  readonly entries: TranslationEntry[] = [];

  addEntry(sourceText: string, translatedText: string): TranslationEntry {
    const entry: TranslationEntry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      timestamp: Date.now(),
      sourceLang: this.sourceLang,
      targetLang: this.targetLang,
      sourceText,
      translatedText,
    };
    this.entries.unshift(entry);
    if (this.entries.length > 40) this.entries.pop();
    return entry;
  }

  clear(): void {
    this.entries.length = 0;
  }
}
