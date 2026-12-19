//! The five band graphic equaliser: one amplifier with a series resistor,
//! capacitor and inductor to ground from the wiper of each 50k slider.
//!
//! The slider ends sit on the amplifier's two inputs, which the amplifier
//! holds at one voltage `v`. A wiper at fraction `x` towards the feedback
//! end therefore sends `x` of its branch current through the feedback
//! resistor and the rest through the input resistor:
//!
//! `in = v + Rs * sum((1 - x) * i)`, `out = v + Rf * sum(x * i)`
//!
//! Each branch current `i` is `v` through a band-pass filter, so all five
//! are solved together with no delay around the amplifier.
//! https://cytomic.com/files/dsp/SvfLinearTrapOptimised2.pdf
use std::f64::consts::PI;
use std::sync::OnceLock;

/// Input and feedback resistors of the amplifier, both 3.32k.
const ARM: f64 = 3320.;
const SLIDER: f64 = 50e3;
/// Series resistor plus an estimate of the winding, then farads and henries.
/// The parts resonate at 80, 240, 759, 2197 and 6530 Hz.
const BANDS: [(f64, f64, f64); 5] = [
    (470. + 110., 3.3e-6, 1.2),
    (470. + 90., 0.47e-6, 0.94),
    (470. + 40., 0.22e-6, 0.2),
    (1000. + 15., 0.15e-6, 0.035),
    (1000. + 10., 0.033e-6, 0.018),
];
const LAW: usize = 65;

#[derive(Clone, Copy, Default)]
struct Band {
    warped: f64,
    reactance: f64,
    resistance: f64,
    /// Wiper position, 0 at full cut and 1 at full boost.
    x: f64,
    a: [f64; 3],
    damping: f64,
    state: [f64; 2],
}

impl Band {
    fn set(&mut self, x: f64) {
        self.x = x;
        // Both halves of the slider track lead to the same voltage.
        self.damping = (self.resistance + SLIDER * x * (1. - x)) / self.reactance;
        let g = self.warped;
        self.a[0] = 1. / (1. + g * (g + self.damping));
        self.a[1] = g * self.a[0];
        self.a[2] = g * self.a[1];
    }
    /// Branch current as `gain * v + offset`.
    #[inline]
    fn admittance(&self) -> (f64, f64) {
        (
            self.a[1] / self.reactance,
            (self.a[0] * self.state[0] - self.a[1] * self.state[1]) / self.reactance,
        )
    }
    #[inline]
    fn advance(&mut self, v: f64) {
        let v3 = v - self.state[1];
        let v1 = self.a[0] * self.state[0] + self.a[1] * v3;
        let v2 = self.state[1] + self.a[1] * self.state[0] + self.a[2] * v3;
        self.state = [2. * v1 - self.state[0], 2. * v2 - self.state[1]];
        if self.state[0].abs() < 1e-30 && self.state[1].abs() < 1e-30 {
            self.state = [0.; 2];
        }
    }
}

/// Gain in dB of one band alone at its centre, for a wiper position.
fn alone(x: f64, resistance: f64) -> f64 {
    let admittance = 1. / (resistance + SLIDER * x * (1. - x));
    20. * ((1. + ARM * x * admittance) / (1. + ARM * (1. - x) * admittance)).log10()
}

/// Track position for each of `LAW` evenly spaced slider positions. With a
/// straight track nearly all of the range would sit in the last tenth of
/// the travel. Sliders made for this circuit have an S-shaped track; this
/// one makes a lone band's dB follow the knob.
fn law() -> &'static [f64; LAW] {
    static TABLE: OnceLock<[f64; LAW]> = OnceLock::new();
    TABLE.get_or_init(|| {
        let top = alone(1., BANDS[0].0);
        std::array::from_fn(|i| {
            let want = top * (i as f64 / (LAW - 1) as f64 * 2. - 1.);
            let (mut lo, mut hi) = (0., 1.);
            for _ in 0..50 {
                let mid = 0.5 * (lo + hi);
                if alone(mid, BANDS[0].0) < want {
                    lo = mid;
                } else {
                    hi = mid;
                }
            }
            0.5 * (lo + hi)
        })
    })
}

#[derive(Default)]
pub struct Graphic {
    bands: [Band; 5],
    law: &'static [f64],
}

impl Graphic {
    /// Allocates nothing, so the amp can call it when its rate changes.
    pub fn prepare(&mut self, rate: f64) {
        for (band, (ohms, farads, henries)) in self.bands.iter_mut().zip(BANDS) {
            let hz = 1. / (2. * PI * (henries * farads).sqrt());
            band.warped = (PI * (hz / rate).min(0.49)).tan();
            band.reactance = (henries / farads).sqrt();
            band.resistance = ohms;
            band.set(0.5);
        }
        self.law = law();
        self.reset();
    }

    pub fn reset(&mut self) {
        for band in &mut self.bands {
            band.state = [0.; 2];
        }
    }

