//! Mono guitar preamp, speaker voicing and a second, independent amp path.
use crate::boost::Boost;
use crate::cabinet::Cabinet;
use crate::convolver::{BLOCK, Convolver, Partitioner};
use crate::double::SecondTake;
use crate::filters::{Filter, Shape::*, approach, cascade};
use crate::gate::Gate;
use crate::graphic::Graphic;
use crate::input_eq::{BandKind, InputEq, Settings as EqSettings};
use crate::ir::{self, Ir};
use crate::lead_tail::LeadTail;
use crate::preamp::{Knobs, Preamp};
use soundor::choices::{BoostType, Eq, InEqType, Oversampling, RightInEqType};
use soundor::prelude::*;

/// Volts at the amp's input jack for a full scale sample: a hot humbucker
/// played hard peaks near one volt.
const INPUT_VOLTS: f32 = 1.5;
/// Master and Lead Master as they stood when the speaker stage was voiced.
/// The speaker stage always works at the level those two gave, and what the
/// masters say now is applied after it, as plain volume.
const VOICED_MASTERS: [f32; 2] = [0.4, 0.35];
/// The amp-only output leaves headroom for an impulse response after it.
const DIRECT: f32 = 0.764;
/// What the valve stages take to recover after the hardest drive, in seconds.
const RECOVERY: f64 = 0.5;
/// What `irPlayback` says of a voice's response, as soundor.config.ts has it.
const FADING: u32 = 1;
const WAITING: u32 = 2;
const DAMAGED: u32 = 4;
/// The trims a response can have, in tenths of a dB.
pub const TRIM: std::ops::RangeInclusive<i16> = -360..=120;
/// Seconds of audio a trim the editor previews is heard after it was last said.
const LEASE: f64 = 0.3;
/// Samples between the moments a moving control reaches the circuit.
const REFRESH: u32 = 16;

fn linear(db: f32) -> f32 {
    10.0_f32.powf(db / 20.)
}
fn saturate(x: f32) -> f32 {
    x / (1. + x * x).sqrt()
}

#[derive(Default)]
struct Amp {
    rate: f32,
    other: bool,
    input_eq: InputEq,
    preamp: Preamp,
    graphic: Graphic,
    oversample: usize,
    images: [Filter; 3],
    anti_alias: [Filter; 3],
    tail: LeadTail,
    cabinet: Cabinet,
    convolver: Convolver,
    /// Seconds the convolver's responses last: of the one playing, and of the
    /// one it is fading out.
    lengths: [f64; 2],
    /// The trim the session gave the response that plays, in tenths of a dB. A
    /// preview goes back to it, whatever the session asks for by then.
    trim: i16,
    dc_block: Filter,
    previous: f32,
    level: f32,
    attack: f32,
    release: f32,
}

impl Amp {
    fn prepare(&mut self, rate: f64, other: bool, oversample: usize, controls: &Controls) {
        // Of the exact rate: its `f32` may be lower, and a partition short.
        let longest = (rate * ir::LONGEST).ceil() as usize;
        let rate = rate as f32;
        (self.rate, self.other) = (rate, other);
        let pitch = if other { 1.016 } else { 1. };
        self.resample(oversample, controls);
        self.cabinet.prepare(rate, other, pitch);
        self.convolver.prepare(rate, longest, BLOCK);
        self.lengths = [0.; 2];
        self.tail.prepare(rate);
        // The raw amp path needs its own rejection of what is below the guitar.
        self.dc_block = Filter::new(rate, 25., std::f64::consts::FRAC_1_SQRT_2, High);
        self.attack = approach(rate, 0.002);
        self.release = approach(rate, 0.085);
        self.reset();
    }

    fn reset(&mut self) {
        self.input_eq.reset();
        self.preamp.reset();
        self.graphic.reset();
        for f in self
            .images
            .iter_mut()
            .chain(&mut self.anti_alias)
            .chain([&mut self.dc_block])
        {
            f.clear();
        }
        self.level = 0.;
        self.previous = 0.;
        self.cabinet.reset();
        self.convolver.reset();
        self.tail.reset();
    }

    /// [`Convolver::select`], keeping count of what sounds: `saved` is the
    /// response `id` names, which has to be a sound one, or 0. `preview` is
    /// heard in place of its trim.
    fn select(
        &mut self,
        id: u32,
        kernel: Option<&[f32]>,
        saved: Selection,
        preview: Option<i16>,
        rate: f64,
        jump: bool,
    ) {
        let before = self.convolver.playing();
        let trim = preview.unwrap_or(saved.trim);
        self.convolver.select(id, kernel, trim, jump);
        if self.convolver.playing() == id {
            self.trim = saved.trim;
        } else {
            self.end_preview(jump);
        }
        if self.convolver.playing() != before {
            let length = if id == 0 {
                0.
            } else {
                ir::seconds(saved.words, rate)
            };
            self.lengths = [length, self.lengths[0]];
        }
        if !self.convolver.fading() {
            self.lengths[1] = 0.;
        }
    }

    /// What plays goes back to the level the session gave it.
    fn end_preview(&mut self, jump: bool) {
        self.convolver.set_trim(self.trim, jump);
    }

    /// Runs the valve stages at another multiple of the session's rate,
    /// starting from idle. Allocates nothing.
    fn resample(&mut self, oversample: usize, controls: &Controls) {
        self.oversample = oversample;
        let fast = self.rate * oversample as f32;
        self.input_eq.prepare(f64::from(fast));
        self.preamp
            .prepare(f64::from(fast), self.other, controls.knobs);
        self.graphic.prepare(f64::from(fast));
        self.graphic.set(controls.sliders);
        // Sixth order filters either side of the valves: one removes the
        // images that raising the rate leaves, one what would alias coming
        // back down.
        self.anti_alias = [0.51764, std::f64::consts::FRAC_1_SQRT_2, 1.93185]
            .map(|q| Filter::new(fast, (self.rate as f64 * 0.35).min(16500.), q, Low));
        self.images = self.anti_alias;
        self.previous = 0.;
    }

    /// A control moved: bring the circuit up to date.
    fn refresh(&mut self, controls: &Controls, eq: &EqControls) {
        if eq.mix > 0. {
            self.input_eq.set(eq.settings);
        }
        self.preamp.set(controls.knobs);
        self.preamp.flush();
        self.graphic.set(controls.sliders);
    }

    fn tick(&mut self, sample: f32, controls: &Controls, send: f32, eq: &EqControls) -> f32 {
        let mix = eq.mix;
        if mix == 0. {
            self.input_eq.rest();
        } else if self.input_eq.is_resting() {
            self.input_eq.set(eq.settings);
        }
        let step = (sample - self.previous) / self.oversample as f32;
        let eq = f64::from(controls.eq);
        let mut y = 0.;
        for k in 1..=self.oversample {
            let x = cascade(&mut self.images, self.previous + step * k as f32);
            let volts = f64::from(x * INPUT_VOLTS);
            let grid = if mix == 0. {
                volts
            } else {
                let wet = self.input_eq.tick(volts);
                if mix == 1. {
                    wet
                } else {
                    volts + mix * (wet - volts)
                }
            };
            let v = self.preamp.tick(grid);
            // The equaliser stays warm so switching it never starts empty.
            let v = v + eq * (self.graphic.tick(v) - v);
            y = cascade(&mut self.anti_alias, v as f32);
        }
        self.previous = sample;
        // Keep both paths warm so toggling Cab never starts with empty filters.
        let y = y * send;
        let direct = self.dc_block.tick(y) * DIRECT;
        let cabinet = self.cabinet.tick(y);
        let cabinet = self.convolver.tick(direct, cabinet);
        let y = crossfade(direct, cabinet, controls.cab);
        // Gentle bus compression, with no lookahead.
        let delta = y * y - self.level;
        self.level += delta
            * if delta > 0. {
                self.attack
            } else {
                self.release
            };
        if self.level < 1e-25 {
            self.level = 0.;
        }
        let y = y / (1. + 10. * self.level).sqrt() / send;
        let k = controls.knobs;
        self.tail
            .tick(sample, y, k.lead * (2. * k.lead_drive - 1.).max(0.))
    }
}

impl From<&Parameters> for EqSettings {
    fn from(p: &Parameters) -> Self {
        Self {
            kind: match p.in_eq_type {
                InEqType::Peaking => BandKind::Peaking,
                InEqType::LowShelf => BandKind::LowShelf,
                InEqType::HighShelf => BandKind::HighShelf,
            },
            frequency: f64::from(p.in_eq_freq),
            q: f64::from(p.in_eq_q),
            gain: f64::from(p.in_eq_gain),
            low_cut: f64::from(p.in_low_cut),
            high_cut: f64::from(p.in_high_cut),
            definition: f64::from(p.definition),
        }
    }
}

impl Default for EqSettings {
    fn default() -> Self {
        Self::from(&Parameters::default())
    }
}

enum BandMove {
    Follow(f64),
    FadeOut,
    Switch(BandKind),
}

fn step_f32(x: &mut f32, to: f32, a: f32) {
    let d = to - *x;
    *x = if d.abs() < 1e-5 * to.abs().max(1.) {
        to
    } else {
        *x + a * d
    };
}

fn step_f64(x: &mut f64, to: f64, a: f32) {
    let d = to - *x;
    *x = if d.abs() < 1e-5 * to.abs().max(1.) {
        to
    } else {
        *x + f64::from(a) * d
    };
}

impl EqSettings {
    fn right(p: &Parameters) -> Self {
        Self {
            kind: match p.right_in_eq_type {
                RightInEqType::Peaking => BandKind::Peaking,
                RightInEqType::LowShelf => BandKind::LowShelf,
                RightInEqType::HighShelf => BandKind::HighShelf,
            },
            frequency: f64::from(p.right_in_eq_freq),
            q: f64::from(p.right_in_eq_q),
            gain: f64::from(p.right_in_eq_gain),
            low_cut: f64::from(p.right_in_low_cut),
            high_cut: f64::from(p.right_in_high_cut),
            definition: f64::from(p.right_definition),
        }
    }

    fn band_move(&self, target: &Self) -> BandMove {
        if self.kind == target.kind {
            BandMove::Follow(target.gain)
        } else if self.gain == 0. {
            BandMove::Switch(target.kind)
        } else {
            BandMove::FadeOut
        }
    }

    fn slide(&mut self, target: &Self, a: f32) {
        match self.band_move(target) {
            BandMove::Follow(gain) => step_f64(&mut self.gain, gain, a),
            BandMove::FadeOut => step_f64(&mut self.gain, 0., a),
            BandMove::Switch(_) => {}
        }
        for (x, to) in [
            (&mut self.frequency, target.frequency),
            (&mut self.q, target.q),
            (&mut self.low_cut, target.low_cut),
            (&mut self.high_cut, target.high_cut),
            (&mut self.definition, target.definition),
        ] {
            step_f64(x, to, a);
        }
    }

    fn switch_at_zero(&mut self, target: &Self) {
        if let BandMove::Switch(kind) = self.band_move(target) {
            self.kind = kind;
        }
    }
}

#[derive(Clone, Copy, Default)]
struct BoostControls {
    mix: f32,
    gain: f32,
    weights: [f32; 5],
}

impl BoostControls {
    fn new(enabled: bool, level: f32, kind: u32) -> Self {
        Self {
            mix: u8::from(enabled) as f32,
            gain: linear(level),
            weights: BoostType::ALL.map(|option| u8::from(option.index() == kind) as f32),
        }
    }

    fn slide(&mut self, target: &Self, a: f32) {
        step_f32(&mut self.mix, target.mix, a);
        step_f32(&mut self.gain, target.gain, a);
        for (weight, to) in self.weights.iter_mut().zip(target.weights) {
            step_f32(weight, to, a);
        }
    }
}

#[derive(Clone, Copy, Default)]
struct EqControls {
    settings: EqSettings,
    mix: f64,
}

impl EqControls {
    fn slide(&mut self, target: &Self, a: f32) {
        if self.mix == 0. {
            self.settings = target.settings;
            if target.mix > 0. {
                step_f64(&mut self.mix, target.mix, a);
            }
        } else {
            step_f64(&mut self.mix, target.mix, a);
            if self.mix == 0. {
                self.settings = target.settings;
            } else {
                self.settings.slide(&target.settings, a);
            }
        }
    }
}

#[derive(Clone, Copy, Default)]
struct Controls {
    input: f32,
    threshold: f32,
    boost: [BoostControls; 2],
    input_eq: [EqControls; 2],
    knobs: Knobs,
    eq: f32,
    sliders: [f32; 5],
    output: f32,
    cab: f32,
    double: f32,
    /// Seconds.
    spread: f32,
    bypass: f32,
}

impl Controls {
    fn from(p: &Parameters) -> Self {
        let on = |flag: bool| u8::from(flag) as f32;
        Self {
            input: linear(p.input),
            threshold: if p.gate == -90. { 0. } else { linear(p.gate) },
            boost: [
                BoostControls::new(p.input_boost, p.boost_level, p.boost_type.index()),
                BoostControls::new(
                    p.right_input_boost,
                    p.right_boost_level,
                    p.right_boost_type.index(),
                ),
            ],
            input_eq: [
                EqControls {
                    settings: EqSettings::from(p),
                    mix: if p.in_eq { 1. } else { 0. },
                },
                EqControls {
                    settings: EqSettings::right(p),
                    mix: if p.right_in_eq { 1. } else { 0. },
                },
            ],
            knobs: Knobs {
                volume: p.volume / 10.,
                treble: p.treble / 10.,
                bass: p.bass / 10.,
                middle: p.mid / 10.,
                lead_drive: p.lead_drive / 10.,
                lead_master: p.lead_master / 10.,
                master: p.master / 10.,
                rhythm_bright: on(p.rhythm_bright),
                lead_bright: on(p.lead_bright),
                lead_fat: on(p.lead_fat),
                lead: on(p.lead),
            },
            eq: on(match p.eq {
                Eq::In => true,
                Eq::Out => false,
                Eq::Auto => p.lead,
            }),
            sliders: [p.eq80, p.eq240, p.eq750, p.eq2200, p.eq6600].map(|v| v / 10.),
            output: linear(p.output),
            cab: on(p.cab),
            double: on(p.double),
            spread: p.spread / 1000.,
            bypass: on(p.bypass),
        }
    }
    fn slide(&mut self, target: &Self, a: f32) {
        let (k, t) = (&mut self.knobs, &target.knobs);
        for (x, to) in [
            (&mut self.input, target.input),
            (&mut self.threshold, target.threshold),
            (&mut k.volume, t.volume),
            (&mut k.treble, t.treble),
            (&mut k.bass, t.bass),
            (&mut k.middle, t.middle),
            (&mut k.lead_drive, t.lead_drive),
            (&mut k.lead_master, t.lead_master),
            (&mut k.master, t.master),
            (&mut k.rhythm_bright, t.rhythm_bright),
            (&mut k.lead_bright, t.lead_bright),
            (&mut k.lead_fat, t.lead_fat),
            (&mut k.lead, t.lead),
            (&mut self.eq, target.eq),
            (&mut self.output, target.output),
            (&mut self.cab, target.cab),
            (&mut self.double, target.double),
            (&mut self.spread, target.spread),
            (&mut self.bypass, target.bypass),
        ] {
            step_f32(x, to, a);
        }
        for (x, to) in self.sliders.iter_mut().zip(target.sliders) {
            step_f32(x, to, a);
        }
        for (boost, to) in self.boost.iter_mut().zip(&target.boost) {
            boost.slide(to, a);
        }
        for (eq, to) in self.input_eq.iter_mut().zip(&target.input_eq) {
            eq.slide(to, a);
        }
    }
}

/// How much longer the trim the editor previews is heard. The editor may close in
/// a drag, and the word that a preview is over be lost (`sync_with` in
/// controller.rs says how), so one ends by itself unless it is said again: with
/// another number, since the same one can only be the old one read again.
#[derive(Default)]
struct PreviewAge {
    sequence: u32,
    frames_left: usize,
}

impl PreviewAge {
    fn observe(&mut self, sequence: u32, rate: f64) {
        if sequence != self.sequence {
            self.sequence = sequence;
            self.frames_left = (rate * LEASE).ceil() as usize;
        }
    }

    fn advance(&mut self, frames: usize) {
        self.frames_left = self.frames_left.saturating_sub(frames);
    }

    fn end(&mut self) {
        self.frames_left = 0;
    }
}

#[derive(Default)]
pub struct PluginProcessor {
    amps: [Amp; 2],
    /// The two cabinets are a stereo pair's: they are left together too.
    paired: bool,
    preview: PreviewAge,
    extra: SecondTake,
    controls: Controls,
    smoothing: f32,
    /// Samples until the circuit next takes the controls, and the gain
    /// that then holds the speaker stage's level against the masters.
    wait: u32,
    send: f32,
    voiced: f64,
    /// The oversampling in use and the one asked for. The valves restart
    /// from idle on a change, so the guitar is faded out of them and back
    /// in, and the output with it.
    factor: usize,
    want: usize,
    audible: f32,
    fade: f32,
    /// The second voice is not computed while Double is off.
    resting: bool,
    stereo_in: bool,
    expander: Gate,
    boosts: [Boost; 2],
    settled: bool,
    peaks: [f32; 2],
    meter_decay: f32,
}

fn factor(choice: Oversampling) -> usize {
    match choice {
        Oversampling::X4 => 4,
        Oversampling::X8 => 8,
        Oversampling::X16 => 16,
    }
}
fn clean(x: f32) -> f32 {
    if x.is_finite() { x.clamp(-8., 8.) } else { 0. }
}
fn crossfade(a: f32, b: f32, mix: f32) -> f32 {
    (1. - mix) * a + mix * b
}
fn protect(x: f32) -> f32 {
    if x.abs() < 0.80 {
        x
    } else {
        x.signum() * (0.80 + 0.19 * saturate((x.abs() - 0.80) / 0.19))
    }
}

/// What the session holds for one voice's cabinet.
#[derive(Clone, Copy)]
struct Selection<'a> {
    /// The response, empty for the built-in cabinet.
    words: &'a [u32],
    /// In tenths of a dB.
    trim: i16,
}

/// Whether the session's two responses are the channels of one file. A link
/// plays the left's alone, whatever else the session says.
fn stereo(state: &StateSnapshot) -> bool {
    state.ir_stereo && !state.ir_linked
}

/// The response each voice plays, as the session holds it.
fn responses(state: &StateSnapshot) -> [Selection<'_>; 2] {
    // A damaged session must not play at a level nobody could have set.
    let trim = |saved| if TRIM.contains(&saved) { saved } else { 0 };
    let left = Selection {
        words: state.ir_left.as_slice(),
        trim: trim(state.ir_left_trim),
    };
    if state.ir_linked {
        [left; 2]
    } else {
        let right = Selection {
            words: state.ir_right.as_slice(),
            // A pair has one level, and a member keeps it if the other is unusable.
            trim: if stereo(state) {
                left.trim
            } else {
                trim(state.ir_right_trim)
            },
        };
        [left, right]
    }
}

