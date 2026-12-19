# Changelog

## [0.7.0](https://github.com/fredimachado/Centish/compare/v0.6.0...v0.7.0) (2026-12-19)


### ⚠ BREAKING CHANGES

* Gain and Presence are removed and the other amp controls are new parameters, so sessions and automation saved with 0.6.0 or earlier do not carry over. Bass, Middle and Treble now sit before the overdrive and no longer mean what they did.

### Features

* add factory presets, undo and redo, and A/B compare ([079cc4c](https://github.com/fredimachado/Centish/commit/079cc4c770c8f75135c87b601c0a9ced7ef5b322))
* model the Studio Preamp's valve stages, front panel and graphic EQ ([7a4074a](https://github.com/fredimachado/Centish/commit/7a4074adaef57acc262b18963f7f8b145a2a0382))
* save the front panel as a user preset ([c3a7851](https://github.com/fredimachado/Centish/commit/c3a7851b061ae3e3276374d496687998f37c41cb))

## [0.6.0](https://github.com/fredimachado/Centish/compare/v0.5.0...v0.6.0) (2026-12-19)


### Features

* make Centish Live the macOS and Linux standalone ([07bc788](https://github.com/fredimachado/Centish/commit/07bc788d4dca2b46fc02c5b0f851a7d2b6779ea1))

## [0.5.0](https://github.com/fredimachado/Centish/compare/v0.4.0...v0.5.0) (2026-12-19)


### Features

* choose the window size in Centish Live ([2dcc85d](https://github.com/fredimachado/Centish/commit/2dcc85d32d7d92828600ce1df67f4067f346fd99))
* make the amp resizable and scale Centish Live's window with it ([b341be3](https://github.com/fredimachado/Centish/commit/b341be3d034fd4dded59cd14dd0494ab60b6ad65))


### Bug Fixes

* let Live use interfaces that expose more than two channels ([004349b](https://github.com/fredimachado/Centish/commit/004349b92918918ffbcb7b1d01b41a0bc8ad3e61))

## [0.4.0](https://github.com/fredimachado/Centish/compare/v0.3.0...v0.4.0) (2026-12-19)


### Features

* choose the input channel in the browser version ([46e91ee](https://github.com/fredimachado/Centish/commit/46e91ee02e588bb6e2a83c847c843040dee5c3ab))

## [0.3.0](https://github.com/fredimachado/Centish/compare/v0.2.0...v0.3.0) (2026-12-19)


### Features

* choose the audio devices and measure latency in the browser version ([9f636f1](https://github.com/fredimachado/Centish/commit/9f636f19e687f85863d721d8863ac44a7def692a))
* make Centish Live the Windows standalone app ([73552f1](https://github.com/fredimachado/Centish/commit/73552f1ea533b01ce9d276a53552028ea5c84a58))

## [0.2.0](https://github.com/fredimachado/Centish/compare/v0.1.0...v0.2.0) (2026-12-19)


### Features

* add a low-latency guitar input to the browser version ([1859b78](https://github.com/fredimachado/Centish/commit/1859b78cf1cd91c385370f1240be14946d193088))

## [0.1.0](https://github.com/fredimachado/Centish/compare/v0.1.0...v0.1.0) (2026-12-19)


### Features

* add macOS and Linux standalone apps ([7e3b9ea](https://github.com/fredimachado/Centish/commit/7e3b9ea45c6a112fd7a98b23f97bf50115df4ecf))
* play Centish in the browser ([7fb893d](https://github.com/fredimachado/Centish/commit/7fb893d0c78db46f732b2bc4bc436e9dc485db0f))
* play Centish Live through any ASIO interface ([1534722](https://github.com/fredimachado/Centish/commit/15347229119bcb0d9eded73047a13f27aa1dd592))


### Bug Fixes

* find the Debug VST3 on case-sensitive file systems ([6f07b28](https://github.com/fredimachado/Centish/commit/6f07b28deabcb67cae83978fd4418c9cf204f316))


### Continuous Integration

* add Verify, Release and Pages workflows ([a291052](https://github.com/fredimachado/Centish/commit/a29105259e9727097c986facb0d6eec8ca5bc7dd))
