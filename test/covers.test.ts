import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { deflateSync } from "node:zlib";
import jpeg from "jpeg-js";
import { PNG } from "pngjs";
import {
  addTurns,
  attachmentSource,
  freeHue,
  hueOfName,
  hueWithin,
  isNewer,
  PINNED_GAP,
  rankPictures,
  readAttachment,
  requestPictures,
  settleCover,
  timelinePictures,
  type CoverPicture,
} from "../lib/covers.ts";
import { isPublicAddress, publicUrl } from "../lib/cover-fetch.ts";
import { copyPicture, orientationOf, upright, isPlainPng } from "../lib/cover-image.ts";
import { headerSize, pictureSize, pictureType } from "../lib/picture-header.ts";
import { readmePictures } from "../lib/cover-readme.ts";
import { dominantHue, hueDistance } from "../lib/oklch.ts";

const picture = (source: string, extra: Partial<CoverPicture> = {}): CoverPicture => ({
  source,
  from: "shown",
  at: 1,
  hash: source,
  width: 900,
  height: 600,
  hue: 40,
  isFlat: false,
  ...extra,
});
const sources = (pictures: readonly CoverPicture[]) => pictures.map(({ source }) => source);
const NAMED = { nameHue: 200, threadId: "thr_garden", isCoordinator: false };

/** A picture of one colour with a darker half, so that it isn't one even area. */
const drawn = (width: number, height: number, [red, green, blue]: number[]) => {
  const data = Buffer.alloc(width * height * 4);
  for (let at = 0; at < data.length; at += 4) {
    const shade = 0.4 + (0.6 * (((at / 4) % width) + 1)) / width;
    data.set([red! * shade, green! * shade, blue! * shade, 255], at);
  }
  return { width, height, data };
};
const work = { tempDir: "/nonexistent", signal: new AbortController().signal };

describe("a cover's colour", () => {
  it("gives a name the hue the apps give it", () => {
    assert.deepEqual(["Garden", "Kitchen", "Web shop", "Ünï"].map(hueOfName), [21, 249, 350, 21]);
  });

  it("tells threads of one project apart, each the same every time", () => {
    const hues = new Set(Array.from({ length: 40 }, (_, index) => hueWithin(100, `thr_${index}`)));
    assert.deepEqual(
      [...hues].sort((one, other) => one - other),
      [70, 85, 100, 115, 130],
    );
    assert.equal(hueWithin(350, "thr_1"), hueWithin(350, "thr_1"));
  });

  it("moves a pinned coordinator's hue only if another is near", () => {
    assert.equal(freeHue(195, []), 195);
    assert.equal(freeHue(195, [100, 280]), 195);
    assert.equal(hueDistance(freeHue(195, [195]), 195), PINNED_GAP);
    assert.equal(hueDistance(freeHue(5, [355]), 355), PINNED_GAP);
  });

  it("finds a hue for any number of pinned ones", () => {
    const taken: number[] = [];
    for (let index = 0; index < 24; index++) taken.push(freeHue(195, taken));
    assert.equal(new Set(taken).size, 24);
  });

  it("reads the hue that covers most, and none from grey", () => {
    const red = dominantHue(drawn(60, 60, [200, 40, 30]))!;
    assert.ok(hueDistance(red, 28) < 8, `${red}`);
    assert.equal(dominantHue(drawn(60, 60, [128, 128, 128])), null);
  });
});

