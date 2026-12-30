<div align="center">

<img src="public/favicon.svg" width="88" height="88" alt="">

# Inlayer

**Put NFC tags, magnets and nuts inside your 3D prints.<br>Pick the spot, get the pocket and the pause.**

<a href="https://inlayer.punktomato.com/"><img src="https://img.shields.io/badge/Open%20the%20app-2f6f69?style=for-the-badge" alt="Open the app"></a>

<a href="https://github.com/R0adRunn3r/inlayer/actions/workflows/pages.yml"><img src="https://github.com/R0adRunn3r/inlayer/actions/workflows/pages.yml/badge.svg" alt="Deploy status"></a>
<a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-555" alt="License: AGPL-3.0"></a>
<img src="https://img.shields.io/badge/languages-EN%20%7C%20IT-555" alt="English and Italian">
<a href="https://ko-fi.com/r0adrunn3r"><img src="https://img.shields.io/badge/Tip-555?logo=kofi&logoColor=white" alt="Tip on Ko-fi"></a>

[Features](#features) | [Examples](#examples) | [Getting started](#getting-started) | [Printing tips](#printing-tips) | [How it works](#how-it-works)

<sub>English | [Italiano](README.it.md)</sub>

</div>

<img src="docs/images/editor-en.webp" alt="The Inlayer editor: a cat-shaped keychain with an NFC tag inside, and the panel with its settings">

To seal something inside a 3D print you need a pocket of the right size, in the right place, and a pause at the right layer. Inlayer does all three. Open a model, click where the insert goes, and see how much plastic is left around it before you print.

Everything runs in the browser. There is no account and no upload: your models stay on your computer.

## See it work

<div align="center">
<img src="docs/images/place.gif" width="800" alt="An NFC tag is placed with a click, turns red when dragged out of the model, and goes back to the nearest spot that fits">
</div>

## Features

| You open | You get |
|---|---|
| A Bambu Studio project (`.3mf`) | The same project with pockets and pauses in place. Painted colours, supports and settings are kept. |
| Any `.stl` | The model with the pockets cut in, and the height where your slicer has to pause. |
| A model that already has closed pockets | Just the pause at the right layer, and what fits inside. |

### Inserts

- **Ready-made sizes** for NFC tags and cards, disc and block magnets, M3 to M8 nuts and euro coins. Circles, rectangles and hexagons can be any size.
- **Closed pockets** seal the insert in the print, with a pause to put it in. **Open pockets**, at the bottom or at the top, are filled after printing and need no pause.
- **Pockets already in the model** are found when you open it. Inlayer measures them, suggests the insert and adds only the pause.
- **Projects with several plates.** Switch plate from its thumbnail, or add every pause with one click. Inserts stay where you put them, and one file holds the whole project.
- **Several inserts in one model.** Those that end at the same height share one pause.
- **Screw holes** for nuts: downwards, upwards or all the way through.

### Placement

- Click the model, then drag the insert, use the arrows or nudge it with the keyboard. Heights snap to the layers.
- **Find a spot** places an insert for you, as close as possible to the bottom or the top.
- Inlayer refuses pockets that break through the surface, and warns about thin walls, long bridges, tags too deep to read and metal close to a tag.

<div align="center">
<img src="docs/images/section-en.webp" width="420" alt="Cross-section of a knob with an M3 nut and its screw hole, the plastic left on each side and the pause">
</div>

## Examples

Ten small objects, ready to print with their inserts in place. The five keychains have from 0.8 to 3.2 mm of plastic above the tag, to find out how much your phone can read through.

<img src="docs/images/examples-en.webp" alt="The home page with the examples: five NFC keychains, a Wi-Fi plate, two miniature bases, a fridge magnet and a knob">

## Getting started

### Online

Open **https://inlayer.punktomato.com/**. It needs Chrome or Edge 117, Firefox 121, Safari 17.4, or later versions.

1. **Prepare the model.** In Bambu Studio set the orientation, layer height, colours and supports, then save the project. With an `.stl`, type your layer height in Inlayer.
2. **Place the inserts** and download the result.
3. **Slice it** and check the preview: the pockets must be empty and the pauses in place.
4. **Print.** When the printer pauses, put the insert in flat, then resume.

### On your computer

The local version can also open the result in Bambu Studio and check its G-code with a test slice. You need [Node.js](https://nodejs.org/) 20.11 or later. There is nothing to install.

```bash
npm start
```

Then open http://localhost:4177. Projects opened in Bambu Studio are saved in the `output` folder.

## Printing tips

- **The insert must not stick out** of its pocket during the pause, or the nozzle will hit it. Measure it first, adhesive included.
- **Fix it in place.** On printers with a moving bed a loose insert can shift: use its adhesive or a drop of glue.
- **NFC tags** read best through 1 or 2 mm of plastic. Avoid filaments with metal or carbon, and try the tag with your phone before resuming.
- **Magnets** can jump onto the metal parts of the print head, and heat can weaken them. An open pocket avoids both. In a closed one, keep them low, where the plate helps hold them, glue them down and stay until two layers cover them. Strong ones can damage a magnetic bed. They are dangerous if swallowed: keep them away from children.
- **Fit.** NFC tags have been tested on real prints. The gaps for magnets follow [MakerWorld's guide](https://forum.bambulab.com/t/perfect-flush-magnet-fit/205491), those for nuts are a starting point. Measure your insert, because real sizes vary, and adjust the gaps under *Clearance and screw hole*.

<details>
<summary><b>Keyboard shortcuts</b></summary>

With the 3D view selected:

| Keys | Action |
|---|---|
| <kbd>←</kbd> <kbd>→</kbd> <kbd>↑</kbd> <kbd>↓</kbd> | Move by 0.5 mm, with <kbd>Shift</kbd> 5 mm |
| <kbd>Page Up</kbd> / <kbd>Page Down</kbd> | Up / down one layer |
| <kbd>Del</kbd> | Remove the insert |
| <kbd>Esc</kbd> | Cancel the insert being added |

</details>

## Limits

- Inserts lie flat, parallel to the bed.
- Closed pockets need a pause, so they do not work with "By object" printing, variable layer height or a raft. Open pockets do.
- In an `.stl`, a pocket cannot go where several bodies overlap, and one open at the top needs a flat surface. Keep supports out of the pockets yourself.
- `.3mf` support is for Bambu Studio projects. Files for other slicers go through `.stl`, which has only been tested by importing into Bambu Studio.

## How it works

For every point of a fine grid, Inlayer stores the stretches of height where the model is solid. Measuring the plastic around an insert is then quick enough to follow the pointer.

```mermaid
flowchart LR
  F[".3mf or .stl"] --> M["Material map<br>where the model is solid"]
  M --> P["Pocket<br>snapped to the layers"]
  P --> C["Checks<br>walls, floor, roof"]
  P --> E3["Project<br>negative part, support blocker, pause"]
  P --> ES["STL<br>inner shell"]
```

In a project the pocket is a negative part, so the original meshes are never rewritten and painted colours survive. A support blocker keeps supports out, and pauses are added next to any existing colour changes.

It is plain JavaScript with [three.js](https://threejs.org/) for the 3D view, and there is no build step: `public/` is the website.

```
public/js/
  core/   projects, STL files, shapes, measuring and placement. No browser code
  ui/     3D view, panel, cross-section and examples
  i18n/   en.js, it.js
server/   local version: opens Bambu Studio and checks the G-code
test/     unit tests, and slices made with Bambu Studio
```

```bash
npm test
```

If Bambu Studio is installed, the tests also slice more than thirty cases and check in the G-code that pockets are empty and pauses are in place.

## Contributing

Found a bug or have an idea? [Open an issue](https://github.com/R0adRunn3r/inlayer/issues/new/choose), in English or Italian. Pull requests are welcome: read [CONTRIBUTING.md](CONTRIBUTING.md) first.

## License

Copyright © 2026 R0adRunn3r. Inlayer is free software under the [GNU Affero General Public License v3.0](LICENSE) or later: you can use, study, change and share it. If you distribute it, or run a modified version as a website, you must offer its source code under the same license. The license does not cover the models you make with it.

Inlayer includes [three.js](https://github.com/mrdoob/three.js) and [fflate](https://github.com/101arrowz/fflate), under the MIT license. It is not affiliated with Bambu Lab.
