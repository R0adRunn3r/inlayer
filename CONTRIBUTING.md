# Contributing

Bug reports and ideas are welcome in the [issues](https://github.com/R0adRunn3r/inlayer/issues), in English or Italian. If a file does not work, attach it if you can, and say which slicer and printer you use.

## Development

You need [Node.js](https://nodejs.org/) 20.11 or later. There are no packages to install and no build step.

```bash
npm start
```

```bash
npm test
```

With Bambu Studio installed, the tests also slice real projects. GitHub cannot run those, so run them before opening a pull request that changes the pockets, the pauses or the file formats. Set `BAMBU_STUDIO` to the path of the program if it is not found.

```
public/js/
  core/   projects, models, shapes, measuring and placement
  ui/     3D view, panel, cross-section and examples
  i18n/   en.js, it.js
server/   local version: opens Bambu Studio and checks the G-code
test/     unit tests, and slices made with Bambu Studio
```

- `public/js/core` stays free of browser code, so the tests can run it.
- Every visible text goes in both `public/js/i18n/en.js` and `it.js`.
- Format the code with `npx prettier --write public server test`.
- Comments explain what the code cannot say by itself, briefly.

Contributions are released under the same license as the project, the [AGPL-3.0](LICENSE) or later.
