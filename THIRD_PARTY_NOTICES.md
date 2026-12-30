# Third-party notices — Decisions

The plugin's own code is MIT, Copyright (c) 2026 Scott Sunarto and Lars Trieloff. See [LICENSE](LICENSE). Decisions is forked from Scott Sunarto's GTD Sidebar.

This package also ships code and artwork from the projects below, under their own
terms. All but `jpeg-js` are MIT licensed; that licence text is given once at the end
and applies to each of their copyright notices.

---

## bb-plugins — `smsunarto/bb-plugins`

MIT License, Copyright (c) 2026 Scott Sunarto.

| What                                                                                                                                                       | Where it ships                                                  |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| The GTD Sidebar plugin this repository is forked from, with its history                                                                                    | `dist/app.js`, `dist/server.js`, `dist/host.js`, `dist/app.css` |
| `vendor/ui`, `vendor/instructions`, `vendor/testing`: the files of `@bb-plugins/ui`, `@bb-plugins/instructions` and `@bb-plugins/testing` this plugin uses | `dist/app.js`, `dist/server.js`, `dist/app.css`                 |

Source: <https://github.com/smsunarto/bb-plugins>

---

## bb — `get-bb/bb`

MIT License, Copyright (c) 2026 Michael Yong.

| What                                                                                                                                                                                                                                                  | Where it ships                                  |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| The whole plugin, forked from `examples/plugins/t3sidebar` at commit `f13c2d35f96540012b305f3b555839b30e1b6163` (2026-08-07)                                                                                                                          | `dist/app.js`, `dist/server.js`, `dist/app.css` |
| Inline thread rename from `plugins/thread-list/app/rows/SidebarInlineRename.tsx` at `desktop-v0.44.0` (`0baa605b32a0`), synced to `desktop-v0.51.0` (`2f766f523f44`, 2026-12-02); skipped changes are listed in [README → Credits](README.md#credits) | `dist/app.js`                                   |
| `use-compact-viewport` and `use-media-query` from bb's plugin component registry at `desktop-v0.44.0`                                                                                                                                                 | `dist/app.js`                                   |
| shadcn/ui-derived components, vendored through bb's plugin component registry                                                                                                                                                                         | `dist/app.js`                                   |

Source: <https://github.com/get-bb/bb>

---

## bb-plugin-thread-namer — `suiramdev/bb-plugin-thread-namer`

MIT License, Copyright (c) 2026 Marius Nouchet.

The thread naming lifecycle is adapted from commit
`023d1229db020330a940e4bff060e23bd4b278d8`. It ships in `dist/server.js`.

Source: <https://github.com/suiramdev/bb-plugin-thread-namer>

---

## shadcn/ui

MIT License, Copyright (c) 2023 shadcn.

The select and icon components under `components/ui/` are derived from shadcn/ui and
are compiled into `dist/app.js`.

Source: <https://github.com/shadcn-ui/ui>

---

## Hugeicons Free Icons

MIT License, Copyright (c) 2025 Hugeicons.

Covers `@hugeicons/react` and the free icon artwork of `@hugeicons/core-free-icons`.
The React component and the icon paths it draws are compiled into `dist/app.js`.

Source: <https://github.com/hugeicons/hugeicons-react>

---

## three.js

MIT License, Copyright © 2010-2026 three.js authors.

Draws the 3D models of decision cards. Not compiled in: the plugin's server hands the
browser the package's own files, with only the addresses of their imports changed.

Source: <https://github.com/mrdoob/three.js>

---

## zod

MIT License, Copyright (c) 2025 Colin McDonnell.

Compiled into `dist/server.js`.

Source: <https://github.com/colinhacks/zod>

---

## TanStack Virtual — `@tanstack/react-virtual`, `@tanstack/virtual-core`

MIT License, Copyright (c) 2021-present Tanner Linsley.

`useVirtualizer` windows the thread list, so only the rows in and near view
mount. Compiled into `dist/app.js`.

Source: <https://github.com/TanStack/virtual>

---

## pngjs

MIT License, Copyright (c) 2015 Luke Page & Original Contributors, and for the
original work Copyright (c) 2012 Kuba Niegowski.

Reads PNG files for covers. Compiled into `dist/host.js`.

Source: <https://github.com/pngjs/pngjs>

---

## jpeg-js

Reads and writes JPEG files for covers. Compiled into `dist/host.js`.

- The package: BSD 3-Clause, Copyright (c) 2014 Eugene Ware.
- Its encoder: BSD 3-Clause, Copyright (c) 2008 Adobe Systems Incorporated, ported by
  Andreas Ritter.
- Its decoder: Apache License 2.0, Copyright 2011 notmasteryet. The text is in
  [licenses/Apache-2.0.txt](licenses/Apache-2.0.txt).

Source: <https://github.com/jpeg-js/jpeg-js>

```
Copyright (c) 2014, Eugene Ware
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright
   notice, this list of conditions and the following disclaimer.
2. Redistributions in binary form must reproduce the above copyright
   notice, this list of conditions and the following disclaimer in the
   documentation and/or other materials provided with the distribution.
3. Neither the name of Eugene Ware nor the names of its contributors
   may be used to endorse or promote products derived from this software
   without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY EUGENE WARE ''AS IS'' AND ANY
EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL EUGENE WARE BE LIABLE FOR ANY
DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
(INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES;
LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND
ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

```
Copyright (c) 2008, Adobe Systems Incorporated
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are
met:

* Redistributions of source code must retain the above copyright notice,
  this list of conditions and the following disclaimer.

* Redistributions in binary form must reproduce the above copyright
  notice, this list of conditions and the following disclaimer in the
  documentation and/or other materials provided with the distribution.

* Neither the name of Adobe Systems Incorporated nor the names of its
  contributors may be used to endorse or promote products derived from
  this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS
IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO,
THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR
PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT OWNER OR
CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL,
EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO,
PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR
PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF
LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING
NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

---

## Not shipped here

React, `clsx`, `tailwind-merge`, `@radix-ui/react-select`,
`@radix-ui/react-context-menu`, `@radix-ui/react-dropdown-menu` and `@get-bb/plugin-sdk`
are **not** bundled in this package. The bb app provides them at run time, so their
licences travel with bb, not with this plugin.

---

## MIT License

The following text applies to every entry above but `jpeg-js`, together with that entry's own
copyright notice.

```
MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
