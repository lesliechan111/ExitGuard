export type DomainMatchKind = 'exact' | 'suffix' | 'regex' | 'keyword';

export interface ParsedDomainRule {
  kind: DomainMatchKind;
  /** Value passed into sing-box (`domain`, `domain_suffix`, `domain_regex`, or `domain_keyword`). */
  value: string;
  /** Canonical user-facing representation (`=a.b.com`, `a.b.com`, `*kw*`, `img-*.a.com`). */
  canonical: string;
  /** Number of dot-separated labels (used to rank more specific subdomains ahead of parent domains). */
  labelCount: number;
  /** Comparison length for specificity tie-breaking within the same tier. */
  specLength: number;
}

function stripUrlParts(s: string): string {
  return s
    .trim()
    .replace(/^https?:\/\//i, '')
    .split(/[/?#]/)[0]
    .trim()
    .replace(/\.$/, '')
    .toLowerCase();
}

function escapeRegexChar(ch: string): string {
  return /[.+?^${}()|[\]\\]/.test(ch) ? `\\${ch}` : ch;
}

/**
 * Convert a domain wildcard pattern (containing `*`, e.g. `img-*.qpic.cn` or `*.wx.*.qq.com`)
 * into an anchored Go/RE2-compatible regular expression for sing-box `domain_regex`.
 */
export function wildcardToDomainRegex(pattern: string): string {
  let body = '';
  let rest = pattern;
  if (rest.startsWith('*.')) {
    // Match both subdomains (`a.wx.b.com`) and bare root (`wx.b.com`).
    body += '(?:[a-z0-9.-]+\\.)?';
    rest = rest.slice(2);
  }
  for (const ch of rest) {
    if (ch === '*') {
      body += '[a-z0-9.-]*';
    } else {
      body += escapeRegexChar(ch);
    }
  }
  return `(?i)^${body}$`;
}

/**
 * Parse a single user-entered domain rule into a structured matcher.
 *
 * Supported syntax:
 *  - Exact domain: `=api.weixin.qq.com`, `full:api.weixin.qq.com`, `domain:api.weixin.qq.com`
 *  - Keyword fuzzy: `*weixin*`, `keyword:weixin`
 *  - Wildcard regex: `img-*.qpic.cn`, `*.wx.*.qq.com`, `*qpic.cn`
 *  - Domain + subdomains (default): `qpic.cn`, `*.qpic.cn`, `.qpic.cn`, `+.qpic.cn`, `suffix:qpic.cn`
 */
export function parseDomainRule(raw: string): ParsedDomainRule | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) return null;

  // 1. Explicit exact match: `=foo.com`, `full:foo.com`, `domain:foo.com`
  const exactMatch = trimmed.match(/^(?:=|full:|domain:)(.+)$/i);
  if (exactMatch) {
    const host = stripUrlParts(exactMatch[1]).replace(/^(?:\+\.|\*\.|\.)/, '');
    if (!host || host.includes('*')) return null;
    return {
      kind: 'exact',
      value: host,
      canonical: `=${host}`,
      labelCount: host.split('.').filter(Boolean).length,
      specLength: host.length,
    };
  }

  // 2. Explicit keyword match: `keyword:foo`
  const kwPrefix = trimmed.match(/^keyword:(.+)$/i);
  if (kwPrefix) {
    const kw = stripUrlParts(kwPrefix[1]).replace(/^\*+|\*+$/g, '');
    if (!kw) return null;
    return {
      kind: 'keyword',
      value: kw,
      canonical: `*${kw}*`,
      labelCount: kw.split('.').filter(Boolean).length,
      specLength: kw.length,
    };
  }

  // 3. Explicit suffix match: `suffix:foo.com`
  const sufPrefix = trimmed.match(/^suffix:(.+)$/i);
  if (sufPrefix) {
    const host = stripUrlParts(sufPrefix[1]).replace(/^(?:\+\.|\*\.|\.)/, '');
    if (!host || host.includes('*')) return null;
    return {
      kind: 'suffix',
      value: host,
      canonical: host,
      labelCount: host.split('.').filter(Boolean).length,
      specLength: host.length,
    };
  }

  const cleaned = stripUrlParts(trimmed);
  if (!cleaned) return null;

  // 4. `*keyword*` (starts and ends with `*`, with no inner `*`)
  if (cleaned.startsWith('*') && cleaned.endsWith('*') && cleaned.length > 2) {
    const inner = cleaned.slice(1, -1);
    if (inner && !inner.includes('*')) {
      return {
        kind: 'keyword',
        value: inner,
        canonical: `*${inner}*`,
        labelCount: inner.split('.').filter(Boolean).length,
        specLength: inner.length,
      };
    }
  }

  // 5. Leading `*.` / `+.` / `.` with no remaining `*` -> standard suffix match
  if (/^(?:\*\.|\+\.|\.)/.test(cleaned)) {
    const rest = cleaned.replace(/^(?:\*\.|\+\.|\.)/, '');
    if (!rest) return null;
    if (!rest.includes('*')) {
      return {
        kind: 'suffix',
        value: rest,
        canonical: rest,
        labelCount: rest.split('.').filter(Boolean).length,
        specLength: rest.length,
      };
    }
  }

  // 6. Any remaining `*` -> wildcard regex match
  if (cleaned.includes('*')) {
    const nonStar = cleaned.replace(/\*/g, '');
    if (!nonStar) return null;
    return {
      kind: 'regex',
      value: wildcardToDomainRegex(cleaned),
      canonical: cleaned,
      labelCount: nonStar.split('.').filter(Boolean).length,
      specLength: nonStar.length,
    };
  }

  // 7. Default plain domain -> suffix match (matches the domain itself and all subdomains)
  return {
    kind: 'suffix',
    value: cleaned,
    canonical: cleaned,
    labelCount: cleaned.split('.').filter(Boolean).length,
    specLength: cleaned.length,
  };
}

/** Normalize user input into its clean canonical string for storage in Profile, or `''` if invalid. */
export function normalizeRuleInput(raw: string): string {
  return parseDomainRule(raw)?.canonical ?? '';
}

/** Format a human-readable match badge label for UI display. */
export function describeDomainRule(raw: string): { kind: DomainMatchKind; label: string; display: string } {
  const parsed = parseDomainRule(raw);
  if (!parsed) return { kind: 'suffix', label: '含子域名', display: raw };
  switch (parsed.kind) {
    case 'exact':
      return { kind: 'exact', label: '仅精确域名', display: parsed.value };
    case 'keyword':
      return { kind: 'keyword', label: '关键词模糊', display: parsed.canonical };
    case 'regex':
      return { kind: 'regex', label: '通配符模糊', display: parsed.canonical };
    case 'suffix':
      return { kind: 'suffix', label: '含子域名', display: parsed.value };
  }
}

const KIND_TIER: Record<DomainMatchKind, number> = {
  exact: 0,
  suffix: 1,
  regex: 2,
  keyword: 3,
};

export interface TaggedDomainEntry<T> {
  rule: ParsedDomainRule;
  /** Lower number wins when two rules have identical specificity (`0` = pinnedExit, `1` = direct, `2` = airport). */
  bucketPriority: number;
  actionKey: string;
  payload: T;
}

export interface MergedDomainMatcher<T> {
  matcher: Record<string, string[]>;
  actionKey: string;
  payload: T;
}

function matcherKeyOf(kind: DomainMatchKind): 'domain' | 'domain_suffix' | 'domain_regex' | 'domain_keyword' {
  switch (kind) {
    case 'exact':
      return 'domain';
    case 'suffix':
      return 'domain_suffix';
    case 'regex':
      return 'domain_regex';
    case 'keyword':
      return 'domain_keyword';
  }
}

/**
 * Deduplicate, sort by specificity (exact > deeper subdomain suffix > wildcard regex > keyword,
 * breaking ties by `bucketPriority`), and merge adjacent rules sharing `(actionKey, kind)` into
 * compact sing-box rule matchers.
 */
export function buildOrderedDomainMatchers<T>(entries: TaggedDomainEntry<T>[]): MergedDomainMatcher<T>[] {
  // Sort first so highest-priority bucket wins exact duplicates (`kind + canonical`).
  const sorted = [...entries].sort((a, b) => {
    const tierDiff = KIND_TIER[a.rule.kind] - KIND_TIER[b.rule.kind];
    if (tierDiff !== 0) return tierDiff;
    if (a.rule.labelCount !== b.rule.labelCount) return b.rule.labelCount - a.rule.labelCount;
    if (a.rule.specLength !== b.rule.specLength) return b.rule.specLength - a.rule.specLength;
    if (a.bucketPriority !== b.bucketPriority) return a.bucketPriority - b.bucketPriority;
    return a.rule.canonical.localeCompare(b.rule.canonical);
  });

  const seen = new Set<string>();
  const unique: TaggedDomainEntry<T>[] = [];
  for (const item of sorted) {
    const dedupeKey = `${item.rule.kind}:${item.rule.value}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    unique.push(item);
  }

  const merged: MergedDomainMatcher<T>[] = [];
  for (const item of unique) {
    const field = matcherKeyOf(item.rule.kind);
    const prev = merged[merged.length - 1];
    if (prev && prev.actionKey === item.actionKey && prev.matcher[field]) {
      prev.matcher[field].push(item.rule.value);
    } else {
      merged.push({
        matcher: { [field]: [item.rule.value] },
        actionKey: item.actionKey,
        payload: item.payload,
      });
    }
  }
  return merged;
}