impl PluginProcessor {
    /// What sounds after the input ends: the longest response playing or being
    /// faded out, whatever the session asks for by now.
    fn tail_seconds(&self) -> f64 {
        let lengths = self.amps.iter().flat_map(|amp| amp.lengths);
        RECOVERY + lengths.fold(0., f64::max)
    }

    /// The trim previewed for each voice. `said` is what `irTrimPreview` holds
    /// and `wanted` the response each voice is to play, 0 for the built-in cabinet;
    /// `together` that the session gives both one trim. A preview is for the
    /// responses it names, while they are wanted and play already: once it
    /// is for anything else, it is over. So it is once the session has the same
    /// trim (`saved`), which nobody hears: the session and the preview come here
    /// on ways of their own, so no word that a preview is over could be sure to
    /// come after the trim that was recorded.
    fn previewed(
        &mut self,
        said: Option<&[i32]>,
        wanted: [u32; 2],
        saved: [i16; 2],
        together: bool,
        rate: f64,
    ) -> [Option<i16>; 2] {
        let Some(&[sequence, mask, left, right, trim]) = said else {
            self.preview.end();
            return [None; 2];
        };
        self.preview.observe(sequence.cast_unsigned(), rate);
        // A damaged member of a pair plays the built-in cabinet, and the other
        // one is still previewed.
        let meant = [0, 1].map(|i| mask & (1 << i) != 0 && wanted[i] != 0);
        let ids = [left, right].map(i32::cast_unsigned);
        let there = (0..2).all(|i| {
            let playing = self.amps[i].convolver.playing();
            !meant[i] || wanted[i] == ids[i] && wanted[i] == playing
        });
        let whole = if mask == 3 {
            together
        } else {
            !together || wanted.contains(&0)
        };
        let recorded = (0..2).all(|i| !meant[i] || i32::from(saved[i]) == trim);
        if !(there && whole) || recorded {
            self.preview.end();
        }
        let heard = self.preview.frames_left > 0;
        meant.map(|meant| (meant && heard).then_some(trim as i16))
    }

    fn frame(&mut self, left: f32, right: f32, stereo_out: bool) -> [f32; 2] {
        if self.want != self.factor {
            self.audible -= self.fade;
            if self.audible <= 0. {
                self.audible = 0.;
                self.factor = self.want;
                for amp in &mut self.amps {
                    amp.resample(self.factor, &self.controls);
                }
            }
        } else if self.audible < 1. {
            self.audible = (self.audible + self.fade).min(1.);
        }
        let voices = if self.resting { 1 } else { 2 };
        if self.wait == 0 {
            self.wait = REFRESH;
            for (amp, eq) in self.amps[..voices].iter_mut().zip(&self.controls.input_eq) {
                amp.refresh(&self.controls, eq);
            }
            self.send = (self.voiced / self.controls.knobs.passed()) as f32;
        }
        self.wait -= 1;
        let c = &self.controls;
        let input = (left + right) * 0.5 * c.input;
        let guitar = self.expander.tick(input, c.threshold);
        let [left_boost, right_boost] = c.boost;
        let first =
            self.boosts[0].tick(guitar, left_boost.mix, left_boost.gain, left_boost.weights);
        let second = self.boosts[1].tick(
            guitar,
            right_boost.mix,
            right_boost.gain,
            right_boost.weights,
        );
        let one =
            self.amps[0].tick(first * self.audible, c, self.send, &c.input_eq[0]) * self.audible;
        let other = self.extra.tick(second, c.spread);
        let two = if c.double > 0. {
            if self.resting {
                self.resting = false;
                self.amps[1].refresh(c, &c.input_eq[1]);
                self.amps[1].reset();
            }
            self.amps[1].tick(other * self.audible, c, self.send, &c.input_eq[1]) * self.audible
        } else {
            if !self.resting {
                self.resting = true;
                self.amps[1].input_eq.rest();
            }
            0.
        };
        let (l, r) = if stereo_out {
            // Equal power through the centre of the crossfade.
            let blend = c.double;
            (
                one,
                crossfade(one, two, blend) / (1. - 2. * blend * (1. - blend)).sqrt(),
            )
        } else {
            let sum = crossfade(one, (one + two) * std::f32::consts::FRAC_1_SQRT_2, c.double);
            (sum, sum)
        };
        let l = crossfade(protect(l * c.output), left, c.bypass);
        let r = crossfade(protect(r * c.output), right, c.bypass);
        for (peak, sample) in self
            .peaks
            .iter_mut()
            .zip([input.abs(), l.abs().max(r.abs())])
        {
            *peak = sample.max(*peak * self.meter_decay).max(1e-6);
        }
        [l, r]
    }
}

