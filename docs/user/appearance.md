# Appearance and themes

On web and desktop, open **Settings → Appearance** to choose a theme and follow the system
appearance or stay in light or dark mode. To use different themes for light and dark mode, select
the corresponding preview within each theme. Appearance preferences are saved separately on each
device or browser.

On web and desktop, use **Change theme** in the command palette to select a theme without leaving chat.
Press **Cmd+Option+A** on macOS or **Ctrl+Alt+A** on Windows/Linux to open the theme picker directly.
Use **Change appearance** in the command palette to choose System, Light, or Dark independently of
the theme. **Cmd+Option+Shift+A** on macOS or **Ctrl+Alt+Shift+A** on Windows/Linux cycles through
those modes. Customize these shortcuts under **Settings → Keybindings**.

On mobile, open **Settings → Appearance**. Mobile has its own themes and text,
code, and terminal preferences. It does not follow environment themes or defaults.

On Android 12 or newer, choose the **Material You** theme in Appearance to use colors from
your wallpaper. Selecting another theme replaces those colors. Like other themes, Material You
can be selected separately for light and dark appearances.
Android uses **Material You Layout** by default unless you have turned it off in Appearance.
It changes shapes, spacing, and controls independently
of the selected theme.

## Composer context

Git-backed projects show branch and worktree controls below the composer while you create a thread.
The controls retreat as the composer docks after you send the first message.

Turn on **Composer context** to keep those controls visible after the thread starts. This preference
applies to the web and desktop clients.

## Math

Turn on **Render math** in **Settings → Appearance** to typeset LaTeX in messages and Markdown
previews on web, desktop, and mobile. It reads `$…$`, `$$…$$`, `\(…\)`, and `\[…\]`, outside of code.
Fenced `math` blocks also render. Formulas work in tables, including absolute-value bars.
Dollar amounts such as `$5 and $10` stay text; write `\$` to keep any other dollar sign literal.
Wide formulas scroll horizontally while the surrounding text wraps. Copying a formula or
exporting a table preserves the TeX.

The composer keeps TeX source editable, including when rich text is enabled. The Render math
preference is saved separately on each device.

## Motion

The main sidebar, right panel, and terminal drawer open and close immediately by default. Move the
**Panel animations** slider above 0 ms to add motion, up to 400 ms, unless reduced motion is enabled
in your operating system. Moving between threads always snaps to the selected thread's panel state
without replaying its transitions.

## Custom themes

On web and desktop, choose **Create theme** to adjust a palette, or import a Lecturn or VS Code
theme. The theme editor's color picker lets you select an area of the app to find the color to
change. Export your theme as JSON to share it.

### Custom CSS

For a change that colors cannot make, open **Custom CSS** in the theme editor. The CSS is saved with
the theme, applies after Lecturn's own styles on web and desktop, and is included in exports. Use
`.dark` or `:root:not(.dark)` to target one appearance.