describe("a cover's pictures", () => {
  it("puts the newest sent or shown before those looked at and the project's", () => {
    const ranked = rankPictures([
      picture("readme", { from: "readme", at: 0 }),
      picture("made", { from: "agent", at: 12 }),
      picture("shown", { at: 11 }),
      picture("shot", { from: "user", isFlat: true, at: 9 }),
      picture("photo", { from: "user" }),
    ]);
    assert.deepEqual(sources(ranked), ["shown", "shot", "photo", "made", "readme"]);
  });

  it("leaves banners and pages of grey text for last", () => {
    const ranked = rankPictures([
      picture("banner", { from: "user", width: 900, height: 200 }),
      picture("log", { from: "user", isFlat: true, hue: null }),
      picture("readme", { from: "readme" }),
    ]);
    assert.equal(ranked[0]!.source, "readme");
  });

  it("shows six at most and none twice", () => {
    const many = Array.from({ length: 20 }, (_, index) => picture(`p${index}`));
    const { tiles } = settleCover(null, [...many, picture("again", { hash: "p3" })], [], NAMED);
    assert.equal(tiles.length, 6);
    assert.equal(new Set(tiles.map(({ hash }) => hash)).size, 6);
  });

  it("takes a picture anew when it is shown again, but not when it is only looked at", () => {
    const known = { from: "user", at: 5 } as const;
    assert.equal(isNewer({ from: "shown", at: 6 }, known), true);
    assert.equal(isNewer({ from: "shown", at: 5 }, known), false);
    assert.equal(isNewer({ from: "agent", at: 6 }, known), false);
    assert.equal(isNewer(known, { from: "agent", at: 6 }), true);
  });

  it("puts a new picture in front and keeps the first one's colour", () => {
    const first = settleCover(null, [picture("one", { hue: 40 })], [], NAMED);
    assert.deepEqual(first.settled, { source: "one", hue: 40, from: "picture" });
    const later = settleCover(
      first.settled,
      [picture("one", { hue: 40 }), picture("two", { from: "user", hue: 300, at: 5 })],
      [],
      NAMED,
    );
    assert.deepEqual(sources(later.tiles), ["two", "one"]);
    assert.deepEqual(later.settled, first.settled);
  });

  it("goes from the name to the project's picture to one of its own", () => {
    const named = settleCover(null, [], [], NAMED).settled;
    assert.deepEqual(named, { source: null, hue: 200, from: "name" });
    const project = [picture("readme", { from: "readme", hue: 100 })];
    const shared = settleCover(named, [], project, NAMED).settled;
    assert.deepEqual(shared, {
      source: "readme",
      hue: hueWithin(100, "thr_garden"),
      from: "project",
    });
    const own = settleCover(shared, [picture("own", { hue: 10 })], project, NAMED);
    assert.equal(own.settled.hue, 10);
    assert.deepEqual(sources(own.tiles), ["own", "readme"]);
  });

  it("gives a coordinator its project's hue as it is", () => {
    const { settled } = settleCover(null, [], [picture("readme", { from: "readme", hue: 100 })], {
      ...NAMED,
      isCoordinator: true,
    });
    assert.equal(settled.hue, 100);
  });

  it("keeps the colour when the picture is gone", () => {
    const known = { source: "gone", hue: 77, from: "picture" } as const;
    assert.deepEqual(settleCover(known, [], [], NAMED).settled, known);
    assert.equal(settleCover(known, [picture("next", { hue: 5 })], [], NAMED).settled.hue, 77);
  });

  it("takes the colour of the next picture when the cover is grey", () => {
    const { settled } = settleCover(
      null,
      [picture("grey", { from: "user", hue: null }), picture("red", { hue: 25 })],
      [],
      NAMED,
    );
    assert.deepEqual(settled, { source: "grey", hue: 25, from: "picture" });
  });

  it("lets a choice by hand win", () => {
    const known = { source: "one", hue: 40, from: "picture" } as const;
    const { tiles, settled } = settleCover(
      known,
      [picture("one"), picture("hand:two", { from: "hand", hue: 222 })],
      [],
      NAMED,
    );
    assert.deepEqual([tiles[0]!.source, settled.hue], ["hand:two", 222]);
  });
});

describe("when a thread worked", () => {
  it("counts every turn in at most 32 steps", () => {
    const minute = 60_000;
    const times = Array.from({ length: 500 }, (_, index) => index * 97 * minute);
    const turns = addTurns(addTurns(null, times.slice(0, 200)), times.slice(200))!;
    assert.ok(turns.counts.length <= 32 && turns.counts.length > 16);
    assert.equal(
      turns.counts.reduce((sum, count) => sum + count, 0),
      500,
    );
  });
});