    /// Slider positions from -1 (bottom) to 1 (top).
    pub fn set(&mut self, sliders: [f32; 5]) {
        let last = self.law.len().saturating_sub(1);
        for (band, slider) in self.bands.iter_mut().zip(sliders) {
            let at = (f64::from(slider).clamp(-1., 1.) + 1.) * 0.5 * last as f64;
            let i = (at as usize).min(last.saturating_sub(1));
            let (Some(a), Some(b)) = (self.law.get(i), self.law.get(i + 1)) else {
                continue;
            };
            let x = a + (b - a) * (at - i as f64);
            if x != band.x {
                band.set(x);
            }
        }
    }

    #[inline]
    pub fn tick(&mut self, input: f64) -> f64 {
        let (mut load, mut held, mut lift, mut raised) = (0., 0., 0., 0.);
        for band in &self.bands {
            let (gain, offset) = band.admittance();
            load += (1. - band.x) * gain;
            held += (1. - band.x) * offset;
            lift += band.x * gain;
            raised += band.x * offset;
        }
        let v = (input - ARM * held) / (1. + ARM * load);
        for band in &mut self.bands {
            band.advance(v);
        }
        v + ARM * (lift * v + raised)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f64::consts::TAU;

    /// The amp runs the equaliser at its oversampled rate.
    const RATE: f64 = 192_000.;

    fn level(eq: &mut Graphic, hz: f64) -> f64 {
        eq.reset();
        let mut peak = 0f64;
        for n in 0..RATE as usize / 2 {
            let y = eq.tick((TAU * hz * n as f64 / RATE).sin());
            if n > RATE as usize / 4 {
                peak = peak.max(y.abs());
            }
        }
        20. * peak.log10()
    }

    fn eq(sliders: [f32; 5]) -> Graphic {
        let mut eq = Graphic::default();
        eq.prepare(RATE);
        eq.set(sliders);
        eq
    }

    #[test]
    fn centred_sliders_pass_the_signal_unchanged() {
        let mut flat = eq([0.; 5]);
        for hz in [40., 80., 240., 750., 2200., 6600., 15_000.] {
            assert!(level(&mut flat, hz).abs() < 0.01, "{hz}");
        }
    }

    /// Gain in dB of the analog circuit, from its impedances.
    fn analog(eq: &Graphic, hz: f64) -> f64 {
        let w = TAU * hz;
        let (mut top, mut bottom) = ((1., 0.), (1., 0.));
        for (band, (ohms, farads, henries)) in eq.bands.iter().zip(BANDS) {
            let (re, im) = (
                ohms + SLIDER * band.x * (1. - band.x),
                w * henries - 1. / (w * farads),
            );
            let size = re * re + im * im;
            let (g, b) = (ARM * re / size, -ARM * im / size);
            top = (top.0 + band.x * g, top.1 + band.x * b);
            bottom = (bottom.0 + (1. - band.x) * g, bottom.1 + (1. - band.x) * b);
        }
        10. * ((top.0 * top.0 + top.1 * top.1) / (bottom.0 * bottom.0 + bottom.1 * bottom.1))
            .log10()
    }

    #[test]
    fn follows_the_analog_circuit_at_any_setting() {
        for sliders in [
            [0.8, 0.15, -0.8, 0.15, 0.8],
            [-1., 1., -0.3, 0.6, -1.],
            [1.; 5],
        ] {
            let mut digital = eq(sliders);
            for hz in [
                50., 80., 160., 240., 500., 759., 1500., 2197., 4000., 6530., 12_000.,
            ] {
                let (got, want) = (level(&mut digital, hz), analog(&digital, hz));
                assert!((got - want).abs() < 0.25, "{sliders:?} {hz} {got} {want}");
            }
        }
    }

    #[test]
    fn each_slider_moves_its_own_band_by_the_circuit_range() {
        // The centred neighbours load the amplifier a little, so a band
        // reaches less than its own 1 + 3.32k / R.
        for (i, hz) in [80., 240., 759., 2197., 6530.].into_iter().enumerate() {
            let mut sliders = [0.; 5];
            sliders[i] = 1.;
            let boost = level(&mut eq(sliders), hz);
            sliders[i] = -1.;
            let cut = level(&mut eq(sliders), hz);
            assert!((10. ..16.).contains(&boost), "{hz} {boost}");
            assert!((boost + cut).abs() < 0.3, "{hz} {boost} {cut}");
            sliders[i] = 0.5;
            let half = level(&mut eq(sliders), hz);
            assert!((half / boost - 0.5).abs() < 0.12, "{hz} {half}");
            // These are broad bands: three octaves away some of it is left.
            let away = level(&mut eq(sliders), hz * if i < 3 { 8. } else { 0.125 });
            assert!(away.abs() < 0.6 * half, "{hz} {away} {half}");
        }
    }

    #[test]
    fn the_v_curve_scoops_the_middle() {
        let mut v = eq([0.8, 0.15, -0.8, 0.15, 0.8]);
        let (low, mid, high) = (
            level(&mut v, 90.),
            level(&mut v, 750.),
            level(&mut v, 5000.),
        );
        assert!(low > 6. && high > 4. && mid < -8., "{low} {mid} {high}");
    }
}
