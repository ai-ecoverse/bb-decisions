import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { countTree } from "../lib/languages-host.ts";
import { languageOf, languageShares, languagesOf } from "../lib/languages.ts";

describe("languages", () => {
  it("knows a file by its ending or name, and leaves out what others made", () => {
    const known: Array<[string, string | null]> = [
      ["src/App.TSX", "typescript"],
      ["Dockerfile", "terraform"],
      ["C:\\garden\\beds.cs", "csharp"],
      ["pics/bed.png", null],
      ["types/index.d.ts", null],
      ["node_modules/a/index.js", null],
      ["lib/jquery.min.js", null],
      ["LICENSE", null],
    ];
    for (const [path, language] of known) assert.equal(languageOf(path), language, path);
  });

  it("has at most three, and none that is hardly there", () => {
    const counts = { swift: 40, typescript: 30, text: 15, c: 11, shell: 4 };
    assert.deepEqual(languageShares(counts), [
      { name: "swift", share: 0.4 },
      { name: "typescript", share: 0.3 },
      { name: "text", share: 0.2 },
    ]);
    assert.deepEqual(languageShares({ go: 95, shell: 5 }), [{ name: "go", share: 1 }]);
    assert.deepEqual(languageShares({}), []);
  });

  it("counts settings only where there's nothing else", () => {
    assert.deepEqual(languageShares({ data: 900, go: 1 }), [{ name: "go", share: 1 }]);
    assert.deepEqual(languageShares({ data: 900 }), [{ name: "data", share: 1 }]);
  });

  it("takes a thread's few changes where nothing is known of its project", () => {
    const changes = { seq: 3, counts: { lua: 2 } };
    assert.deepEqual(languagesOf(changes, {}), [{ name: "lua", share: 1 }]);
    assert.deepEqual(languagesOf(changes, { go: 9 }), [{ name: "go", share: 1 }]);
  });

  it("adds up the sizes that Git lists, without links to other repositories and large files", () => {
    const tree = [
      "100644 blob aaa     120\tsrc/a file.rs",
      "100644 blob bbb      30\tsrc/b.rs",
      "160000 commit ccc       -\tthird",
      "100644 blob ddd 9000000\tsrc/table.rs",
      "100644 blob eee       7\tREADME.md",
      "",
    ].join("\0");
    assert.deepEqual(countTree(tree), { rust: 150, text: 7 });
  });
});