impl Processor for PluginProcessor {
    fn prepare(&mut self, ctx: &PrepareContext) {
        ir::PREPARED.record(ctx.sample_rate);
        let rate = ctx.sample_rate as f32;
        self.stereo_in = ctx.layout.main_input_channels() == 2;
        self.controls = Controls::from(ctx.params);
        self.smoothing = approach(rate, 0.006);
        self.expander.prepare(rate);
        for boost in &mut self.boosts {
            boost.prepare(ctx.sample_rate);
        }
        self.meter_decay = 1. - approach(rate, 0.22);
        // One on its way is not for what is prepared here.
        ctx.resources.ir_trim_preview.publish(vec![]);
        self.voiced = Knobs {
            master: VOICED_MASTERS[0],
            lead_master: VOICED_MASTERS[1],
            lead: 1.,
            ..Knobs::default()
        }
        .passed();
        self.factor = factor(ctx.params.oversampling);
        self.want = self.factor;
        self.fade = 1. / (0.004 * rate);
        self.extra.prepare(rate, self.controls.spread);
        self.amps[0].prepare(ctx.sample_rate, false, self.factor, &self.controls);
        self.amps[1].prepare(ctx.sample_rate, true, self.factor, &self.controls);
        self.reset();
        // A restored session's first block already plays its responses.
        self.paired = stereo(ctx.state);
        for (amp, saved) in self.amps.iter_mut().zip(responses(ctx.state)) {
            if let Some(ir) = Ir::from_words(saved.words) {
                let kernel = Partitioner::new(BLOCK).kernel(&ir.at_rate(ctx.sample_rate));
                amp.select(ir.id(), Some(&kernel), saved, None, ctx.sample_rate, true);
            }
        }
        ctx.report_tail_seconds(self.tail_seconds());
    }
    fn reset(&mut self) {
        self.settled = false;
        self.preview.end();
        self.expander.reset();
        for boost in &mut self.boosts {
            boost.reset();
        }
        self.wait = 0;
        self.audible = 1.;
        self.resting = false;
        self.peaks = [0.; 2];
        for amp in &mut self.amps {
            amp.reset();
        }
    }
    fn process(&mut self, ctx: &mut ProcessContext) {
        let target = Controls::from(ctx.params);
        self.want = factor(ctx.params.oversampling);
        // Another response, once the controller has prepared it, or the
        // built-in cabinet, once it has refused it. A voice that is not sounding
        // takes it at once. The sides of a pair come and go in one block.
        let [left, right] = responses(ctx.state);
        let first = ctx.resources.ir_left_kernel.get();
        let second = if ctx.state.ir_linked {
            first
        } else {
            ctx.resources.ir_right_kernel.get()
        };
        let quiet = [!self.settled, !self.settled || self.resting];
        let wanted = [(left, first), (right, second)].map(|(saved, kernels)| {
            let id = ir::id(saved.words);
            let damaged = !saved.words.is_empty() && ir::rejected(kernels, id);
            let id = if damaged { 0 } else { id };
            let kernel = ir::find_kernel(kernels, id, ctx.sample_rate);
            (saved, damaged, id, kernel)
        });
        let stereo = stereo(ctx.state);
        let previewed = self.previewed(
            ctx.resources.ir_trim_preview.get(),
            wanted.map(|(_, _, id, _)| id),
            wanted.map(|(saved, ..)| saved.trim),
            stereo || ctx.state.ir_linked,
            ctx.sample_rate,
        );
        let changes = (0..2).any(|i| wanted[i].2 != self.amps[i].convolver.playing());
        let ready = (0..2).all(|i| {
            let (_, _, id, kernel) = wanted[i];
            let convolver = &self.amps[i].convolver;
            // Beside a side that changes, one that stays has to be there already:
            // its last response, of another pair, is heard until then.
            let there = !changes || quiet[i] || !convolver.fading();
            there && convolver.can_select(id, kernel, quiet[i])
        });
        if ready || !(stereo || self.paired) {
            for (i, (saved, _, id, kernel)) in wanted.into_iter().enumerate() {
                let preview = previewed[i];
                self.amps[i].select(id, kernel, saved, preview, ctx.sample_rate, quiet[i]);
            }
            self.paired = stereo;
        } else {
            for (amp, quiet) in self.amps.iter_mut().zip(quiet) {
                amp.end_preview(quiet);
            }
        }
        // The frame of this block, if any, at which the preview is over.
        let expiry = self.preview.frames_left;
        self.preview.advance(ctx.audio.frames());
        let mut playback = [0; 4];
        for (i, (_, damaged, id, kernel)) in wanted.into_iter().enumerate() {
            let convolver = &self.amps[i].convolver;
            let waiting = id != 0 && id != convolver.playing() && kernel.is_none();
            playback[i] = convolver.playing();
            playback[i + 2] = u32::from(convolver.fading()) * FADING
                + u32::from(waiting) * WAITING
                + u32::from(damaged) * DAMAGED;
        }
        ctx.streams.ir_playback.publish(&playback);
        ctx.report_tail_seconds(self.tail_seconds());
        let mut channels = ctx.audio.channels();
        let Some(left) = channels.next() else {
            return;
        };
        let mut right = channels.next();
        let restarting = !self.settled && !left.is_empty();
        if restarting {
            self.controls = target;
            self.extra.reset(self.controls.spread);
            if self.factor != self.want {
                self.factor = self.want;
                for amp in &mut self.amps {
                    amp.resample(self.factor, &self.controls);
                }
            }
            for (amp, eq) in self.amps.iter_mut().zip(&self.controls.input_eq) {
                if eq.mix == 0. {
                    amp.input_eq.rest();
                }
            }
            if self.controls.double == 0. {
                self.resting = true;
                self.amps[1].input_eq.rest();
            }
            self.settled = true;
        }
        for (i, l) in left.iter_mut().enumerate() {
            if i == expiry && i > 0 {
                for amp in &mut self.amps {
                    amp.end_preview(false);
                }
            }
            if !restarting {
                self.controls.slide(&target, self.smoothing);
                if self.wait == 0 {
                    for (eq, to) in self.controls.input_eq.iter_mut().zip(&target.input_eq) {
                        eq.settings.switch_at_zero(&to.settings);
                    }
                }
            }
            let dry_l = clean(*l);
            let dry_r = if self.stereo_in {
                right.as_ref().map_or(dry_l, |r| clean(r[i]))
            } else {
                dry_l
            };
            let [a, b] = self.frame(dry_l, dry_r, right.is_some());
            *l = a;
            if let Some(r) = right.as_mut() {
                r[i] = b;
            }
        }
        ctx.streams
            .input_peak
            .publish(20. * self.peaks[0].max(1e-6).log10());
        ctx.streams
            .output_peak
            .publish(20. * self.peaks[1].max(1e-6).log10());
        ctx.streams.gate_gain.publish(self.expander.gain());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::PluginController;
    use soundor::NativeMethods;
    use soundor::testing::{TestController, TestProcessor};

    /// The longest response, recorded at 8 kHz, at a rate whose `f32` is lower
    /// by just enough to need one partition less. On either side, after and
    /// before one of a sample.
    #[test]
    fn maximum_tail_survives_the_fade() {
        const RATE: f64 = 48_518.704;
        let response = |rate, length: usize| Ir {
            name: String::new(),
            rate,
            samples: vec![0.01; length],
            truncated: false,
        };
        let (longest, short) = (response(8_000, 1_600), response(48_000, 1));
        let seconds = |ir: &Ir| RECOVERY + ir.at_rate(RATE).len() as f64 / RATE;
        let near = |tail: f64, wanted: f64| (tail - wanted).abs() < 1e-9;
        for side in [0, 1] {
            let mut plugin = TestProcessor::<PluginProcessor>::new()
                .named_layout("guitar")
                .parameter("double", 1.)
                .block_size(64)
                .build();
            let controller = TestController::<PluginController>::for_processor(&plugin);
            controller.host().set_state_json("irLinked", "false");
            plugin.state_mut().ir_linked = false;
            let hold = |plugin: &mut TestProcessor<PluginProcessor>, ir: Option<&Ir>| {
                let words = ir.map(Ir::to_words).unwrap_or_default();
                let field = ["irLeft", "irRight"][side];
                controller
                    .host()
                    .set_state_json(field, &format!("{words:?}"));
                let state = plugin.state_mut();
                let field = [&mut state.ir_left, &mut state.ir_right]
                    .into_iter()
                    .nth(side);
                assert!(field.unwrap().set(&words));
            };
            // Plays so many blocks of the 15 that a fade takes, and says how long the tail is then.
            let play = |plugin: &mut TestProcessor<PluginProcessor>, blocks: usize| {
                plugin.process(&[vec![0.1; 64 * blocks]]);
                plugin.processor().tail_seconds()
            };
            let sync = || controller.task(|ctx| PluginController::sync_irs(ctx, RATE));

            hold(&mut plugin, Some(&longest));
            plugin.prepare(RATE, 64);
            let playing = |plugin: &TestProcessor<PluginProcessor>| {
                plugin.processor().amps[side].convolver.playing()
            };
            assert_eq!(playing(&plugin), longest.id(), "refused");
            assert!(near(plugin.processor().tail_seconds(), seconds(&longest)));
            assert!(near(play(&mut plugin, 1), seconds(&longest)));
            // The next one's kernel is not there yet.
            hold(&mut plugin, Some(&short));
            assert!(near(play(&mut plugin, 1), seconds(&longest)));
            sync();
            assert!(near(play(&mut plugin, 10), seconds(&longest)), "fading out");
            assert_eq!(playing(&plugin), short.id());
            assert!(near(play(&mut plugin, 10), seconds(&short)));
            hold(&mut plugin, Some(&longest));
            sync();
            assert!(near(play(&mut plugin, 1), seconds(&longest)), "fading in");
            assert_eq!(playing(&plugin), longest.id(), "refused");
            play(&mut plugin, 20);
            hold(&mut plugin, None);
            assert!(near(play(&mut plugin, 10), seconds(&longest)), "cleared");
            assert!(near(play(&mut plugin, 10), RECOVERY));
            // Activated again with none.
            hold(&mut plugin, Some(&longest));
            plugin.prepare(RATE, 64);
            hold(&mut plugin, None);
            plugin.prepare(RATE, 64);
            assert!(near(plugin.processor().tail_seconds(), RECOVERY));
        }
    }

    fn signal(rate: f64, n: usize) -> f32 {
        let t = n as f64 / rate;
        (0.2 * (std::f64::consts::TAU * 130. * t).sin()
            + 0.1 * (std::f64::consts::TAU * 1800. * t).cos()) as f32
    }

    fn params(on: bool, kind: BoostType, level: f32) -> Parameters {
        Parameters {
            input_boost: on,
            boost_type: kind,
            boost_level: level,
            ..Parameters::default()
        }
    }

    fn boost_pair_params(
        left: (bool, BoostType, f32),
        right: (bool, soundor::choices::RightBoostType, f32),
    ) -> Parameters {
        Parameters {
            input_boost: left.0,
            boost_type: left.1,
            boost_level: left.2,
            right_input_boost: right.0,
            right_boost_type: right.1,
            right_boost_level: right.2,
            ..Parameters::default()
        }
    }

    #[test]
    fn boost_controls_crossfade_running_outputs() {
        use soundor::choices::RightBoostType;

        // Independently step a 6 ms one-pole smoother in f64 (never calling Controls::slide).
        let smooth_step = |value: &mut f64, target: f64, alpha: f64| {
            let d = target - *value;
            *value = if d.abs() < 1e-5 * target.abs().max(1.) {
                target
            } else {
                *value + alpha * d
            };
        };

        for rate in [48000_f64, 192000.] {
            let a = approach(rate as f32, 0.006);
            let alpha = 1. - (-1. / (0.006 * rate)).exp();
            let settle = (rate * 0.1) as usize;
            let short = (rate * 0.0015) as usize;
            let ten_ms = (rate * 0.01) as usize;

            let mut boost = Boost::default();
            boost.prepare(rate);
            let mut refs: [Boost; 5] = std::array::from_fn(|_| {
                let mut b = Boost::default();
                b.prepare(rate);
                b
            });
            let mut controls = Controls::from(&params(true, BoostType::Neutral, 12.));
            let mut ref_mix = 1.0_f64;
            let mut ref_gain = 10_f64.powf(12. / 20.);
            let mut ref_weights = [1.0_f64, 0., 0., 0., 0.];

            // Warm up at Neutral 12 dB.
            let mut n = 0usize;
            let warm = (rate * 0.05) as usize;
            let mut prev = 0_f64;
            for _ in 0..warm {
                let x = signal(rate, n);
                let target = Controls::from(&params(true, BoostType::Neutral, 12.));
                controls.slide(&target, a);
                prev = f64::from(boost.tick(
                    x,
                    controls.boost[0].mix,
                    controls.boost[0].gain,
                    controls.boost[0].weights,
                ));
                for (i, r) in refs.iter_mut().enumerate() {
                    let w = std::array::from_fn(|j| if j == i { 1. } else { 0. });
                    let _ = r.tick(x, 1., 1., w);
                }
                n += 1;
            }

            // Pick a transition instant within a bounded window where Neutral and T808 differ.
            let search = (rate * 0.05) as usize;
            let mut changed_sample = None;
            let mut max_diff = 0_f64;
            for _ in 0..search {
                let x = signal(rate, n);
                let ref_ys: [f64; 5] = std::array::from_fn(|i| {
                    let w = std::array::from_fn(|j| if j == i { 1. } else { 0. });
                    f64::from(refs[i].tick(x, 1., 1., w))
                });
                let diff = (ref_ys[0] - ref_ys[1]).abs();
                max_diff = max_diff.max(diff);
                if diff > 0.05 {
                    let target = Controls::from(&params(true, BoostType::T808, 12.));
                    controls.slide(&target, a);
                    smooth_step(&mut ref_weights[0], 0., alpha);
                    smooth_step(&mut ref_weights[1], 1., alpha);
                    let got = f64::from(boost.tick(
                        x,
                        controls.boost[0].mix,
                        controls.boost[0].gain,
                        controls.boost[0].weights,
                    ));
                    let expected_wet = ref_ys[0] * ref_weights[0] + ref_ys[1] * ref_weights[1];
                    let expected = expected_wet * ref_gain;
                    assert!(
                        (got - expected).abs() < 1e-4,
                        "rate={rate} first step: got={got} expected={expected}"
                    );
                    prev = got;
                    changed_sample = Some(n);
                    n += 1;
                    break;
                } else {
                    prev = f64::from(boost.tick(
                        x,
                        controls.boost[0].mix,
                        controls.boost[0].gain,
                        controls.boost[0].weights,
                    ));
                    n += 1;
                }
            }
            assert!(
                changed_sample.is_some(),
                "rate={rate}: Neutral and T808 differed by at most {max_diff:.6} over {search} samples"
            );

            // Continue transition to T808 for 10 ms, then interrupt to Super OD,
            // retarget to Treble Boost, repeat target, move level 12 -> 24 -> 0 dB.
            // Every sample (including k == 0) is checked against the independent 6 ms trajectory.
            let stages: &[(bool, BoostType, f32, usize)] = &[
                (true, BoostType::T808, 12., ten_ms),
                (true, BoostType::SuperOd, 12., short),
                (true, BoostType::TrebleBoost, 12., short),
                (true, BoostType::TrebleBoost, 12., settle),
                (true, BoostType::TrebleBoost, 24., settle),
                (true, BoostType::TrebleBoost, 0., settle),
            ];
            for &(on, kind, level, count) in stages {
                let target = Controls::from(&params(on, kind, level));
                let target_mix = if on { 1. } else { 0. };
                let target_gain = 10_f64.powf(f64::from(level) / 20.);
                let target_weights: [f64; 5] =
                    std::array::from_fn(|i| if i == kind.index() as usize { 1. } else { 0. });
                let mut prev_expected = prev;
                for k in 0..count {
                    let x = signal(rate, n);
                    controls.slide(&target, a);
                    smooth_step(&mut ref_mix, target_mix, alpha);
                    smooth_step(&mut ref_gain, target_gain, alpha);
                    for (w, tw) in ref_weights.iter_mut().zip(target_weights) {
                        smooth_step(w, tw, alpha);
                    }
                    let got = f64::from(boost.tick(
                        x,
                        controls.boost[0].mix,
                        controls.boost[0].gain,
                        controls.boost[0].weights,
                    ));
                    let ref_ys: [f64; 5] = std::array::from_fn(|i| {
                        let w = std::array::from_fn(|j| if j == i { 1. } else { 0. });
                        f64::from(refs[i].tick(x, 1., 1., w))
                    });
                    let wet: f64 = ref_ys.iter().zip(ref_weights).map(|(&y, w)| y * w).sum();
                    let expected = f64::from(x) + ref_mix * (wet * ref_gain - f64::from(x));
                    // Tolerance allows f32 smoother quantization (at 192 kHz ~4e-4 relative on 24 dB gain).
                    let tol = 1e-3 * expected.abs().max(1.);
                    assert!(
                        (got - expected).abs() < tol,
                        "rate={rate} kind={kind:?} level={level} k={k}: got={got} expected={expected} (tol={tol})"
                    );
                    if k < ten_ms {
                        let got_step = (got - prev).abs();
                        let expected_step = (expected - prev_expected).abs();
                        assert!(
                            (got_step - expected_step).abs() < 2. * tol,
                            "rate={rate} kind={kind:?} level={level} k={k}: step {got_step} vs expected {expected_step}"
                        );
                    }
                    prev = got;
                    prev_expected = expected;
                    n += 1;
                }
            }

            // Settled at Treble Boost 0 dB (within f32 smoother precision, including at 192 kHz).
            assert!(
                (controls.boost[0].weights[BoostType::TrebleBoost.index() as usize] - 1.).abs()
                    < 1e-4,
                "rate={rate} weight={:?}",
                controls.boost[0].weights
            );
            assert!(
                (controls.boost[0].gain - 1.).abs() < 1e-4,
                "rate={rate} gain={}",
                controls.boost[0].gain
            );

            // Disable and settle: boost follows the independent fade-out to exact mix 0.
            let off_target = Controls::from(&params(false, BoostType::TrebleBoost, 24.));
            let off_gain_target = 10_f64.powf(24. / 20.);
            for k in 0..settle {
                let x = signal(rate, n);
                controls.slide(&off_target, a);
                smooth_step(&mut ref_mix, 0., alpha);
                smooth_step(&mut ref_gain, off_gain_target, alpha);
                let got = f64::from(boost.tick(
                    x,
                    controls.boost[0].mix,
                    controls.boost[0].gain,
                    controls.boost[0].weights,
                ));
                let ref_ys: [f64; 5] = std::array::from_fn(|i| {
                    let w = std::array::from_fn(|j| if j == i { 1. } else { 0. });
                    f64::from(refs[i].tick(x, 1., 1., w))
                });
                let wet: f64 = ref_ys.iter().zip(ref_weights).map(|(&y, w)| y * w).sum();
                let expected = f64::from(x) + ref_mix * (wet * ref_gain - f64::from(x));
                let tol = 1e-3 * expected.abs().max(1.);
                assert!(
                    (got - expected).abs() < tol,
                    "rate={rate} disable k={k}: got={got} expected={expected}"
                );
                n += 1;
            }
            assert_eq!(controls.boost[0].mix, 0., "rate={rate} did not snap to 0");
            for x in [0f32, -0., 0.37, -0.81] {
                assert_eq!(
                    boost
                        .tick(
                            x,
                            controls.boost[0].mix,
                            controls.boost[0].gain,
                            controls.boost[0].weights
                        )
                        .to_bits(),
                    x.to_bits()
                );
            }

            // Re-enable from rest: matches a freshly reset Boost AND follows the independent 6 ms fade-in.
            let on_target = Controls::from(&params(true, BoostType::T808, 12.));
            let on_gain_target = 10_f64.powf(12. / 20.);
            let on_weights_target = [0., 1., 0., 0., 0.];
            let mut fresh = Boost::default();
            fresh.prepare(rate);
            let mut fresh_indep = Boost::default();
            fresh_indep.prepare(rate);
            let mut fresh_controls = controls;
            for k in 0..settle {
                let x = signal(rate, n);
                controls.slide(&on_target, a);
                fresh_controls.slide(&on_target, a);
                smooth_step(&mut ref_mix, 1., alpha);
                smooth_step(&mut ref_gain, on_gain_target, alpha);
                for (w, tw) in ref_weights.iter_mut().zip(on_weights_target) {
                    smooth_step(w, tw, alpha);
                }
                let got = boost.tick(
                    x,
                    controls.boost[0].mix,
                    controls.boost[0].gain,
                    controls.boost[0].weights,
                );
                assert_eq!(
                    got,
                    fresh.tick(
                        x,
                        fresh_controls.boost[0].mix,
                        fresh_controls.boost[0].gain,
                        fresh_controls.boost[0].weights
                    )
                );
                let expected = f64::from(fresh_indep.tick(
                    x,
                    ref_mix as f32,
                    ref_gain as f32,
                    ref_weights.map(|w| w as f32),
                ));
                let tol = 1e-3 * expected.abs().max(1.);
                assert!(
                    (f64::from(got) - expected).abs() < tol,
                    "rate={rate} re-enable k={k}: got={got} expected={expected}"
                );
                n += 1;
            }

            // Drive opposite movements and rapid type reversals on both paths simultaneously.
            let mut dual = Controls::from(&boost_pair_params(
                (true, BoostType::T808, 24.),
                (false, RightBoostType::TrebleBoost, 0.),
            ));
            let mut dual_mix = [1.0_f64, 0.0_f64];
            let mut dual_gain = [10_f64.powf(24. / 20.), 1.0_f64];
            let mut dual_weights = [[0., 1., 0., 0., 0.], [0., 0., 0., 0., 1.]];
            let mut pair_boosts = [Boost::default(), Boost::default()];
            let mut pair_refs: [[Boost; 5]; 2] = std::array::from_fn(|_| {
                std::array::from_fn(|_| {
                    let mut b = Boost::default();
                    b.prepare(rate);
                    b
                })
            });
            for b in &mut pair_boosts {
                b.prepare(rate);
            }

            type DualStage = ((bool, BoostType, f32), (bool, RightBoostType, f32), usize);
            let dual_stages: &[DualStage] = &[
                // Left fades out while Right fades in and jumps to 24 dB AcBoost.
                (
                    (false, BoostType::Neutral, 0.),
                    (true, RightBoostType::AcBoost, 24.),
                    short,
                ),
                // Rapid opposing type reversals before prior transitions complete.
                (
                    (true, BoostType::TrebleBoost, 18.),
                    (true, RightBoostType::SuperOd, 6.),
                    short,
                ),
                (
                    (true, BoostType::SuperOd, 6.),
                    (true, RightBoostType::T808, 21.),
                    short,
                ),
                // Settle opposing endpoints: Left Off, Right On at Treble Boost 12 dB.
                (
                    (false, BoostType::Neutral, 0.),
                    (true, RightBoostType::TrebleBoost, 12.),
                    settle,
                ),
                // Flip endpoints: Left On at T808 18 dB, Right Off at 0 dB.
                (
                    (true, BoostType::T808, 18.),
                    (false, RightBoostType::Neutral, 0.),
                    settle,
                ),
            ];
            for (stage_idx, &(left_t, right_t, count)) in dual_stages.iter().enumerate() {
                let target = Controls::from(&boost_pair_params(left_t, right_t));
                let t_mix = [
                    f64::from(u8::from(left_t.0)),
                    f64::from(u8::from(right_t.0)),
                ];
                let t_gain = [
                    10_f64.powf(f64::from(left_t.2) / 20.),
                    10_f64.powf(f64::from(right_t.2) / 20.),
                ];
                let t_idx = [left_t.1.index() as usize, right_t.1.index() as usize];
                for k in 0..count {
                    let x = signal(rate, n);
                    dual.slide(&target, a);
                    for side in 0..2 {
                        smooth_step(&mut dual_mix[side], t_mix[side], alpha);
                        smooth_step(&mut dual_gain[side], t_gain[side], alpha);
                        for (i, weight) in dual_weights[side].iter_mut().enumerate() {
                            let tw = if i == t_idx[side] { 1. } else { 0. };
                            smooth_step(weight, tw, alpha);
                        }
                        let c = dual.boost[side];
                        assert!(
                            (f64::from(c.mix) - dual_mix[side]).abs() < 2e-4,
                            "rate={rate} stage={stage_idx} side={side} k={k}: mix {} vs {}",
                            c.mix,
                            dual_mix[side]
                        );
                        assert!(
                            (f64::from(c.gain) - dual_gain[side]).abs()
                                < 2e-3 * dual_gain[side].max(1.),
                            "rate={rate} stage={stage_idx} side={side} k={k}: gain {} vs {}",
                            c.gain,
                            dual_gain[side]
                        );
                        for (i, (&got_w, &exp_w)) in
                            c.weights.iter().zip(&dual_weights[side]).enumerate()
                        {
                            assert!(
                                (f64::from(got_w) - exp_w).abs() < 2e-4,
                                "rate={rate} stage={stage_idx} side={side} k={k} w[{i}]: {got_w} vs {exp_w}"
                            );
                        }
                        let got = f64::from(pair_boosts[side].tick(x, c.mix, c.gain, c.weights));
                        let ref_ys: [f64; 5] = std::array::from_fn(|i| {
                            let w = std::array::from_fn(|j| if j == i { 1. } else { 0. });
                            f64::from(pair_refs[side][i].tick(x, 1., 1., w))
                        });
                        let wet: f64 = ref_ys
                            .iter()
                            .zip(dual_weights[side])
                            .map(|(&y, w)| y * w)
                            .sum();
                        let expected =
                            f64::from(x) + dual_mix[side] * (wet * dual_gain[side] - f64::from(x));
                        let tol = 2e-3 * expected.abs().max(1.);
                        assert!(
                            (got - expected).abs() < tol,
                            "rate={rate} stage={stage_idx} side={side} k={k}: got={got} expected={expected}"
                        );
                    }
                    n += 1;
                }
                if stage_idx == 3 {
                    assert_eq!(dual.boost[0].mix, 0., "rate={rate} Left did not snap to 0");
                    assert!(
                        (dual.boost[1].mix - 1.).abs() < 1e-4,
                        "rate={rate} Right did not settle near 1: {}",
                        dual.boost[1].mix
                    );
                    if rate == 48000. {
                        assert_eq!(dual.boost[1].mix, 1., "rate={rate} Right did not snap to 1");
                    }
                }
                if stage_idx == 4 {
                    assert!(
                        (dual.boost[0].mix - 1.).abs() < 1e-4,
                        "rate={rate} Left did not settle near 1: {}",
                        dual.boost[0].mix
                    );
                    if rate == 48000. {
                        assert_eq!(dual.boost[0].mix, 1., "rate={rate} Left did not snap to 1");
                    }
                    assert_eq!(dual.boost[1].mix, 0., "rate={rate} Right did not snap to 0");
                }
            }
        }
    }

    const EQ_RATES: [f64; 5] = [32000., 44100., 48000., 96000., 192000.];

    fn eq_params(on: bool, kind: InEqType, vals: [f32; 6]) -> Parameters {
        Parameters {
            double: true,
            in_eq: on,
            in_eq_type: kind,
            in_eq_freq: vals[0],
            in_eq_q: vals[1],
            in_eq_gain: vals[2],
            in_low_cut: vals[3],
            in_high_cut: vals[4],
            definition: vals[5],
            ..Parameters::default()
        }
    }

    fn design_diff(after: crate::input_eq::EqWork, before: crate::input_eq::EqWork) -> [usize; 4] {
        [
            after.band_designs - before.band_designs,
            after.low_cut_designs - before.low_cut_designs,
            after.high_cut_designs - before.high_cut_designs,
            after.definition_designs - before.definition_designs,
        ]
    }

    fn eq_fields(s: EqSettings) -> [f64; 6] {
        [
            s.frequency,
            s.q,
            s.gain,
            s.low_cut,
            s.high_cut,
            s.definition,
        ]
    }

    #[test]
    fn active_input_eq_controls_follow_the_six_ms_trajectory() {
        let initial = [200., 0.5, 3., 80., 18_000., 2.];
        let target1 = [6000., 3.5, 11., 800., 2000., 9.];
        let target2 = [400., 0.25, 1., 50., 19_000., 1.];
        let ids = [
            "inEqFreq",
            "inEqQ",
            "inEqGain",
            "inLowCut",
            "inHighCut",
            "definition",
        ];

        let advance_ref = |vals: &mut [f64; 6], targets: &[f64; 6], alpha: f64| {
            for (v, &to) in vals.iter_mut().zip(targets) {
                let d = to - *v;
                *v = if d.abs() < 1e-5 * to.abs().max(1.) {
                    to
                } else {
                    *v + alpha * d
                };
            }
        };

        for &rate in &EQ_RATES {
            // Test both 4x and 16x oversampling on representative rates to prove oversampling
            // never multiplies or delays session-rate control smoothing.
            let os_choices: &[f64] = if rate == 48000. { &[0., 2.] } else { &[1.] };
            for &os in os_choices {
                let alpha = 1. - (-1. / (0.006 * rate)).exp();
                let mut proc = soundor::testing::TestProcessor::<PluginProcessor>::new()
                    .sample_rate(rate)
                    .block_size(4096)
                    .parameter("double", 1.)
                    .parameter("oversampling", os)
                    .parameter("inEq", 1.)
                    .parameter("inEqType", 0.)
                    .parameter("inEqFreq", initial[0])
                    .parameter("inEqQ", initial[1])
                    .parameter("inEqGain", initial[2])
                    .parameter("inLowCut", initial[3])
                    .parameter("inHighCut", initial[4])
                    .parameter("definition", initial[5])
                    .build();

                // Complete the first non-empty restart block before live movement.
                let warm: Vec<f32> = (0..64).map(|i| signal(rate, i)).collect();
                proc.process(&[warm]);
                assert_eq!(
                    eq_fields(proc.processor().controls.input_eq[0].settings),
                    initial
                );

                let mut ref_vals = initial;
                let mut sample_idx = 64usize;

                // Leg 1: move toward target1 and inspect at exact offsets across unequal blocks.
                for (&id, &v) in ids.iter().zip(&target1) {
                    proc.set_parameter(id, v);
                }
                let leg1_start = ref_vals;
                let mut offsets1 = vec![
                    1usize,
                    7,
                    16,
                    17,
                    (0.001 * rate).round() as usize,
                    (0.003 * rate).round() as usize,
                ];
                offsets1.sort_unstable();
                offsets1.dedup();
                let mut elapsed = 0usize;
                for &off in &offsets1 {
                    let step_n = off - elapsed;
                    let chunk: Vec<f32> = (sample_idx..sample_idx + step_n)
                        .map(|i| signal(rate, i))
                        .collect();
                    proc.process(&[chunk]);
                    sample_idx += step_n;
                    for _ in 0..step_n {
                        advance_ref(&mut ref_vals, &target1, alpha);
                    }
                    elapsed = off;
                    let got = eq_fields(proc.processor().controls.input_eq[0].settings);
                    for j in 0..6 {
                        let scale = (target1[j] - leg1_start[j]).abs().max(1.);
                        let err = (got[j] - ref_vals[j]).abs();
                        assert!(
                            err <= 1e-6 * scale,
                            "rate={rate} os={os} leg1 off={off} {}: got={} ref={} err={err}",
                            ids[j],
                            got[j],
                            ref_vals[j]
                        );
                        if off <= 17 {
                            let lo = leg1_start[j].min(target1[j]);
                            let hi = leg1_start[j].max(target1[j]);
                            assert!(
                                got[j] > lo && got[j] < hi,
                                "rate={rate} leg1 off={off} {} not strictly intermediate: {}",
                                ids[j],
                                got[j]
                            );
                        }
                    }
                }

                // Leg 2: retarget before leg 1 settles; continue from existing reference states.
                for (&id, &v) in ids.iter().zip(&target2) {
                    proc.set_parameter(id, v);
                }
                let leg2_start = ref_vals;
                let mut offsets2 = vec![
                    1usize,
                    7,
                    16,
                    17,
                    (0.001 * rate).round() as usize,
                    (0.003 * rate).round() as usize,
                    (0.006 * rate).round() as usize,
                    (0.012 * rate).round() as usize,
                ];
                offsets2.sort_unstable();
                offsets2.dedup();
                let mut elapsed2 = 0usize;
                for &off in &offsets2 {
                    let step_n = off - elapsed2;
                    let chunk: Vec<f32> = (sample_idx..sample_idx + step_n)
                        .map(|i| signal(rate, i))
                        .collect();
                    proc.process(&[chunk]);
                    sample_idx += step_n;
                    for _ in 0..step_n {
                        advance_ref(&mut ref_vals, &target2, alpha);
                    }
                    elapsed2 = off;
                    let got = eq_fields(proc.processor().controls.input_eq[0].settings);
                    for j in 0..6 {
                        let scale = (target2[j] - leg2_start[j]).abs().max(1.);
                        let err = (got[j] - ref_vals[j]).abs();
                        assert!(
                            err <= 1e-6 * scale,
                            "rate={rate} os={os} leg2 off={off} {}: got={} ref={} err={err}",
                            ids[j],
                            got[j],
                            ref_vals[j]
                        );
                        if off <= 17 {
                            let lo = leg2_start[j].min(target2[j]);
                            let hi = leg2_start[j].max(target2[j]);
                            assert!(
                                got[j] > lo && got[j] < hi,
                                "rate={rate} leg2 off={off} {} not strictly intermediate: {}",
                                ids[j],
                                got[j]
                            );
                        }
                    }
                }

                // Continue ordinary processing to exact landing.
                let settle_n = (0.25 * rate) as usize;
                let tail: Vec<f32> = (sample_idx..sample_idx + settle_n)
                    .map(|i| signal(rate, i))
                    .collect();
                proc.process(&[tail]);
                assert_eq!(
                    eq_fields(proc.processor().controls.input_eq[0].settings),
                    target2,
                    "rate={rate} os={os} did not land exactly on target2"
                );
            }
        }
    }

    #[test]
    fn input_eq_smoothing_reaches_exact_endpoints() {
        for &rate in &EQ_RATES {
            let a = approach(rate as f32, 0.006);
            let max_samples = rate as usize; // <= 1 second

            // Move every continuous EQ setting in both directions including exact Off / zero endpoints.
            let sweeps = [
                (
                    eq_params(true, InEqType::Peaking, [20., 0.1, 12., 1000., 1000., 10.]),
                    eq_params(true, InEqType::Peaking, [20_000., 4., 0., 20., 20_000., 0.]),
                ),
                (
                    eq_params(
                        true,
                        InEqType::Peaking,
                        [20_000., 4., -12., 20., 20_000., -10.],
                    ),
                    eq_params(true, InEqType::Peaking, [20., 0.1, 0., 1000., 1000., 0.]),
                ),
                (
                    eq_params(
                        false,
                        InEqType::Peaking,
                        [1000., 0.707, 0., 20., 20_000., 0.],
                    ),
                    eq_params(
                        true,
                        InEqType::Peaking,
                        [1000., 0.707, 0., 20., 20_000., 0.],
                    ),
                ),
                (
                    eq_params(
                        true,
                        InEqType::Peaking,
                        [1000., 0.707, 0., 20., 20_000., 0.],
                    ),
                    eq_params(
                        false,
                        InEqType::Peaking,
                        [1000., 0.707, 0., 20., 20_000., 0.],
                    ),
                ),
            ];
            for (from_p, to_p) in sweeps {
                let mut cur = Controls::from(&from_p);
                let target = Controls::from(&to_p);
                for _ in 0..max_samples {
                    cur.slide(&target, a);
                    if cur.input_eq[0].settings == target.input_eq[0].settings
                        && cur.input_eq[0].mix == target.input_eq[0].mix
                    {
                        break;
                    }
                }
                assert_eq!(
                    cur.input_eq[0].settings, target.input_eq[0].settings,
                    "rate={rate}: settings did not reach exact endpoint"
                );
                assert_eq!(
                    cur.input_eq[0].mix, target.input_eq[0].mix,
                    "rate={rate}: mix did not reach exact endpoint"
                );
            }
        }
    }

    #[test]
    fn type_changes_only_at_a_neutral_refresh() {
        let rate = 48000.;
        let make_block = |start: usize, n: usize| -> Vec<f32> {
            (start..start + n).map(|i| signal(rate, i)).collect()
        };

        // 1. Same-type movement through PluginProcessor never fades gain to zero.
        let mut p = soundor::testing::TestProcessor::<PluginProcessor>::new()
            .sample_rate(rate)
            .block_size(4096)
            .parameter("inEq", 1.)
            .parameter("inEqType", 0.)
            .parameter("inEqFreq", 800.)
            .parameter("inEqQ", 1.2)
            .parameter("inEqGain", 6.)
            .build();
        p.process(&[make_block(0, 64)]);
        p.set_parameter("inEqFreq", 1200.);
        p.set_parameter("inEqQ", 2.);
        p.set_parameter("inEqGain", 9.);
        for i in 0..5000 {
            p.process(&[make_block(64 + i, 1)]);
            let g = p.processor().controls.input_eq[0].settings.gain;
            assert!(g >= 6., "same-type move dipped gain to {g}");
        }
        assert_eq!(p.processor().controls.input_eq[0].settings.gain, 9.);

        // 2. Positive & negative gain at every refresh offset through PluginProcessor:
        //    shape swaps only at a scheduled refresh with gain == 0, clearing the band before rising.
        for gain in [8., -8.] {
            for offset in 0..REFRESH {
                let mut p = soundor::testing::TestProcessor::<PluginProcessor>::new()
                    .sample_rate(rate)
                    .block_size(4096)
                    .parameter("inEq", 1.)
                    .parameter("inEqType", 0.)
                    .parameter("inEqFreq", 800.)
                    .parameter("inEqQ", 1.2)
                    .parameter("inEqGain", gain)
                    .build();
                // Align wait to `offset` (initial block of REFRESH + (REFRESH - offset) % REFRESH).
                let pad = if offset == 0 {
                    REFRESH as usize
                } else {
                    (2 * REFRESH - offset) as usize
                };
                p.process(&[make_block(0, pad)]);
                assert_eq!(p.processor().wait, offset);

                p.set_parameter("inEqType", 1.);
                let mut saw_zero_refresh_with_new_kind = false;
                for k in 0..20_000 {
                    let was_refresh = p.processor().wait == 0;
                    p.process(&[make_block(pad + k, 1)]);
                    let eq = p.processor().controls.input_eq[0].settings;
                    if eq.kind == BandKind::LowShelf && !saw_zero_refresh_with_new_kind {
                        assert!(
                            was_refresh,
                            "gain={gain} offset={offset}: switched shape off refresh boundary"
                        );
                        assert_eq!(
                            eq.gain, 0.,
                            "gain={gain} offset={offset}: switched shape with nonzero gain {}",
                            eq.gain
                        );
                        saw_zero_refresh_with_new_kind = true;
                    }
                    if saw_zero_refresh_with_new_kind && eq.gain == gain {
                        break;
                    }
                }
                assert!(
                    saw_zero_refresh_with_new_kind,
                    "gain={gain} offset={offset}: never switched at neutral refresh"
                );
                assert_eq!(
                    p.processor().controls.input_eq[0].settings.kind,
                    BandKind::LowShelf
                );
                assert_eq!(p.processor().controls.input_eq[0].settings.gain, gain);
            }
        }

        // 3. Zero-gain change waits for the refresh boundary, then rises on the next sample.
        let mut p = soundor::testing::TestProcessor::<PluginProcessor>::new()
            .sample_rate(rate)
            .block_size(4096)
            .parameter("inEq", 1.)
            .parameter("inEqType", 0.)
            .parameter("inEqFreq", 800.)
            .parameter("inEqQ", 1.2)
            .parameter("inEqGain", 0.)
            .build();
        // Advance 11 samples past a refresh -> wait == 5.
        p.process(&[make_block(0, (REFRESH + 11) as usize)]);
        assert_eq!(p.processor().wait, 5);
        p.set_parameter("inEqType", 2.);
        p.set_parameter("inEqGain", 7.);
        for k in 0..5 {
            p.process(&[make_block(27 + k, 1)]);
            assert_eq!(
                p.processor().controls.input_eq[0].settings.kind,
                BandKind::Peaking
            );
            assert_eq!(p.processor().controls.input_eq[0].settings.gain, 0.);
        }
        // Sample at wait == 0 switches shape at gain == 0; next sample begins rising.
        p.process(&[make_block(32, 1)]);
        assert_eq!(
            p.processor().controls.input_eq[0].settings.kind,
            BandKind::HighShelf
        );
        assert_eq!(p.processor().controls.input_eq[0].settings.gain, 0.);
        p.process(&[make_block(33, 1)]);
        assert!(p.processor().controls.input_eq[0].settings.gain > 0.);

        // 4. Cancellation mid-fade returns directly to original shape without hitting zero.
        let mut p = soundor::testing::TestProcessor::<PluginProcessor>::new()
            .sample_rate(rate)
            .block_size(4096)
            .parameter("inEq", 1.)
            .parameter("inEqType", 0.)
            .parameter("inEqFreq", 800.)
            .parameter("inEqQ", 1.2)
            .parameter("inEqGain", 9.)
            .build();
        p.process(&[make_block(0, 64)]);
        p.set_parameter("inEqType", 1.);
        p.process(&[make_block(64, 100)]);
        let mid_gain = p.processor().controls.input_eq[0].settings.gain;
        assert!(mid_gain > 0. && mid_gain < 9.);
        p.set_parameter("inEqType", 0.);
        for k in 0..5000 {
            p.process(&[make_block(164 + k, 1)]);
            assert!(p.processor().controls.input_eq[0].settings.gain >= mid_gain);
        }
        assert_eq!(
            p.processor().controls.input_eq[0].settings.kind,
            BandKind::Peaking
        );
        assert_eq!(p.processor().controls.input_eq[0].settings.gain, 9.);

        // 5. Retargeting mid-fade (Peaking -> LowShelf -> HighShelf) and changing target gain
        //    supersedes LowShelf and lands on HighShelf with the new gain.
        let mut p = soundor::testing::TestProcessor::<PluginProcessor>::new()
            .sample_rate(rate)
            .block_size(4096)
            .parameter("inEq", 1.)
            .parameter("inEqType", 0.)
            .parameter("inEqFreq", 800.)
            .parameter("inEqQ", 1.2)
            .parameter("inEqGain", 9.)
            .build();
        p.process(&[make_block(0, 64)]);
        p.set_parameter("inEqType", 1.);
        p.process(&[make_block(64, 100)]);
        p.set_parameter("inEqType", 2.);
        p.set_parameter("inEqGain", -5.);
        let mut switched = false;
        for k in 0..20_000 {
            let was_refresh = p.processor().wait == 0;
            p.process(&[make_block(164 + k, 1)]);
            let eq = p.processor().controls.input_eq[0].settings;
            if eq.kind == BandKind::HighShelf && !switched {
                assert!(was_refresh);
                assert_eq!(eq.gain, 0.);
                switched = true;
            }
            assert_ne!(
                eq.kind,
                BandKind::LowShelf,
                "superseded shape must not activate"
            );
            if switched && eq.gain == -5. {
                break;
            }
        }
        assert!(switched);
        assert_eq!(
            p.processor().controls.input_eq[0].settings.kind,
            BandKind::HighShelf
        );
        assert_eq!(p.processor().controls.input_eq[0].settings.gain, -5.);
    }

    /// Independent single-voice amp pipeline shared by the placement, switch-fade
    /// and wake tests. Never calls `Amp::tick` or `Amp::refresh`: the caller owns
    /// the `InputEq` settings and wet/dry mix trajectory.
    struct RefVoice {
        oversample: usize,
        images: [Filter; 3],
        input_eq: InputEq,
        preamp: Preamp,
        graphic: Graphic,
        anti_alias: [Filter; 3],
        dc_block: Filter,
        cabinet: Cabinet,
        tail: LeadTail,
        previous: f32,
        level: f32,
        attack: f32,
        release: f32,
    }

    impl RefVoice {
        fn new(rate: f32, other: bool, oversample: usize, controls: &Controls) -> Self {
            let fast = rate * oversample as f32;
            let anti_alias = [0.51764, std::f64::consts::FRAC_1_SQRT_2, 1.93185]
                .map(|q| Filter::new(fast, (f64::from(rate) * 0.35).min(16500.), q, Low));
            let mut input_eq = InputEq::default();
            input_eq.prepare(f64::from(fast));
            let mut preamp = Preamp::default();
            preamp.prepare(f64::from(fast), other, controls.knobs);
            preamp.reset();
            preamp.set(controls.knobs);
            preamp.flush();
            let mut graphic = Graphic::default();
            graphic.prepare(f64::from(fast));
            graphic.set(controls.sliders);
            let mut cabinet = Cabinet::default();
            cabinet.prepare(rate, other, if other { 1.016 } else { 1. });
            let mut tail = LeadTail::default();
            tail.prepare(rate);
            Self {
                oversample,
                images: anti_alias,
                input_eq,
                preamp,
                graphic,
                anti_alias,
                dc_block: Filter::new(rate, 25., std::f64::consts::FRAC_1_SQRT_2, High),
                cabinet,
                tail,
                previous: 0.,
                level: 0.,
                attack: approach(rate, 0.002),
                release: approach(rate, 0.085),
            }
        }

        fn reset(&mut self) {
            self.input_eq.reset();
            self.preamp.reset();
            self.graphic.reset();
            for f in self
                .images
                .iter_mut()
                .chain(&mut self.anti_alias)
                .chain([&mut self.dc_block])
            {
                f.clear();
            }
            self.previous = 0.;
            self.level = 0.;
            self.cabinet.reset();
            self.tail.reset();
        }

        fn set_eq(&mut self, settings: EqSettings) {
            self.input_eq.set(settings);
        }

        fn rest_eq(&mut self) {
            self.input_eq.rest();
        }

        fn tick(&mut self, sample: f32, controls: &Controls, send: f32, mix: f64) -> f32 {
            let step = (sample - self.previous) / self.oversample as f32;
            let eq = f64::from(controls.eq);
            let mut y = 0_f32;
            for k in 1..=self.oversample {
                let x = cascade(&mut self.images, self.previous + step * k as f32);
                let volts = f64::from(x * INPUT_VOLTS);
                let grid = if mix == 0. {
                    volts
                } else {
                    let wet = self.input_eq.tick(volts);
                    if mix == 1. {
                        wet
                    } else {
                        volts + mix * (wet - volts)
                    }
                };
                let v = self.preamp.tick(grid);
                let v = v + eq * (self.graphic.tick(v) - v);
                y = cascade(&mut self.anti_alias, v as f32);
            }
            self.previous = sample;
            let y = y * send;
            let direct = self.dc_block.tick(y) * DIRECT;
            let y = crossfade(direct, self.cabinet.tick(y), controls.cab);
            let delta = y * y - self.level;
            self.level += delta
                * if delta > 0. {
                    self.attack
                } else {
                    self.release
                };
            if self.level < 1e-25 {
                self.level = 0.;
            }
            let y = y / (1. + 10. * self.level).sqrt() / send;
            let k = controls.knobs;
            self.tail
                .tick(sample, y, k.lead * (2. * k.lead_drive - 1.).max(0.))
        }
    }

    /// Independent two-voice reference processor built on `RefVoice`, using
    /// caller-supplied literal `EqSettings` and never calling
    /// `PluginProcessor::frame`, `Amp::tick` or `Amp::refresh`.
    struct RefChain {
        gate: Gate,
        extra: SecondTake,
        voices: [RefVoice; 2],
        controls: Controls,
        send: f32,
        alpha: f32,
        eq_mix: f64,
        double: f32,
        voice1_resting: bool,
    }

    impl RefChain {
        fn new(rate: f64, base_params: &Parameters, initial_eq: Option<EqSettings>) -> Self {
            let controls = Controls::from(base_params);
            let oversample = factor(base_params.oversampling);
            let voiced = Knobs {
                master: VOICED_MASTERS[0],
                lead_master: VOICED_MASTERS[1],
                lead: 1.,
                ..Knobs::default()
            }
            .passed();
            let send = (voiced / controls.knobs.passed()) as f32;
            let mut gate = Gate::default();
            gate.prepare(rate as f32);
            gate.reset();
            let mut extra = SecondTake::default();
            extra.prepare(rate as f32, controls.spread);
            extra.reset(controls.spread);
            let mut voices = [
                RefVoice::new(rate as f32, false, oversample, &controls),
                RefVoice::new(rate as f32, true, oversample, &controls),
            ];
            let voice1_resting = controls.double == 0.;
            if let Some(eq) = initial_eq {
                voices[0].set_eq(eq);
                if !voice1_resting {
                    voices[1].set_eq(eq);
                }
            }
            assert_eq!(
                controls.input_eq[0].settings, controls.input_eq[1].settings,
                "RefChain requires equal paired EQ settings"
            );
            assert_eq!(
                controls.input_eq[0].mix, controls.input_eq[1].mix,
                "RefChain requires equal paired EQ mixes"
            );
            Self {
                gate,
                extra,
                voices,
                controls,
                send,
                alpha: approach(rate as f32, 0.006),
                eq_mix: controls.input_eq[0].mix,
                double: controls.double,
                voice1_resting,
            }
        }

        fn tick_sample(
            &mut self,
            sample: f32,
            eq_mix: f64,
            double: f32,
            wake_eq: EqSettings,
        ) -> [f32; 2] {
            let guitar = self
                .gate
                .tick(sample * self.controls.input, self.controls.threshold);
            if eq_mix == 0. {
                self.voices[0].rest_eq();
            } else if self.voices[0].input_eq.is_resting() {
                self.voices[0].set_eq(wake_eq);
            }
            let one = self.voices[0].tick(guitar, &self.controls, self.send, eq_mix);
            let other = self.extra.tick(guitar, self.controls.spread);
            let two = if double > 0. {
                if self.voice1_resting {
                    self.voice1_resting = false;
                    self.voices[1].reset();
                    if eq_mix > 0. {
                        self.voices[1].set_eq(wake_eq);
                    }
                } else if eq_mix == 0. {
                    self.voices[1].rest_eq();
                } else if self.voices[1].input_eq.is_resting() {
                    self.voices[1].set_eq(wake_eq);
                }
                self.voices[1].tick(other, &self.controls, self.send, eq_mix)
            } else {
                if !self.voice1_resting {
                    self.voice1_resting = true;
                    self.voices[1].rest_eq();
                }
                0.
            };
            let l = protect(one * self.controls.output);
            let r = protect(
                crossfade(one, two, double) / (1. - 2. * double * (1. - double)).sqrt()
                    * self.controls.output,
            );
            [l, r]
        }

        fn process(
            &mut self,
            samples: &[f32],
            target_eq_mix: f64,
            target_double: f32,
            wake_eq: EqSettings,
        ) -> [Vec<f32>; 2] {
            let mut out = [
                Vec::with_capacity(samples.len()),
                Vec::with_capacity(samples.len()),
            ];
            for &sample in samples {
                if self.eq_mix == 0. {
                    if target_eq_mix > 0. {
                        let d = target_eq_mix - self.eq_mix;
                        self.eq_mix = if d.abs() < 1e-5 * target_eq_mix.abs().max(1.) {
                            target_eq_mix
                        } else {
                            self.eq_mix + f64::from(self.alpha) * d
                        };
                    }
                } else {
                    let d = target_eq_mix - self.eq_mix;
                    self.eq_mix = if d.abs() < 1e-5 * target_eq_mix.abs().max(1.) {
                        target_eq_mix
                    } else {
                        self.eq_mix + f64::from(self.alpha) * d
                    };
                }
                let dd = target_double - self.double;
                self.double = if dd.abs() < 1e-5 * target_double.abs().max(1.) {
                    target_double
                } else {
                    self.double + self.alpha * dd
                };
                let [l, r] = self.tick_sample(sample, self.eq_mix, self.double, wake_eq);
                out[0].push(l);
                out[1].push(r);
            }
            out
        }
    }

    #[test]
    fn input_eq_switch_fades_in_both_directions() {
        // Drive the actual PluginProcessor / Amp::tick through enable (at a non-refresh offset),
        // mid-fade-in reversal, mid-fade-out reversal, and full fade-out to rest, comparing every
        // sample against the shared independent reference pipeline using an independent 6 ms mix
        // trajectory.
        let rate = 48000_f64;
        let alpha = 1. - (-1. / (0.006 * rate)).exp();
        const ACTIVE_SETTINGS: EqSettings = EqSettings {
            kind: BandKind::Peaking,
            frequency: 800.,
            q: 1.6,
            gain: 9.,
            low_cut: 260.,
            high_cut: 5000.,
            definition: 5.,
        };

        let base_params = Parameters {
            double: false,
            gate: -90.,
            cab: false,
            eq: Eq::Out,
            lead: false,
            volume: 3.,
            master: 4.,
            output: 0.,
            in_eq: false,
            ..Default::default()
        };

        let mut p = soundor::testing::TestProcessor::<PluginProcessor>::new()
            .sample_rate(rate)
            .block_size(4096)
            .parameter("double", 0.)
            .parameter("gate", -90.)
            .parameter("cab", 0.)
            .parameter("eq", 1.) // graphic EQ Out
            .parameter("lead", 0.) // Rhythm clean so output tracks input EQ mix cleanly
            .parameter("volume", 3.)
            .parameter("master", 4.)
            .parameter("output", 0.)
            .parameter("inEq", 0.)
            .parameter("inEqType", 0.)
            .parameter("inEqFreq", ACTIVE_SETTINGS.frequency)
            .parameter("inEqQ", ACTIVE_SETTINGS.q)
            .parameter("inEqGain", ACTIVE_SETTINGS.gain)
            .parameter("inLowCut", ACTIVE_SETTINGS.low_cut)
            .parameter("inHighCut", ACTIVE_SETTINGS.high_cut)
            .parameter("definition", ACTIVE_SETTINGS.definition)
            .build();

        let mut ref_chain = RefChain::new(rate, &base_params, None);

        // Warm up 16 samples (1 full refresh) + 7 samples so the enable happens off-refresh.
        let warm_n = (REFRESH + 7) as usize;
        let warm: Vec<f32> = (0..warm_n).map(|i| 0.1 * signal(rate, i)).collect();
        let warm_out = p.process(&[&warm]);
        assert_ne!(p.processor().wait, 0, "must enable at a non-refresh sample");
        assert!(p.processor().amps[0].input_eq.is_resting());

        for (i, &s) in warm.iter().enumerate() {
            let [exp, _] = ref_chain.tick_sample(s, 0., 0., ACTIVE_SETTINGS);
            assert_eq!(warm_out[0][i], exp, "warmup mismatch at {i}");
        }

        let step_mix = |m: &mut f64, to: f64| {
            let d = to - *m;
            *m = if d.abs() < 1e-5 * to.abs().max(1.) {
                to
            } else {
                *m + alpha * d
            };
        };

        let mut ref_mix = 0.0_f64;
        let mut sample_idx = warm_n;
        let stages: &[(&str, f64, usize)] = &[
            // 1. Enable at non-refresh sample, partial fade-in (~2.5 ms).
            ("enable_partial", 1., 120),
            // 2. Reverse to Off mid-fade-in (mix stays positive -> no history clear).
            ("reverse_to_off", 0., 80),
            // 3. Reverse back to On and settle to 1.0.
            ("reverse_to_on_settle", 1., 4500),
            // 4. Disable partially (~2.5 ms).
            ("disable_partial", 0., 120),
            // 5. Reverse back to On mid-fade-out and settle to 1.0.
            ("reverse_from_disable_to_on", 1., 4500),
            // 6. Full fade-out to exact 0.0 (enters rest with +1 clear).
            ("disable_full", 0., 4500),
        ];

        let mut clears_after_enable = 0usize;
        for &(stage_name, to_mix, frames) in stages {
            p.set_parameter("inEq", to_mix);
            let block: Vec<f32> = (sample_idx..sample_idx + frames)
                .map(|i| 0.1 * signal(rate, i))
                .collect();
            let got = p.process(&[&block]);
            sample_idx += frames;
            let mut max_err = 0_f32;
            for (k, &s) in block.iter().enumerate() {
                step_mix(&mut ref_mix, to_mix);
                let [exp, _] = ref_chain.tick_sample(s, ref_mix, 0., ACTIVE_SETTINGS);
                let err = (got[0][k] - exp).abs();
                max_err = max_err.max(err);
                assert!(
                    err < 1e-4,
                    "stage {stage_name} k={k}: got={} expected={} err={err} ref_mix={ref_mix}",
                    got[0][k],
                    exp
                );
            }
            match stage_name {
                "enable_partial" => {
                    assert!(p.processor().controls.input_eq[0].mix > 0.1);
                    assert!(p.processor().controls.input_eq[0].mix < 0.9);
                    clears_after_enable = p.processor().amps[0].input_eq.work().history_clears;
                }
                "reverse_to_off" | "disable_partial" => {
                    assert!(p.processor().controls.input_eq[0].mix > 0.05);
                    assert_eq!(
                        p.processor().amps[0].input_eq.work().history_clears,
                        clears_after_enable,
                        "{stage_name} must not clear a live filter"
                    );
                }
                "reverse_to_on_settle" | "reverse_from_disable_to_on" => {
                    assert_eq!(p.processor().controls.input_eq[0].mix, 1.);
                    assert_eq!(
                        p.processor().amps[0].input_eq.work().history_clears,
                        clears_after_enable
                    );
                }
                "disable_full" => {
                    assert_eq!(p.processor().controls.input_eq[0].mix, 0.);
                    assert!(p.processor().amps[0].input_eq.is_resting());
                    assert_eq!(
                        p.processor().amps[0].input_eq.work().history_clears,
                        clears_after_enable + 1
                    );
                }
                _ => unreachable!(),
            }
            assert!(max_err < 1e-4);
        }
    }

    #[test]
    fn a_resting_input_eq_computes_nothing_and_restarts_clean() {
        let rate = 48000.;
        let make_block = |start: usize, n: usize| -> Vec<f32> {
            (start..start + n).map(|i| signal(rate, i)).collect()
        };
        // Literal settings written directly in the test (never read back from the
        // processor or from Controls): every field changes while resting so stale
        // settings on wake are immediately visible.
        const BEFORE_REST: EqSettings = EqSettings {
            kind: BandKind::Peaking,
            frequency: 1000.,
            q: 1.0,
            gain: 6.,
            low_cut: 80.,
            high_cut: 9000.,
            definition: -3.,
        };
        const WAKE_SETTINGS: EqSettings = EqSettings {
            kind: BandKind::LowShelf,
            frequency: 300.,
            q: 1.5,
            gain: 9.,
            low_cut: 120.,
            high_cut: 6000.,
            definition: 4.,
        };
        let wake_edits = [
            ("inEqType", "rightInEqType", 1.),
            ("inEqFreq", "rightInEqFreq", WAKE_SETTINGS.frequency),
            ("inEqQ", "rightInEqQ", WAKE_SETTINGS.q),
            ("inEqGain", "rightInEqGain", WAKE_SETTINGS.gain),
            ("inLowCut", "rightInLowCut", WAKE_SETTINGS.low_cut),
            ("inHighCut", "rightInHighCut", WAKE_SETTINGS.high_cut),
            ("definition", "rightDefinition", WAKE_SETTINGS.definition),
        ];

        let base_params = Parameters {
            double: true,
            in_eq: true,
            right_in_eq: true,
            ..Default::default()
        };

        let build_active = || {
            soundor::testing::TestProcessor::<PluginProcessor>::new()
                .sample_rate(rate)
                .block_size(4096)
                .parameter("double", 1.)
                .parameter("inEq", 1.)
                .parameter("inEqType", 0.)
                .parameter("inEqFreq", BEFORE_REST.frequency)
                .parameter("inEqQ", BEFORE_REST.q)
                .parameter("inEqGain", BEFORE_REST.gain)
                .parameter("inLowCut", BEFORE_REST.low_cut)
                .parameter("inHighCut", BEFORE_REST.high_cut)
                .parameter("definition", BEFORE_REST.definition)
                .parameter("rightInEq", 1.)
                .parameter("rightInEqType", 0.)
                .parameter("rightInEqFreq", BEFORE_REST.frequency)
                .parameter("rightInEqQ", BEFORE_REST.q)
                .parameter("rightInEqGain", BEFORE_REST.gain)
                .parameter("rightInLowCut", BEFORE_REST.low_cut)
                .parameter("rightInHighCut", BEFORE_REST.high_cut)
                .parameter("rightDefinition", BEFORE_REST.definition)
                .build()
        };

        // === Case A: Both voices active at global disable, then wake at both refresh ===
        // === and non-refresh offsets, verified against literals and independent RefChain ===
        for at_refresh in [true, false] {
            let mut p = build_active();
            let mut ref_chain = RefChain::new(rate, &base_params, Some(BEFORE_REST));

            let mut pos = 0usize;
            let b0 = make_block(pos, 1024);
            let got0 = p.process(&[&b0]);
            let ref0 = ref_chain.process(&b0, 1., 1., BEFORE_REST);
            pos += 1024;
            assert_eq!(got0[0], ref0[0], "Case A warmup ch0");
            assert_eq!(got0[1], ref0[1], "Case A warmup ch1");
            for v in 0..2 {
                assert_eq!(
                    p.processor().amps[v].input_eq.sections_have_history(),
                    [true; 4],
                    "Case A voice {v}: all four EQ sections must hold nonzero history before disable"
                );
                assert!(p.processor().amps[v].input_eq.work().ticks > 0);
                assert_eq!(p.processor().amps[v].input_eq.applied(), Some(BEFORE_REST));
            }

            let before_disable = [
                p.processor().amps[0].input_eq.work(),
                p.processor().amps[1].input_eq.work(),
            ];
            p.set_parameter("inEq", 0.);
            p.set_parameter("rightInEq", 0.);
            // Process 100 samples: intermediate positive mix; both voices tick, neither clears.
            let b1 = make_block(pos, 100);
            p.process(&[&b1]);
            ref_chain.process(&b1, 0., 1., BEFORE_REST);
            pos += 100;
            assert!(p.processor().controls.input_eq[0].mix > 0.);
            assert!(p.processor().controls.input_eq[1].mix > 0.);
            for (v, &prev) in before_disable.iter().enumerate() {
                let w = p.processor().amps[v].input_eq.work();
                assert!(w.ticks > prev.ticks, "voice {v} must tick during fade");
                assert_eq!(
                    w.history_clears, prev.history_clears,
                    "voice {v} cleared prematurely"
                );
            }

            // Process sample by sample until mix reaches exact 0.
            let mut landed = false;
            for _ in 0..10_000 {
                let b = make_block(pos, 1);
                p.process(&[&b]);
                ref_chain.process(&b, 0., 1., BEFORE_REST);
                pos += 1;
                if p.processor().controls.input_eq[0].mix == 0.
                    && p.processor().controls.input_eq[1].mix == 0.
                {
                    landed = true;
                    break;
                }
            }
            assert!(landed, "mix never reached exact zero");
            assert_eq!(ref_chain.eq_mix, 0.);
            let at_rest = [
                p.processor().amps[0].input_eq.work(),
                p.processor().amps[1].input_eq.work(),
            ];
            for v in 0..2 {
                assert_eq!(
                    at_rest[v].history_clears,
                    before_disable[v].history_clears + 1,
                    "voice {v} must clear exactly once on entering rest"
                );
                assert!(
                    p.processor().amps[v].input_eq.histories_are_zero(),
                    "voice {v} history not zero at rest"
                );
                assert_eq!(p.processor().amps[v].input_eq.applied(), None);
            }

            // Sustained nonzero input and edits to all seven controls while disabled:
            // zero additional clears, ticks or designs, and histories stay zero.
            for &(l_id, r_id, val) in &wake_edits {
                p.set_parameter(l_id, val);
                p.set_parameter(r_id, val);
                let b = make_block(pos, 128);
                p.process(&[&b]);
                ref_chain.process(&b, 0., 1., WAKE_SETTINGS);
                pos += 128;
            }
            // Align either directly on a refresh boundary (wait == 0) or 5 samples past it.
            let align = if at_refresh {
                p.processor().wait as usize
            } else {
                (p.processor().wait as usize) + 5
            };
            if align > 0 {
                let b_align = make_block(pos, align);
                p.process(&[&b_align]);
                ref_chain.process(&b_align, 0., 1., WAKE_SETTINGS);
                pos += align;
            }
            assert_eq!(p.processor().wait == 0, at_refresh);
            for (v, &rest_work) in at_rest.iter().enumerate() {
                assert_eq!(
                    p.processor().amps[v].input_eq.work(),
                    rest_work,
                    "voice {v} did work while resting (at_refresh={at_refresh})"
                );
                assert!(p.processor().amps[v].input_eq.histories_are_zero());
                assert_eq!(p.processor().amps[v].input_eq.applied(), None);
            }

            // Wake both voices: on the very first wet sample, applied settings must equal
            // the literal WAKE_SETTINGS and audio must match the independent RefChain
            // through the entire fade.
            p.set_parameter("inEq", 1.);
            p.set_parameter("rightInEq", 1.);
            let first = make_block(pos, 1);
            let got_first = p.process(&[&first]);
            let ref_first = ref_chain.process(&first, 1., 1., WAKE_SETTINGS);
            pos += 1;
            assert!(p.processor().controls.input_eq[0].mix > 0.);
            assert!(p.processor().controls.input_eq[1].mix > 0.);
            for v in 0..2 {
                assert_eq!(
                    p.processor().amps[v].input_eq.applied(),
                    Some(WAKE_SETTINGS),
                    "Case A voice {v} first wet sample applied settings (at_refresh={at_refresh})"
                );
            }
            assert_eq!(
                got_first[0], ref_first[0],
                "Case A voice 0 first wet sample audio (at_refresh={at_refresh})"
            );
            assert_eq!(
                got_first[1], ref_first[1],
                "Case A voice 1 first wet sample audio (at_refresh={at_refresh})"
            );

            let wake_rest = make_block(pos, 4095);
            let got_wake = p.process(&[&wake_rest]);
            let ref_wake = ref_chain.process(&wake_rest, 1., 1., WAKE_SETTINGS);
            pos += 4095;
            assert_eq!(p.processor().controls.input_eq[0].mix, 1.);
            assert_eq!(p.processor().controls.input_eq[1].mix, 1.);
            assert_eq!(ref_chain.eq_mix, 1.);
            assert_eq!(
                got_wake[0], ref_wake[0],
                "Case A voice 0 wake differed from independent RefChain across fade (at_refresh={at_refresh})"
            );
            assert_eq!(
                got_wake[1], ref_wake[1],
                "Case A voice 1 wake differed from independent RefChain across fade (at_refresh={at_refresh})"
            );
            for (v, &rest_work) in at_rest.iter().enumerate() {
                assert!(!p.processor().amps[v].input_eq.is_resting());
                assert!(p.processor().amps[v].input_eq.work().ticks > rest_work.ticks);
            }

            // Disable again and require +1 clear per voice.
            if !at_refresh {
                let before_second_disable = [
                    p.processor().amps[0].input_eq.work(),
                    p.processor().amps[1].input_eq.work(),
                ];
                p.set_parameter("inEq", 0.);
                p.set_parameter("rightInEq", 0.);
                p.process(&[make_block(pos, 6000)]);
                assert_eq!(p.processor().controls.input_eq[0].mix, 0.);
                assert_eq!(p.processor().controls.input_eq[1].mix, 0.);
                for (v, &prev) in before_second_disable.iter().enumerate() {
                    assert_eq!(
                        p.processor().amps[v].input_eq.work().history_clears,
                        prev.history_clears + 1,
                        "voice {v} second disable clear count"
                    );
                    assert!(p.processor().amps[v].input_eq.histories_are_zero());
                }
            }
        }

        // === Case B: Double rests before global disable, then voice 0 global wake and ===
        // === voice 1 Double wake, each at both refresh and non-refresh offsets ===
        for at_refresh in [true, false] {
            let mut p = build_active();
            let mut ref_chain = RefChain::new(rate, &base_params, Some(BEFORE_REST));
            let mut pos = 0usize;
            let b0 = make_block(pos, 1024);
            p.process(&[&b0]);
            ref_chain.process(&b0, 1., 1., BEFORE_REST);
            pos += 1024;
            for v in 0..2 {
                assert_eq!(
                    p.processor().amps[v].input_eq.sections_have_history(),
                    [true; 4],
                    "Case B voice {v}: all four EQ sections must hold nonzero history before rest"
                );
            }
            let before_double_off = [
                p.processor().amps[0].input_eq.work(),
                p.processor().amps[1].input_eq.work(),
            ];

            // Switch Double Off while EQ stays On.
            p.set_parameter("double", 0.);
            let b_doff = make_block(pos, 6000);
            p.process(&[&b_doff]);
            ref_chain.process(&b_doff, 1., 0., BEFORE_REST);
            pos += 6000;
            assert!(p.processor().resting);
            let after_double_off = [
                p.processor().amps[0].input_eq.work(),
                p.processor().amps[1].input_eq.work(),
            ];
            assert_eq!(
                after_double_off[0].history_clears, before_double_off[0].history_clears,
                "voice 0 must not clear when Double turns off"
            );
            assert_eq!(
                after_double_off[1].history_clears,
                before_double_off[1].history_clears + 1,
                "voice 1 must clear exactly once when Double rests"
            );
            assert!(p.processor().amps[1].input_eq.histories_are_zero());
            assert_eq!(p.processor().amps[1].input_eq.applied(), None);

            // Voice 0 keeps running while voice 1's counts stay fixed.
            let b_v0 = make_block(pos, 512);
            p.process(&[&b_v0]);
            ref_chain.process(&b_v0, 1., 0., BEFORE_REST);
            pos += 512;
            assert!(p.processor().amps[0].input_eq.work().ticks > after_double_off[0].ticks);
            assert_eq!(p.processor().amps[1].input_eq.work(), after_double_off[1]);

            // Now globally disable Input EQ: voice 0 adds +1 clear, voice 1 adds 0.
            let before_global_off = [
                p.processor().amps[0].input_eq.work(),
                p.processor().amps[1].input_eq.work(),
            ];
            p.set_parameter("inEq", 0.);
            p.set_parameter("rightInEq", 0.);
            let b_goff = make_block(pos, 6000);
            p.process(&[&b_goff]);
            ref_chain.process(&b_goff, 0., 0., BEFORE_REST);
            pos += 6000;
            let after_global_off = [
                p.processor().amps[0].input_eq.work(),
                p.processor().amps[1].input_eq.work(),
            ];
            assert_eq!(
                after_global_off[0].history_clears,
                before_global_off[0].history_clears + 1
            );
            assert_eq!(
                after_global_off[1].history_clears,
                before_global_off[1].history_clears
            );
            assert!(p.processor().amps[0].input_eq.histories_are_zero());
            assert!(p.processor().amps[1].input_eq.histories_are_zero());
            assert_eq!(p.processor().amps[0].input_eq.applied(), None);
            assert_eq!(p.processor().amps[1].input_eq.applied(), None);

            // Change all seven EQ controls while both voices rest: zero work added.
            for &(l_id, r_id, val) in &wake_edits {
                p.set_parameter(l_id, val);
                p.set_parameter(r_id, val);
                let b_edit = make_block(pos, 128);
                p.process(&[&b_edit]);
                ref_chain.process(&b_edit, 0., 0., WAKE_SETTINGS);
                pos += 128;
            }
            let align0 = if at_refresh {
                p.processor().wait as usize
            } else {
                (p.processor().wait as usize) + 5
            };
            if align0 > 0 {
                let b_pad0 = make_block(pos, align0);
                p.process(&[&b_pad0]);
                ref_chain.process(&b_pad0, 0., 0., WAKE_SETTINGS);
                pos += align0;
            }
            assert_eq!(p.processor().wait == 0, at_refresh);
            assert_eq!(p.processor().amps[0].input_eq.work(), after_global_off[0]);
            assert_eq!(p.processor().amps[1].input_eq.work(), after_global_off[1]);

            // Re-enable EQ with Double still Off: voice 0 wakes with literal WAKE_SETTINGS
            // and matches independent RefChain from the first wet sample across the fade;
            // voice 1 stays asleep.
            p.set_parameter("inEq", 1.);
            p.set_parameter("rightInEq", 1.);
            let b_wake0_first = make_block(pos, 1);
            let got_wake0_first = p.process(&[&b_wake0_first]);
            let ref_wake0_first = ref_chain.process(&b_wake0_first, 1., 0., WAKE_SETTINGS);
            pos += 1;
            assert!(p.processor().controls.input_eq[0].mix > 0.);
            assert!(p.processor().controls.input_eq[1].mix > 0.);
            assert_eq!(
                p.processor().amps[0].input_eq.applied(),
                Some(WAKE_SETTINGS),
                "Case B voice 0 first wet sample applied settings (at_refresh={at_refresh})"
            );
            assert_eq!(
                p.processor().amps[1].input_eq.applied(),
                None,
                "Case B voice 1 must remain resting during voice 0 wake (at_refresh={at_refresh})"
            );
            assert_eq!(
                got_wake0_first[0], ref_wake0_first[0],
                "Case B voice 0 first wet sample audio (at_refresh={at_refresh})"
            );

            let b_wake0_rest = make_block(pos, 4095);
            let got_wake0_rest = p.process(&[&b_wake0_rest]);
            let ref_wake0_rest = ref_chain.process(&b_wake0_rest, 1., 0., WAKE_SETTINGS);
            pos += 4095;
            assert_eq!(
                got_wake0_rest[0], ref_wake0_rest[0],
                "Case B voice 0 wake differed from independent RefChain across fade (at_refresh={at_refresh})"
            );
            assert!(p.processor().amps[0].input_eq.work().ticks > after_global_off[0].ticks);
            assert_eq!(p.processor().amps[1].input_eq.work(), after_global_off[1]);
            assert_eq!(p.processor().amps[1].input_eq.applied(), None);

            // Wake Double at the chosen refresh offset: voice 1's first wet sample must
            // apply literal WAKE_SETTINGS and match the independent RefChain across the
            // full Double fade-in.
            let align1 = if at_refresh {
                p.processor().wait as usize
            } else {
                (p.processor().wait as usize) + 5
            };
            if align1 > 0 {
                let b_pad1 = make_block(pos, align1);
                p.process(&[&b_pad1]);
                ref_chain.process(&b_pad1, 1., 0., WAKE_SETTINGS);
                pos += align1;
            }
            assert_eq!(p.processor().wait == 0, at_refresh);
            assert_eq!(p.processor().amps[1].input_eq.applied(), None);

            p.set_parameter("double", 1.);
            let b_wake1_first = make_block(pos, 1);
            let got_wake1_first = p.process(&[&b_wake1_first]);
            let ref_wake1_first = ref_chain.process(&b_wake1_first, 1., 1., WAKE_SETTINGS);
            pos += 1;
            assert!(!p.processor().resting);
            assert!(p.processor().controls.double > 0.);
            assert_eq!(
                p.processor().amps[1].input_eq.applied(),
                Some(WAKE_SETTINGS),
                "Case B voice 1 Double wake first wet sample applied settings (at_refresh={at_refresh})"
            );
            assert_eq!(
                got_wake1_first[0], ref_wake1_first[0],
                "Case B voice 0 first Double wake sample (at_refresh={at_refresh})"
            );
            assert_eq!(
                got_wake1_first[1], ref_wake1_first[1],
                "Case B voice 1 first Double wake sample (at_refresh={at_refresh})"
            );

            let b_wake1_rest = make_block(pos, 4095);
            let got_wake1_rest = p.process(&[&b_wake1_rest]);
            let ref_wake1_rest = ref_chain.process(&b_wake1_rest, 1., 1., WAKE_SETTINGS);
            pos += 4095;
            assert_eq!(p.processor().controls.double, 1.);
            assert_eq!(ref_chain.double, 1.);
            assert_eq!(
                got_wake1_rest[0], ref_wake1_rest[0],
                "Case B voice 0 differed during Double wake (at_refresh={at_refresh})"
            );
            assert_eq!(
                got_wake1_rest[1], ref_wake1_rest[1],
                "Case B voice 1 Double wake differed from independent RefChain (at_refresh={at_refresh})"
            );
            let after_double_wake = p.processor().amps[1].input_eq.work();
            assert!(after_double_wake.ticks > after_global_off[1].ticks);

            // Rest Double again and verify +1 clear on voice 1.
            if !at_refresh {
                p.set_parameter("double", 0.);
                p.process(&[make_block(pos, 6000)]);
                assert!(p.processor().resting);
                assert_eq!(
                    p.processor().amps[1].input_eq.work().history_clears,
                    after_double_wake.history_clears + 1
                );
                assert!(p.processor().amps[1].input_eq.histories_are_zero());
            }
        }

        // === Case C: Disabled from preparation ===
        let mut p = soundor::testing::TestProcessor::<PluginProcessor>::new()
            .sample_rate(rate)
            .block_size(4096)
            .parameter("double", 1.)
            .parameter("inEq", 0.)
            .parameter("inEqGain", 9.)
            .parameter("inLowCut", 300.)
            .parameter("rightInEq", 0.)
            .parameter("rightInEqGain", 9.)
            .parameter("rightInLowCut", 300.)
            .build();
        p.process(&[make_block(0, 128)]);
        let baseline = [
            p.processor().amps[0].input_eq.work(),
            p.processor().amps[1].input_eq.work(),
        ];
        for (i, &(l_id, r_id, val)) in [
            ("inEqType", "rightInEqType", 2.),
            ("inEqFreq", "rightInEqFreq", 3000.),
            ("inEqQ", "rightInEqQ", 3.5),
            ("inEqGain", "rightInEqGain", -11.),
            ("inLowCut", "rightInLowCut", 450.),
            ("inHighCut", "rightInHighCut", 3500.),
            ("definition", "rightDefinition", 8.),
        ]
        .iter()
        .enumerate()
        {
            p.set_parameter(l_id, val);
            p.set_parameter(r_id, val);
            p.process(&[make_block(128 + i * 128, 128)]);
        }
        for (v, &base_work) in baseline.iter().enumerate() {
            assert_eq!(
                p.processor().amps[v].input_eq.work(),
                base_work,
                "Case C voice {v} did work while disabled from preparation"
            );
            assert!(p.processor().amps[v].input_eq.histories_are_zero());
        }
    }

    #[test]
    fn active_input_eq_refreshes_only_redesign_changed_sections() {
        let rate = 48000.;
        let make_block = |start: usize, n: usize| -> Vec<f32> {
            (start..start + n).map(|i| signal(rate, i)).collect()
        };

        let mut p = soundor::testing::TestProcessor::<PluginProcessor>::new()
            .sample_rate(rate)
            .block_size(4096)
            .parameter("double", 1.)
            .parameter("inEq", 1.)
            .parameter("inEqType", 0.)
            .parameter("inEqFreq", 800.)
            .parameter("inEqQ", 1.5)
            .parameter("inEqGain", 6.)
            .parameter("inLowCut", 200.)
            .parameter("inHighCut", 6000.)
            .parameter("definition", 4.)
            .parameter("rightInEq", 1.)
            .parameter("rightInEqType", 0.)
            .parameter("rightInEqFreq", 800.)
            .parameter("rightInEqQ", 1.5)
            .parameter("rightInEqGain", 6.)
            .parameter("rightInLowCut", 200.)
            .parameter("rightInHighCut", 6000.)
            .parameter("rightDefinition", 4.)
            .build();

        let mut pos = 0usize;
        // Finish initial preparation, wake and smoothing (exact multiple of REFRESH so next sample refreshes).
        p.process(&[make_block(pos, 1024)]);
        pos += 1024;
        assert_eq!(p.processor().wait, 0);

        // 1. Unchanged controls across 6 scheduled refreshes: 0 designs while ticks advance.
        let before = [
            p.processor().amps[0].input_eq.work(),
            p.processor().amps[1].input_eq.work(),
        ];
        p.process(&[make_block(pos, (REFRESH * 6) as usize)]);
        pos += (REFRESH * 6) as usize;
        for (v, &prev) in before.iter().enumerate() {
            let after = p.processor().amps[v].input_eq.work();
            assert_eq!(
                design_diff(after, prev),
                [0, 0, 0, 0],
                "voice {v} redesigned unchanged"
            );
            assert!(after.ticks > prev.ticks, "voice {v} was not active");
        }

        // 2. Move one continuous control at a time: only its section redesigns, only at refresh boundaries,
        //    and 0 designs once settled.
        let single_moves: &[(&str, &str, f64, usize)] = &[
            ("inEqFreq", "rightInEqFreq", 1400., 0),
            ("inEqQ", "rightInEqQ", 2.8, 0),
            ("inEqGain", "rightInEqGain", 9., 0),
            ("inLowCut", "rightInLowCut", 350., 1),
            ("inHighCut", "rightInHighCut", 4000., 2),
            ("definition", "rightDefinition", -5., 3),
        ];
        for &(id, r_id, val, section) in single_moves {
            // Ensure aligned to wait == 0, process 1 sample to enter mid-refresh window (wait == REFRESH - 1).
            assert_eq!(p.processor().wait, 0);
            p.process(&[make_block(pos, 1)]);
            pos += 1;
            let mid_before = [
                p.processor().amps[0].input_eq.work(),
                p.processor().amps[1].input_eq.work(),
            ];
            p.set_parameter(id, val);
            p.set_parameter(r_id, val);
            // Process remaining REFRESH - 1 samples before next scheduled refresh: 0 designs!
            p.process(&[make_block(pos, (REFRESH - 1) as usize)]);
            pos += (REFRESH - 1) as usize;
            for (v, &prev) in mid_before.iter().enumerate() {
                assert_eq!(
                    design_diff(p.processor().amps[v].input_eq.work(), prev),
                    [0, 0, 0, 0],
                    "{id} voice {v} redesigned between refreshes"
                );
            }
            // Next 1 sample hits scheduled refresh: ONLY `section` increments by 1!
            p.process(&[make_block(pos, 1)]);
            pos += 1;
            let mut expected_one = [0; 4];
            expected_one[section] = 1;
            for (v, &prev) in mid_before.iter().enumerate() {
                assert_eq!(
                    design_diff(p.processor().amps[v].input_eq.work(), prev),
                    expected_one,
                    "{id} voice {v} first refresh design counts"
                );
            }
            // Settle completely (aligned back to wait == 0).
            let settle_frames = ((0.25 * rate) as usize / REFRESH as usize) * REFRESH as usize
                + (REFRESH - 1) as usize;
            p.process(&[make_block(pos, settle_frames)]);
            pos += settle_frames;
            assert_eq!(p.processor().wait, 0);
            // Verify only `section` changed over the entire move, and 0 designs on 4 more settled refreshes.
            for (v, &prev) in mid_before.iter().enumerate() {
                let total = design_diff(p.processor().amps[v].input_eq.work(), prev);
                for (s, &count) in total.iter().enumerate() {
                    if s == section {
                        assert!(count >= 1, "{id} voice {v} never redesigned section {s}");
                    } else {
                        assert_eq!(count, 0, "{id} voice {v} redesigned unrelated section {s}");
                    }
                }
            }
            let settled = [
                p.processor().amps[0].input_eq.work(),
                p.processor().amps[1].input_eq.work(),
            ];
            p.process(&[make_block(pos, (REFRESH * 4) as usize)]);
            pos += (REFRESH * 4) as usize;
            for (v, &prev) in settled.iter().enumerate() {
                assert_eq!(
                    design_diff(p.processor().amps[v].input_eq.work(), prev),
                    [0, 0, 0, 0],
                    "{id} voice {v} redesigned after settling"
                );
            }
        }

        // 3. Type change through real zero-gain transition: only band designs advance.
        let before_type = [
            p.processor().amps[0].input_eq.work(),
            p.processor().amps[1].input_eq.work(),
        ];
        p.set_parameter("inEqType", 1.);
        p.set_parameter("rightInEqType", 1.);
        let type_frames = ((0.3 * rate) as usize / REFRESH as usize) * REFRESH as usize;
        p.process(&[make_block(pos, type_frames)]);
        for (v, &prev) in before_type.iter().enumerate() {
            let d = design_diff(p.processor().amps[v].input_eq.work(), prev);
            assert!(d[0] >= 1, "voice {v} type change did not design band");
            assert_eq!(
                &d[1..],
                &[0, 0, 0],
                "voice {v} type change redesigned unrelated sections"
            );
        }

        // 4. Reprepare at another rate: [1, 1, 1, 1] initial design, then [0, 0, 0, 0].
        let before_reprepare = [
            p.processor().amps[0].input_eq.work(),
            p.processor().amps[1].input_eq.work(),
        ];
        p.prepare(96000., 4096);
        let blk96: Vec<f32> = (0..REFRESH as usize).map(|i| signal(96000., i)).collect();
        p.process(&[blk96]);
        let after_reprepare = [
            p.processor().amps[0].input_eq.work(),
            p.processor().amps[1].input_eq.work(),
        ];
        for (v, (&after, &prev)) in after_reprepare.iter().zip(&before_reprepare).enumerate() {
            assert_eq!(design_diff(after, prev), [1, 1, 1, 1], "voice {v}");
        }
        let blk96_2: Vec<f32> = (0..(REFRESH * 4) as usize)
            .map(|i| signal(96000., i))
            .collect();
        p.process(&[blk96_2]);
        for (v, &prev) in after_reprepare.iter().enumerate() {
            assert_eq!(
                design_diff(p.processor().amps[v].input_eq.work(), prev),
                [0, 0, 0, 0]
            );
        }

        // 5. Rest and wake once at a scheduled refresh and once between refreshes:
        //    [1, 1, 1, 1] per waking voice, and next unchanged refresh adds [0, 0, 0, 0].
        for mid_refresh in [false, true] {
            p.set_parameter("inEq", 0.);
            p.set_parameter("rightInEq", 0.);
            let rest_n = ((0.2 * 96000.) as usize / REFRESH as usize) * REFRESH as usize;
            p.process(&[vec![0.05; rest_n]]);
            let align = p.processor().wait as usize;
            if align > 0 {
                p.process(&[vec![0.05; align]]);
            }
            assert_eq!(p.processor().controls.input_eq[0].mix, 0.);
            assert_eq!(p.processor().controls.input_eq[1].mix, 0.);
            assert_eq!(p.processor().wait, 0);
            if mid_refresh {
                p.process(&[vec![0.05; 5]]);
                assert_ne!(p.processor().wait, 0);
            }
            let before_wake = [
                p.processor().amps[0].input_eq.work(),
                p.processor().amps[1].input_eq.work(),
            ];
            p.set_parameter("inEq", 1.);
            p.set_parameter("rightInEq", 1.);
            p.process(&[vec![0.05; 1]]);
            let after_wake = [
                p.processor().amps[0].input_eq.work(),
                p.processor().amps[1].input_eq.work(),
            ];
            for (v, (&after, &prev)) in after_wake.iter().zip(&before_wake).enumerate() {
                assert_eq!(
                    design_diff(after, prev),
                    [1, 1, 1, 1],
                    "mid_refresh={mid_refresh} voice {v} wake designs"
                );
            }
            // Advance across the next scheduled refreshes: no duplicate designs!
            p.process(&[vec![0.05; (REFRESH * 3) as usize]]);
            for (v, &prev) in after_wake.iter().enumerate() {
                assert_eq!(
                    design_diff(p.processor().amps[v].input_eq.work(), prev),
                    [0, 0, 0, 0],
                    "mid_refresh={mid_refresh} voice {v} duplicated design after wake"
                );
            }
        }

        // 6. Wake with High Cut Off and Double Off: voice 0 initializes warming High Cut pole,
        //    and sleeping voice 1 develops zero designs through active refreshes.
        let mut p = soundor::testing::TestProcessor::<PluginProcessor>::new()
            .sample_rate(rate)
            .block_size(4096)
            .parameter("double", 0.)
            .parameter("inEq", 0.)
            .parameter("inEqGain", 0.)
            .parameter("inLowCut", 20.)
            .parameter("inHighCut", 20_000.)
            .parameter("definition", 0.)
            .build();
        p.process(&[make_block(0, 64)]);
        let before = [
            p.processor().amps[0].input_eq.work(),
            p.processor().amps[1].input_eq.work(),
        ];
        p.set_parameter("inEq", 1.);
        p.process(&[make_block(64, (REFRESH * 4) as usize)]);
        let after = [
            p.processor().amps[0].input_eq.work(),
            p.processor().amps[1].input_eq.work(),
        ];
        assert_eq!(
            design_diff(after[0], before[0]),
            [0, 0, 1, 0],
            "warming High Cut pole must initialize"
        );
        assert_eq!(
            design_diff(after[1], before[1]),
            [0, 0, 0, 0],
            "sleeping voice 1 must not design"
        );
    }

    #[test]
    fn input_eq_filters_image_volts_before_preamp() {
        let rate = 48000_f32;
        let oversample = 8usize;
        let p = eq_params(true, InEqType::Peaking, [750., 1.8, 8., 220., 5500., 4.]);
        let controls = Controls::from(&p);

        let mut amp = Amp::default();
        amp.prepare(f64::from(rate), false, oversample, &controls);
        amp.refresh(&controls, &controls.input_eq[0]);

        let mut ref_voice = RefVoice::new(rate, false, oversample, &controls);
        ref_voice.set_eq(controls.input_eq[0].settings);
        let send = 1_f32;

        for n in 0..256 {
            let sample = signal(f64::from(rate), n);
            let got = amp.tick(sample, &controls, send, &controls.input_eq[0]);
            let expected = ref_voice.tick(sample, &controls, send, 1.);
            assert_eq!(
                got, expected,
                "sample {n}: Amp::tick differed from image->InputEq->Preamp"
            );
        }
    }

    #[test]
    fn left_and_right_eq_controls_follow_their_own_trajectories() {
        let advance_ref = |vals: &mut [f64; 6], targets: &[f64; 6], alpha: f64| {
            for (v, &to) in vals.iter_mut().zip(targets) {
                let d = to - *v;
                *v = if d.abs() < 1e-5 * to.abs().max(1.) {
                    to
                } else {
                    *v + alpha * d
                };
            }
        };
        let step_ref = |val: &mut f64, to: f64, alpha: f64| {
            let d = to - *val;
            *val = if d.abs() < 1e-5 * to.abs().max(1.) {
                to
            } else {
                *val + alpha * d
            };
        };

        let left_ids = [
            "inEqFreq",
            "inEqQ",
            "inEqGain",
            "inLowCut",
            "inHighCut",
            "definition",
        ];
        let right_ids = [
            "rightInEqFreq",
            "rightInEqQ",
            "rightInEqGain",
            "rightInLowCut",
            "rightInHighCut",
            "rightDefinition",
        ];

        for &rate in &[32000_f64, 48000., 192000.] {
            let alpha = 1. - (-1. / (0.006 * rate)).exp();
            let init_l = [240., 0.5, 4., 80., 18_000., 2.];
            let init_r = [5500., 3.25, -5., 420., 3500., -6.];
            let targ_l = [4800., 3.5, 10., 600., 2400., 8.];
            let targ_r = [360., 0.25, 9., 20., 20_000., 0.];

            let mut proc = soundor::testing::TestProcessor::<PluginProcessor>::new()
                .sample_rate(rate)
                .block_size(4096)
                .parameter("double", 1.)
                .parameter("inEq", 1.)
                .parameter("inEqType", 0.)
                .parameter("inEqFreq", init_l[0])
                .parameter("inEqQ", init_l[1])
                .parameter("inEqGain", init_l[2])
                .parameter("inLowCut", init_l[3])
                .parameter("inHighCut", init_l[4])
                .parameter("definition", init_l[5])
                .parameter("rightInEq", 1.)
                .parameter("rightInEqType", 2.)
                .parameter("rightInEqFreq", init_r[0])
                .parameter("rightInEqQ", init_r[1])
                .parameter("rightInEqGain", init_r[2])
                .parameter("rightInLowCut", init_r[3])
                .parameter("rightInHighCut", init_r[4])
                .parameter("rightDefinition", init_r[5])
                .build();

            let mut idx = 0usize;
            let warm: Vec<f32> = (0..64).map(|i| signal(rate, i)).collect();
            proc.process(&[&warm]);
            idx += 64;
            assert_eq!(
                eq_fields(proc.processor().controls.input_eq[0].settings),
                init_l
            );
            assert_eq!(
                eq_fields(proc.processor().controls.input_eq[1].settings),
                init_r
            );

            // Drive all six continuous fields in opposite directions on Left and Right across unequal blocks.
            for (&id, &v) in left_ids.iter().zip(&targ_l) {
                proc.set_parameter(id, v);
            }
            for (&id, &v) in right_ids.iter().zip(&targ_r) {
                proc.set_parameter(id, v);
            }
            let mut ref_l = init_l;
            let mut ref_r = init_r;
            let mut offsets = vec![
                1usize,
                7,
                16,
                17,
                (0.002 * rate).round() as usize,
                (0.006 * rate).round() as usize,
            ];
            offsets.sort_unstable();
            offsets.dedup();
            let mut elapsed = 0usize;
            for &off in &offsets {
                let n = off - elapsed;
                let chunk: Vec<f32> = (idx..idx + n).map(|i| signal(rate, i)).collect();
                proc.process(&[&chunk]);
                idx += n;
                for _ in 0..n {
                    advance_ref(&mut ref_l, &targ_l, alpha);
                    advance_ref(&mut ref_r, &targ_r, alpha);
                }
                elapsed = off;
                let got_l = eq_fields(proc.processor().controls.input_eq[0].settings);
                let got_r = eq_fields(proc.processor().controls.input_eq[1].settings);
                for j in 0..6 {
                    let scale_l = (targ_l[j] - init_l[j]).abs().max(1.);
                    let scale_r = (targ_r[j] - init_r[j]).abs().max(1.);
                    assert!(
                        (got_l[j] - ref_l[j]).abs() <= 1e-6 * scale_l,
                        "rate={rate} off={off} L[{}]: got={} ref={}",
                        left_ids[j],
                        got_l[j],
                        ref_l[j]
                    );
                    assert!(
                        (got_r[j] - ref_r[j]).abs() <= 1e-6 * scale_r,
                        "rate={rate} off={off} R[{}]: got={} ref={}",
                        right_ids[j],
                        got_r[j],
                        ref_r[j]
                    );
                }
            }

            // Settle to exact endpoints including Off cut endpoints (20 Hz / 20000 Hz) and 0 Definition on Right.
            let settle_n = (0.25 * rate) as usize;
            let tail: Vec<f32> = (idx..idx + settle_n).map(|i| signal(rate, i)).collect();
            proc.process(&[&tail]);
            idx += settle_n;
            assert_eq!(
                eq_fields(proc.processor().controls.input_eq[0].settings),
                targ_l
            );
            assert_eq!(
                eq_fields(proc.processor().controls.input_eq[1].settings),
                targ_r
            );

            // Independent mix trajectories: fade Right Off while Left stays On, checking 6 ms mix steps.
            proc.set_parameter("rightInEq", 0.);
            let mut ref_rmix = 1.0_f64;
            for step_n in [1usize, 15, 64, (0.004 * rate).round() as usize] {
                let chunk: Vec<f32> = (idx..idx + step_n).map(|i| signal(rate, i)).collect();
                proc.process(&[&chunk]);
                idx += step_n;
                for _ in 0..step_n {
                    step_ref(&mut ref_rmix, 0., alpha);
                }
                assert_eq!(proc.processor().controls.input_eq[0].mix, 1.);
                assert!(
                    (proc.processor().controls.input_eq[1].mix - ref_rmix).abs() < 1e-6,
                    "rate={rate} right mix {} vs {ref_rmix}",
                    proc.processor().controls.input_eq[1].mix
                );
            }
            let rest_chunk: Vec<f32> = (idx..idx + settle_n).map(|i| signal(rate, i)).collect();
            proc.process(&[&rest_chunk]);
            idx += settle_n;
            assert_eq!(proc.processor().controls.input_eq[0].mix, 1.);
            assert_eq!(proc.processor().controls.input_eq[1].mix, 0.);

            // Independent neutral shape switch: turn Right back On, then change ONLY Right's type
            // from HighShelf to LowShelf while Left stays Peaking at +10 dB. Left must NOT fade or switch!
            proc.set_parameter("rightInEq", 1.);
            let wake_chunk: Vec<f32> = (idx..idx + settle_n).map(|i| signal(rate, i)).collect();
            proc.process(&[&wake_chunk]);
            idx += settle_n;
            assert_eq!(
                proc.processor().controls.input_eq[0].settings.kind,
                BandKind::Peaking
            );
            assert_eq!(
                proc.processor().controls.input_eq[1].settings.kind,
                BandKind::HighShelf
            );

            proc.set_parameter("rightInEqType", 1.);
            let mut right_switched_at_zero = false;
            for k in 0..((0.35 * rate) as usize) {
                let was_refresh = proc.processor().wait == 0;
                let s = [signal(rate, idx + k)];
                proc.process(&[&s]);
                // Left must never dip gain or change kind while Right switches!
                assert_eq!(
                    proc.processor().controls.input_eq[0].settings.kind,
                    BandKind::Peaking
                );
                assert_eq!(proc.processor().controls.input_eq[0].settings.gain, 10.);
                let req = proc.processor().controls.input_eq[1].settings;
                if req.kind == BandKind::LowShelf && !right_switched_at_zero {
                    assert!(
                        was_refresh,
                        "rate={rate}: Right switched off refresh boundary"
                    );
                    assert_eq!(
                        req.gain, 0.,
                        "rate={rate}: Right switched with nonzero gain {}",
                        req.gain
                    );
                    right_switched_at_zero = true;
                }
                if right_switched_at_zero && req.gain == 9. {
                    break;
                }
            }
            assert!(
                right_switched_at_zero,
                "rate={rate}: Right never switched at zero refresh"
            );
            assert_eq!(
                proc.processor().controls.input_eq[0].settings.kind,
                BandKind::Peaking
            );
            assert_eq!(
                proc.processor().controls.input_eq[1].settings.kind,
                BandKind::LowShelf
            );
            assert_eq!(proc.processor().controls.input_eq[1].settings.gain, 9.);
        }
    }

    #[test]
    fn one_eq_rests_while_the_other_moves() {
        let rate = 48000.;
        let make_block = |start: usize, n: usize| -> Vec<f32> {
            (start..start + n).map(|i| signal(rate, i)).collect()
        };

        for resting_side in [0usize, 1usize] {
            let active_side = 1 - resting_side;
            let (
                rest_on_id,
                rest_type_id,
                rest_freq_id,
                rest_q_id,
                rest_gain_id,
                rest_lo_id,
                rest_hi_id,
                rest_def_id,
            ) = if resting_side == 0 {
                (
                    "inEq",
                    "inEqType",
                    "inEqFreq",
                    "inEqQ",
                    "inEqGain",
                    "inLowCut",
                    "inHighCut",
                    "definition",
                )
            } else {
                (
                    "rightInEq",
                    "rightInEqType",
                    "rightInEqFreq",
                    "rightInEqQ",
                    "rightInEqGain",
                    "rightInLowCut",
                    "rightInHighCut",
                    "rightDefinition",
                )
            };
            let (act_type_id, act_freq_id, act_q_id, act_gain_id, act_lo_id, act_hi_id, act_def_id) =
                if active_side == 0 {
                    (
                        "inEqType",
                        "inEqFreq",
                        "inEqQ",
                        "inEqGain",
                        "inLowCut",
                        "inHighCut",
                        "definition",
                    )
                } else {
                    (
                        "rightInEqType",
                        "rightInEqFreq",
                        "rightInEqQ",
                        "rightInEqGain",
                        "rightInLowCut",
                        "rightInHighCut",
                        "rightDefinition",
                    )
                };

            let mut p = soundor::testing::TestProcessor::<PluginProcessor>::new()
                .sample_rate(rate)
                .block_size(4096)
                .parameter("double", 1.)
                .parameter("inEq", 1.)
                .parameter("inEqType", 0.)
                .parameter("inEqFreq", 800.)
                .parameter("inEqQ", 1.5)
                .parameter("inEqGain", 7.)
                .parameter("inLowCut", 180.)
                .parameter("inHighCut", 6500.)
                .parameter("definition", 4.)
                .parameter("rightInEq", 1.)
                .parameter("rightInEqType", 1.)
                .parameter("rightInEqFreq", 1400.)
                .parameter("rightInEqQ", 1.2)
                .parameter("rightInEqGain", -6.)
                .parameter("rightInLowCut", 220.)
                .parameter("rightInHighCut", 5500.)
                .parameter("rightDefinition", -3.)
                .build();

            let mut pos = 0usize;
            p.process(&[make_block(pos, 1024)]);
            pos += 1024;
            for v in 0..2 {
                assert_eq!(
                    p.processor().amps[v].input_eq.sections_have_history(),
                    [true; 4]
                );
            }
            let act_clears_before = p.processor().amps[active_side]
                .input_eq
                .work()
                .history_clears;
            let rest_clears_before = p.processor().amps[resting_side]
                .input_eq
                .work()
                .history_clears;

            // Fade resting_side Off while active_side stays On.
            p.set_parameter(rest_on_id, 0.);
            p.process(&[make_block(pos, 6000)]);
            pos += 6000;

            let rest_at_rest = p.processor().amps[resting_side].input_eq.work();
            assert_eq!(
                rest_at_rest.history_clears,
                rest_clears_before + 1,
                "resting_side={resting_side}: resting EQ must clear once"
            );
            assert!(
                p.processor().amps[resting_side]
                    .input_eq
                    .histories_are_zero()
            );
            assert_eq!(p.processor().amps[resting_side].input_eq.applied(), None);
            assert_eq!(
                p.processor().amps[active_side]
                    .input_eq
                    .work()
                    .history_clears,
                act_clears_before,
                "resting_side={resting_side}: active sibling must not clear"
            );
            assert!(!p.processor().amps[active_side].input_eq.is_resting());

            let act_before_moves = p.processor().amps[active_side].input_eq.work();
            // Change every setting and type on BOTH the resting side and the active side.
            for (id, val) in [
                (rest_type_id, 2.),
                (rest_freq_id, 2600.),
                (rest_q_id, 3.2),
                (rest_gain_id, 11.),
                (rest_lo_id, 400.),
                (rest_hi_id, 3000.),
                (rest_def_id, 8.),
                (act_type_id, 2.),
                (act_freq_id, 2200.),
                (act_q_id, 2.8),
                (act_gain_id, 9.),
                (act_lo_id, 320.),
                (act_hi_id, 4200.),
                (act_def_id, 6.),
            ] {
                p.set_parameter(id, val);
                p.process(&[make_block(pos, 512)]);
                pos += 512;
            }
            // Resting side's EqWork must be completely frozen; active side must have ticked & redesigned.
            assert_eq!(
                p.processor().amps[resting_side].input_eq.work(),
                rest_at_rest,
                "resting_side={resting_side}: resting EQ did work while sibling moved"
            );
            assert!(
                p.processor().amps[resting_side]
                    .input_eq
                    .histories_are_zero()
            );
            assert_eq!(p.processor().amps[resting_side].input_eq.applied(), None);
            let act_after = p.processor().amps[active_side].input_eq.work();
            assert!(act_after.ticks > act_before_moves.ticks);
            assert!(act_after.band_designs > act_before_moves.band_designs);
            assert!(act_after.low_cut_designs > act_before_moves.low_cut_designs);
            assert!(act_after.high_cut_designs > act_before_moves.high_cut_designs);
            assert!(act_after.definition_designs > act_before_moves.definition_designs);
        }
    }

    #[test]
    fn both_eq_sides_rest() {
        let rate = 48000.;
        let make_block = |start: usize, n: usize| -> Vec<f32> {
            (start..start + n).map(|i| signal(rate, i)).collect()
        };
        let mut p = soundor::testing::TestProcessor::<PluginProcessor>::new()
            .sample_rate(rate)
            .block_size(4096)
            .parameter("double", 1.)
            .parameter("inEq", 1.)
            .parameter("inEqType", 1.)
            .parameter("inEqFreq", 600.)
            .parameter("inEqGain", 8.)
            .parameter("inLowCut", 200.)
            .parameter("inHighCut", 6000.)
            .parameter("definition", 5.)
            .parameter("rightInEq", 1.)
            .parameter("rightInEqType", 2.)
            .parameter("rightInEqFreq", 2400.)
            .parameter("rightInEqGain", -7.)
            .parameter("rightInLowCut", 300.)
            .parameter("rightInHighCut", 4500.)
            .parameter("rightDefinition", -4.)
            .build();

        let mut pos = 0usize;
        p.process(&[make_block(pos, 1024)]);
        pos += 1024;
        let clears_before = [
            p.processor().amps[0].input_eq.work().history_clears,
            p.processor().amps[1].input_eq.work().history_clears,
        ];

        // Turn Left off first, then Right off, and settle both into rest.
        p.set_parameter("inEq", 0.);
        p.process(&[make_block(pos, 500)]);
        pos += 500;
        p.set_parameter("rightInEq", 0.);
        p.process(&[make_block(pos, 6000)]);
        pos += 6000;

        let at_rest = [
            p.processor().amps[0].input_eq.work(),
            p.processor().amps[1].input_eq.work(),
        ];
        for v in 0..2 {
            assert_eq!(at_rest[v].history_clears, clears_before[v] + 1, "voice {v}");
            assert!(p.processor().amps[v].input_eq.histories_are_zero());
            assert_eq!(p.processor().amps[v].input_eq.applied(), None);
        }

        // Disabled edits on both sides across many refreshes must add zero designs, ticks or clears.
        for (id, val) in [
            ("inEqType", 2.),
            ("inEqFreq", 3000.),
            ("inEqQ", 3.5),
            ("inEqGain", -11.),
            ("inLowCut", 450.),
            ("inHighCut", 3200.),
            ("definition", -8.),
            ("rightInEqType", 0.),
            ("rightInEqFreq", 500.),
            ("rightInEqQ", 0.3),
            ("rightInEqGain", 12.),
            ("rightInLowCut", 150.),
            ("rightInHighCut", 9000.),
            ("rightDefinition", 9.),
        ] {
            p.set_parameter(id, val);
            p.process(&[make_block(pos, 256)]);
            pos += 256;
        }
        for (v, &rest_work) in at_rest.iter().enumerate() {
            assert_eq!(
                p.processor().amps[v].input_eq.work(),
                rest_work,
                "voice {v} did work while both EQs rested"
            );
            assert!(p.processor().amps[v].input_eq.histories_are_zero());
            assert_eq!(p.processor().amps[v].input_eq.applied(), None);
        }
    }

    #[test]
    fn eq_side_fades_reverse_and_wake_cleanly() {
        let rate = 48000.;
        let make_block = |start: usize, n: usize| -> Vec<f32> {
            (start..start + n).map(|i| signal(rate, i)).collect()
        };
        let bits_eq = |a: &[f32], b: &[f32]| -> bool {
            a.len() == b.len() && a.iter().zip(b).all(|(x, y)| x.to_bits() == y.to_bits())
        };

        // Keep Left active & fixed while Right fades Off -> reverses -> settles -> fades Off to rest
        // -> edits all stored settings -> wakes between refreshes; verify both channels bit-for-bit
        // against independent symmetric single-set references, plus exact clear counts and applied().
        let build_sym = |on: f64, kind: f64, freq: f64, gain: f64, lo: f64, hi: f64, def: f64| {
            soundor::testing::TestProcessor::<PluginProcessor>::new()
                .sample_rate(rate)
                .block_size(4096)
                .parameter("double", 1.)
                .parameter("output", -12.)
                .parameter("inEq", on)
                .parameter("inEqType", kind)
                .parameter("inEqFreq", freq)
                .parameter("inEqQ", 1.6)
                .parameter("inEqGain", gain)
                .parameter("inLowCut", lo)
                .parameter("inHighCut", hi)
                .parameter("definition", def)
                .parameter("rightInEq", on)
                .parameter("rightInEqType", kind)
                .parameter("rightInEqFreq", freq)
                .parameter("rightInEqQ", 1.6)
                .parameter("rightInEqGain", gain)
                .parameter("rightInLowCut", lo)
                .parameter("rightInHighCut", hi)
                .parameter("rightDefinition", def)
                .build()
        };

        let mut asym = soundor::testing::TestProcessor::<PluginProcessor>::new()
            .sample_rate(rate)
            .block_size(4096)
            .parameter("double", 1.)
            .parameter("output", -12.)
            .parameter("inEq", 1.)
            .parameter("inEqType", 1.)
            .parameter("inEqFreq", 600.)
            .parameter("inEqQ", 1.6)
            .parameter("inEqGain", 8.)
            .parameter("inLowCut", 180.)
            .parameter("inHighCut", 7000.)
            .parameter("definition", 4.)
            .parameter("rightInEq", 1.)
            .parameter("rightInEqType", 0.)
            .parameter("rightInEqFreq", 1400.)
            .parameter("rightInEqQ", 1.6)
            .parameter("rightInEqGain", -9.)
            .parameter("rightInLowCut", 250.)
            .parameter("rightInHighCut", 4800.)
            .parameter("rightDefinition", -5.)
            .build();
        let mut ref_l = build_sym(1., 1., 600., 8., 180., 7000., 4.);
        let mut ref_r = build_sym(1., 0., 1400., -9., 250., 4800., -5.);

        let mut pos = 0usize;
        let step_all = |asym: &mut soundor::testing::TestProcessor<PluginProcessor>,
                        ref_l: &mut soundor::testing::TestProcessor<PluginProcessor>,
                        ref_r: &mut soundor::testing::TestProcessor<PluginProcessor>,
                        pos: &mut usize,
                        n: usize,
                        tag: &str| {
            let blk = make_block(*pos, n);
            *pos += n;
            let ya = asym.process(&[&blk]);
            let yl = ref_l.process(&[&blk]);
            let yr = ref_r.process(&[&blk]);
            assert!(bits_eq(&ya[0], &yl[0]), "{tag}: Left channel perturbed");
            assert!(bits_eq(&ya[1], &yr[1]), "{tag}: Right channel mismatch");
        };

        // Warm up.
        let alpha = 1. - (-1. / (0.006 * rate)).exp();
        let advance_mix = |mix: &mut f64, to: f64, frames: usize| {
            for _ in 0..frames {
                let d = to - *mix;
                *mix = if d.abs() < 1e-5 * to.abs().max(1.) {
                    to
                } else {
                    *mix + alpha * d
                };
            }
        };
        let mut expected_rmix = 1.0_f64;
        step_all(&mut asym, &mut ref_l, &mut ref_r, &mut pos, 1024, "warm");
        assert_eq!(asym.processor().controls.input_eq[1].mix, 1.);
        let clears0 = asym.processor().amps[1].input_eq.work().history_clears;

        // Partial fade-out on Right (120 frames ~2.5 ms), then reverse back to On: 0 clears.
        asym.set_parameter("rightInEq", 0.);
        ref_r.set_parameter("inEq", 0.);
        ref_r.set_parameter("rightInEq", 0.);
        step_all(
            &mut asym,
            &mut ref_l,
            &mut ref_r,
            &mut pos,
            120,
            "fade_out_partial",
        );
        advance_mix(&mut expected_rmix, 0., 120);
        assert!(
            (asym.processor().controls.input_eq[1].mix - expected_rmix).abs() < 1e-5,
            "partial fade-out mix {} vs 6 ms trajectory {expected_rmix}",
            asym.processor().controls.input_eq[1].mix
        );
        assert!(
            asym.processor().controls.input_eq[1].mix > 0.2
                && asym.processor().controls.input_eq[1].mix < 0.8
        );
        assert_eq!(
            asym.processor().amps[1].input_eq.work().history_clears,
            clears0,
            "partial fade-out must not clear"
        );

        asym.set_parameter("rightInEq", 1.);
        ref_r.set_parameter("inEq", 1.);
        ref_r.set_parameter("rightInEq", 1.);
        step_all(
            &mut asym,
            &mut ref_l,
            &mut ref_r,
            &mut pos,
            4500,
            "reverse_to_on",
        );
        advance_mix(&mut expected_rmix, 1., 4500);
        assert_eq!(asym.processor().controls.input_eq[1].mix, 1.);
        assert_eq!(
            asym.processor().amps[1].input_eq.work().history_clears,
            clears0,
            "reversal must not clear"
        );

        // Full fade-out to rest on Right: +1 clear, applied() == None.
        asym.set_parameter("rightInEq", 0.);
        ref_r.set_parameter("inEq", 0.);
        ref_r.set_parameter("rightInEq", 0.);
        step_all(
            &mut asym,
            &mut ref_l,
            &mut ref_r,
            &mut pos,
            5000,
            "full_fade_out",
        );
        advance_mix(&mut expected_rmix, 0., 5000);
        assert_eq!(asym.processor().controls.input_eq[1].mix, 0.);
        assert_eq!(
            asym.processor().amps[1].input_eq.work().history_clears,
            clears0 + 1
        );
        assert_eq!(asym.processor().amps[1].input_eq.applied(), None);

        // Edit every Right EQ setting while resting, then align off-refresh (wait != 0).
        let wake_target = EqSettings {
            kind: BandKind::HighShelf,
            frequency: 2800.,
            q: 2.25,
            gain: 10.,
            low_cut: 340.,
            high_cut: 9000.,
            definition: 6.,
        };
        for (l_id, r_id, val) in [
            ("inEqType", "rightInEqType", 2.),
            ("inEqFreq", "rightInEqFreq", wake_target.frequency),
            ("inEqQ", "rightInEqQ", wake_target.q),
            ("inEqGain", "rightInEqGain", wake_target.gain),
            ("inLowCut", "rightInLowCut", wake_target.low_cut),
            ("inHighCut", "rightInHighCut", wake_target.high_cut),
            ("definition", "rightDefinition", wake_target.definition),
        ] {
            asym.set_parameter(r_id, val);
            ref_r.set_parameter(l_id, val);
            ref_r.set_parameter(r_id, val);
        }
        let pad = (asym.processor().wait as usize) + 5;
        step_all(
            &mut asym,
            &mut ref_l,
            &mut ref_r,
            &mut pos,
            pad,
            "rest_edits_off_refresh",
        );
        assert_ne!(asym.processor().wait, 0, "must wake between refreshes");

        // Wake Right between refreshes: first wet sample immediately applies wake_target
        // and follows the 6 ms fade-in rather than jumping to 1.0!
        asym.set_parameter("rightInEq", 1.);
        ref_r.set_parameter("inEq", 1.);
        ref_r.set_parameter("rightInEq", 1.);
        step_all(
            &mut asym,
            &mut ref_l,
            &mut ref_r,
            &mut pos,
            1,
            "wake_first_sample",
        );
        advance_mix(&mut expected_rmix, 1., 1);
        assert!(
            (asym.processor().controls.input_eq[1].mix - expected_rmix).abs() < 1e-5,
            "wake first sample mix {} vs 6 ms trajectory {expected_rmix}",
            asym.processor().controls.input_eq[1].mix
        );
        assert!(asym.processor().controls.input_eq[1].mix < 0.05);
        assert_eq!(
            asym.processor().amps[1].input_eq.applied(),
            Some(wake_target),
            "waking Right between refreshes did not apply fresh target immediately"
        );
        step_all(
            &mut asym,
            &mut ref_l,
            &mut ref_r,
            &mut pos,
            4500,
            "wake_settle",
        );
        assert_eq!(asym.processor().controls.input_eq[1].mix, 1.);
    }

    #[test]
    fn eq_wake_is_independent_of_the_other_type_transition() {
        let rate = 48000.;
        let make_block = |start: usize, n: usize| -> Vec<f32> {
            (start..start + n).map(|i| signal(rate, i)).collect()
        };
        let bits_eq = |a: &[f32], b: &[f32]| -> bool {
            a.len() == b.len() && a.iter().zip(b).all(|(x, y)| x.to_bits() == y.to_bits())
        };

        for wake_side in [0usize, 1usize] {
            let active_side = 1 - wake_side;
            let side_ids = |side: usize| -> [&'static str; 7] {
                if side == 0 {
                    [
                        "inEq",
                        "inEqType",
                        "inEqFreq",
                        "inEqQ",
                        "inEqGain",
                        "inLowCut",
                        "inHighCut",
                    ]
                } else {
                    [
                        "rightInEq",
                        "rightInEqType",
                        "rightInEqFreq",
                        "rightInEqQ",
                        "rightInEqGain",
                        "rightInLowCut",
                        "rightInHighCut",
                    ]
                }
            };
            let w_ids = side_ids(wake_side);
            let a_ids = side_ids(active_side);

            let set_both =
                |p: &mut soundor::testing::TestProcessor<PluginProcessor>, idx: usize, val: f64| {
                    p.set_parameter(side_ids(0)[idx], val);
                    p.set_parameter(side_ids(1)[idx], val);
                };

            // Start wake_side Off (Peaking, 600 Hz, +8 dB) and active_side On (Peaking, 1200 Hz, +10 dB).
            let mut asym = soundor::testing::TestProcessor::<PluginProcessor>::new()
                .sample_rate(rate)
                .block_size(4096)
                .parameter("double", 1.)
                .parameter("output", -12.)
                .parameter(w_ids[0], 0.)
                .parameter(w_ids[1], 0.)
                .parameter(w_ids[2], 600.)
                .parameter(w_ids[3], 1.5)
                .parameter(w_ids[4], 8.)
                .parameter(a_ids[0], 1.)
                .parameter(a_ids[1], 0.)
                .parameter(a_ids[2], 1200.)
                .parameter(a_ids[3], 1.5)
                .parameter(a_ids[4], 10.)
                .build();
            let mut ref_wake = soundor::testing::TestProcessor::<PluginProcessor>::new()
                .sample_rate(rate)
                .block_size(4096)
                .parameter("double", 1.)
                .parameter("output", -12.)
                .parameter("inEq", 0.)
                .parameter("inEqType", 0.)
                .parameter("inEqFreq", 600.)
                .parameter("inEqQ", 1.5)
                .parameter("inEqGain", 8.)
                .parameter("rightInEq", 0.)
                .parameter("rightInEqType", 0.)
                .parameter("rightInEqFreq", 600.)
                .parameter("rightInEqQ", 1.5)
                .parameter("rightInEqGain", 8.)
                .build();
            let mut ref_active = soundor::testing::TestProcessor::<PluginProcessor>::new()
                .sample_rate(rate)
                .block_size(4096)
                .parameter("double", 1.)
                .parameter("output", -12.)
                .parameter("inEq", 1.)
                .parameter("inEqType", 0.)
                .parameter("inEqFreq", 1200.)
                .parameter("inEqQ", 1.5)
                .parameter("inEqGain", 10.)
                .parameter("rightInEq", 1.)
                .parameter("rightInEqType", 0.)
                .parameter("rightInEqFreq", 1200.)
                .parameter("rightInEqQ", 1.5)
                .parameter("rightInEqGain", 10.)
                .build();

            let mut pos = 0usize;
            let b0 = make_block(pos, 1024);
            pos += 1024;
            asym.process(&[&b0]);
            ref_wake.process(&[&b0]);
            ref_active.process(&[&b0]);
            assert_eq!(asym.processor().amps[wake_side].input_eq.applied(), None);

            // Change BOTH sides' types and gains differently while wake_side is still Off:
            // wake_side -> HighShelf, 3000 Hz, -9 dB; active_side -> LowShelf, 400 Hz, +11 dB.
            asym.set_parameter(w_ids[1], 2.);
            asym.set_parameter(w_ids[2], 3000.);
            asym.set_parameter(w_ids[4], -9.);
            set_both(&mut ref_wake, 1, 2.);
            set_both(&mut ref_wake, 2, 3000.);
            set_both(&mut ref_wake, 4, -9.);

            asym.set_parameter(a_ids[1], 1.);
            asym.set_parameter(a_ids[2], 400.);
            asym.set_parameter(a_ids[4], 11.);
            set_both(&mut ref_active, 1, 1.);
            set_both(&mut ref_active, 2, 400.);
            set_both(&mut ref_active, 4, 11.);

            // Advance 200 frames (~4.2 ms): active_side is mid-fade-out toward 0 dB (NOT yet switched!).
            let b1 = make_block(pos, 200);
            pos += 200;
            let y1a = asym.process(&[&b1]);
            let y1w = ref_wake.process(&[&b1]);
            let y1act = ref_active.process(&[&b1]);
            assert!(
                bits_eq(&y1a[wake_side], &y1w[wake_side]),
                "wake_side={wake_side} pre-wake"
            );
            assert!(
                bits_eq(&y1a[active_side], &y1act[active_side]),
                "wake_side={wake_side} active mid-transition"
            );
            assert_eq!(
                asym.processor().amps[active_side]
                    .input_eq
                    .applied()
                    .unwrap()
                    .kind,
                BandKind::Peaking,
                "active side must still be mid-transition before wake"
            );

            // Wake wake_side right in the middle of active_side's type transition!
            asym.set_parameter(w_ids[0], 1.);
            set_both(&mut ref_wake, 0, 1.);
            let b2 = make_block(pos, 10_000);
            let y2a = asym.process(&[&b2]);
            let y2w = ref_wake.process(&[&b2]);
            let y2act = ref_active.process(&[&b2]);
            assert!(
                bits_eq(&y2a[wake_side], &y2w[wake_side]),
                "wake_side={wake_side}: waking side diverged from its own reference"
            );
            assert!(
                bits_eq(&y2a[active_side], &y2act[active_side]),
                "wake_side={wake_side}: active sibling transition was perturbed by wake"
            );
            assert_eq!(
                asym.processor().amps[wake_side]
                    .input_eq
                    .applied()
                    .unwrap()
                    .kind,
                BandKind::HighShelf
            );
            assert_eq!(
                asym.processor().amps[active_side]
                    .input_eq
                    .applied()
                    .unwrap()
                    .kind,
                BandKind::LowShelf
            );
        }
    }

    #[test]
    fn right_eq_sleeps_and_wakes_with_its_own_settings() {
        let rate = 48000.;
        let make_block = |start: usize, n: usize| -> Vec<f32> {
            (start..start + n).map(|i| signal(rate, i)).collect()
        };

        // Case 1: Double sleeps while Left stays On Peaking +9 dB and Right changes type/settings
        // and stays On (HighShelf, 2600 Hz, Q 2.1, -8 dB, cuts 280/5200, def -4).
        let expected_right = EqSettings {
            kind: BandKind::HighShelf,
            frequency: 2600.,
            q: 2.25,
            gain: -8.,
            low_cut: 280.,
            high_cut: 5200.,
            definition: -4.,
        };
        let mut p = soundor::testing::TestProcessor::<PluginProcessor>::new()
            .sample_rate(rate)
            .block_size(4096)
            .parameter("double", 1.)
            .parameter("inEq", 1.)
            .parameter("inEqType", 0.)
            .parameter("inEqFreq", 700.)
            .parameter("inEqQ", 1.4)
            .parameter("inEqGain", 9.)
            .parameter("inLowCut", 150.)
            .parameter("inHighCut", 9000.)
            .parameter("definition", 5.)
            .parameter("rightInEq", 1.)
            .parameter("rightInEqType", 1.)
            .parameter("rightInEqFreq", 900.)
            .parameter("rightInEqQ", 1.2)
            .parameter("rightInEqGain", 6.)
            .parameter("rightInLowCut", 120.)
            .parameter("rightInHighCut", 8000.)
            .parameter("rightDefinition", 2.)
            .build();

        let mut pos = 0usize;
        p.process(&[make_block(pos, 1024)]);
        pos += 1024;

        // Put Double to sleep; amps[1].input_eq must rest and do zero work during sleep.
        p.set_parameter("double", 0.);
        p.process(&[make_block(pos, 6000)]);
        pos += 6000;
        assert!(p.processor().resting);
        let sleep_work = p.processor().amps[1].input_eq.work();
        assert_eq!(p.processor().amps[1].input_eq.applied(), None);
        assert!(p.processor().amps[1].input_eq.histories_are_zero());

        // Change Right EQ type and every setting while Double sleeps, and let Right's control
        // trajectory settle completely (~200 ms) while amps[1].input_eq stays completely idle.
        p.set_parameter("rightInEqType", 2.);
        p.set_parameter("rightInEqFreq", expected_right.frequency);
        p.set_parameter("rightInEqQ", expected_right.q);
        p.set_parameter("rightInEqGain", expected_right.gain);
        p.set_parameter("rightInLowCut", expected_right.low_cut);
        p.set_parameter("rightInHighCut", expected_right.high_cut);
        p.set_parameter("rightDefinition", expected_right.definition);
        // Also move Left differently so copying Left on wake is unmistakable.
        p.set_parameter("inEqFreq", 400.);
        p.set_parameter("inEqGain", 11.);
        p.process(&[make_block(pos, 12_000)]);
        pos += 12_000;

        assert_eq!(
            p.processor().amps[1].input_eq.work(),
            sleep_work,
            "sleeping Right EQ did filter/design work while Double was off"
        );
        assert_eq!(p.processor().amps[1].input_eq.applied(), None);

        // Wake Double: on the very first wake sample, amps[1].input_eq applies expected_right!
        p.set_parameter("double", 1.);
        p.process(&[make_block(pos, 1)]);
        pos += 1;
        assert!(!p.processor().resting);
        assert_eq!(
            p.processor().amps[1].input_eq.applied(),
            Some(expected_right),
            "Right EQ did not wake with its own settled settings"
        );

        // Case 2: Put Double back to sleep, turn Right EQ Off while Left EQ stays On,
        // settle, then wake Double: Right EQ must STAY resting (applied() == None, 0 ticks)!
        p.set_parameter("double", 0.);
        p.process(&[make_block(pos, 6000)]);
        pos += 6000;
        assert!(p.processor().resting);
        p.set_parameter("rightInEq", 0.);
        p.process(&[make_block(pos, 6000)]);
        pos += 6000;
        let off_sleep_work = p.processor().amps[1].input_eq.work();

        p.set_parameter("double", 1.);
        p.process(&[make_block(pos, 512)]);
        pos += 512;
        assert!(!p.processor().resting);
        assert_eq!(
            p.processor().amps[1].input_eq.applied(),
            None,
            "Right EQ must stay resting on Double wake when Right EQ is Off"
        );
        let after_off_wake = p.processor().amps[1].input_eq.work();
        assert_eq!(
            after_off_wake.ticks, off_sleep_work.ticks,
            "disabled Right EQ ticked on Double wake"
        );
        assert_eq!(
            design_diff(after_off_wake, off_sleep_work),
            [0, 0, 0, 0],
            "disabled Right EQ designed on Double wake"
        );
        // Further playback with Double On and Right EQ Off adds zero work of any kind.
        p.process(&[make_block(pos, 512)]);
        pos += 512;
        assert_eq!(p.processor().amps[1].input_eq.work(), after_off_wake);

        // Case 3: Partial Right EQ fade-in while Double wakes (Double sleeps -> Right EQ turns On
        // for 64 frames -> Double wakes mid-fade -> amps[1].input_eq applies Right's target immediately).
        p.set_parameter("double", 0.);
        p.process(&[make_block(pos, 6000)]);
        pos += 6000;
        assert!(p.processor().resting);
        let partial_target = EqSettings {
            kind: BandKind::LowShelf,
            frequency: 500.,
            q: 1.5,
            gain: 7.,
            low_cut: 160.,
            high_cut: 7200.,
            definition: 3.,
        };
        p.set_parameter("rightInEq", 1.);
        p.set_parameter("rightInEqType", 1.);
        p.set_parameter("rightInEqFreq", partial_target.frequency);
        p.set_parameter("rightInEqQ", partial_target.q);
        p.set_parameter("rightInEqGain", partial_target.gain);
        p.set_parameter("rightInLowCut", partial_target.low_cut);
        p.set_parameter("rightInHighCut", partial_target.high_cut);
        p.set_parameter("rightDefinition", partial_target.definition);
        let before_partial = p.processor().amps[1].input_eq.work();
        p.process(&[make_block(pos, 64)]);
        pos += 64;
        assert!(
            p.processor().controls.input_eq[1].mix > 0.
                && p.processor().controls.input_eq[1].mix < 1.
        );
        assert_eq!(
            p.processor().amps[1].input_eq.work(),
            before_partial,
            "sleeping Right EQ must do zero work during partial fade"
        );
        p.set_parameter("double", 1.);
        p.process(&[make_block(pos, 1)]);
        assert_eq!(
            p.processor().amps[1].input_eq.applied(),
            Some(partial_target),
            "Right EQ did not wake with its own settings during partial fade"
        );
    }
}
