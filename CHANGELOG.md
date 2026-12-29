# Changelog

## [0.12.2](https://github.com/fredimachado/Centish/compare/v0.12.1...v0.12.2) (2026-12-29)


### Bug Fixes

* listen only to the input device chosen last in the browser version ([#31](https://github.com/fredimachado/Centish/issues/31)) ([c707f6b](https://github.com/fredimachado/Centish/commit/c707f6bbec56220470dfded194f35a1dc54b9dc1))

## [0.12.1](https://github.com/fredimachado/Centish/compare/v0.12.0...v0.12.1) (2026-12-25)


### Performance Improvements

* cut the amp's processor time by 11 to 29% ([#28](https://github.com/fredimachado/Centish/issues/28)) ([479a841](https://github.com/fredimachado/Centish/commit/479a8416db2a25d6dce0603c39d61cbfc17f1806))

## [0.12.0](https://github.com/fredimachado/Centish/compare/v0.11.0...v0.12.0) (2026-12-25)


### Features

* load your own cabinet impulse responses ([#26](https://github.com/fredimachado/Centish/issues/26)) ([aa86f99](https://github.com/fredimachado/Centish/commit/aa86f99aa447f0b3b7ff85cf8bdc01d5a38f2a9e))

## [0.11.0](https://github.com/fredimachado/Centish/compare/v0.10.0...v0.11.0) (2026-12-22)


### Features

* redesign Centish as a studio preamp rack with an illuminated CAB switch ([7fe5a3b](https://github.com/fredimachado/Centish/commit/7fe5a3b9f8f76dc07eb7652c4cb6fefd08287bc7))

## [0.10.0](https://github.com/fredimachado/Centish/compare/v0.9.5...v0.10.0) (2026-12-21)


### Features

* frame the lower panel's sections and give the editor more height ([#21](https://github.com/fredimachado/Centish/issues/21)) ([b77491a](https://github.com/fredimachado/Centish/commit/b77491a5e3561aa9f1491d0ea40d14e1834e3732))


### Bug Fixes

* record actions pressed right after a wheel turn, in order ([#23](https://github.com/fredimachado/Centish/issues/23)) ([c9852df](https://github.com/fredimachado/Centish/commit/c9852dfb8a081943eca1cab1b26e8a7a66f6f47b))

## [0.9.5](https://github.com/fredimachado/Centish/compare/v0.9.0...v0.9.5) (2026-12-20)


### Features

* give each Double voice its own Input Boost and Input EQ ([#19](https://github.com/fredimachado/Centish/issues/19)) ([1693e9f](https://github.com/fredimachado/Centish/commit/1693e9f5b25f566825fb2b74c21e5d44512ef27d)), closes [#17](https://github.com/fredimachado/Centish/issues/17)

## [0.9.0](https://github.com/fredimachado/Centish/compare/v0.8.0...v0.9.0) (2026-12-20)


### Features

* add a Gate knob for the input expander ([#13](https://github.com/fredimachado/Centish/issues/13)) ([22384f8](https://github.com/fredimachado/Centish/commit/22384f84853de38116d68ff97bf42abcb65c9854)), closes [#12](https://github.com/fredimachado/Centish/issues/12)
* add an input boost with selectable voicings ([#15](https://github.com/fredimachado/Centish/issues/15)) ([3568111](https://github.com/fredimachado/Centish/commit/3568111b5de4472260229abc3bcd009227d1c443)), closes [#9](https://github.com/fredimachado/Centish/issues/9)
* add an input EQ before the first valve ([#18](https://github.com/fredimachado/Centish/issues/18)) ([09d54a7](https://github.com/fredimachado/Centish/commit/09d54a7a01a355d0f764a598df99dd89e87da8f5)), closes [#11](https://github.com/fredimachado/Centish/issues/11)
* use the Straight Cut guitar logo in Centish and Centish Live ([27c97ea](https://github.com/fredimachado/Centish/commit/27c97eae7be0a0a6207c8f4a2df70b495c981fce))


### Bug Fixes

* tame high harmonics and gate pumping as chords fade ([#16](https://github.com/fredimachado/Centish/issues/16)) ([32c0ad0](https://github.com/fredimachado/Centish/commit/32c0ad0401f3ac667aef573927296b5d2c829e0c))

## [0.8.0](https://github.com/fredimachado/Centish/compare/v0.7.0...v0.8.0) (2026-12-20)


### Features

* add a Spread control to Double ([7d94113](https://github.com/fredimachado/Centish/commit/7d9411368c626c7866aa087d677f4041eddfbd68))
* refit the default sound to how the reference moves ([cf076b9](https://github.com/fredimachado/Centish/commit/cf076b9130d3c52fc325a23b3ebe6bacaf71da50))


### Documentation

* update the editor screenshot with the Spread control ([47bdd3c](https://github.com/fredimachado/Centish/commit/47bdd3c822941026a74c2ec03ef35dcba2df47ab))
* replace the DI example and its Centish render ([ceacacf](https://github.com/fredimachado/Centish/commit/ceacacfec0cffe028dcb079d03d7998e5cd6458f))
* add the gate's design and reference numbers ([e630ed1](https://github.com/fredimachado/Centish/commit/e630ed1f60778498a806fae1e05eed49e84ccbf3))
* add the input EQ's design and reference curves ([b347dbf](https://github.com/fredimachado/Centish/commit/b347dbf5a8a5740eafb1a0443037ef5d1b3aea23))
* start the input EQ's band at 1 kHz and record the reference's defaults ([b42baaf](https://github.com/fredimachado/Centish/commit/b42baaf689fd17d3fabb9d9db6e3efb918ea6ba0))
* add the input boost's circuit research and reference curves ([6832e31](https://github.com/fredimachado/Centish/commit/6832e3190a8d46d0d7ad521d2563c256245a4db5))
* add the Boss SD-1 curve to the input boost reference as Super OD ([11593be](https://github.com/fredimachado/Centish/commit/11593be131f8fbc6c40c34b75d5e6d01f8ddb2a5))
* drop RCB Boost from the input boost voicings ([5fa9a10](https://github.com/fredimachado/Centish/commit/5fa9a10cc03e13b048bd23631e4817c0ac4e88c5))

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
