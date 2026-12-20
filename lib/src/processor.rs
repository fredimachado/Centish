//! Mono guitar preamp, speaker voicing and a second, independent amp path.
use crate::boost::Boost;
use crate::cabinet::Cabinet;
use crate::double::SecondTake;
use crate::filters::{Filter, Shape::*, approach, cascade};
use crate::gate::Gate;
use crate::graphic::Graphic;
use crate::lead_tail::LeadTail;
use crate::preamp::{Knobs, Preamp};
use soundor::choices::{BoostType, Eq, Oversampling};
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
    preamp: Preamp,
    graphic: Graphic,
    oversample: usize,
    images: [Filter; 3],
    anti_alias: [Filter; 3],
    tail: LeadTail,
    cabinet: Cabinet,
    dc_block: Filter,
    previous: f32,
    level: f32,
    attack: f32,
    release: f32,
}

impl Amp {
    fn prepare(&mut self, rate: f32, other: bool, oversample: usize, controls: &Controls) {
        (self.rate, self.other) = (rate, other);
        let pitch = if other { 1.016 } else { 1. };
        self.resample(oversample, controls);
        self.cabinet.prepare(rate, other, pitch);
        self.tail.prepare(rate);
        // The raw amp path needs its own rejection of what is below the guitar.
        self.dc_block = Filter::new(rate, 25., std::f64::consts::FRAC_1_SQRT_2, High);
        self.attack = approach(rate, 0.002);
        self.release = approach(rate, 0.085);
        self.reset();
    }

    fn reset(&mut self) {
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
        self.tail.reset();
    }

    /// Runs the valve stages at another multiple of the session's rate,
    /// starting from idle. Allocates nothing.
    fn resample(&mut self, oversample: usize, controls: &Controls) {
        self.oversample = oversample;
        let fast = self.rate * oversample as f32;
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
    fn refresh(&mut self, controls: &Controls) {
        self.preamp.set(controls.knobs);
        self.preamp.flush();
        self.graphic.set(controls.sliders);
    }

    fn tick(&mut self, sample: f32, controls: &Controls, send: f32) -> f32 {
        let step = (sample - self.previous) / self.oversample as f32;
        let eq = f64::from(controls.eq);
        let mut y = 0.;
        for k in 1..=self.oversample {
            let x = cascade(&mut self.images, self.previous + step * k as f32);
            let v = self.preamp.tick(f64::from(x * INPUT_VOLTS));
            // The equaliser stays warm so switching it never starts empty.
            let v = v + eq * (self.graphic.tick(v) - v);
            y = cascade(&mut self.anti_alias, v as f32);
        }
        self.previous = sample;
        // Keep both paths warm so toggling Cab never starts with empty filters.
        let y = y * send;
        let direct = self.dc_block.tick(y) * DIRECT;
        let y = crossfade(direct, self.cabinet.tick(y), controls.cab);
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

#[derive(Clone, Copy, Default)]
struct Controls {
    input: f32,
    threshold: f32,
    boost_mix: f32,
    boost_gain: f32,
    boost_weights: [f32; 5],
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
            boost_mix: on(p.input_boost),
            boost_gain: linear(p.boost_level),
            boost_weights: BoostType::ALL.map(|kind| on(kind == p.boost_type)),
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
        let step = |x: &mut f32, to: f32| {
            let d = to - *x;
            *x = if d.abs() < 1e-5 * to.abs().max(1.) {
                to
            } else {
                *x + a * d
            };
        };
        let (k, t) = (&mut self.knobs, &target.knobs);
        for (x, to) in [
            (&mut self.input, target.input),
            (&mut self.threshold, target.threshold),
            (&mut self.boost_mix, target.boost_mix),
            (&mut self.boost_gain, target.boost_gain),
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
            step(x, to);
        }
        for (x, to) in self.sliders.iter_mut().zip(target.sliders) {
            step(x, to);
        }
        for (weight, to) in self.boost_weights.iter_mut().zip(target.boost_weights) {
            step(weight, to);
        }
    }
}

#[derive(Default)]
pub struct PluginProcessor {
    amps: [Amp; 2],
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
    boost: Boost,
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

impl PluginProcessor {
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
            for amp in &mut self.amps[..voices] {
                amp.refresh(&self.controls);
            }
            self.send = (self.voiced / self.controls.knobs.passed()) as f32;
        }
        self.wait -= 1;
        let c = &self.controls;
        let input = (left + right) * 0.5 * c.input;
        let guitar = self.expander.tick(input, c.threshold);
        let guitar = self
            .boost
            .tick(guitar, c.boost_mix, c.boost_gain, c.boost_weights);
        let one = self.amps[0].tick(guitar * self.audible, c, self.send) * self.audible;
        let other = self.extra.tick(guitar, c.spread);
        let two = if c.double > 0. {
            if self.resting {
                self.resting = false;
                self.amps[1].refresh(c);
                self.amps[1].reset();
            }
            self.amps[1].tick(other * self.audible, c, self.send) * self.audible
        } else {
            self.resting = true;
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
        let rate = ctx.sample_rate as f32;
        self.stereo_in = ctx.layout.main_input_channels() == 2;
        self.controls = Controls::from(ctx.params);
        self.smoothing = approach(rate, 0.006);
        self.expander.prepare(rate);
        self.boost.prepare(ctx.sample_rate);
        self.meter_decay = 1. - approach(rate, 0.22);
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
        self.amps[0].prepare(rate, false, self.factor, &self.controls);
        self.amps[1].prepare(rate, true, self.factor, &self.controls);
        self.reset();
    }
    fn reset(&mut self) {
        self.settled = false;
        self.expander.reset();
        self.boost.reset();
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
            self.settled = true;
        }
        for (i, l) in left.iter_mut().enumerate() {
            if !restarting {
                self.controls.slide(&target, self.smoothing);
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

    #[test]
    fn boost_controls_crossfade_running_outputs() {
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
                    controls.boost_mix,
                    controls.boost_gain,
                    controls.boost_weights,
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
                        controls.boost_mix,
                        controls.boost_gain,
                        controls.boost_weights,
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
                        controls.boost_mix,
                        controls.boost_gain,
                        controls.boost_weights,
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
                        controls.boost_mix,
                        controls.boost_gain,
                        controls.boost_weights,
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
                (controls.boost_weights[BoostType::TrebleBoost.index() as usize] - 1.).abs() < 1e-4,
                "rate={rate} weight={:?}",
                controls.boost_weights
            );
            assert!(
                (controls.boost_gain - 1.).abs() < 1e-4,
                "rate={rate} gain={}",
                controls.boost_gain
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
                    controls.boost_mix,
                    controls.boost_gain,
                    controls.boost_weights,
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
            assert_eq!(controls.boost_mix, 0., "rate={rate} did not snap to 0");
            for x in [0f32, -0., 0.37, -0.81] {
                assert_eq!(
                    boost
                        .tick(
                            x,
                            controls.boost_mix,
                            controls.boost_gain,
                            controls.boost_weights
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
                    controls.boost_mix,
                    controls.boost_gain,
                    controls.boost_weights,
                );
                assert_eq!(
                    got,
                    fresh.tick(
                        x,
                        fresh_controls.boost_mix,
                        fresh_controls.boost_gain,
                        fresh_controls.boost_weights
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
        }
    }
}
