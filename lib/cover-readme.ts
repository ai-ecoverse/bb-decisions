// Finds the pictures a readme shows.
const CODE = /^(```|~~~)[\s\S]*?^\1|`[^`\n]*`|<!--[\s\S]*?-->/gmu;
const PICTURE =
  /!\[[^\]]*\]\(\s*(?:<([^>\n]+)>|([^)\s]+))[^)]*\)|!\[([^\]]*)\]\[([^\]]*)\]|<img\b[^>]*?\ssrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/giu;
const DEFINITION = /^ {0,3}\[([^\]]+)\]:\s*<?([^\s>]+)>?/gmu;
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
