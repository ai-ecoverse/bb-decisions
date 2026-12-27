// Finds the pictures a readme shows. Whatever a pattern repeats is limited, or a file of
// nothing but its beginnings would take minutes.
const CODE = /^(```|~~~)[\s\S]*?^\1|`[^`\n]*`|<!--(?:(?!<!--)[\s\S])*?-->/gmu;
const PICTURE =
  /!\[[^[\]]{0,500}\]\(\s{0,20}(?:<([^<>\n]{1,2000})>|([^()\s]{1,2000})(?=[)\s]))[^)]{0,500}\)|!\[([^[\]]{0,500})\]\[([^[\]]{0,500})\]|<img\b[^<>]{0,2000}?\ssrc\s{0,20}=\s{0,20}(?:"([^"]{1,2000})"|'([^']{1,2000})'|([^\s>]{1,2000}))/giu;
const DEFINITION = /^ {0,3}\[([^[\]\n]{1,500})\]:\s{0,20}<?([^\s>]{1,2000})>?/gmu;
/** Badges, logos and icons say nothing about what a project looks like. */
const SIGN =
  /(?:^|[/._-])(?:badges?|logos?|icons?|favicon|avatars?|sponsors?|wordmark|buttons?)(?:[/._-]|$)/iu;
const BADGE_HOST =
  /^https?:\/\/(?:[\w-]+\.)*(?:shields\.io|badgen\.net|badge\.fury\.io|codecov\.io|coveralls\.io|circleci\.com|travis-ci\.(?:org|com)|snyk\.io|npmjs\.com|opencollective\.com|deepwiki\.com|buymeacoffee\.com|vercel\.com)\//iu;

const unescape = (text: string) => text.replaceAll("&amp;", "&");

/**
 * What a readme's pictures point to, in its order. Of a `<picture>` only its `<img>`
 * counts, which is the one for a light page or for both.
 */
export function readmePictures(markdown: string): string[] {
  const text = markdown.replace(CODE, "");
  const named = new Map(
    [...text.matchAll(DEFINITION)].map(([, name, target]) => [name!.toLowerCase(), target!]),
  );
  const targets = [...text.matchAll(PICTURE)].flatMap((match) => {
    const [, angled, plain, alt, reference, ...quoted] = match;
    const found =
      angled ??
      plain ??
      (alt === undefined ? undefined : named.get((reference || alt).toLowerCase())) ??
      quoted.find((source) => source !== undefined);
    return found === undefined ? [] : [unescape(found)];
  });
  return [...new Set(targets)].filter((target) => !isSign(target));
}

export const isSign = (target: string) =>
  BADGE_HOST.test(target) ||
  SIGN.test(target.replace(/^https?:\/\/[^/]+/iu, "").split(/[?#]/u)[0]!);
