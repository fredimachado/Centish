//! Mono guitar preamp, speaker voicing and a second, independent amp path.
use crate::cabinet::Cabinet;
use crate::double::SecondTake;
use crate::filters::{Filter, Shape::*, approach, cascade};
use soundor::prelude::*;

fn linear(db: f32) -> f32 {
    10.0_f32.powf(db / 20.)
}
fn saturate(x: f32) -> f32 {
    x / (1. + x * x).sqrt()
}

#[derive(Default)]
struct Amp {
    pre: [Filter; 3],
    coupling: Filter,
    anti_alias: [Filter; 3],
    cabinet: Cabinet,
    dc_block: Filter,
    eq: [Filter; 4],
    previous: f32,
    level: f32,
    attack: f32,
    release: f32,
}

impl Amp {
    fn prepare(&mut self, rate: f32, other: bool) {
        let pitch = if other { 1.016 } else { 1. };
        let make = |hz, q, kind| Filter::new(rate, hz, q, kind);
        // Tight bass going into the clipping stages. Restore weight after them.
        self.pre = [
            make(73., 0.64, High),
            make(475., 0.75, Bell(-3.)),
            make(2030. * pitch, 0.57, Bell(if other { 11. } else { 10. })),
        ];
        self.coupling = Filter::new(rate * 4., 64., 0.66, High);
        self.anti_alias = [0.51764, std::f64::consts::FRAC_1_SQRT_2, 1.93185]
            .map(|q| Filter::new(rate * 4., (rate as f64 * 0.35).min(16500.), q, Low));
        self.cabinet.prepare(rate, other, pitch);
        // The raw amp path needs its own DC rejection after asymmetric clipping.
        self.dc_block = make(25., std::f64::consts::FRAC_1_SQRT_2, High);
        self.eq = [
            make(132., 0.86, Band),
            make(720., 0.8, Band),
            make(2120., 0.82, Band),
            make(3960., 1.2, Band),
        ];
        self.attack = approach(rate, 0.002);
        self.release = approach(rate, 0.085);
        self.reset();
    }

    fn reset(&mut self) {
        for f in self
            .pre
            .iter_mut()
            .chain([&mut self.coupling])
            .chain(&mut self.anti_alias)
            .chain([&mut self.dc_block])
            .chain(&mut self.eq)
        {
            f.clear();
        }
        self.level = 0.;
        self.previous = 0.;
        self.cabinet.reset();
    }

    fn tick(&mut self, sample: f32, drive: f32, tone: [f32; 4], cab: f32) -> f32 {
        let next = cascade(&mut self.pre, sample);
        let mut y = 0.;
        // 4x oversampling across both nonlinear stages. Bias the first stage
        // to retain some even harmonics and the low difference tones of fifths.
        for k in 1..=4 {
            let x = self.previous + (next - self.previous) * (0.25 * k as f32);
            let v1 = saturate(drive * x + 0.36) - saturate(0.36);
            let v2 = saturate(2.8 * self.coupling.tick(v1) - 0.14) + saturate(0.14);
            y = cascade(&mut self.anti_alias, v2);
        }
        self.previous = next;
        // Keep both paths warm so toggling Cab never starts with empty filters.
        // Leave headroom for a downstream impulse response on the amp-only path.
        let direct = self.dc_block.tick(y) * 0.1275;
        y = crossfade(direct, self.cabinet.tick(y), cab);
        for (band, amount) in self.eq.iter_mut().zip(tone) {
            y += amount * band.tick(y);
        }
        // Gentle bus compression after the tone controls, with no lookahead.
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
        y / (1. + 10. * self.level).sqrt()
    }
}

#[derive(Default)]
struct Controls {
    input: f32,
    drive: f32,
    tone: [f32; 4],
    output: f32,
    cab: f32,
    double: f32,
    bypass: f32,
}

impl Controls {
    fn from(p: &Parameters) -> Self {
        Self {
            input: linear(p.input),
            drive: 11.5 * linear((p.gain - 4.) * 4.5),
            tone: [p.bass, p.mid, p.treble, p.presence].map(|v| linear((v - 5.) * 1.8) - 1.),
            output: linear(p.output),
            cab: u8::from(p.cab) as f32,
            double: u8::from(p.double) as f32,
            bypass: u8::from(p.bypass) as f32,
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
        step(&mut self.input, target.input);
        step(&mut self.drive, target.drive);
        step(&mut self.output, target.output);
        step(&mut self.cab, target.cab);
        step(&mut self.double, target.double);
        step(&mut self.bypass, target.bypass);
        for (s, v) in self.tone.iter_mut().zip(target.tone) {
            step(s, v);
        }
    }
}

#[derive(Default)]
pub struct PluginProcessor {
    amps: [Amp; 2],
    extra: SecondTake,
    controls: Controls,
    smoothing: f32,
    stereo_in: bool,
    envelope: f32,
    gate: f32,
    rise: f32,
    fall: f32,
    decay: f32,
    peaks: [f32; 2],
    meter_decay: f32,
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
        let one = self.amps[0].tick(guitar, c.drive, c.tone, c.cab);
        let other = self.extra.tick(guitar);
        let two = self.amps[1].tick(other, c.drive, c.tone, c.cab);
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
        self.extra.prepare(rate);
        self.amps[0].prepare(rate, false);
        self.amps[1].prepare(rate, true);
        self.reset();
    }
    fn reset(&mut self) {
        self.envelope = 0.;
        self.gate = 0.;
        self.peaks = [0.; 2];
        self.extra.reset();
        for amp in &mut self.amps {
            amp.reset();
        }
    }
    fn process(&mut self, ctx: &mut ProcessContext) {
        let target = Controls::from(ctx.params);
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
