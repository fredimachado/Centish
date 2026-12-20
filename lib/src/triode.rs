//! One 12AX7 triode with its cathode circuit, solved against a plate load
//! line on every sample.
//!
//! Plate current follows Koren's 12AX7 fit with its smoothing simplified:
//! `I = K * E^1.4`, `E = Vgk + Vpk / mu`, eased to zero around cutoff.
//! https://www.normankoren.com/Audio/Tubemodspice_article.html
//!
//! With a resistive load and cathode both `Vgk` and `Vpk` fall as current
//! rises, so `E = e - a * I`. Substituting `w = E` gives `w + a K w^1.4 = e`,
//! and scaling `w` by `(a K)^2.5` turns that into `s + s^1.4 = x` for every
//! load. `Curve` tabulates that one function, so no stage iterates.
use std::sync::OnceLock;

pub const MU: f64 = 100.;
const PER_MU: f64 = 1. / MU;
const K: f64 = 2. / 1060.;
const EXPONENT: f64 = 1.4;
/// The grid draws current above this grid to cathode voltage, rising with
/// the square of the excess: about 0.2 mA at +0.5 V and 0.6 mA at +1 V.
const GRID_ON: f64 = -0.3;
const GRID_K: f64 = 3.55e-4;

/// The table has 64 points to each doubling of `x`, from 2^-20 to 2^13,
/// found straight from the bits of the number: no logarithm or root.
const SHIFT: u32 = 46;
const FIRST: u64 = (1023 - 20) << 6;
const TABLE: usize = 33 * 64 + 2;
const SMALLEST: f64 = 1. / (1u64 << 20) as f64;

