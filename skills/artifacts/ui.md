# UI components

HTML artifacts can use a small set of Lobe UI components through Web
Components. The artifacts server loads the runtime automatically when the page
contains a `<artdekt-…>` element:

```html
<artdekt-button variant="primary">Save</artdekt-button>
```

No script tag is needed. If you create components dynamically, add
`<meta name="artdekt-ui" content="1">` to the page so the runtime is loaded.

The runtime loads with `defer`. A page script that needs the components should
wait for the document event:

```js
document.addEventListener(
  'artdekt-ui:ready',
  () => {
    // custom elements are defined
  },
  { once: true },
);
```

Use these for controls and basic display. Use plain HTML and CSS for layout;
there is no layout wrapper to learn.

## Rules

- Give every interactive control a stable `id`. The viewer restores custom
  controls across rewrites by `id`, the same way it restores native inputs.
- Listen for `artdekt-change` on controls:

  ```js
  document.addEventListener('artdekt-change', (event) => {
    const { value, checked } = event.detail;
    console.log(event.target.id, value, checked);
  });
  ```

  It bubbles. `value` is a string, number, boolean, or `null`; `checked` is
  present for checkboxes and switches.

- `value` / `checked` attributes set the initial state. Read the current state
  from the element's `value` / `checked` property after `artdekt-ui:ready`, and
  listen for `artdekt-change` for later updates.
- `class` styles the host; `style` is forwarded to the component as well, so
  `style="width:100%"` works. Style the host, not the component's internal
  classes.
- Keep children simple. For `artdekt-button`, `artdekt-card`, `artdekt-text`,
  `artdekt-tag`, `artdekt-checkbox`, and `artdekt-badge`, the original children are
  moved into the component. `artdekt-select`, `artdekt-segmented`, and
  `artdekt-radio-group` use option children instead.
- Do not invent a `artdekt-` tag. If a component is not listed here, use HTML.
- `artdekt-card` already paints a surface. Do not put a background, border and
  padding on both the host and the card: pick one. For a floating panel,
  either position the host and let the card paint its own surface, or make the
  host the surface and use `variant="borderless"` without `glass`/`shadow`.
- Components follow `prefers-color-scheme`. Set `<html data-theme="light">`
  or `data-theme="dark"` before the runtime loads to pin the whole page.
  Without an explicit theme, the runtime follows OS theme changes.
  Lobe tokens such as `--lobe-color-primary` can be overridden on the host or
  page.

## Controls

### Button

```html
<artdekt-button variant="primary" size="middle" icon="plus">Add</artdekt-button>
<artdekt-button variant="outlined" loading>Working…</artdekt-button>
```

Attributes: `variant` (`filled`, `outlined`, `borderless`), `size`
(`small`, `middle`, `large`), `block`, `loading`, `disabled`, `shape`, `type`,
`icon` (any Lucide kebab-case name; `refresh` and `trash` remain aliases).
See [icons.md](./icons.md) for standalone icons and mapping the preview's
actions to business icons when implementing the app.

Uses the native `click` event.

### Action icon

```html
<artdekt-action-icon icon="settings" title="Settings" aria-label="Settings"></artdekt-action-icon>
```

Attributes: `icon` (same set as Button), `size`, `disabled`, `title`,
`aria-label`. Uses the native `click` event.

### Tooltip and popover

```html
<artdekt-tooltip content="Copy a private link" placement="top">
  <artdekt-icon name="copy" size="14"></artdekt-icon> Copy
</artdekt-tooltip>
<artdekt-popover id="sharing" content="Only people you invite can open this link.">
  Sharing details
</artdekt-popover>
```

Both provide a native button trigger; children are its label and decorative
icons, not nested buttons or controls. `content` is plain text, `placement`
sets the floating position. Tooltip opens on hover/focus; Popover opens on
click (`trigger="hover"` opts into hover). Tooltip also accepts `open` for
a controlled preview. Native trigger clicks still reach your handlers.

### Action menu

```html
<artdekt-menu id="actions" label="More" icon="ellipsis">
  <artdekt-menu-item value="copy" icon="copy">Copy link</artdekt-menu-item>
  <artdekt-menu-item value="delete" icon="trash-2" disabled>Delete</artdekt-menu-item>
</artdekt-menu>
```

