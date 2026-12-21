# Releasing

How Centish is versioned and released. It follows the pattern of
[Soundor Orbit](https://github.com/soundor/orbit) and
[Soundor Prism](https://github.com/soundor/prism).

## Versions

Versions follow semver, judged by what users have saved:

- **major**: a session or preset made with an earlier version no longer loads
  as it did: a parameter removed, renamed or remapped, or state changed
  without a migration. Before 1.0 these are minor releases.
- **minor**: new parameters or features.
- **patch**: fixes, and Soundor upgrades that change nothing users hear.

The plugin's ID, `local.fredi.centish`, never changes: hosts know the plugin
by the class IDs derived from it.

## Releases

Commits follow [Conventional Commits](https://www.conventionalcommits.org)
(`feat:`, `fix:`, `chore:`; `!` or a `BREAKING CHANGE:` footer for a major).
[release-please](https://github.com/googleapis/release-please) keeps a release
pull request open with the next version in `package.json` (which
`soundor.config.ts` reports to hosts) and `CHANGELOG.md`. Commits that are not
conventional, like the ones before this pipeline, are left out of it; none
opens a release until a `feat:` or `fix:` lands. To make the first release
`0.1.0`, give that commit a `Release-As: 0.1.0` footer.

Merging the release pull request tags `vX.Y.Z` and runs
`.github/workflows/release.yml`:

1. **check**: types, tests, rustfmt and Clippy of the tagged commit.
2. **build**, on Linux x86_64, Windows x64 and macOS (Apple silicon and
   Intel, since a VST3 is built for its machine's CPU): the release VST3,
   validated by pluginval, and the standalone app, Centish Live, started once with
   `--check` against the packaged plug-in. Each becomes a zip:
   `Centish-<version>-<platform>-vst3.zip` and
   `Centish-<version>-<platform>-standalone.zip`.
3. **publish**: the zips, `SHA256SUMS` and their build provenance go to the
   draft release, which is then published. Published releases are immutable,
   so nothing is added afterwards.
4. **pages**: the browser version is deployed from the tag
   (`.github/workflows/pages.yml`).

A run that stopped before publishing finishes from Actions → Release → Run
workflow, with the draft's tag.

## The standalone apps

Verification and release use the same [packaging action](.github/actions/standalone/action.yml).
[package.cmake](standalone/package.cmake) downloads the player from
[fredimachado/soundor](https://github.com/fredimachado/soundor/tree/standalone-app)
at an exact commit and verifies the archive's SHA-256. To update it, change
both the revision and hash, then check all four Verify builds. The VST3 and
web builds stay on the npm lockfile.

For hardware tests, open a pull request's **Verify** run and download a
`Centish-standalone-<platform>-pr<number>` artifact. Verify keeps the Windows,
Apple silicon, Intel Mac and Linux standalone builds for seven days. Extract the
download, then extract the ZIP inside it on the target machine. These are
test builds. The Mac apps use ad-hoc signatures and are not notarized.

Each standalone ZIP contains a `Centish` directory with a quick start guide,
`Source.txt` and the app with its dependency notices.

| Platform | Player | Bundled effect |
| --- | --- | --- |
| Windows / ASIO | `Centish Live.exe` | `Centish Live.vst3` beside the executable |
| macOS / CoreAudio | `Centish Live.app` | `Contents/PlugIns/Centish.vst3` inside the app |
| Linux / ALSA | `Centish Live` | `plugins/Centish.vst3` |

For Windows distribution, review the pinned player's ASIO SDK terms,
branding and corresponding source requirements before publishing. Keep
the notices and license files in the ZIP. The source links identify the
build inputs and do not by themselves establish distribution rights.

## macOS signing and notarization

The macOS builds (the standalone app and the VST3, on both CPUs) are signed
with a Developer ID Application certificate, with the hardened runtime, then
notarized by Apple and stapled, so they open with no warning. Add these
repository secrets (Settings → Secrets and variables → Actions); they are
the ones any app of your Apple developer account uses:

| Secret | What |
| --- | --- |
| `APPLE_CERTIFICATE` | the Developer ID Application certificate and its private key, exported from Keychain Access as a `.p12`, base64 encoded (`base64 -i cert.p12 \| pbcopy`) |
| `APPLE_CERTIFICATE_PASSWORD` | the password you gave the `.p12` |
| `APPLE_TEAM_ID` | your Team ID, checked against the certificate |
| `APP_STORE_CONNECT_KEY_ID`, `APP_STORE_CONNECT_ISSUER_ID` | an App Store Connect API key's Key ID and Issuer ID (Users and Access → Integrations) |
| `APP_STORE_CONNECT_PRIVATE_KEY` | that key's `.p8` file, as text or base64 |

Release imports them (`.github/actions/apple-signing`) and notarizes
(`tools/notarize-macos.sh`) before it zips. Without the certificate the macOS
builds are signed ad hoc and the run warns; without the API key they are signed
but not notarized. Pull requests never see the secrets: to try it before a
release, run Verify by hand with **notarize** on (Actions → Verify → Run
workflow). The hardened runtime uses the microphone entitlement in
`standalone/Live.entitlements`. Verify signs the embedded VST3 before the app
and checks the final bundle and editor without opening an audio device.

## The browser version

`soundor build web` writes a static site with relative URLs to
`.soundor/dist/web`; `pages.yml` publishes it to GitHub Pages. Run it by hand
between releases from Actions → Pages → Run workflow.

## Repository settings

- **Settings → Pages → Source: GitHub Actions.**
- **Settings → Actions → General → Workflow permissions**: allow GitHub
  Actions to create and approve pull requests, or add a `RELEASE_PR_TOKEN`
  secret (a token of a user or app) so Verify also runs on the release pull
  request: a pull request that `GITHUB_TOKEN` opens starts no workflows.
- **Branch protection on `main`**: require the `Verify` check.
- Not set up: macOS Developer ID signing and notarization. Set
  `SOUNDOR_MACOS_SIGNING_IDENTITY` and `CODESIGN_IDENTITY` in the build job
  (after importing the certificate), and notarize the zips, to remove
  Gatekeeper's first-launch warning.
