export interface PrivacyCheckResult {
  allowed: boolean;
  reason?: string;
}

const SENSITIVE_RULES: ReadonlyArray<{ re: RegExp; reason: string }> = [
  {
    re: /\b(nvapi-[A-Za-z0-9_-]{8,}|gsk_[A-Za-z0-9_-]{8,}|sk-or-[A-Za-z0-9_-]{8,}|sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{12,}|AIza[A-Za-z0-9_-]{20,})\b/,
    reason: 'API key detected',
  },
  {
    re: /\b(password|passwd|pwd|passphrase|secret\s*key|api\s*key|bearer\s+token)\s*(is|:|=|\s)\s*\S+/i,
    reason: 'Password or secret credential detected',
  },
  {
    re: /\b(otp|one[- ]time\s*password|verification\s*code|pin\s*number|cvv|cvc)\b[^\d]{0,12}\d{3,8}\b/i,
    reason: 'OTP, PIN, or CVV code detected',
  },
  {
    re: /\b(?:\d[ -]*?){13,16}\b/,
    reason: 'Possible payment card or long sensitive number detected',
  },
  {
    re: /\b\d{4}[\s-]\d{4}[\s-]\d{4}\b/,
    reason: 'Possible Aadhaar/ID number detected',
  },
  {
    re: /\b\d{3}-\d{2}-\d{4}\b/,
    reason: 'Possible SSN detected',
  },
];

/**
 * Local Privacy Guard blocking passwords, OTPs, API keys, and sensitive numbers
 * from ever being stored in NOVA's Long-Term Memory.
 */
export function checkMemoryPrivacy(text: string): PrivacyCheckResult {
  const cleaned = text.trim();
  if (!cleaned) {
    return { allowed: false, reason: 'Memory text is empty.' };
  }
  for (const rule of SENSITIVE_RULES) {
    if (rule.re.test(cleaned)) {
      return {
        allowed: false,
        reason: `Blocked by Local Privacy Guard: ${rule.reason}.`,
      };
    }
  }
  return { allowed: true };
}