Attributes: `label`, `icon`, `placement`, `disabled`. Items accept `value`,
`icon`, `disabled`; their text is the label. Selecting an enabled item emits
`artdekt-change` with its action in `event.detail.value`. Actions are not
restored as control values on reload.

### Input

```html
<artdekt-input id="title" placeholder="Title" value="Artdekt" style="width:100%"></artdekt-input>
```

Attributes: `type`, `size` (`small`, `middle`, `large`), `variant`
(`filled`, `outlined`, `borderless`), `allowClear`, `placeholder`, `value`,
`disabled`, `name`, `aria-label`.

### Textarea

```html
<artdekt-textarea id="notes" rows="4" placeholder="Notes" style="width:100%"></artdekt-textarea>
```

Attributes: `rows`, `size`, `variant`, `placeholder`, `value`, `disabled`,
`name`.

### Number

```html
<artdekt-input-number id="count" value="12" min="0" max="100" step="1"></artdekt-input-number>
```

Attributes: `value`, `min`, `max`, `step`, `precision`, `controls`, `size`,
`variant`, `placeholder`, `disabled`.

### Slider

```html
<artdekt-slider id="size" value="32" min="0" max="100" step="1"></artdekt-slider>
```

Attributes: `value`, `min`, `max`, `step`, `disabled`.

### Slider with number input

The most useful control for tuning an exact value.

```html
<artdekt-slider-input id="radius" value="8" min="0" max="32" step="1"></artdekt-slider-input>
```

Attributes: `value`, `min`, `max`, `step`, `controls`, `size`, `variant`,
`disabled`.

### Switch

```html
<artdekt-switch id="dark" checked></artdekt-switch>
```

Attributes: `checked`, `loading`, `size`, `disabled`, `name`.

### Checkbox

```html
<artdekt-checkbox id="compact">Compact</artdekt-checkbox>
```

Attributes: `checked`, `shape`, `size`, `disabled`, `name`. Children are the
label.

### Segmented

```html
<artdekt-segmented id="mode" value="grid">
  <artdekt-segment value="list">List</artdekt-segment>
  <artdekt-segment value="grid">Grid</artdekt-segment>
  <artdekt-segment value="masonry">Masonry</artdekt-segment>
</artdekt-segmented>
```

Attributes: `value`, `size` (`small`, `middle`, `large`), `variant`
(`filled`, `outlined`), `block`, `glass`, `shadow`, `vertical`, `disabled`.

### Select

```html
<artdekt-select id="layout" value="a" placeholder="Choose layout">
  <artdekt-option value="a">Sidebar</artdekt-option>
  <artdekt-option value="b">Top tabs</artdekt-option>
  <artdekt-option value="c">Bottom rail</artdekt-option>
</artdekt-select>
```

Attributes: `value`, `placeholder`, `size`, `variant`, `allowClear`,
`showSearch`, `loading`, `mode` (`multiple`, `tags`), `disabled`.

### Radio group

```html
<artdekt-radio-group id="density" value="comfortable">
  <artdekt-radio value="compact">Compact</artdekt-radio>
  <artdekt-radio value="comfortable">Comfortable</artdekt-radio>
  <artdekt-radio value="spacious">Spacious</artdekt-radio>
</artdekt-radio-group>
```

Attributes: `value`, `horizontal`, `gap`, `size`, `disabled`.

### Colour picker

```html
<artdekt-color-picker id="accent" value="#c56473" trigger="field"></artdekt-color-picker>
```

Attributes: `value`, `alpha`, `defaultFormat` (`hex`, `rgb`, `hsl`),
`trigger` (`swatch`, `field`, `chip`), `size`, `disabled`.

## Display

### Toast

HTML artifacts can call the bundled Lobe UI toast API as `window.artdektToast`.
If the page has no `artdekt-` UI controls, opt in with the meta tag. Wait for
`artdekt-ui:ready` before calling it:

```html
<meta name="artdekt-ui" content="1" />
<button id="save" type="button">Save</button>
<script>
  document.addEventListener(
    'artdekt-ui:ready',
    () => {
      document.getElementById('save').addEventListener('click', async () => {
        try {
          await saveDraft(); // the page's own operation
          window.artdektToast.success({ id: 'save-result', title: 'Saved' });
        } catch {
          window.artdektToast.error({
            id: 'save-result',
            title: 'Save failed',
            description: 'Try again.',
          });
        }
      });
    },
    { once: true },
  );
</script>
```

