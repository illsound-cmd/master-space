# Third-Party Notices & DSP Attribution

This document records all third-party libraries, font assets, build/test tooling, and clean-room algorithmic attributions verified directly against `/home/antigravity/master-space/node_modules/*/package.json` and their accompanying `LICENSE*` files.

---

## 1. Clean-Room DSP Architecture & Algorithmic Attribution

All seven Web Audio `AudioWorklet` DSP processors (`public/worklets/eq-processor.js`, `comp-processor.js`, `crush-processor.js`, `space-processor.js`, `pdc-sum-processor.js`, `limiter-processor.js`, `output-meter-processor.js`) and `src/audio/dspMath.ts` are **original clean-room MIT implementations** authored specifically for **MASTER / SPACE**, with **no GPLv3 source code copied or incorporated**.

Conceptual references and industry standards informing these clean-room implementations:

- **ZL Audio (`ZLEqualizer`, `ZLCompressor`, `ZLLimiter`)** — Referenced conceptually for 5-band dynamic EQ control, VCA bus glue ballistics with sidechain HPF, and oversampled true-peak lookahead brickwall limiting topology. Implemented clean-room in JavaScript without copying GPLv3 code.
- **Sound of Music (`enter-opy/sound-of-music`)** — Referenced conceptually for multiband crossover bitcrushing and sample-rate reduction. Implemented clean-room using 65-tap Blackman-windowed sinc linear-phase FIR filters (`32`-sample fixed latency), TPDF dithering, and jittered zero-order-hold resampling.
- **CloudSeed (`ValdemarOrn/CloudSeed`, MIT License) & FDN / Dattorro Reverb Literature** — Referenced conceptually for Cathedral / Tunnel diffuser and orthogonal Hadamard Feedback Delay Network (FDN) algorithmic reverb architectures with separated 24 dB/oct Butterworth HPF and 12 dB/oct Butterworth LPF return filters.
- **ITU-R BS.1770-4** — Standard loudness measurement specification used for arbitrary-sample-rate bilinear-transformed K-weighting filters, momentary (400 ms), short-term (3 s), gated integrated LUFS, and 4× polyphase inter-sample true-peak metering.

---

## 2. Runtime Dependencies

### `@breezystack/lamejs` (`1.2.7`) — **LGPL-3.0**
- **Source / Upstream:** `https://github.com/shijinyu/lamejs` (fork of `https://github.com/zhuker/lamejs`, JavaScript port of the LAME MP3 encoder `https://lame.sourceforge.net`)
- **Author:** Alex Zhukov (`@breezystack/lamejs` packaging by shijinyu)
- **Usage in MASTER / SPACE:** Used unmodified as an npm ES module dependency (`import { Mp3Encoder } from '@breezystack/lamejs'`) exclusively for client-side offline 320 kbps stereo MP3 export.
- **LGPL-3.0 Compliance & Relinkable Source Obligation:**
  - MASTER / SPACE acknowledges the use of LAME (`https://lame.sourceforge.net`) via `@breezystack/lamejs`.
  - No modifications were made to `@breezystack/lamejs`.
  - To satisfy LGPL-3.0 obligations for distributed bundles, this project is provided with full buildable source (`package.json`, `vite.config.ts`, `src/`) and retains `@breezystack/lamejs` as an independent, replaceable npm package (`node_modules/@breezystack/lamejs`) so users can modify, rebuild, or relink an updated version of the LGPL-3.0 library.
- **Verbatim `node_modules/@breezystack/lamejs/LICENSE` Notice:**
  ```text
  Can I use LAME in my commercial program?

  Yes, you can, under the restrictions of the LGPL.  The easiest
  way to do this is to:

  1. Link to LAME as separate jar (lame.min.js or lame.all.js)

  2. Fully acknowledge that you are using LAME, and give a link
     to our web site, lame.sourceforge.net

  3. If you make modifications to LAME, you *must* release these
     these modifications back to the LAME project, under the LGPL.
  ```

### Bundled Font Packages — **OFL-1.1** (SIL Open Font License, Version 1.1)

1. **`@fontsource/barlow-condensed` (`5.3.1`)**
   - **Copyright:** Copyright 2017 The Barlow Project Authors (`https://github.com/jpt/barlow`)
   - **Fontsource Package:** `https://fontsource.org/fonts/barlow-condensed`
   - **License:** `OFL-1.1`
2. **`@fontsource/inter` (`5.3.2`)**
   - **Copyright:** Copyright 2016 The Inter Project Authors (`https://github.com/rsms/inter`)
   - **Fontsource Package:** `https://fontsource.org/fonts/inter`
   - **License:** `OFL-1.1`
3. **`@fontsource/jetbrains-mono` (`5.3.1`)**
   - **Copyright:** Copyright 2020 The JetBrains Mono Project Authors (`https://github.com/JetBrains/JetBrainsMono`)
   - **Fontsource Package:** `https://fontsource.org/fonts/jetbrains-mono`
   - **License:** `OFL-1.1`

<details>
<summary>SIL Open Font License (OFL-1.1) Full Text (applies to all three bundled fonts)</summary>

