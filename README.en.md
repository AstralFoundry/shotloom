<p align="center"><img src="./electron/build/icons/app.png" width="80" alt="Shotloom"></p>
<h1 align="center">Shotloom</h1>
<p align="center">From the first idea to the final cut, on one canvas.</p>
<p align="center"><a href="./README.md">简体中文</a> · English · <a href="https://github.com/AstralFoundry/shotloom/releases">Download</a> · <a href="https://github.com/AstralFoundry/shotloom/issues">Feedback</a></p>

![Shotloom creative canvas](./docs/images/creative-canvas-en.png)

<p align="center"><sub>Demo project “An Invitation”: character references, a brief, a key visual and a short film connected on one canvas.</sub></p>

## One canvas, four workspaces

**Shotloom** is a desktop workspace for AI filmmaking. It brings an infinite canvas, AI generation, 3D previsualization and video editing into a single project, so references, scripts, storyboards and media stay with the film.

| Workspace | What you can do |
| --- | --- |
| **Infinite canvas** | Put text, images, video and audio on one canvas and pass references along connections |
| **Agents and skills** | Let canvas, text and editing Agents move scripts, storyboards, media and timelines forward with real tools |
| **World engine** | Build a set, place cameras, check framing and timing, then write results back to the canvas |
| **Video editor** | Organize media on a multitrack timeline, add captions, transitions, picture and audio polish, then export |

## Lay the whole production out on a canvas

References, briefs and generation nodes sit side by side on one infinite canvas. Select a node to edit its prompt, switch models and adjust parameters; upstream references flow into downstream inputs through connections, and every result stays available for reuse and revision.

- Images, video and audio work both as media and as reference inputs for later generation.
- Text, image, video and audio generation share project context and save results back to the project.
- Multiselect, automatic layout, undo and redo, sections and an outline panel keep a growing production organized.

![Generation node: prompt, model and reference inputs](./docs/images/generation-node-en.png)

## Explore your shots first

Stage scenes under a real sky, sun and weather: choose the ground and horizon, place characters, props and lights, switch between 3D, camera and top views, and check framing, spatial relationships and timing on one timeline.

Clay, depth, normal and pose views line up with generation models; framing, clay and depth outputs can be written back as canvas nodes. A shot scene is plain JSON saved with the project.

![World engine: waiting by the postbox](./docs/images/previs-world-en.png)

## Cut the film inside the project

The built-in editor, based on OpenReel, gives you a multitrack timeline and player. Add text, captions, graphics, transitions and effects, refine picture and sound, then export. Editing and the canvas belong to the same project, making it easy to move between generating media, replacing shots and adjusting the timeline.

![Video editor](./docs/images/video-editor-en.png)

## Reuse characters and references

Collect characters, scenes and other reference definitions in the asset library; filter by name, type and use, then bring them onto the canvas. The **creative bible** keeps global style, color baseline and production rules in one place, and sends them with generation requests.

Projects support autosave, version history and package import/export for revisiting earlier states or moving work. The interface is available in Simplified Chinese and English.

![Asset library and creative bible](./docs/images/asset-library-en.png)

## Turn production methods into reusable skills

Canvas, text and editing Agents serve their own workspaces, using tools to create nodes, write scripts and storyboards, batch-generate media and organize timelines. The skill library stores reusable production methods and supports enabling, importing, exporting and creating skills; Project tasks shows generation progress and results in one place.

![Skill library: built-in skills and Agent assignments](./docs/images/skills-en.png)

## Manage models and tools in one place

Shotloom connects to AI services through provider plugins. One plugin can supply both generation models and canvas tools with a shared connection and API key. Install from npm, a local file or a URL, and enable, disable or uninstall plugins in Plugin center.

- **Generation models** appear in the model list for text, image, video and audio nodes.
- **Canvas tools** offer actions for selected media; available capabilities depend on the installed plugin.
- **Bring your own API key**: enter credentials and endpoint in plugin settings, then enable the models you need.

To build canvas nodes, toolbar entries or background tasks, see [Creative plugins quick start](./docs/creative-plugins.md); to connect providers or remote services, see [Using plugins](./docs/provider-plugins.md) and [Plugin development](./docs/plugin-development.md).

![Plugin center](./docs/images/plugins-en.png)

## From first idea to final cut

1. **Collect ideas**: create a project and bring briefs, scripts and references onto the canvas.
2. **Plan the visuals**: develop character and scene references; use the world engine to explore composition and camera motion when useful.
3. **Produce media**: generate images, video or sound with your chosen models, then compare and iterate on the canvas.
4. **Edit and deliver**: assemble media on the timeline, adjust pacing, captions and sound, then export.

Work manually at any stage, or let the matching Agents and skills move it forward.

## Three steps to start

Download a macOS Apple Silicon or Windows x64 installer from [Releases](https://github.com/AstralFoundry/shotloom/releases).

1. Create a project, import reference media or add canvas nodes.
2. Enable a provider plugin in **Plugin center**, open its settings to enter your API key and select available models.
3. Choose a model and configure inputs in a generation node, or open an Agent to start working.

You can organize media on the canvas and build scenes in the world engine without connecting a generation model. Model access, usage limits and charges are determined by the service provider.

## Run from source

Requires Node.js ≥ 22.19.0 and npm ≥ 10.

```bash
git clone https://github.com/AstralFoundry/shotloom.git
cd shotloom
npm ci
npm ci --prefix harness/host
npm ci --ignore-scripts --prefix creative-plugins/director/src
npm run dev
```

The first launch prepares required resources and can take a while. Use `npm run dev:web` to preview the web interface; use the desktop app for the full experience.

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start desktop development |
| `npm run dev:web` | Start the web preview |
| `npm run check` | Run static checks and product tests |
| `npm run verify:product` | Run full product verification and build |
| `npm run build:desktop` | Build desktop installers |

## Documentation and contributions

- [Code map (Chinese)](./docs/code-map.md)
- [Using plugins](./docs/provider-plugins.md)
- [Plugin development](./docs/plugin-development.md)
- [Creative plugins quick start](./docs/creative-plugins.md)
- [Engineering guide](./docs/engineering.md)
- [Storyboard, batch table and pose library](./docs/canvas-suite.md)
- [Issues and suggestions](https://github.com/AstralFoundry/shotloom/issues)

Bug reports, documentation improvements and code contributions are welcome. For code changes, branch from `develop`, run `npm run verify:product` and open a PR against `develop`. When reporting a problem, include your OS, app version, reproduction steps and relevant screenshots or logs.

## Acknowledgements

Thanks to [all contributors](https://github.com/AstralFoundry/shotloom/graphs/contributors), and to [MA HE (@piomeer)](https://github.com/piomeer) for improving Windows compatibility.

Shotloom's canvas, 3D and editing capabilities also benefit from projects including [React Flow](https://github.com/xyflow/xyflow), [Three.js](https://github.com/mrdoob/three.js) and the integrated OpenReel source.

## License

Shotloom's original code is available under the [MIT License](./LICENSE), allowing use, modification, commercial use and distribution with the copyright and permission notice retained. Third-party code and assets retain their own licenses; see [Third-party notices](./THIRD_PARTY_NOTICES.md).
