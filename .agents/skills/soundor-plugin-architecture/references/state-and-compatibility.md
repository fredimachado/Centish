# State, presets and compatibility

What a host saves, how it comes back, and how to change a plugin people
already use.

## Declare the saved contract

In `soundor.config.ts`, put `parameters`, `parameterGroups`, `state`, and
the named types used by saved state under `schema`. State can only use
named types declared in `schema.types`. Native methods, events and streams
can also use those types; types used only by the native API can stay in
`native.types`. The two registries share a namespace.

A DAW saves each plugin instance's parameters as plain values, its state
and its preset selection. It restores them when the project opens, often
before or without an editor.
Not saved: streams, resources, controller stores, React state, History.
`soundor:storage` is per machine and shared by all instances, never per
session.

On restore:

- values are installed, subscribers hear the changes, then
  `state.onRestored` callbacks receive the report. The Rust controller's
  `restored` hook also receives it with the values already in place;
- History is cleared;
- the processor sees restored parameters and audio state from its next
  block;
- resources are not restored: republish them in `prepare()` (or from the
  controller) from what was restored.

Design so that a restore arriving at any time, with or without an editor,
leaves the plugin consistent. Do not run expensive work for every field
notification during a restore; react to `onRestored` instead.

## Presets

- Use `soundor:presets` for built-in factory and user presets. Address a
  preset by `{ source, id }`, not by name or position. Keep factory ids
  stable; factory presets are not a VST3 program list.
- Presets carry writable parameters by default (`preset: false` opts out),
  never bypass or read-only parameters, and only state marked `preset: true`.
  `audio: true` is independent. Omitted values in factory entries use their
  defaults for fields the preset carries.
- Use the built-in user-preset file APIs for save, rename, delete, import and
  export. A DAW preset such as `.vstpreset` restores the whole instance,
  including the view settings and preset selection it saved.
- Opt in to History when a load should be undoable. One recorded load
  includes the carried values and the selection; file edits are not undoable.

See [Presets](https://soundor.dev/docs/api/presets) for selection status,
file locations, and the installed API's options.

## History

The plugin has one History, shared by the UI and the controller: parameter
and state edits with History enabled record entries; a gesture records one
entry for the whole drag; transactions group several edits. Automation and
restores never record. It holds up to 100 entries by default.

## Changing a released plugin

| Change                                | Effect on existing sessions                                                                  | Do instead                                                     |
| ------------------------------------- | -------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Rename a parameter id or state field  | saved value defaults unless migrated; a renamed parameter loses host automation and mappings | keep the id when possible                                      |
| Change `plugin.id`                    | DAWs see a different plugin                                                                  | never                                                          |
| Add, reorder or remove choice options | saves use stable option values; a removed value defaults unless migrated                     | freeze released option lists to preserve normalized automation |
| Change a range, mapping or step       | automation (normalized) means other values; saved values outside the range are clamped       | add a new parameter; leave the old one declared and ignored    |
| Change a default                      | affects new instances, missing values and factory entries that omit it                       | check the effect on older documents and presets                |
| Add a parameter or state field        | old sessions get its default                                                                 | choose a default that sounds like the old behavior             |
| Remove a parameter                    | automation of it disappears                                                                  | keep it declared, ignore it, and hide it from the UI           |
| Change the processing                 | old sessions sound different                                                                 | gate it behind a new mode or parameter whose default is old    |

### Decide whether to migrate

Compatible changes restore field by field: missing values take defaults,
removed values are ignored, and numeric values can be clamped or snapped.
Inspect the restore report for replacements and ignored fields. Bump
`schema.version` only when old values need to be rewritten to keep their
meaning, such as a rename, move between state and parameters, or unit change.

The version defaults to 1, including unstamped documents. Export a Rust
`fn migrate(from: u32, doc: &mut soundor::Document)` as the third argument
to `soundor::export!`. Write cumulative steps (`if from < 2`, `if from < 3`),
then let the runtime validate and restore the result. The same migration
runs for older saved documents on VST3 and Web and applies to older user
preset files. It cannot rewrite host automation or mappings.

For example, after renaming `compare` to `compareOther` in schema version 2:

```rust
fn migrate(from: u32, doc: &mut soundor::Document) {
    if from < 2 {
        doc.rename_state("compare", "compareOther");
    }
}

soundor::export!(PluginProcessor, PluginController, migrate);
```

If the report says `newer`, the document was written by a later plugin
release. It loads as far as it fits; a report with `preserved: true` means
saving returns the original document until the first edit.

Keep a project document and user preset from each released version as
fixtures. Test the Rust migration and restore through the runtime to check
the values, sound, and selection. See [Schema versions and migration](https://soundor.dev/docs/schema-versions)
and [Compatibility after release](https://soundor.dev/docs/compatibility).

## Instances

Two instances in one DAW share nothing but `soundor:storage` and the
filesystem. Never keep mutable plugin data in Rust `static`s or module-level
JavaScript variables that outlive an instance; use the controller's stores
(per instance) or state.
