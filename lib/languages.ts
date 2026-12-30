// Which languages a thread or a project is written in, for the apps that draw a pattern
// for each. Pure: the host counts a project's files with it, the server a thread's changes.
import { z } from "zod";
import { MOST_LANGUAGES, type Language, type LanguageShare } from "./covers-contract.ts";

const ENDINGS: Readonly<Record<Language, string>> = {
  javascript: "js mjs cjs jsx ejs",
  typescript: "ts mts cts tsx",
  swift: "swift",
  rust: "rs",
  go: "go",
  python: "py pyi ipynb",
  shell: "sh bash zsh fish elv jsh bats ps1 mk",
  c: "c h m",
  cpp: "cc cpp cxx hh hpp hxx ino mm",
  text: "md mdx markdown rst adoc tex",
  html: "html htm css scss sass less pcss svelte vue astro",
  data: "json jsonc json5 yml yaml toml xml csv graphql gql proto",
  vcl: "vcl",
  zig: "zig zon",
  sql: "sql",
  csharp: "cs csx razor",
  java: "java gradle groovy",
  kotlin: "kt kts",
  ruby: "rb erb rake gemspec",
  php: "php",
  lua: "lua luau",
  haskell: "hs lhs ml mli fs fsx scala purs elm",
  elixir: "ex exs erl hrl gleam",
  r: "r rmd jl",
  terraform: "tf tfvars hcl nix",
  wasm: "wat wast wit s asm",
  lisp: "lisp cl el scm rkt clj cljs cljc edn",
  perl: "pl pm",
  shader: "glsl vert frag wgsl hlsl metal f f90 f95",
};
const BY_ENDING = new Map(
  Object.entries(ENDINGS).flatMap(([language, endings]) =>
    endings.split(" ").map((ending) => [ending, language as Language] as const),
  ),
);
const BY_NAME = new Map<string, Language>([
  ["dockerfile", "terraform"],
  ["containerfile", "terraform"],
  ["makefile", "shell"],
  ["justfile", "shell"],
  ["gemfile", "ruby"],
  ["rakefile", "ruby"],
]);
/** What others wrote or a tool made. */
const FOREIGN =
  /(?:^|[/\\])(?:node_modules|vendor|vendored|third[_-]party|dist|build|\.build|target|Pods|DerivedData|generated|__snapshots__)[/\\]|\.min\.|\.generated\.|\.d\.ts$|(?:^|[/\\])(?:package-lock\.json|pnpm-lock\.yaml|changelog\.md)$/iu;

/** Null for a file that says nothing about it, such as a picture. */
export function languageOf(path: string): Language | null {
  if (FOREIGN.test(path)) return null;
  const name = path.split(/[/\\]/u).at(-1)!.toLowerCase();
  const ending = name.includes(".") ? name.split(".").at(-1)! : "";
  return BY_NAME.get(name) ?? BY_ENDING.get(ending) ?? null;
}

/** How much there is in each language, in bytes or changes. */
export type LanguageCounts = Partial<Record<Language, number>>;
export const languageCountsSchema = z.record(z.string(), z.number().nonnegative());

/** From here on a language has a place in the picture. */
const LEAST = 0.1;
/** Shares are in steps, for a picture not to change with every edit. */
const STEPS = 10;

/** The few languages that make up most of it, the largest first. */
export function languageShares(counts: LanguageCounts): LanguageShare[] {
  const all = (Object.entries(counts) as Array<[Language, number]>).filter(
    ([language, count]) => count > 0 && language in ENDINGS,
  );
  // Every project has settings. They count where there's nothing else.
  const others = all.filter(([language]) => language !== "data");
  const found = others.length > 0 ? others : all;
  const sum = found.reduce((total, [, count]) => total + count, 0);
  const shares = found
    .map(([name, count]) => ({ name, share: count / sum }))
    .sort((one, other) => other.share - one.share || (one.name < other.name ? -1 : 1));
  return shares
    .filter(({ share }, index) => index === 0 || share >= LEAST)
    .slice(0, MOST_LANGUAGES)
    .map(({ name, share }) => ({ name, share: Math.round(share * STEPS) / STEPS }));
}

// ── What a thread changed ───────────────────────────────────────────────────
/** With fewer changes a thread is like its project. */
const ENOUGH = 5;

export interface Changes {
  /** The last event that was looked at. */
  seq: number;
  counts: LanguageCounts;
}
export const changesSchema = z.object({ seq: z.number(), counts: languageCountsSchema });

const changeSchema = z.object({
  kind: z.string(),
  workKind: z.string().optional(),
  sourceSeqEnd: z.number().optional(),
  change: z.object({ path: z.string() }).optional(),
  children: z.array(z.unknown()).nullable().optional(),
});

/** Adds the changes of files in these rows of a timeline that weren't counted yet. */
export function addChanges(
  known: Changes | null,
  rows: readonly unknown[],
  folder: string | null,
): Changes {
  const from = known?.seq ?? 0;
  const next: Changes = { seq: from, counts: { ...known?.counts } };
  const isWithin = (path: string) =>
    !/^(?:[/~]|[A-Za-z]:[\\/])/u.test(path) ||
    (folder !== null && /^[/\\]/u.test(path.slice(folder.length)) && path.startsWith(folder));
  const read = (candidates: readonly unknown[]) => {
    for (const candidate of candidates) {
      const row = changeSchema.safeParse(candidate).data;
      if (row === undefined) continue;
      if (row.kind === "turn") read(row.children ?? []);
      const seq = row.sourceSeqEnd ?? 0;
      next.seq = Math.max(next.seq, seq);
      if (row.workKind !== "file-change" || row.change === undefined || seq <= from) continue;
      const language = languageOf(row.change.path);
      // Text elsewhere is the agent's notes and messages.
      if (language === null || (language === "text" && !isWithin(row.change.path))) continue;
      next.counts[language] = (next.counts[language] ?? 0) + 1;
    }
  };
  read(rows);
  return next;
}

/** The thread's own once it changed enough, else its project's. */
export function languagesOf(changes: Changes | null, project: LanguageCounts): LanguageShare[] {
  const own = Object.values(changes?.counts ?? {}).reduce((sum, count) => sum + count, 0);
  const shares = languageShares(own >= ENOUGH ? changes!.counts : project);
  return shares.length > 0 ? shares : languageShares(changes?.counts ?? {});
}
