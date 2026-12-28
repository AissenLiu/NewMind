import path from 'node:path';
import { expandRuntimeHome } from '@/lib/runtime-paths';

export interface PrivacyRulesConfig {
  redactPii: boolean;
  blockedPaths: string[];
  blockedTags: string[];
  customTerms: string[];
}

export const DEFAULT_PRIVACY_RULES: PrivacyRulesConfig = {
  redactPii: true,
  blockedPaths: [],
  blockedTags: ['private', '机密', 'no-ai'],
  customTerms: [],
};

export interface RedactionResult {
  text: string;
  redactedCount: number;
  matchedTypes: string[];
}

function shannonEntropy(str: string): number {
  if (!str) return 0;
  const freq = new Map<string, number>();
  for (const ch of str) {
    freq.set(ch, (freq.get(ch) ?? 0) + 1);
  }
  let entropy = 0;
  const len = str.length;
  for (const count of freq.values()) {
    const p = count / len;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

const HARD_SECRET_PATTERNS: Array<{ type: string; regex: RegExp; placeholder: string }> = [
  {
    type: 'private_key_block',
    regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/gi,
    placeholder: '[已隐藏:私钥]',
  },
  {
    type: 'newmind_license',
    regex: /\bNMPRO-[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\b/g,
    placeholder: '[已隐藏:授权密钥]',
  },
  {
    type: 'anthropic_key',
    regex: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g,
    placeholder: '[已隐藏:Anthropic密钥]',
  },
  {
    type: 'openai_key',
    regex: /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}\b/g,
    placeholder: '[已隐藏:API密钥]',
  },
  {
    type: 'stripe_key',
    regex: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{20,}\b|\bwhsec_[A-Za-z0-9]{20,}\b/g,
    placeholder: '[已隐藏:Stripe密钥]',
  },
  {
    type: 'huggingface_token',
    regex: /\bhf_[A-Za-z0-9]{24,}\b/g,
    placeholder: '[已隐藏:HuggingFace令牌]',
  },
  {
    type: 'npm_token',
    regex: /\bnpm_[A-Za-z0-9]{24,}\b/g,
    placeholder: '[已隐藏:npm令牌]',
  },
  {
    type: 'gitlab_token',
    regex: /\bglpat-[A-Za-z0-9_-]{20,}\b/g,
    placeholder: '[已隐藏:GitLab令牌]',
  },
  {
    type: 'github_token',
    regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{24,}\b|\bgithub_pat_[A-Za-z0-9_]{30,}\b/g,
    placeholder: '[已隐藏:GitHub令牌]',
  },
  {
    type: 'aws_access_key',
    regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
    placeholder: '[已隐藏:AWS密钥]',
  },
  {
    type: 'google_api_key',
    regex: /\bAIza[0-9A-Za-z_-]{35}\b/g,
    placeholder: '[已隐藏:Google密钥]',
  },
  {
    type: 'slack_token',
    regex: /\bxox[baprs]-[A-Za-z0-9-]{16,}\b/g,
    placeholder: '[已隐藏:Slack令牌]',
  },
  {
    type: 'db_connection_url',
    regex: /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis|rediss|amqps?):\/\/[^:\s/]+:[^@\s/]+@[^\s"'`]+/gi,
    placeholder: '[已隐藏:数据库地址]',
  },
  {
    type: 'http_basic_auth_url',
    regex: /\bhttps?:\/\/[^:\s/@]+:[^@\s/]+@[^\s"'`]+/gi,
    placeholder: '[已隐藏:带凭据URL]',
  },
  {
    type: 'jwt_token',
    regex: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
    placeholder: '[已隐藏:JWT令牌]',
  },
  {
    type: 'bearer_token',
    regex: /(Authorization\s*:\s*Bearer\s+)([A-Za-z0-9._~+/=-]{16,})/gi,
    placeholder: '$1[已隐藏:认证令牌]',
  },
  {
    type: 'standalone_bearer_token',
    regex: /(\bBearer\s+)([A-Za-z0-9._~+/=-]{20,})(?=$|[\s"'`,;)\]}])/gi,
    placeholder: '$1[已隐藏:认证令牌]',
  },
];

// 注意：键名后允许可选引号（["']?），确保 {"api_key": "..."} 等 JSON 键值对被正确匹配
const HIGH_ENTROPY_ASSIGNMENT_RE =
  /(\b(?:api[_-]?key|api[_-]?secret|secret[_-]?key|access[_-]?token|refresh[_-]?token|private[_-]?key|client[_-]?secret|auth[_-]?token|password|passwd|db[_-]?pass(?:word)?|signing[_-]?key|webhook[_-]?secret)\b["']?\s*[:=]\s*["']?)([^\s"'`,;]{12,})(["']?)/gi;

const ENV_LINE_RE = /^[A-Z][A-Z0-9_]{2,}=[^\r\n]+$/;
const SENSITIVE_ENV_KEY_RE =
  /(KEY|SECRET|TOKEN|PASS|PASSWORD|PWD|CREDENTIAL|AUTH|PRIVATE|DSN|DATABASE_URL)/;

function redactEnvBlocks(text: string): { text: string; count: number } {
  const lines = text.split('\n');
  const out: string[] = [];
  let count = 0;
  let i = 0;

  while (i < lines.length) {
    const trimmedLine = lines[i].trim();
    if (ENV_LINE_RE.test(trimmedLine)) {
      let j = i;
      let sensitiveLines = 0;
      while (j < lines.length && (ENV_LINE_RE.test(lines[j].trim()) || lines[j].trim() === '')) {
        const trimmed = lines[j].trim();
        if (trimmed && SENSITIVE_ENV_KEY_RE.test(trimmed.split('=')[0] || '')) {
          sensitiveLines++;
        }
        j++;
      }
      if (sensitiveLines >= 2 && j - i >= 3) {
        out.push('[已隐藏:环境变量]');
        count += sensitiveLines;
        i = j;
        continue;
      }

      // 单行或两行敏感 .env 赋值同样脱敏，防止单行密钥漏网
      const eqIdx = lines[i].indexOf('=');
      const keyPart = eqIdx > 0 ? lines[i].slice(0, eqIdx).trim() : '';
      const valPart = eqIdx > 0 ? lines[i].slice(eqIdx + 1).trim() : '';
      if (
        SENSITIVE_ENV_KEY_RE.test(keyPart) &&
        valPart &&
        !valPart.startsWith('[已隐藏:') &&
        !valPart.startsWith('[REDACTED:')
      ) {
        out.push(`${lines[i].slice(0, eqIdx + 1)}[已隐藏:环境变量]`);
        count += 1;
        i += 1;
        continue;
      }
    }
    out.push(lines[i]);
    i++;
  }

  return { text: out.join('\n'), count };
}

/**
 * L0 硬密钥强制拦截（无论是否配置本机模型，永不关闭）。
 */
export function redactHardSecrets(input: string): RedactionResult {
  if (!input) return { text: '', redactedCount: 0, matchedTypes: [] };

  let text = input;
  let redactedCount = 0;
  const matched = new Set<string>();

  const envRes = redactEnvBlocks(text);
  if (envRes.count > 0) {
    text = envRes.text;
    redactedCount += envRes.count;
    matched.add('env_block');
  }

  for (const rule of HARD_SECRET_PATTERNS) {
    text = text.replace(rule.regex, (...args) => {
      redactedCount++;
      matched.add(rule.type);
      if (rule.placeholder.includes('$1') && typeof args[1] === 'string') {
        return rule.placeholder.replace('$1', args[1]);
      }
      return rule.placeholder;
    });
  }

  text = text.replace(
    HIGH_ENTROPY_ASSIGNMENT_RE,
    (full, prefix: string, value: string, suffix: string) => {
      if (value.startsWith('[已隐藏:') || value.startsWith('[REDACTED:')) return full;
      if (value.startsWith('http://') || value.startsWith('https://')) return full;
      if (shannonEntropy(value) >= 3.4 || value.length >= 24) {
        redactedCount++;
        matched.add('high_entropy_secret');
        return `${prefix}[已隐藏:密钥]${suffix}`;
      }
      return full;
    }
  );

  return {
    text,
    redactedCount,
    matchedTypes: Array.from(matched),
  };
}

export function containsHardSecret(input: string): boolean {
  return redactHardSecrets(input).redactedCount > 0;
}

/**
 * 完整外发脱敏管道：L0 硬密钥强制拦截 + L1 PII & 自定义词表脱敏。
 */
export function redactForExternalLlm(
  input: string,
  options?: {
    enabled?: boolean;
    rules?: Partial<PrivacyRulesConfig>;
    isLocalModel?: boolean;
  }
): RedactionResult {
  const l0 = redactHardSecrets(input);
  let text = l0.text;
  let redactedCount = l0.redactedCount;
  const matched = new Set<string>(l0.matchedTypes);

  const rules: PrivacyRulesConfig = {
    ...DEFAULT_PRIVACY_RULES,
    ...(options?.rules ?? {}),
  };

  if (options?.enabled === false) {
    return { text, redactedCount, matchedTypes: Array.from(matched) };
  }

  // 纯本机 Ollama 模型可放宽 L1 PII 脱敏以保留个人上下文语义，但 L0 硬密钥仍强制生效
  if (!options?.isLocalModel && rules.redactPii) {
    // 邮箱地址
    text = text.replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, () => {
      redactedCount++;
      matched.add('email');
      return '[已隐藏:邮箱]';
    });

    // 大陆手机号（前后非数字/字母/下划线）
    text = text.replace(/(?<![A-Za-z0-9_])1[3-9]\d{9}(?![A-Za-z0-9_])/g, () => {
      redactedCount++;
      matched.add('phone');
      return '[已隐藏:手机号]';
    });

    // 18 位身份证号
    text = text.replace(
      /(?<![A-Za-z0-9_])[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?![A-Za-z0-9_])/g,
      () => {
        redactedCount++;
        matched.add('id_card');
        return '[已隐藏:身份证号]';
      }
    );

    // 16~19 位常见银行卡号
    text = text.replace(/(?<![A-Za-z0-9_])(?:62|4\d|5[1-5])\d{14,17}(?![A-Za-z0-9_])/g, () => {
      redactedCount++;
      matched.add('bank_card');
      return '[已隐藏:银行卡号]';
    });
  }

  // 自定义敏感词表（非本机模型下替换）
  if (!options?.isLocalModel && Array.isArray(rules.customTerms)) {
    for (const rawTerm of rules.customTerms) {
      const term = rawTerm.trim();
      if (term.length < 2) continue;
      const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(escaped, 'gi');
      text = text.replace(re, () => {
        redactedCount++;
        matched.add('custom_term');
        return '[已隐藏:敏感词]';
      });
    }
  }

  return {
    text,
    redactedCount,
    matchedTypes: Array.from(matched),
  };
}

export function normalizePrivacyRules(raw: unknown): PrivacyRulesConfig {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_PRIVACY_RULES };
  const obj = raw as Record<string, unknown>;
  const cleanStrArr = (val: unknown, fallback: string[]) =>
    Array.isArray(val)
      ? Array.from(
          new Set(
            val
              .map((v) => String(v || '').trim())
              .filter(Boolean)
          )
        )
      : fallback;

  return {
    redactPii: obj.redactPii !== false,
    blockedPaths: cleanStrArr(obj.blockedPaths, []),
    blockedTags: cleanStrArr(obj.blockedTags, DEFAULT_PRIVACY_RULES.blockedTags),
    customTerms: cleanStrArr(obj.customTerms, []),
  };
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * L2 笔记隐私标签拦截：命中 #private / #机密 / #no-ai 或自定义标签的笔记永不上云。
 */
export function isNotePrivate(
  note: { tags?: string[]; content?: string },
  rules: PrivacyRulesConfig = DEFAULT_PRIVACY_RULES
): boolean {
  const sourceTags = Array.isArray(rules.blockedTags)
    ? rules.blockedTags
    : DEFAULT_PRIVACY_RULES.blockedTags;
  const blocked = new Set(
    sourceTags.map((t) => t.replace(/^#/, '').trim().toLowerCase()).filter(Boolean)
  );
  if (blocked.size === 0) return false;

  for (const tag of note.tags ?? []) {
    const clean = tag.replace(/^#/, '').trim().toLowerCase();
    if (blocked.has(clean)) return true;
    for (const b of blocked) {
      if (clean.startsWith(`${b}/`)) return true;
    }
  }

  if (note.content) {
    const lowerContent = note.content.toLowerCase();
    for (const b of blocked) {
      // 全文按标签边界匹配（避免 #private 误杀 #private-notes，也避免 800 字后漏检）
      const tagRe = new RegExp(`(?:^|[\\s(\\[{\"'` + '`' + `，。；、])#${escapeRegExp(b)}(?=$|[\\s)\\]}\"'` + '`' + `.,;:!?，。；、！？/])`);
      if (tagRe.test(lowerContent)) return true;
    }
  }

  return false;
}

function expandHomeDir(p: string): string {
  return expandRuntimeHome(p);
}

const BUILTIN_BLOCKED_SEGMENTS = ['/.ssh', '/.gnupg', '/.aws', '/.kube', '/keychains'];

/**
 * L2 隐私目录/项目黑名单拦截：命中的本地工作目录永不采集扫描。
 */
export function isPathBlocked(
  cwd: string | null | undefined,
  rules: PrivacyRulesConfig = DEFAULT_PRIVACY_RULES
): boolean {
  if (!cwd || !cwd.trim()) return false;

  const normalizedCwd = path
    .resolve(expandHomeDir(cwd))
    .replace(/\\/g, '/')
    .replace(/\/+$/, '')
    .toLowerCase();
  for (const seg of BUILTIN_BLOCKED_SEGMENTS) {
    if (normalizedCwd.endsWith(seg) || normalizedCwd.includes(`${seg}/`)) {
      return true;
    }
  }

  if (!rules.blockedPaths || rules.blockedPaths.length === 0) return false;

  for (const rawPattern of rules.blockedPaths) {
    const trimmed = rawPattern.trim();
    if (!trimmed) continue;
    const expanded = expandHomeDir(trimmed);
    if (path.isAbsolute(expanded)) {
      const normalizedPattern = path
        .resolve(expanded)
        .replace(/\\/g, '/')
        .replace(/\/+$/, '')
        .toLowerCase();
      if (
        normalizedCwd === normalizedPattern ||
        normalizedCwd.startsWith(`${normalizedPattern}/`)
      ) {
        return true;
      }
    } else {
      const normalizedRel = trimmed
        .replace(/\\/g, '/')
        .replace(/^\/+|\/+$/g, '')
        .toLowerCase();
      if (!normalizedRel) continue;
      if (
        normalizedCwd === normalizedRel ||
        normalizedCwd.endsWith(`/${normalizedRel}`) ||
        normalizedCwd.includes(`/${normalizedRel}/`)
      ) {
        return true;
      }
    }
  }

  return false;
}

/**
 * MCP 出站统一脱敏：
 * - L0 硬密钥（API Key、私钥、数据库密码、JWT 等）永远强制拦截，不受开关影响；
 * - 开启 egressRedactEnabled 时，同时执行 L1 个人敏感信息（手机号、身份证、银行卡）与自定义敏感词脱敏。
 */
export function redactForMcpEgress(
  text: string,
  options: {
    policy: { egress_redact_enabled: boolean };
    privacyRules: PrivacyRulesConfig;
    privacyRedactEnabled: boolean;
  }
): { text: string; redactedCount: number } {
  if (!text) return { text: '', redactedCount: 0 };
  if (options.policy.egress_redact_enabled) {
    const res = redactForExternalLlm(text, {
      enabled: options.privacyRedactEnabled,
      rules: options.privacyRules,
      isLocalModel: false,
    });
    return { text: res.text, redactedCount: res.redactedCount };
  }
  const l0 = redactHardSecrets(text);
  return { text: l0.text, redactedCount: l0.redactedCount };
}