Methods: `success`, `error`, `info`, `warning`, `loading`. Each takes a string
message or `{ title, description, id, duration }`. Text is rendered as text,
not HTML. A stable `id` refreshes the same notification instead of stacking
copies. The default duration is 5000ms; `duration: 0` stays until closed.
`loading` stays until closed by default.

Calls return a handle with `id` and `close()`. Use
`window.artdektToast.dismiss(id)` to close one, or `dismiss()` to close all.
Toasts appear at the bottom right and follow the page's theme. They are
transient: rewriting the page does not restore them. No `artdekt-toast` tag is
needed. Artboard pages do not load this UI runtime.

### Tag

```html
<artdekt-tag variant="outlined">New</artdekt-tag>
```

Attributes: `variant` (`filled`, `outlined`, `borderless`, `solid`), `size`,
`shape` (`normal`, `round`), `color`, `closable`.

### Alert

```html
<artdekt-alert
  type="info"
  title="Streaming"
  description="Pending boards draw as skeletons."
></artdekt-alert>
```

Attributes: `type` (`success`, `info`, `warning`, `error`, `secondary`),
`variant` (`soft`, `outlined`, `plain`), `title`, `description`, `showIcon`,
`closable`. Text children are used as the title when `title` is absent.

### Progress

```html
<artdekt-progress percent="64" size="small"></artdekt-progress>
```

Attributes: `percent`, `size`, `status`.

### Badge

```html
<artdekt-badge count="3" status="processing"></artdekt-badge>
<artdekt-badge count="3">
  <artdekt-avatar src="avatar.png" alt="Innei" size="32"></artdekt-avatar>
</artdekt-badge>
```

Attributes: `count`, `dot`, `status`, `text`, `showZero`, `size`, `color`.

### Avatar

```html
<artdekt-avatar src="avatar.png" alt="Innei" size="32"></artdekt-avatar>
```

Attributes: `src`, `alt`, `size`, `shape`.

### Divider

```html
<artdekt-divider dashed></artdekt-divider>
```

Attributes: `orientation`, `dashed`.

### Card

```html
<artdekt-card variant="outlined" shadow>
  <artdekt-text strong>Header</artdekt-text>
  <artdekt-text type="secondary">Supporting copy.</artdekt-text>
</artdekt-card>
```

Attributes: `variant` (`filled`, `outlined`, `borderless`), `shadow`,
`glass`, `clickable`. Children are preserved, including nested components.
`glass`, `shadow` and `variant` paint the inner Block surface, not the host.
If the host supplies the panel background and padding, omit `glass`/`shadow`
and use `variant="borderless"` so there is only one visible container.

### Text

```html
<artdekt-text type="secondary">Secondary body text</artdekt-text>
<artdekt-text strong>Strong label</artdekt-text>
<artdekt-text code>const x = 1</artdekt-text>
```

Attributes: `type` (`secondary`, `success`, `warning`, `danger`, `info`),
`strong`, `code`, `italic`, `underline`, `delete`, `mark`, `align`, `weight`.

## Complete tuning panel

```html
<artdekt-card>
  <artdekt-text strong>Header</artdekt-text>
  <artdekt-text type="secondary">Tune the reading column.</artdekt-text>

  <artdekt-slider-input id="measure" value="64" min="40" max="90" step="1"></artdekt-slider-input>

  <artdekt-segmented id="density" value="comfortable">
    <artdekt-segment value="compact">Compact</artdekt-segment>
    <artdekt-segment value="comfortable">Comfortable</artdekt-segment>
    <artdekt-segment value="spacious">Spacious</artdekt-segment>
  </artdekt-segmented>

  <artdekt-switch id="dark"></artdekt-switch>
  <artdekt-tag>Live preview</artdekt-tag>
</artdekt-card>

<script>
  document.addEventListener('artdekt-change', (event) => {
    document.body.dataset[event.target.id] = event.detail.value;
  });
</script>
```

## Not included in the first version

Tabs, Modal, Drawer, Table, DatePicker, and layout
components. Use plain HTML/CSS or a later component if one is added.
