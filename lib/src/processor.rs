//! Mono guitar preamp, speaker voicing and a second, independent amp path.
use crate::cabinet::Cabinet;
use crate::double::SecondTake;
use crate::filters::{Filter, Shape::*, approach, cascade};
use crate::graphic::Graphic;
use crate::preamp::{Knobs, Preamp};
use soundor::choices::{Eq, Oversampling};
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

    fn tick(&mut self, sample: f32, eq: f32, cab: f32, send: f32) -> f32 {
        let step = (sample - self.previous) / self.oversample as f32;
        let eq = f64::from(eq);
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
        let y = crossfade(direct, self.cabinet.tick(y), cab);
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
        y / (1. + 10. * self.level).sqrt() / send
    }
}

#[derive(Default)]
struct Controls {
    input: f32,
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
    envelope: f32,
    gate: f32,
    rise: f32,
    fall: f32,
    decay: f32,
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
        self.envelope = input.abs().max(self.envelope * self.decay);
        if self.envelope < 1e-15 {
            self.envelope = 0.;
        }
        // Soft expander between phrases. Gain stays open through the pick transient.
        let open = ((self.envelope - 0.003) / 0.008).clamp(0., 1.);
        self.gate += (open - self.gate)
            * if open > self.gate {
                self.rise
            } else {
                self.fall
            };
        if self.gate < 1e-12 {
            self.gate = 0.;
        }
        let guitar = input * self.gate;
        let one = self.amps[0].tick(guitar * self.audible, c.eq, c.cab, self.send) * self.audible;
        let other = self.extra.tick(guitar, c.spread);
        let two = if c.double > 0. {
            if self.resting {
                self.resting = false;
                self.amps[1].refresh(c);
                self.amps[1].reset();
            }
            self.amps[1].tick(other * self.audible, c.eq, c.cab, self.send) * self.audible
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
        self.rise = approach(rate, 0.00025);
        self.fall = approach(rate, 0.012);
        self.decay = 1. - approach(rate, 0.016);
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
        self.envelope = 0.;
        self.gate = 0.;
        self.wait = 0;
        self.audible = 1.;
        self.resting = false;
        self.peaks = [0.; 2];
        self.extra.reset(self.controls.spread);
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
        for (i, l) in left.iter_mut().enumerate() {
            self.controls.slide(&target, self.smoothing);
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
    }
}
