// Takes out of a text what looks like a key or a password, before it is kept.

const REMOVED = "[removed]";

/** Ways a key is written that nothing else is. */
const KEYS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/gu,
  /\b(?:sk|pk|rk)[-_][A-Za-z0-9_-]{16,}/gu,
  /\b(?:gh[oprsu]_|github_pat_|glpat-|npm_|hf_|xox[abeprs]-|shp(?:at|ss)_|dop_v1_)[A-Za-z0-9_-]{8,}/gu,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/gu,
  /\bAIza[A-Za-z0-9_-]{30,}/gu,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]*)?/gu,
];
/** "password: x", or "the token is x" if there is a digit in x. The label stays. */
const LABELLED =
  /\b(pass(?:word|wort|phrase|code)|secret|token|api[-_ ]?key|access[-_ ]?key|pin)(\s*[:=]\s*|\s+(?:is|ist)\s+(?=\S*\d))(?!\[removed\])\S+/giu;
const BEARER = /\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{12,}/giu;
const IN_ADDRESS = /(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/giu;
/** Long, and with digits, capitals and small letters mixed: no word, no path and no commit. */
const RANDOM = /[A-Za-z0-9+_-]{32,}/gu;
const isRandom = (word: string) => /\d/u.test(word) && /[A-Z]/u.test(word) && /[a-z]/u.test(word);

/** Without what can only be a key. */
export function withoutKeys(text: string): string {
  let clean = text;
  for (const key of KEYS) clean = clean.replace(key, REMOVED);
  return clean
    .replace(BEARER, `$1 ${REMOVED}`)
    .replace(IN_ADDRESS, `$1${REMOVED}@`)
    .replace(RANDOM, (word) => (isRandom(word) ? REMOVED : word));
}

/** Also without what is called a password or a key, though it may be a word. */
export const withoutSecrets = (text: string): string =>
  withoutKeys(text).replace(LABELLED, `$1$2${REMOVED}`);