describe("where pictures are named", () => {
  it("reads those sent along, as files or from bb's store", () => {
    const input = [
      { type: "text", text: "Look" },
      { type: "localImage", path: "rose.png" },
      { type: "localImage", path: "/garden/bed.jpg" },
    ];
    const found = requestPictures({ initiator: "user", input }, "proj_garden", 7);
    assert.deepEqual(
      found.map(({ source, from }) => [source, from]),
      [
        [attachmentSource("proj_garden", "rose.png"), "user"],
        ["/garden/bed.jpg", "user"],
      ],
    );
    assert.deepEqual(readAttachment(found[0]!.source), {
      projectId: "proj_garden",
      path: "rose.png",
    });
    assert.equal(requestPictures({ initiator: "agent", input }, "p", 7)[0]!.from, "agent");
  });

  it("reads those shown in answers and looked at, also inside a turn", () => {
    const rows = [
      {
        kind: "turn",
        children: [
          { kind: "work", workKind: "image-view", path: "/garden/plan.png", startedAt: 1 },
          { kind: "work", workKind: "command", path: null },
        ],
      },
      {
        kind: "conversation",
        role: "assistant",
        text: "![Bed](/garden/a.png) and ![web](https://example.org/b.png)",
        startedAt: 2,
      },
      { kind: "conversation", role: "user", text: "![mine](/garden/c.png)" },
    ];
    assert.deepEqual(timelinePictures(rows), [
      { source: "/garden/plan.png", from: "agent", at: 1 },
      { source: "/garden/a.png", from: "shown", at: 2 },
    ]);
  });

  it("finds a readme's pictures, not its badges, logos and code", () => {
    const readme = `
[![CI](https://img.shields.io/x.svg)](https://example.org) ![Logo](assets/logo.png)
![Beds](docs/beds.png "The beds") ![Seeds][seeds]
<picture><source media="(prefers-color-scheme: dark)" srcset="docs/dark.png"><img alt="x" src="docs/light.png"></picture>
\`\`\`
![no](code.png)
\`\`\`
<!-- ![no](hidden.png) -->
[seeds]: https://example.org/seeds.jpg?size=1&amp;x=2
![Beds](docs/beds.png)`;
    assert.deepEqual(readmePictures(readme), [
      "docs/beds.png",
      "https://example.org/seeds.jpg?size=1&x=2",
      "docs/light.png",
    ]);
  });

  it("takes no time over a megabyte of beginnings", () => {
    const beginnings = [
      "![",
      "![a](",
      "![a](/",
      "![a](/b ",
      "![a](<",
      "![a][",
      "<img ",
      '<img src="',
      "<img src='",
      "<!--",
      "[\n",
      "[a]:\n",
      "```",
      "`",
    ];
    for (const beginning of beginnings) {
      for (const filler of ["", "a", " "]) {
        const text =
          filler === ""
            ? beginning.repeat(1_000_000 / beginning.length)
            : beginning.repeat(1_000) + filler.repeat(1_000_000);
        const started = performance.now();
        readmePictures(text);
        timelinePictures([{ kind: "conversation", role: "assistant", text }]);
        const took = performance.now() - started;
        assert.ok(
          took < 1_500,
          `${JSON.stringify(beginning)} and ${JSON.stringify(filler)}: ${took} ms`,
        );
      }
    }
  });
});

describe("a picture's web address", () => {
  it("is asked only over https and at public addresses", () => {
    for (const address of [
      "http://example.org/a.png",
      "file:///etc/passwd",
      "https://127.0.0.1/a.png",
      "https://10.1.2.3/a.png",
      "https://[::1]/a.png",
      "https://[fd00::1]/a.png",
      "https://[::ffff:127.0.0.1]/a.png",
      "https://0x7f000001/a.png",
      "https://169.254.169.254/latest",
      "https://user:word@example.org/a.png",
      "https://example.org:8443/a.png",
    ]) {
      assert.equal(publicUrl(address), null, address);
    }
    assert.equal(publicUrl("https://example.org/a.png")?.hostname, "example.org");
    assert.equal(publicUrl("http://192.168.1.1/x", new URL("https://example.org")), null);
  });

  it("knows public addresses from private ones", () => {
    assert.ok(["93.184.216.34", "2606:4700::1111"].every(isPublicAddress));
    assert.ok(
      !["192.168.0.1", "172.20.0.1", "100.64.0.1", "0.0.0.0", "fe80::1", "::", "name"].some(
        isPublicAddress,
      ),
    );
  });
});

