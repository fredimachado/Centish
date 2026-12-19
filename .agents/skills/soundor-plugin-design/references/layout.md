# Layout and visual hierarchy

## Structure

A typical editor has three bands:

1. **Header**: the plugin's name or logo, preset selector, undo/redo,
   A/B, bypass, settings. Small and quiet.
2. **Main area**: the focal display or the main controls, in signal-flow
   order.
3. **Footer or side strip** (optional): input and output gain and meters,
   global options, help.

In a preset selector, use the selection from `soundor:presets` rather than
tracking a separate React value. Display the saved name for a missing
preset without implying that its sound was lost. Keep factory presets
read-only and offer rename or delete only for user presets. See
[Presets](https://soundor.dev/docs/api/presets) for selection and History.

Decide the focal point first. An equalizer is its graph (Prism gives it most
of the window); a compressor its gain-reduction meter and threshold; a
delay its time and feedback. Everything else is secondary and smaller.

## Grouping

- Put controls that act on one stage together (`Panel` with a title,
  `ControlGroup`) and separate stages with space or a `Divider`, not boxes
  around everything.
- Order groups by signal flow. Order controls in a group by how often they
  are used, most used first or largest.
- Repeated units (bands, voices, taps) look identical and line up.

## Spacing and size

- Use a spacing scale (4 or 8 px steps) and the Components theme's spacing
  tokens; consistent gaps read as order.
- Give each control role one size: all primary knobs `lg`, all secondary
  `md`, all switches the same height. Uneven sizes read as importance.
- Leave the editor's edges a margin; nothing touches the window border.

## Typography

- Components ship Geist and Geist Mono: use the sans for labels and the
  mono (or tabular figures) for changing numbers, so values do not jitter
  as they change.
- Three or four text sizes in the whole UI: section titles, control
  labels, values, fine print. Labels at 11 px or larger at 100 % scale.
- Short labels: "Drive", "Mix", "Cutoff". Units belong to values
  ("1.20 kHz"), not labels.

## Color and contrast

- A dark neutral background is the convention in audio software and keeps
  long sessions comfortable; it is not mandatory.
- Use one accent color for active and focused states and values; reserve
  red for clipping and errors, and amber for warnings.
- Color-code repeated units (bands, voices) consistently across the graph,
  the controls and the meters, as Orbit does for its three voices, and do
  not rely on color alone: number them too.
- Contrast: at least 4.5:1 for text and readouts, 3:1 for control outlines
  and graph lines against their background.

## Intentional design

Give the plugin a recognisable identity through its layout, accent color,
display style and naming, inside these conventions. Avoid decoration that
competes with the controls: textures, heavy shadows, and skeuomorphic
hardware imitations that make values hard to read.