```text
SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007

PREAMBLE
The goals of the Open Font License (OFL) are to stimulate worldwide
development of collaborative font projects, to support the font creation
efforts of academic and linguistic communities, and to provide a free and
open framework in which fonts may be shared and improved in partnership
with others.

The OFL allows the licensed fonts to be used, studied, modified and
redistributed freely as long as they are not sold by themselves. The
fonts, including any derivative works, can be bundled, embedded,
redistributed and/or sold with any software provided that any reserved
names are not used by derivative works. The fonts and derivatives,
however, cannot be released under any other type of license. The
requirement for fonts to remain under this license does not apply
to any document created using the fonts or their derivatives.

DEFINITIONS
"Font Software" refers to the set of files released by the Copyright
Holder(s) under this license and clearly marked as such. This may
include source files, build scripts and documentation.

"Reserved Font Name" refers to any names specified as such after the
copyright statement(s).

"Original Version" refers to the collection of Font Software components as
distributed by the Copyright Holder(s).

"Modified Version" refers to any derivative made by adding to, deleting,
or substituting -- in part or in whole -- any of the components of the
Original Version, by changing formats or by porting the Font Software to a
new environment.

"Author" refers to any designer, engineer, programmer, technical
writer or other person who contributed to the Font Software.

PERMISSION & CONDITIONS
Permission is hereby granted, free of charge, to any person obtaining
a copy of the Font Software, to use, study, copy, merge, embed, modify,
redistribute, and sell modified and unmodified copies of the Font
Software, subject to the following conditions:

1) Neither the Font Software nor any of its individual components,
in Original or Modified Versions, may be sold by itself.

2) Original or Modified Versions of the Font Software may be bundled,
redistributed and/or sold with any software, provided that each copy
contains the above copyright notice and this license. These can be
included either as stand-alone text files, human-readable headers or
in the appropriate machine-readable metadata fields within text or
binary files as long as those fields can be easily viewed by the user.

3) No Modified Version of the Font Software may use the Reserved Font
Name(s) unless explicit written permission is granted by the corresponding
Copyright Holder. This restriction only applies to the primary font name as
presented to the users.

4) The name(s) of the Copyright Holder(s) or the Author(s) of the Font
Software shall not be used to promote, endorse or advertise any
Modified Version, except to acknowledge the contribution(s) of the
Copyright Holder(s) and the Author(s) or with their explicit written
permission.

5) The Font Software, modified or unmodified, in part or in whole,
must be distributed entirely under this license, and must not be
distributed under any other license. The requirement for fonts to
remain under this license does not apply to any document created
using the Font Software.

TERMINATION
This license becomes null and void if any of the above conditions are
not met.

DISCLAIMER
THE FONT SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT
OF COPYRIGHT, PATENT, TRADEMARK, OR OTHER RIGHT. IN NO EVENT SHALL THE
COPYRIGHT HOLDER BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
INCLUDING ANY GENERAL, SPECIAL, INDIRECT, OR CONSEQUENTIAL
DAMAGES, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER
DEALINGS IN THE FONT SOFTWARE.
```

</details>

---

## 3. Build, Bundling, and Test Dependencies (DevDependencies)

The following build and test packages are used during development, bundling, and automated verification (not shipped as runtime application libraries, except where build tools process CSS/JS during bundling):

### Direct DevDependencies
| Package | Version | License | Repository / Source |
| :--- | :--- | :--- | :--- |
| `vite` | `8.4.3` | `MIT` | `https://github.com/vitejs/vite` |
| `vitest` | `4.1.12` | `MIT` | `https://github.com/vitest-dev/vitest` |
| `typescript` | `5.9.3` | `Apache-2.0` | `https://github.com/microsoft/TypeScript` |
| `@types/node` | `22.20.8` | `MIT` | `https://github.com/DefinitelyTyped/DefinitelyTyped` |

### Complete Transitive DevDependency License Inventory (from `node_modules`)
- **MIT:**
  `@jridgewell/sourcemap-codec@1.6.0`, `@oxc-project/types@0.161.0`, `@rolldown/binding-linux-x64-gnu@1.4.0`, `@rolldown/pluginutils@1.1.2`, `@standard-schema/spec@1.1.0`, `@types/chai@5.2.3`, `@types/deep-eql@4.0.2`, `@types/estree@1.0.11`, `@vitest/expect@4.1.12`, `@vitest/mocker@4.1.12`, `@vitest/pretty-format@4.1.12`, `@vitest/runner@4.1.12`, `@vitest/snapshot@4.1.12`, `@vitest/spy@4.1.12`, `@vitest/utils@4.1.12`, `assertion-error@2.0.1`, `chai@6.3.0`, `convert-source-map@2.0.0`, `es-module-lexer@2.3.2`, `estree-walker@3.0.3`, `fdir@6.5.0`, `magic-string@0.30.21`, `nanoid@3.3.20`, `obug@2.2.1`, `pathe@2.0.3`, `picomatch@4.0.7`, `postcss@8.5.35`, `rolldown@1.4.0`, `stackback@0.0.2`, `std-env@4.3.0`, `tinybench@2.9.0`, `tinyexec@1.5.1`, `tinyglobby@0.2.17`, `tinyrainbow@3.2.1`, `undici-types@6.21.0`, `why-is-node-running@2.3.0`
- **Apache-2.0:**
  `detect-libc@2.1.2`, `expect-type@1.4.0`, `typescript@5.9.3`
- **MPL-2.0:**
  `lightningcss@1.33.0`, `lightningcss-linux-x64-gnu@1.33.0`
- **ISC:**
  `picocolors@1.1.1`, `siginfo@2.0.0`
- **BSD-3-Clause:**
  `source-map-js@1.3.0`