Custom CSS cannot load files. `@import`, `image-set()`, and `url()` are ignored, except `url()`
with a `data:` address or an `#id`. This keeps an imported theme from sending what is on your screen
to another site. For a full-size image, use a [background image](#background-image).

Custom CSS does not apply on pages where you sign in, pair a device, approve access or funding, or
manage billing. It also does not apply on the welcome page, guest pages, and embeds.

Class names in the app change between releases. For rules that keep working, target `data-slot`
and other `data-` attributes, such as `[data-chat-header]` or `[data-slot="button"]`.

If a rule hides something you need, run `lecturn theme set lecturn-chat` on the server to switch to a
built-in theme, or press **Cmd+Option+A** on macOS or **Ctrl+Alt+A** on Windows/Linux to pick
another theme.

### Ask an agent

An agent on the same machine as the server can restyle Lecturn for you. Ask it to change the look,
for example "make Lecturn's chat header taller" or "give Lecturn a solarized theme". It publishes
an [environment theme](#environment-themes) with colors and CSS, and web and desktop clients of that
server switch to it. It can also switch them to light, dark, or system mode. The thread must run
in Full access. Ask the agent to set a built-in theme to undo it.

## Environment themes

Environment themes and defaults come from the server serving your web app or the desktop app's
main local environment. With the desktop app's local environment off, they come from the
[background service](./background-service.md) on the same machine while the app is connected to
it. lecturn.cloudgatherer.net and other connections do not use them.

Select a published theme in **Settings → Appearance** to follow its palette as the server updates
it. **Duplicate** makes an independent copy you can edit. A saved custom theme with the same ID
takes precedence. If the server stops publishing the selected theme, Lecturn falls back to its
standard theme.

Run this on the server to set a default and switch connected clients to it:

```bash
lecturn theme set nightfall
```

Clients that are offline apply it when they reconnect. Each client applies the setting once;
choosing another theme afterward sticks until the next `lecturn theme set`. Run the command again to
reapply it, even if the name is unchanged.

`lecturn theme clear` removes the default without changing anyone's current theme. `lecturn theme show` lists
the default and published themes.

### Publish a theme

Save a theme exported from Lecturn into `~/.lecturn/userdata/themes/` on the server, or the `themes`
directory under your custom state directory. The filename supplies the theme ID: `nightfall.json`
can be selected with `lecturn theme set nightfall`. Keep the filename stable when updating its colors.
Do not use `system`, `light`, `dark`, or a built-in theme's ID.

For an integration that generates a palette, this shorter format also works:

```json
{
  "name": "Nightfall",
  "appearance": "dark",
  "canvas": "#1a1b26",
  "accent": "#7aa2f7",
  "colors": {
    "terminalSelection": "#292e42",
    "error": "#f7768e"
  }
}
```

Set `appearance` to `light` or `dark` and supply hex colors for `canvas` and `accent`. Lecturn
generates the rest. The optional `colors` overrides use the names in the theme editor's advanced
view. An optional `css` string adds [custom CSS](#custom-css).

Write updates to a temporary file and rename it into place so clients never read a partial theme.
Invalid files are not published.

### Background image

A published theme can have a full-size background image. Ask an agent, for example "use
~/Pictures/wallpaper.jpg as Lecturn's background", or save a JPEG, PNG, or WebP file of up to
16 MB beside the theme file: `nightfall.jpg` beside `nightfall.json`. The theme's CSS decides
where the image shows:

```css
[data-workspace-area="conversation"] {
  background: var(--theme-background-image) center / cover no-repeat;
}
```

Delete the image file to remove it.

## Mobile surfaces

Thread lists, conversations, pull requests, and tool sheets share rounded glass surfaces over the
existing celestial backgrounds. The Lecturn theme pairs midnight glass and gold accents in dark
mode with pearl surfaces and copper accents in light mode. Working borders keep their metallic
trail; settled threads retain their red-gold outline and expandable hierarchy.

On supported iOS versions, floating controls use the system glass material. Scrolling cards use a
lightweight sheen so long conversations and lists stay responsive. Other devices use matching
material colors and highlights. Reduce Transparency and increased-contrast settings use solid
surfaces instead, including smaller controls and input fields.

On iOS, interface text and composer chips use Apple's system typeface with matching regular,
medium, and bold weights. Android retains DM Sans. The default mobile palette deliberately uses
neutral light text over midnight glass and stronger surface borders; the web and desktop palettes
retain their existing typography and text colors. Other selected themes keep their own accent hues.

Model, reasoning, and access details remain visible in an inset glass drawer below the conversation
composer; tap the strip to change settings. The drawer keeps its outline when the editor gains or
loses focus. Conversations fade in briefly once their messages are ready. Pull requests with a managing agent keep their steering field visible. Files,
terminal, review, Git, approvals, and thread actions remain available through their existing controls.

## Account colors

When multiple Connect accounts are available, a rounded glass rail wraps each account’s thread
section. Project connectors and selected cards share that account’s color, while settled branches
retain red. Compact account headings and animated chevrons keep the hierarchy easy to scan. With
one account, or without signing in, the Lecturn theme uses soft gold accents.

An account’s conversation, composer, and pull requests use its selected tint over your current
theme. Direct connections and native navigation headers keep the base theme. Phone navigation
keeps its native gestures; layouts that switch conversations in place can show a brief glass sweep
when the account or project changes. Reduce Motion disables decorative transitions. Reduce
Transparency and increased contrast take precedence over translucent surfaces.