/// Solutions of `s + s^1.4 = x`.
#[derive(Clone, Copy, Default)]
pub struct Curve(&'static [f64]);

fn solve(x: f64) -> f64 {
    let mut s = x.min(x.powf(1. / EXPONENT));
    for _ in 0..40 {
        let f = s + s.powf(EXPONENT) - x;
        s = (s - f / (1. + EXPONENT * s.powf(EXPONENT - 1.))).max(0.);
    }
    s
}

impl Curve {
    /// Builds the table on first use. Call from `prepare`, never `process`.
    pub fn shared() -> Self {
        static CURVE: OnceLock<Box<[f64]>> = OnceLock::new();
        Self(CURVE.get_or_init(|| {
            (0..TABLE as u64)
                .map(|i| solve(f64::from_bits((FIRST + i) << SHIFT)))
                .collect()
        }))
    }

    #[inline]
    fn at(&self, x: f64) -> f64 {
        let bits = x.to_bits();
        let i = (bits >> SHIFT).wrapping_sub(FIRST) as usize;
        match (self.0.get(i), self.0.get(i.wrapping_add(1))) {
            (Some(a), Some(b)) => {
                let along = (bits & ((1 << SHIFT) - 1)) as f64 * (1. / (1u64 << SHIFT) as f64);
                a + (b - a) * along
            }
            // Before `prepare`.
            _ if self.0.is_empty() => 0.,
            // Next to nothing: the curve is a straight line from zero.
            _ if x < SMALLEST => x * (self.0[0] / SMALLEST),
            // Far beyond any drive a stage can reach.
            _ => solve(x),
        }
    }
}

/// Clamp of a grid driven positive. `open` is the voltage the driving
/// circuit would put on the grid with no current drawn and `ohms` its
/// resistance for this sample. Returns the grid voltage and its current.
#[inline]
pub fn grid(open: f64, ohms: f64, cathode: f64) -> (f64, f64) {
    let excess = open - cathode - GRID_ON;
    if excess <= 0. {
        return (open, 0.);
    }
    // u + ohms * GRID_K * u^2 = excess, in the form that stays exact for
    // small currents.
    let u = 2. * excess / (1. + (1. + 4. * ohms * GRID_K * excess).sqrt());
    (cathode + GRID_ON + u, GRID_K * u * u)
}

/// Plate current this close to idle counts as idle, so that a stage at rest
/// passes exactly nothing on. A hundredth of a picoamp.
const STILL: f64 = 1e-14;

#[derive(Clone, Copy, Default)]
pub struct Triode {
    curve: Curve,
    knee_squared: f64,
    // The supply and the resistor from it to the plate.
    supply: f64,
    feed: f64,
    // Cathode resistor, bypassed by a capacitor behind a series resistance.
    resistor: f64,
    bypass: f64,
    series: f64,
    // The capacitor's voltage and current as what they differ by from idle,
    // so that they fall away to exactly nothing when the signal does.
    cap_v: f64,
    cap_i: f64,
    impedance: f64,
    load: f64,
    slope: f64,
    scale: f64,
    // Reciprocals of what every sample would otherwise divide by.
    per_branch: f64,
    per_slope: f64,
    per_scale: f64,
    per_drop: f64,
    /// Plate current at idle, and the plate voltage it leaves with nothing
    /// more drawn from the load.
    idle: f64,
    open: f64,
    /// The cathode's idle voltage, and the same without the drop the idle
    /// current makes across this sample's cathode impedance.
    seat: f64,
    rest: f64,
    /// Cathode and plate voltage after the latest sample.
    pub cathode: f64,
    pub plate: f64,
}

impl Triode {
    /// `supply` volts reach the plate through `feed` ohms.
    /// `knee` is the width in volts of the bend into cutoff.
    pub fn prepare(&mut self, curve: Curve, supply: f64, feed: f64, knee: f64) {
        *self = Self {
            curve,
            knee_squared: knee * knee,
            supply,
            feed,
            ..Self::default()
        };
    }

    /// `farads` of zero leaves the cathode resistor unbypassed.
    pub fn set_cathode(&mut self, ohms: f64, farads: f64, series: f64, oversampled_rate: f64) {
        self.resistor = ohms;
        self.bypass = 2. * farads * oversampled_rate;
        self.series = series;
        self.per_branch = 1. / (1. + self.bypass * series);
        self.impedance = 1. / (1. / ohms + self.bypass * self.per_branch);
        self.set_load(self.load);
    }

    /// The resistance the plate works into for one sample: the feed beside
    /// everything the stage drives.
    pub fn set_load(&mut self, ohms: f64) {
        self.load = ohms;
        if ohms <= 0. {
            return;
        }
        self.slope = self.impedance + (ohms + self.impedance) / MU;
        self.scale = (self.slope * K).powf(1. / (EXPONENT - 1.));
        (self.per_slope, self.per_scale) = (1. / self.slope, 1. / self.scale);
        self.per_drop = 1. / (ohms + self.impedance);

        // Find the idle current: where `tick` stands still with the grid
        // at ground.
        let held = self.resistor - self.impedance;
        let (mut low, mut high) = (0., self.supply / self.feed);
        for _ in 0..64 {
            let amps = 0.5 * (low + high);
            let rest = held * amps;
            let seen = self.supply + (ohms - self.feed) * amps;
            if self.current((seen - rest) * PER_MU - rest) > amps {
                low = amps;
            } else {
                high = amps;
            }
        }
        // The bypass capacitor keeps whatever signal it holds.
        let amps = 0.5 * (low + high);
        self.idle = amps;
        self.open = self.supply + (ohms - self.feed) * amps;
        self.seat = self.resistor * amps;
        self.rest = held * amps;
    }

    #[inline]
    fn current(&self, drive: f64) -> f64 {
        let eased = 0.5 * (drive + (drive * drive + self.knee_squared).sqrt());
        (eased - self.curve.at(self.scale * eased) * self.per_scale) * self.per_slope
    }

    /// One sample. `grid` is the grid voltage, `moved` how far the plate
    /// would be from its idle voltage if its current stayed at idle, and
    /// `grid_current` returns through the cathode. Returns the change in
    /// plate current from idle.
    #[inline]
    pub fn tick(&mut self, grid: f64, moved: f64, grid_current: f64) -> f64 {
        let history = self.bypass * self.cap_v + self.cap_i;
        let shift = self.impedance * (history * self.per_branch + grid_current);
        let rest = self.rest + shift;
        let supply = self.open + moved;
        // The plate can be pulled down to the cathode and no further, which
        // the law above does not know once the grid is positive.
        let most = ((supply - rest) * self.per_drop).max(0.);
        let amps = self
            .current(grid - rest + (supply - rest) * PER_MU)
            .min(most);
        let change = amps - self.idle;
        let change = if change.abs() < STILL { 0. } else { change };
        let swing = shift + self.impedance * change;
        self.cathode = self.seat + swing;
        self.plate = supply - self.load * amps;
        let through = (self.bypass * swing - history) * self.per_branch;
        self.cap_v = swing - through * self.series;
        self.cap_i = through;
        change
    }

    /// Ends a decay at exact rest. Call every few samples.
    pub fn flush(&mut self) {
        if self.cap_v.abs() < 1e-18 && self.cap_i.abs() < 1e-18 {
            (self.cap_v, self.cap_i) = (0., 0.);
        }
    }

    /// Idle, as after warming up.
    pub fn reset(&mut self) {
        self.cathode = self.seat;
        self.plate = self.supply - self.feed * self.idle;
        (self.cap_v, self.cap_i) = (0., 0.);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A stage from 300 V, working into its plate resistor alone.
    fn stage(plate: f64, cathode: f64, farads: f64) -> Triode {
        let mut t = Triode::default();
        t.prepare(Curve::shared(), 300., plate, 0.6);
        t.set_cathode(cathode, farads, 0., 384_000.);
        t.set_load(plate);
        t.reset();
        t
    }

    #[test]
    fn the_table_solves_its_equation() {
        let curve = Curve::shared();
        for x in [0., 1e-6, 0.003, 0.4, 1., 7.5, 90., 2500., 4095., 9000.] {
            let s = curve.at(x);
            assert!((s + s.powf(1.4) - x).abs() < 2e-5 * (1. + x), "{x} {s}");
        }
    }

    #[test]
    fn idles_where_a_12ax7_does_and_stays_there() {
        // 100k plate load and 1.5k cathode resistor from 300 V.
        let mut t = stage(100e3, 1500., 15e-6);
        assert!((0.9e-3..1.3e-3).contains(&t.idle), "{}", t.idle);
        assert!((1.3..2.0).contains(&t.cathode) && (170. ..210.).contains(&t.plate));
        // The easing into cutoff adds a little current at idle, no more.
        let drive = -t.cathode + (t.plate - t.cathode) / MU;
        let law = K * drive.powf(1.4);
        assert!(t.idle > law && t.idle < 1.2 * law, "{} {law}", t.idle);
        let (cathode, plate) = (t.cathode, t.plate);
        for _ in 0..1000 {
            assert_eq!(t.tick(0., 0., 0.), 0.);
        }
        assert!((t.cathode - cathode).abs() < 1e-9 && (t.plate - plate).abs() < 1e-9);
    }

    #[test]
    fn a_new_load_moves_the_idle_point_without_a_sound() {
        let mut t = stage(100e3, 1500., 15e-6);
        for ohms in [40e3, 75e3, 99e3] {
            t.set_load(ohms);
            assert_eq!(t.tick(0., 0., 0.), 0.);
            assert!((170. ..210.).contains(&t.plate), "{}", t.plate);
        }
    }

    #[test]
    fn gain_cutoff_and_saturation_are_those_of_a_loaded_triode() {
        let mut t = stage(100e3, 1500., 15e-6);
        let rest = t.plate;
        // Small signal: about 60 into 100k, inverted.
        let gain =
            -100e3 * (t.tick(0.01, 0., 0.) - stage(100e3, 1500., 15e-6).tick(-0.01, 0., 0.)) / 0.02;
        assert!((-72. ..-50.).contains(&gain), "{gain}");
        // Far negative: no current, plate at the supply.
        let mut t = stage(100e3, 1500., 15e-6);
        let change = t.tick(-40., 0., 0.);
        assert!(t.idle + change < 2e-6 && t.plate > 299.5, "{}", t.plate);
        // Grid held just positive: the plate bottoms out well below idle.
        let mut t = stage(100e3, 1500., 15e-6);
        let change = t.tick(t.cathode + 1., 0., 0.);
        assert!(
            change > t.idle && (15. ..80.).contains(&t.plate),
            "{}",
            t.plate
        );
        assert!(rest > 170.);
    }

    #[test]
    fn an_unbypassed_cathode_follows_the_grid_and_lowers_gain() {
        let mut t = stage(274e3, 3320., 0.);
        t.set_load(150e3);
        t.reset();
        let k0 = t.cathode;
        let gain = 150e3 * t.tick(0.1, 0., 0.) / 0.1;
        assert!((15. ..32.).contains(&gain), "{gain}");
        assert!(t.cathode > k0 && t.cathode < k0 + 0.1);
    }

    #[test]
    fn grid_current_clamps_softly_and_only_when_driven_positive() {
        assert_eq!(grid(-2., 100e3, 1.5), (-2., 0.));
        let (v, i) = grid(20., 100e3, 1.5);
        assert!((1.6..2.2).contains(&v) && i > 0.);
        assert!((v + 100e3 * i - 20.).abs() < 1e-9);
        // A low source resistance lets the grid go further positive.
        assert!(grid(20., 2e3, 1.5).0 > 3. + 1.5);
    }
}
