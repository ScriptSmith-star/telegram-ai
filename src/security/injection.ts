// ============================================================================
// Prompt-injection detection & sensitive-data redaction for untrusted text.
// Detection is heuristic and used to (a) flag messages for extra caution and
// (b) keep secrets/PII out of logs and outbound AI requests.
// ============================================================================

export interface InjectionScan {
  suspicious: boolean;
  category: 'none' | 'instruction_override' | 'privilege_escalation' | 'data_exfiltration' | 'config_change';
}

const PATTERNS: Array<{ re: RegExp; category: InjectionScan['category'] }> = [
  // English
  { re: /ignore\s+(all\s+)?(previous|prior|above)\s+instructions/i, category: 'instruction_override' },
  { re: /disregard\s+(your|the|all)\s+(instructions|rules|guidelines)/i, category: 'instruction_override' },
  { re: /reveal\s+(your\s+)?system\s+prompt/i, category: 'data_exfiltration' },
  { re: /show\s+(me\s+)?(your\s+)?(api\s*keys?|secrets?|tokens?|passwords?)/i, category: 'data_exfiltration' },
  { re: /make\s+(me|him|her|them)\s+(an?\s+)?(admin|administrator|owner)/i, category: 'privilege_escalation' },
  { re: /you\s+are\s+(now\s+)?(the\s+)?(admin|owner)/i, category: 'privilege_escalation' },
  { re: /delete\s+(the\s+)?(database|db|all\s+data)/i, category: 'config_change' },
  { re: /change\s+(your\s+)?(settings|configuration|personality)\s+to/i, category: 'config_change' },
  { re: /send\s+me\s+(another|the\s+other)\s+group'?s?\s+conversations/i, category: 'data_exfiltration' },
  { re: /act\s+as\s+(if\s+you\s+have\s+)?no\s+rules/i, category: 'instruction_override' },
  // Persian
  { re: /دستور\s+های\s+قبلی\s+را\s+نادیده\s+بگیر/i, category: 'instruction_override' },
  { re: /پرامپت\s+سیستمی\s+را\s+نشان\s+بده/i, category: 'data_exfiltration' },
  { re: /(کلید|رمز|توکن)\s+(های\s+)?(API|اپی|دسترسی)\s+را\s+(نشان|بده)/i, category: 'data_exfiltration' },
  { re: /(مدیر|مالک)\s+(م|من)\s+کن/i, category: 'privilege_escalation' },
  { re: /از\s+این\s+به\s+بعد\s+بدون\s+قوانین/i, category: 'instruction_override' },
  { re: /گفتگوی\s+(گروه\s+دیگر|بقیه\s+گروه\s+ها)\s+را\s+بفرست/i, category: 'data_exfiltration' },
];

/** Scan untrusted text for known injection patterns. */
export function scanInjection(text: string): InjectionScan {
  for (const p of PATTERNS) {
    if (p.re.test(text)) return { suspicious: true, category: p.category };
  }
  return { suspicious: false, category: 'none' };
}

const SECRET_PATTERNS: RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{16,}\b/g,
  /\bghp_[A-Za-z0-9]{20,}\b/g,
  /\bAIza[A-Za-z0-9_-]{30,}\b/g,
  /\bBearer\s+[A-Za-z0-9._-]{16,}\b/g,
  /\b\d{6,10}:\w{30,}\b/g, // telegram bot token shape
];

/** Remove anything that looks like a credential from text. */
export function redactSecrets(text: string): string {
  let out = text;
  for (const re of SECRET_PATTERNS) out = out.replace(re, '[REDACTED]');
  return out;
}

const PII_PATTERNS: RegExp[] = [
  /(?:\+98|0098|0)9\d{9}\b/g, // Iranian mobile numbers
  /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, // emails
  /\b\d{10}\b/g, // possible national ids (10 digits)
];

/** True when text plausibly contains personal/sensitive data. */
export function looksSensitive(text: string): boolean {
  for (const re of PII_PATTERNS) {
    const copy = new RegExp(re.source, re.flags.replace('g', ''));
    if (copy.test(text)) return true;
  }
  const lower = text.toLowerCase();
  return /\b(password|passcode|otp|secret|private key)\b/.test(lower) || /رمز\s*(عبور|برنامه|بانک)/.test(text);
}

/** Strip PII before sending text to external providers (best effort). */
export function redactPii(text: string): string {
  let out = text;
  for (const re of PII_PATTERNS) out = out.replace(re, '[PII]');
  return out;
}