describe("a small copy", () => {
  it("is a JPEG of at most 900 pixels with the picture's hue", async () => {
    const bytes = PNG.sync.write(
      Object.assign(new PNG({ width: 1200, height: 800 }), drawn(1200, 800, [30, 60, 200])),
    );
    const copy = (await copyPicture(bytes, work))!;
    assert.deepEqual([copy.width, copy.height, copy.fullWidth], [900, 600, 1200]);
    const read = jpeg.decode(Buffer.from(copy.jpeg, "base64"));
    assert.equal(read.width, 900);
    assert.ok(hueDistance(copy.hue!, 264) < 12, `${copy.hue}`);
  });

  it("is not made of small pictures, text or broken files", async () => {
    const small = jpeg.encode(drawn(400, 150, [200, 40, 30]), 80).data;
    const large = jpeg.encode(drawn(800, 600, [200, 40, 30]), 80).data;
    assert.equal(await copyPicture(small, work), null);
    assert.equal(await copyPicture(Buffer.from("not a picture, just some words"), work), null);
    const png = PNG.sync.write(new PNG({ width: 800, height: 600 }));
    assert.equal(await copyPicture(png.subarray(0, 60), work), null);
    assert.ok(await copyPicture(large, work));
  });

  it("unpacks only a PNG whose size its header limits", () => {
    const png = PNG.sync.write(new PNG({ width: 800, height: 600 }));
    assert.equal(isPlainPng(png), true);
    const interlaced = Buffer.from(png);
    interlaced[28] = 1;
    assert.equal(isPlainPng(interlaced), false);
    const header = png.subarray(8, 33);
    const twice = Buffer.concat([png.subarray(0, 33), header, png.subarray(33)]);
    assert.equal(isPlainPng(twice), false);
    assert.equal(isPlainPng(Buffer.concat([png, header])), true);
    assert.equal(isPlainPng(png.subarray(0, 20)), false);
  });

  it("refuses a PNG that would unpack to gigabytes before unpacking it", async () => {
    const header = Buffer.alloc(33);
    Buffer.from("89504e470d0a1a0a0000000d49484452", "hex").copy(header);
    header.writeUInt32BE(60_000, 16);
    header.writeUInt32BE(60_000, 20);
    header[24] = 8;
    header[25] = 6;
    const bytes = Buffer.concat([header, deflateSync(Buffer.alloc(1_000_000))]);
    assert.deepEqual(headerSize(bytes, "png"), { width: 60_000, height: 60_000 });
    const started = Date.now();
    assert.equal(await copyPicture(bytes, work), null);
    assert.ok(Date.now() - started < 1_000);
  });

  it("knows a picture by its bytes", () => {
    assert.equal(pictureType(Buffer.from('<?xml version="1.0"?>\n<svg xmlns="x"></svg>')), "svg");
    assert.equal(pictureType(Buffer.from("RIFF0000WEBPVP8 0000")), "other");
    assert.equal(pictureType(Buffer.from("<html><svg></svg></html>")), null);
  });

  it("says how large a picture is, or that its file doesn't", () => {
    const png = PNG.sync.write(new PNG({ width: 30, height: 20 }));
    assert.deepEqual(pictureSize(png), { width: 30, height: 20 });
    const jpg = jpeg.encode({ width: 16, height: 24, data: Buffer.alloc(16 * 24 * 4) }, 50).data;
    assert.deepEqual(pictureSize(jpg), { width: 16, height: 24 });
    assert.equal(pictureSize(Buffer.from('<svg xmlns="x" width="10"></svg>')), null);
    assert.equal(pictureSize(Buffer.from("PNGDATA")), null);
    png.writeUInt32BE(0, 20);
    assert.equal(pictureSize(png), null);
  });

  it("stands upright however the camera was held", () => {
    // Two wide, one high: red, then blue.
    const data = new Uint8Array([255, 0, 0, 255, 0, 0, 255, 255]);
    const turned = upright({ width: 2, height: 1, data }, 6);
    assert.deepEqual([turned.width, turned.height], [1, 2]);
    assert.deepEqual([...turned.data], [255, 0, 0, 255, 0, 0, 255, 255]);
    assert.deepEqual(
      [...upright({ width: 2, height: 1, data }, 8).data],
      [0, 0, 255, 255, 255, 0, 0, 255],
    );
    const exif = Buffer.from(
      "45786966000049492a0008000000010012010300010000000600000000000000",
      "hex",
    );
    assert.equal(orientationOf(exif), 6);
  });
});
