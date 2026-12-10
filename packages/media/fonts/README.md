# Pipeline fonts

These TTFs are committed so Satori renderers work in the worker Docker image and
from a fresh checkout. `Inter-Regular.ttf` and `Inter-Bold.ttf` remain the
mandatory fallback for every renderer.

Marketing poster presets add optional families. If any optional file is missing,
`loadOverlayFonts()` still succeeds and the poster falls back to Inter.

| Preset | Family | Files | Source | License |
| --- | --- | --- | --- | --- |
| `inter` | Inter | `Inter-Regular.ttf`, `Inter-Bold.ttf` | https://github.com/rsms/inter | SIL Open Font License 1.1 |
| `editorial` | Prata | `Prata-Regular.ttf` | https://github.com/google/fonts/tree/main/ofl/prata | SIL Open Font License 1.1; see `OFL-Prata.txt` |
| `modern` | Barlow Condensed | `BarlowCondensed-Regular.ttf`, `BarlowCondensed-Bold.ttf` | https://github.com/google/fonts/tree/main/ofl/barlowcondensed | SIL Open Font License 1.1; see `OFL-BarlowCondensed.txt` |
| `bold` | Archivo Black | `ArchivoBlack-Regular.ttf` | https://github.com/google/fonts/tree/main/ofl/archivoblack | SIL Open Font License 1.1; see `OFL-ArchivoBlack.txt` |

The added Google Fonts files are from the upstream `google/fonts` `ofl/`
directories. Those directories include the OFL text and are intended for
redistributable font bundles.
