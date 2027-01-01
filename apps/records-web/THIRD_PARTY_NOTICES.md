# Third-party notices

## Discord Activity

The Activity uses [Discord Embedded App SDK](https://github.com/discord/embedded-app-sdk).
Its [MIT license and copyright notice](public/assets/licenses/discord-embedded-app-sdk.txt) are included with the Web assets.
A [local compatibility patch](patches/discord-embedded-app-sdk-2.5.0.patch) routes the SDK's schema validation through [Zod](https://github.com/colinhacks/zod) 4. Its [MIT license](public/assets/licenses/zod.txt) is included.

## Arona viewer

The viewer uses [Three.js](https://github.com/mrdoob/three) and its GLTFLoader.
The [MIT License and copyright notice](public/assets/licenses/three.txt) are included with the Web assets.

The three Arona models are unofficial fan works based on Blue Archive.
The character belongs to its respective rights holders.

### アロプラ安倍ちゃんねる

- VOICEVOX:ずんだもん
- VOICEVOX:ナースロボ＿タイプＴ
- VOICEVOX:麒ヶ島宗麟

## System information logos

The Node.js, Python, React, TypeScript, Vite+, OpenAI, Discord and GitHub marks in
`src/assets/technology/` come from the [SVG Logos collection](https://github.com/gilbarbara/logos/tree/875d71c5a8e4aa90a33f8b3ea15b8945de9cc183/logos).
The collection is distributed under [CC0 1.0](https://github.com/gilbarbara/logos/blob/875d71c5a8e4aa90a33f8b3ea15b8945de9cc183/LICENSE.txt).
Each logo remains the property of its respective owner.

The AWS CDK icon is the project's [32px Squid icon](https://github.com/aws/aws-cdk/blob/731161a0eba4e7d87c297af3accaf8fa7a250edc/logo/svg/AWS-Cloud-Development-Kit_Icon_32_Squid.svg).
Its [copyright notice and Apache License 2.0](public/assets/licenses/aws-cdk-apache-2.0.txt)
are included with the Web assets.

## LINE Seed JP

- Source: `line/seed` release `v20251119`
- Release asset: `seed-v20251119.zip`
- Release asset SHA-256: `97019208d3b6886d5fc584bf5285e09332271247786dd9f9b8d96964812a6290`
- License: SIL Open Font License 1.1 (`third_party/line-seed/OFL.txt`)

Vendored WOFF2 checksums:

| File                         | SHA-256                                                            |
| ---------------------------- | ------------------------------------------------------------------ |
| `LINESeedJP-Regular.woff2`   | `0724ad3f3d0d84b2783eabfbe552f326e56adcfd89c315854640fae480d90601` |
| `LINESeedJP-Bold.woff2`      | `bb4008ed0dfce2d74273f2d58d4b3f67c739c0ea23af49825544fea99aa27450` |
| `LINESeedJP-ExtraBold.woff2` | `d37cb0244179cee1bc9d1b46af27437523dedb042d2024d9707990672f5d057a` |

Web-only derivatives in `src/assets/fonts/web/` split all supported characters
into disjoint CSS `unicode-range` groups. The common group covers the interface,
kana, Latin text, and punctuation; every remaining character is retained in
another group. Combining marks are included as shaping support. The original
fonts above remain unchanged for server-side OG rendering.

CSS ranges include gaps absent from the original cmap to keep the stylesheet
small; those characters retain the original system-font fallback. Common
characters are excluded from the other ranges to avoid overlapping ownership.

These derivatives keep the copyright and OFL metadata and use the same OFL 1.1
license. `manifest.json` records the source and derivative checksums. FontTools
and Brotli are pinned in the separate build-only `scripts/fonts/uv.lock`.

- Regenerate: `uv run --project scripts/fonts --frozen python scripts/fonts/generate_fonts.py --write`
- Check all original Unicode coverage and advance metrics: `uv run --project scripts/fonts --frozen python scripts/fonts/generate_fonts.py --check`
- Check reproducibility: use `--check-determinism` instead of `--check`
- Compare original and sharded glyph pixels, combining text, and system fallback: `node scripts/fonts/check-rendering.mjs`
- Normal Web builds verify the checked-in derivative checksums without Python.

## Memorial letter typefaces

The following Google Fonts are bundled as WOFF2 under the SIL Open Font
License 1.1. The original copyright and license notices ship with the site.

| Source                                                                       | Version | Notice                                             |
| ---------------------------------------------------------------------------- | ------- | -------------------------------------------------- |
| [Hachi Maru Pop](https://github.com/google/fonts/tree/main/ofl/hachimarupop) | 1.300   | [OFL](public/assets/licenses/hachimarupop-OFL.txt) |
| [New Tegomin](https://github.com/google/fonts/tree/main/ofl/newtegomin)      | 1.000   | [OFL](public/assets/licenses/newtegomin-OFL.txt)   |
| [Yuji Syuku](https://github.com/google/fonts/tree/main/ofl/yujisyuku)        | 3.002   | [OFL](public/assets/licenses/yujisyuku-OFL.txt)    |
| [Zhi Mang Xing](https://github.com/google/fonts/tree/main/ofl/zhimangxing)   | 2.001   | [OFL](public/assets/licenses/zhimangxing-OFL.txt)  |

The Japanese body faces retain their full character sets. New Tegomin has a
separate subset for labels on the formal letter. Zhi Mang Xing covers the
four signature characters only. The site makes no Google Fonts requests.

To rebuild from the regular TTFs in a local copy of `google/fonts`, run
`uv run --project scripts/fonts --frozen python scripts/fonts/generate_stationery.py <ofl-directory>`.
The script checks each source SHA-256, preserves attribution and verifies
Unicode coverage. Add `--check` to compare the derivatives byte for byte.

## Delogy

- Designer: Rasul Hasan
- Source and license: <https://befonts.com/delogy-typeface.html>
- License: Commercial Use Allowed
- Vendored without conversion or subsetting as `Delogy-Regular.ttf`
- SHA-256: `7e8c1c12ab4a537da2d0e558cf3cbb3f81f8b2d98420a7f6891a50cee4e01e63`

## Gallery libraries

- TanStack React Virtual and Virtual Core, `TanStack/virtual`: Copyright (c) 2021-present Tanner Linsley
- Yet Another React Lightbox, `igordanchenko/yet-another-react-lightbox`: Copyright (c) 2022 Igor Danchenko

Both libraries use the MIT License.

```text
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
