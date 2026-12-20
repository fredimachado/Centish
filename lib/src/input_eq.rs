//! Linear input EQ in double precision, ahead of the first valve.
use crate::one_pole::OnePole;
use std::f64::consts::PI;

const LOW_CUT_OFF: f64 = 20.;
const HIGH_CUT_OFF: f64 = 20_000.;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum BandKind {
    Peaking,
    LowShelf,
    HighShelf,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Settings {
    pub(crate) kind: BandKind,
    pub(crate) frequency: f64,
    pub(crate) q: f64,
    pub(crate) gain: f64,
    pub(crate) low_cut: f64,
    pub(crate) high_cut: f64,
    pub(crate) definition: f64,
}

#[derive(Default)]
struct Band {
    a: [f64; 3],
    mix: [f64; 3],
    state: [f64; 2],
}

#[cfg(test)]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct EqWork {
    pub(crate) history_clears: usize,
    pub(crate) ticks: usize,
    pub(crate) band_designs: usize,
    pub(crate) low_cut_designs: usize,
    pub(crate) high_cut_designs: usize,
    pub(crate) definition_designs: usize,
}

#[derive(Default)]
pub(crate) struct InputEq {
    rate: f64,
    applied: Option<Settings>,
    band: Band,
    low_cut: OnePole,
    high_cut: OnePole,
    definition: OnePole,
    tilt: f64,
    #[cfg(test)]
    work: EqWork,
}

impl Band {
    fn set(&mut self, rate: f64, settings: Settings) {
        let a = 10_f64.powf(settings.gain / 40.);
        let g = (PI * (settings.frequency / rate).min(0.49)).tan();
        let (g, k, mix) = match settings.kind {
            BandKind::Peaking => {
                let k = 1. / (settings.q * a);
                (g, k, [1., k * (a * a - 1.), 0.])
            }
            BandKind::LowShelf => {
                let k = 1. / settings.q;
                (g / a.sqrt(), k, [1., k * (a - 1.), a * a - 1.])
            }
            BandKind::HighShelf => {
                let k = 1. / settings.q;
                (g * a.sqrt(), k, [a * a, k * (1. - a) * a, 1. - a * a])
            }
        };
        let a1 = 1. / (1. + g * (g + k));
        let a2 = g * a1;
        self.a = [a1, a2, g * a2];
        self.mix = mix;
    }

    fn reset(&mut self) {
        self.state = [0.; 2];
    }

    #[inline]
    fn tick(&mut self, x: f64) -> f64 {
        let v3 = x - self.state[1];
        let v1 = self.a[0] * self.state[0] + self.a[1] * v3;
        let v2 = self.state[1] + self.a[1] * self.state[0] + self.a[2] * v3;
        self.state = [2. * v1 - self.state[0], 2. * v2 - self.state[1]];
        if self.state[0].abs() < 1e-30 && self.state[1].abs() < 1e-30 {
            self.state = [0.; 2];
        }
        self.mix[0] * x + self.mix[1] * v1 + self.mix[2] * v2
    }
}

impl InputEq {
    pub(crate) fn prepare(&mut self, rate: f64) {
        self.rate = rate;
        self.applied = None;
        self.reset();
    }

    pub(crate) fn set(&mut self, settings: Settings) {
        let prev = self.applied;

        if settings.gain == 0. {
            if prev.is_some_and(|old| old.gain != 0.) {
                self.band.reset();
            }
        } else if prev.is_none_or(|old| {
            old.gain == 0.
                || old.kind != settings.kind
                || old.frequency != settings.frequency
                || old.q != settings.q
                || old.gain != settings.gain
        }) {
            #[cfg(test)]
            {
                self.work.band_designs += 1;
            }
            self.band.set(self.rate, settings);
        }

        if settings.low_cut <= LOW_CUT_OFF {
            if prev.is_some_and(|old| old.low_cut > LOW_CUT_OFF) {
                self.low_cut.reset();
            }
        } else if prev.is_none_or(|old| old.low_cut != settings.low_cut) {
            #[cfg(test)]
            {
                self.work.low_cut_designs += 1;
            }
            self.low_cut.set(self.rate, settings.low_cut);
        }

        if prev.is_none_or(|old| old.high_cut != settings.high_cut) {
            #[cfg(test)]
            {
                self.work.high_cut_designs += 1;
            }
            self.high_cut.set(self.rate, settings.high_cut);
        }

        if settings.definition == 0. {
            if prev.is_some_and(|old| old.definition != 0.) {
                self.definition.reset();
            }
            self.tilt = 1.;
        } else if prev.is_none_or(|old| old.definition != settings.definition) {
            #[cfg(test)]
            {
                self.work.definition_designs += 1;
            }
            let tilt = 10_f64.powf(0.6 * settings.definition / 20.);
            self.tilt = tilt;
            self.definition.set(self.rate, 1000. * tilt);
        }

        self.applied = Some(settings);
    }

    pub(crate) fn reset(&mut self) {
        #[cfg(test)]
        {
            self.work.history_clears += 1;
        }
        self.band.reset();
        self.low_cut.reset();
        self.high_cut.reset();
        self.definition.reset();
    }

    pub(crate) fn rest(&mut self) {
        if self.applied.take().is_some() {
            self.reset();
        }
    }

    pub(crate) fn is_resting(&self) -> bool {
        self.applied.is_none()
    }

    #[inline]
    pub(crate) fn tick(&mut self, mut x: f64) -> f64 {
        let Some(settings) = self.applied else {
            return x;
        };
        #[cfg(test)]
        {
            self.work.ticks += 1;
        }
        if settings.gain != 0. {
            x = self.band.tick(x);
        }
        if settings.low_cut > LOW_CUT_OFF {
            x = self.low_cut.tick(x).1;
        }
        let (low, _) = self.high_cut.tick(x);
        if settings.high_cut < HIGH_CUT_OFF {
            x = low;
        }
        if settings.definition != 0. {
            let (low, high) = self.definition.tick(x);
            x = self.tilt * high + low / self.tilt;
        }
        x
    }

    #[cfg(test)]
    pub(crate) fn work(&self) -> EqWork {
        self.work
    }

    #[cfg(test)]
    pub(crate) fn applied(&self) -> Option<Settings> {
        self.applied
    }

    #[cfg(test)]
    pub(crate) fn sections_have_history(&self) -> [bool; 4] {
        let pole_nonzero = |mut pole: OnePole| pole.tick(0.) != (0., 0.);
        [
            self.band.state != [0., 0.],
            pole_nonzero(self.low_cut),
            pole_nonzero(self.high_cut),
            pole_nonzero(self.definition),
        ]
    }

    #[cfg(test)]
    pub(crate) fn histories_are_zero(&self) -> bool {
        self.sections_have_history() == [false; 4]
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f64::consts::{PI, TAU};

    const RATES: [f64; 6] = [128_000., 176_400., 192_000., 352_800., 768_000., 3_072_000.];

    const EXPECTED_FREQUENCIES: [f64; 14] = [
        20., 50., 100., 200., 300., 500., 700., 1000., 1500., 2000., 3000., 5000., 7000., 10000.,
    ];

    fn neutral() -> Settings {
        Settings {
            kind: BandKind::Peaking,
            frequency: 1000.,
            q: 0.707,
            gain: 0.,
            low_cut: LOW_CUT_OFF,
            high_cut: HIGH_CUT_OFF,
            definition: 0.,
        }
    }

    fn eq_at(rate: f64, settings: Settings) -> InputEq {
        let mut eq = InputEq::default();
        eq.prepare(rate);
        eq.set(settings);
        eq
    }

    fn parse_reference(text: &str) -> Result<Vec<Vec<f64>>, String> {
        let rows: Vec<Vec<f64>> =
            soundor::json::from_json(text).map_err(|err| format!("json parse: {err}"))?;
        if rows.len() != 10 {
            return Err(format!("expected 10 rows, got {}", rows.len()));
        }
        let freqs = &rows[0];
        if freqs.len() != EXPECTED_FREQUENCIES.len() {
            return Err(format!(
                "expected {} frequencies, got {}",
                EXPECTED_FREQUENCIES.len(),
                freqs.len()
            ));
        }
        if freqs.iter().any(|v| !v.is_finite()) {
            return Err("non-finite frequency".into());
        }
        if freqs.as_slice() != EXPECTED_FREQUENCIES {
            return Err(format!("unexpected frequency row: {freqs:?}"));
        }
        for (i, row) in rows[1..].iter().enumerate() {
            if row.len() != 7 + EXPECTED_FREQUENCIES.len() {
                return Err(format!(
                    "row {} expected {} columns, got {}",
                    i + 1,
                    7 + EXPECTED_FREQUENCIES.len(),
                    row.len()
                ));
            }
            if row.iter().any(|v| !v.is_finite()) {
                return Err(format!("row {} contains non-finite value", i + 1));
            }
            let kind = row[0];
            if kind != 0. && kind != 1. && kind != 2. {
                return Err(format!("row {} invalid type index {kind}", i + 1));
            }
            if !(20. ..=20_000.).contains(&row[1])
                || !(0.1..=4.).contains(&row[2])
                || !(-12. ..=12.).contains(&row[3])
                || !(20. ..=1000.).contains(&row[4])
                || !(1000. ..=20_000.).contains(&row[5])
                || !(-10. ..=10.).contains(&row[6])
            {
                return Err(format!(
                    "row {} setting out of range: {:?}",
                    i + 1,
                    &row[..7]
                ));
            }
        }
        Ok(rows)
    }

    fn reference() -> Vec<Vec<f64>> {
        parse_reference(include_str!("../tests/input-eq-reference.json"))
            .expect("shared input-eq reference json must be valid")
    }

    fn row_settings(row: &[f64]) -> Settings {
        let kind = match row[0] as u8 {
            0 => BandKind::Peaking,
            1 => BandKind::LowShelf,
            2 => BandKind::HighShelf,
            other => panic!("unexpected type index {other}"),
        };
        Settings {
            kind,
            frequency: row[1],
            q: row[2],
            gain: row[3],
            low_cut: row[4],
            high_cut: row[5],
            definition: row[6],
        }
    }

    fn signal(n: usize) -> f64 {
        (n as f64 * 0.073).sin() * 0.45
            + (n as f64 * 0.019).cos() * 0.3
            + (n as f64 * 0.311).sin() * 0.15
    }

    fn pole_probe(mut pole: OnePole) -> (f64, f64) {
        pole.tick(0.)
    }

    fn pole_is_zero(pole: OnePole) -> bool {
        pole_probe(pole) == (0., 0.)
    }

    fn design_counts(eq: &InputEq) -> [usize; 4] {
        let w = eq.work();
        [
            w.band_designs,
            w.low_cut_designs,
            w.high_cut_designs,
            w.definition_designs,
        ]
    }

    fn design_deltas(before: [usize; 4], after: [usize; 4]) -> [usize; 4] {
        std::array::from_fn(|i| after[i] - before[i])
    }

    /// Measure steady-state sine gain in dB by exact 2x2 least-squares quadrature
    /// over consecutive windows until converged.
    fn level(eq: &mut InputEq, rate: f64, hz: f64) -> f64 {
        eq.reset();
        let w = TAU * hz / rate;
        let cycles = (0.01 * hz).ceil().max(2.);
        let window = (cycles * rate / hz).round().max(16.) as usize;
        let mut n = 0usize;
        let mut prev_db = f64::NAN;
        for step in 0..200 {
            let (mut cc, mut ss, mut cs, mut yc, mut ys) = (0., 0., 0., 0., 0.);
            for _ in 0..window {
                let phase = w * n as f64;
                let (s, c) = phase.sin_cos();
                let y = eq.tick(s);
                assert!(
                    y.is_finite(),
                    "non-finite output at rate={rate} hz={hz} n={n}"
                );
                cc += c * c;
                ss += s * s;
                cs += c * s;
                yc += y * c;
                ys += y * s;
                n += 1;
            }
            let det = cc * ss - cs * cs;
            let a = (ss * yc - cs * ys) / det;
            let b = (cc * ys - cs * yc) / det;
            let db = 20. * a.hypot(b).log10();
            if step >= 1 && (db - prev_db).abs() < 1e-4 {
                return db;
            }
            prev_db = db;
        }
        panic!("sine measurement did not converge at rate={rate} hz={hz} (last={prev_db})");
    }

    /// Independent analog transfer-function magnitude in dB from docs/input-eq.md.
    fn analog(settings: Settings, hz: f64) -> f64 {
        let mut db = 0.;
        if settings.gain != 0. {
            let a = 10_f64.powf(settings.gain / 40.);
            let w = hz / settings.frequency;
            let w2 = w * w;
            let q = settings.q;
            let (num, den) = match settings.kind {
                BandKind::Peaking => (
                    (1. - w2).powi(2) + (w * a / q).powi(2),
                    (1. - w2).powi(2) + (w / (a * q)).powi(2),
                ),
                BandKind::LowShelf => {
                    let sq = a.sqrt();
                    (
                        a * a * ((a - w2).powi(2) + (w * sq / q).powi(2)),
                        (1. - a * w2).powi(2) + (w * sq / q).powi(2),
                    )
                }
                BandKind::HighShelf => {
                    let sq = a.sqrt();
                    (
                        a * a * ((1. - a * w2).powi(2) + (w * sq / q).powi(2)),
                        (a - w2).powi(2) + (w * sq / q).powi(2),
                    )
                }
            };
            db += 10. * (num / den).log10();
        }
        if settings.low_cut > LOW_CUT_OFF {
            let w = hz / settings.low_cut;
            db += 10. * ((w * w) / (1. + w * w)).log10();
        }
        if settings.high_cut < HIGH_CUT_OFF {
            let w = hz / settings.high_cut;
            db += 10. * (1. / (1. + w * w)).log10();
        }
        if settings.definition != 0. {
            let t = 10_f64.powf(0.6 * settings.definition / 20.);
            let w = hz / 1000.;
            db += 10. * ((1. + (t * w).powi(2)) / (t * t + w * w)).log10();
        }
        db
    }

    /// Independent bilinear-transform (trapezoidal) digital magnitude oracle in dB,
    /// evaluated from the transfer functions with prewarped frequency ratios.
    fn digital(settings: Settings, rate: f64, hz: f64) -> f64 {
        let u = (PI * hz / rate).tan();
        let warped = |corner: f64| (PI * (corner / rate).min(0.49)).tan();
        let mut db = 0.;
        if settings.gain != 0. {
            let a = 10_f64.powf(settings.gain / 40.);
            let w = u / warped(settings.frequency);
            let w2 = w * w;
            let q = settings.q;
            let (num, den) = match settings.kind {
                BandKind::Peaking => (
                    (1. - w2).powi(2) + (w * a / q).powi(2),
                    (1. - w2).powi(2) + (w / (a * q)).powi(2),
                ),
                BandKind::LowShelf => {
                    let sq = a.sqrt();
                    (
                        a * a * ((a - w2).powi(2) + (w * sq / q).powi(2)),
                        (1. - a * w2).powi(2) + (w * sq / q).powi(2),
                    )
                }
                BandKind::HighShelf => {
                    let sq = a.sqrt();
                    (
                        a * a * ((1. - a * w2).powi(2) + (w * sq / q).powi(2)),
                        (a - w2).powi(2) + (w * sq / q).powi(2),
                    )
                }
            };
            db += 10. * (num / den).log10();
        }
        if settings.low_cut > LOW_CUT_OFF {
            let w = u / warped(settings.low_cut);
            db += 10. * ((w * w) / (1. + w * w)).log10();
        }
        if settings.high_cut < HIGH_CUT_OFF {
            let w = u / warped(settings.high_cut);
            db += 10. * (1. / (1. + w * w)).log10();
        }
        if settings.definition != 0. {
            let t = 10_f64.powf(0.6 * settings.definition / 20.);
            // The digital pole is placed at 1000 * tilt and mixed as tilt * hp + lp / tilt.
            let wp = u / warped(1000. * t);
            let num = 1. + (t * t * wp).powi(2);
            let den = t * t * (1. + wp * wp);
            db += 10. * (num / den).log10();
        }
        db
    }

    #[test]
    fn reference_rows_match_the_analog_prototypes() {
        let rows = reference();
        let freqs = &rows[0];
        let mut checked = 0usize;
        for (row_idx, row) in rows[1..].iter().enumerate() {
            let settings = row_settings(row);
            for (col_idx, &hz) in freqs.iter().enumerate() {
                let want = row[7 + col_idx];
                let got = analog(settings, hz);
                assert!(
                    (got - want).abs() <= 0.051,
                    "row {} hz={hz}: analog={got:.4} table={want:.1}",
                    row_idx + 1
                );
                checked += 1;
            }
        }
        assert_eq!(checked, 126);

        // Reference reader rejects malformed data.
        assert!(parse_reference("not json").is_err());
        assert!(parse_reference("[]").is_err());
        assert!(parse_reference(r#"[[20, 50]]"#).is_err());
        let valid = include_str!("../tests/input-eq-reference.json");
        // Missing frequency
        let missing_freq = parse_reference(&valid.replacen(", 10000]", "]", 1))
            .expect_err("missing frequency must be rejected");
        assert!(
            missing_freq.contains("expected 14 frequencies, got 13"),
            "unexpected error: {missing_freq}"
        );
        // Reordered frequency
        assert!(parse_reference(&valid.replacen("20, 50", "50, 20", 1)).is_err());
        // Non-numeric cell
        assert!(parse_reference(&valid.replacen("0.707", "\"bad\"", 1)).is_err());
        // Illegal type index
        assert!(parse_reference(&valid.replacen("[0, 800", "[3, 800", 1)).is_err());
        assert!(parse_reference(&valid.replacen("[0, 800", "[0.5, 800", 1)).is_err());
        // Wrong column count in a data row
        assert!(parse_reference(&valid.replacen(", 0.1]", "]", 1)).is_err());
        // Non-finite number (overflow to inf in f64::from_str)
        assert!(parse_reference(&valid.replacen("0.707", "1e999", 1)).is_err());
    }

    #[test]
    fn input_eq_tracks_the_reference_at_oversampled_rates() {
        let rows = reference();
        let freqs = &rows[0];

        // 1. All nine reference rows across all six oversampled rates.
        for rate in RATES {
            for (row_idx, row) in rows[1..].iter().enumerate() {
                let settings = row_settings(row);
                let mut eq = eq_at(rate, settings);
                for &hz in freqs {
                    let measured = level(&mut eq, rate, hz);
                    let want_digital = digital(settings, rate, hz);
                    let want_analog = analog(settings, hz);
                    assert!(
                        (measured - want_digital).abs() < 0.01,
                        "row {} rate={rate} hz={hz}: measured={measured:.5} digital={want_digital:.5}",
                        row_idx + 1
                    );
                    let is_hc_5k_128k_10k = row_idx == 5 && rate == 128_000. && hz == 10_000.;
                    if is_hc_5k_128k_10k {
                        let diff = (measured - want_analog).abs();
                        assert!(
                            (diff - 0.10684).abs() < 0.002,
                            "5 kHz High Cut 128 kHz @ 10 kHz discrepancy shifted: {diff:.5} dB"
                        );
                    } else {
                        assert!(
                            (measured - want_analog).abs() <= 0.1,
                            "row {} rate={rate} hz={hz}: measured={measured:.5} analog={want_analog:.5}",
                            row_idx + 1
                        );
                    }
                }
            }
        }

        // 2. Digital-accuracy examples from docs/input-eq.md + section 6 high-Q exception, up to 16 kHz.
        let accuracy_cases: [(&str, Settings); 9] = [
            (
                "Peaking 8 kHz Q 1 +12 dB",
                Settings {
                    frequency: 8000.,
                    q: 1.,
                    gain: 12.,
                    ..neutral()
                },
            ),
            (
                "High Shelf 10 kHz Q 0.707 +12 dB",
                Settings {
                    kind: BandKind::HighShelf,
                    frequency: 10_000.,
                    q: 0.707,
                    gain: 12.,
                    ..neutral()
                },
            ),
            (
                "High Shelf 3 kHz Q 1.5 -12 dB",
                Settings {
                    kind: BandKind::HighShelf,
                    frequency: 3000.,
                    q: 1.5,
                    gain: -12.,
                    ..neutral()
                },
            ),
            (
                "High Cut 5 kHz",
                Settings {
                    high_cut: 5000.,
                    ..neutral()
                },
            ),
            (
                "High Cut 12 kHz",
                Settings {
                    high_cut: 12_000.,
                    ..neutral()
                },
            ),
            (
                "Low Cut 1 kHz",
                Settings {
                    low_cut: 1000.,
                    ..neutral()
                },
            ),
            (
                "Definition +10",
                Settings {
                    definition: 10.,
                    ..neutral()
                },
            ),
            (
                "Definition -10",
                Settings {
                    definition: -10.,
                    ..neutral()
                },
            ),
            (
                "Peaking 15 kHz Q 4 +12 dB (section 6)",
                Settings {
                    frequency: 15_000.,
                    q: 4.,
                    gain: 12.,
                    ..neutral()
                },
            ),
        ];

        let probe_hz = [1000., 5000., 10_000., 12_000., 16_000.];
        for rate in RATES {
            for (name, settings) in accuracy_cases {
                let mut eq = eq_at(rate, settings);
                for hz in probe_hz {
                    let measured = level(&mut eq, rate, hz);
                    let want_digital = digital(settings, rate, hz);
                    let want_analog = analog(settings, hz);
                    let digital_err = (measured - want_digital).abs();
                    let analog_err = (measured - want_analog).abs();
                    assert!(
                        digital_err < 0.01,
                        "{name} rate={rate} hz={hz}: measured={measured:.5} digital={want_digital:.5}"
                    );
                    let known_128k_exception = if rate == 128_000. {
                        match (name, hz as u32) {
                            ("Peaking 8 kHz Q 1 +12 dB", 10_000) => Some(0.11659),
                            ("Peaking 8 kHz Q 1 +12 dB", 16_000) => Some(0.30270),
                            ("High Cut 5 kHz", 10_000) => Some(0.10684),
                            ("High Cut 5 kHz", 16_000) => Some(0.38381),
                            ("Peaking 15 kHz Q 4 +12 dB (section 6)", 10_000) => Some(0.13303),
                            ("Peaking 15 kHz Q 4 +12 dB (section 6)", 12_000) => Some(0.30471),
                            ("Peaking 15 kHz Q 4 +12 dB (section 6)", 16_000) => Some(0.40292),
                            _ => None,
                        }
                    } else {
                        None
                    };
                    if let Some(expected_diff) = known_128k_exception {
                        println!(
                            "DIGITAL_EXCEPTION {name} rate={rate:.0} hz={hz:.0} measured={measured:.6} digital={want_digital:.6} analog={want_analog:.6} analog_diff={analog_err:.6}"
                        );
                        assert!(
                            (analog_err - expected_diff).abs() < 0.002,
                            "{name} rate={rate} hz={hz}: expected analog diff ~{expected_diff}, got {analog_err:.6}"
                        );
                    } else {
                        let limit = if hz <= 10_000. { 0.1 } else { 0.3 };
                        assert!(
                            analog_err <= limit,
                            "{name} rate={rate} hz={hz}: measured={measured:.5} analog={want_analog:.5} err={analog_err:.5} > {limit}"
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn peaking_cuts_mirror_boosts_and_shelves_cross_half_gain() {
        let rate = 352_800.;
        for (q, gain) in [(0.1, 6.), (0.707, 6.), (2., 12.), (4., 12.)] {
            let boost = Settings {
                kind: BandKind::Peaking,
                frequency: 1000.,
                q,
                gain,
                ..neutral()
            };
            let cut = Settings {
                gain: -gain,
                ..boost
            };
            let mut eq_boost = eq_at(rate, boost);
            let mut eq_cut = eq_at(rate, cut);

            assert!((level(&mut eq_boost, rate, 1000.) - gain).abs() < 0.02);
            assert!((level(&mut eq_cut, rate, 1000.) + gain).abs() < 0.02);

            for hz in [50., 200., 500., 800., 1000., 1250., 2000., 5000., 10_000.] {
                let b = level(&mut eq_boost, rate, hz);
                let c = level(&mut eq_cut, rate, hz);
                assert!(
                    (b + c).abs() < 0.02,
                    "q={q} gain={gain} hz={hz}: boost={b:.4} cut={c:.4}"
                );
                assert!((b - digital(boost, rate, hz)).abs() < 0.01);
                assert!((c - digital(cut, rate, hz)).abs() < 0.01);
            }
        }

        for kind in [BandKind::LowShelf, BandKind::HighShelf] {
            for (q, gain) in [(0.1, 6.), (0.707, 6.), (0.707, -12.), (4., 12.), (4., -6.)] {
                let s = Settings {
                    kind,
                    frequency: 1000.,
                    q,
                    gain,
                    ..neutral()
                };
                let mut eq = eq_at(rate, s);
                // Shelf passes through half its gain in dB at Frequency.
                let at_corner = level(&mut eq, rate, 1000.);
                assert!(
                    (at_corner - gain * 0.5).abs() < 0.02,
                    "{kind:?} q={q} gain={gain}: at_corner={at_corner:.4}"
                );
                let low = level(&mut eq, rate, 20.);
                let high = level(&mut eq, rate, 16_000.);
                assert!((low - digital(s, rate, 20.)).abs() < 0.01);
                assert!((high - digital(s, rate, 16_000.)).abs() < 0.01);
                if q >= 0.7 {
                    match kind {
                        BandKind::LowShelf => {
                            assert!((low - gain).abs() < 0.05, "q={q} gain={gain} low={low}");
                            assert!(high.abs() < 0.05, "q={q} gain={gain} high={high}");
                        }
                        BandKind::HighShelf => {
                            assert!(low.abs() < 0.05, "q={q} gain={gain} low={low}");
                            assert!((high - gain).abs() < 0.1, "q={q} gain={gain} high={high}");
                        }
                        BandKind::Peaking => unreachable!(),
                    }
                }
            }
        }
    }

    #[test]
    fn definition_pivots_at_one_khz_and_reverses() {
        for def in [-10., -5., 5., 10.] {
            let s = Settings {
                definition: def,
                ..neutral()
            };
            assert!(analog(s, 1000.).abs() < 1e-12);
            let tilt_db = 0.6 * def;
            assert!((analog(s, 20.) + tilt_db).abs() < 0.05);
            assert!((analog(s, 20_000.) - tilt_db).abs() < 0.1);
        }

        for rate in RATES {
            for def in [5., 10.] {
                let pos = Settings {
                    definition: def,
                    ..neutral()
                };
                let neg = Settings {
                    definition: -def,
                    ..neutral()
                };
                let mut eq_pos = eq_at(rate, pos);
                let mut eq_neg = eq_at(rate, neg);
                for hz in [20., 100., 500., 1000., 2000., 5000., 10_000., 16_000.] {
                    let p = level(&mut eq_pos, rate, hz);
                    let n = level(&mut eq_neg, rate, hz);
                    assert!(
                        (p - digital(pos, rate, hz)).abs() < 0.01,
                        "rate={rate} def={def} hz={hz}"
                    );
                    assert!(
                        (n - digital(neg, rate, hz)).abs() < 0.01,
                        "rate={rate} def=-{def} hz={hz}"
                    );
                    if hz == 1000. {
                        assert!(p.abs() < 0.01 && n.abs() < 0.01);
                    }
                    assert!(
                        (p + n).abs() < 0.02,
                        "rate={rate} def={def} hz={hz}: pos={p:.4} neg={n:.4}"
                    );
                }
            }
        }
    }

    #[test]
    fn each_neutral_section_passes_its_input_exactly() {
        let rate = 192_000.;
        let samples = [0., -0., 1., -1., 0.37, -0.8125, 1e-12, 1e-35, 12.5];

        // All four sections neutral with arbitrary Band Type, Frequency and Q.
        for kind in [BandKind::Peaking, BandKind::LowShelf, BandKind::HighShelf] {
            for (freq, q) in [(20., 0.1), (800., 0.707), (15_000., 4.)] {
                let mut eq = eq_at(
                    rate,
                    Settings {
                        kind,
                        frequency: freq,
                        q,
                        ..neutral()
                    },
                );
                for &x in &samples {
                    let y = eq.tick(x);
                    assert_eq!(y.to_bits(), x.to_bits());
                }
            }
        }

        // Neutral sections beside active ones match the active-only configuration bit-for-bit.
        let active_low_cut = Settings {
            low_cut: 300.,
            ..neutral()
        };
        let mut ref_lc = eq_at(rate, active_low_cut);
        let mut alt_lc = eq_at(
            rate,
            Settings {
                kind: BandKind::HighShelf,
                frequency: 4200.,
                q: 3.5,
                gain: 0.,
                low_cut: 300.,
                high_cut: HIGH_CUT_OFF,
                definition: 0.,
            },
        );
        for n in 0..512 {
            let x = signal(n);
            assert_eq!(alt_lc.tick(x).to_bits(), ref_lc.tick(x).to_bits());
        }
    }

    #[test]
    fn neutral_entry_clears_the_band_low_cut_and_definition() {
        let rate = 192_000.;

        enum Section {
            Band,
            LowCut,
            Definition,
        }

        let cases = [
            (
                Section::Band,
                Settings {
                    kind: BandKind::Peaking,
                    frequency: 800.,
                    q: 1.4,
                    gain: 9.,
                    ..neutral()
                },
                Settings {
                    low_cut: 320.,
                    ..neutral()
                },
            ),
            (
                Section::LowCut,
                Settings {
                    low_cut: 300.,
                    ..neutral()
                },
                Settings {
                    kind: BandKind::Peaking,
                    frequency: 1200.,
                    q: 1.2,
                    gain: 6.,
                    ..neutral()
                },
            ),
            (
                Section::Definition,
                Settings {
                    definition: 8.,
                    ..neutral()
                },
                Settings {
                    kind: BandKind::LowShelf,
                    frequency: 600.,
                    q: 0.9,
                    gain: 5.,
                    ..neutral()
                },
            ),
        ];

        for (section, active_only, neighbour_only) in cases {
            let section_is_zero = |eq: &InputEq| match section {
                Section::Band => eq.band.state == [0., 0.],
                Section::LowCut => pole_is_zero(eq.low_cut),
                Section::Definition => pole_is_zero(eq.definition),
            };

            // Solo section: excite -> neutralise -> inspect immediately -> long dry -> reactivate.
            let mut eq = eq_at(rate, active_only);
            for n in 0..512 {
                eq.tick(signal(n));
            }
            assert!(
                !section_is_zero(&eq),
                "section history must be nonzero before neutralisation"
            );

            let clears_before = eq.work().history_clears;
            eq.set(neutral());

            assert!(
                section_is_zero(&eq),
                "section history must be zero immediately after neutralisation"
            );
            assert!(!eq.is_resting());
            assert_eq!(
                eq.work().history_clears,
                clears_before,
                "individual neutralisation must not run a whole-stage reset"
            );

            for n in 512..2560 {
                let x = signal(n) * 1.3 + 0.25;
                let y = eq.tick(x);
                assert_eq!(y.to_bits(), x.to_bits());
            }
            assert!(section_is_zero(&eq));
            assert!(
                !pole_is_zero(eq.high_cut),
                "High Cut must keep warming while another section is neutral"
            );

            // Reactivate and compare from sample 0 against a freshly cleared reference.
            eq.set(active_only);
            let mut fresh = eq_at(rate, active_only);
            for n in 2560..3584 {
                let x = signal(n);
                assert_eq!(
                    eq.tick(x),
                    fresh.tick(x),
                    "reactivated section must match fresh cleared filter at n={n}"
                );
            }

            // Repeat with an active neighbour: neutralising this section must leave the neighbour untouched.
            let combined = Settings {
                kind: if active_only.gain != 0. {
                    active_only.kind
                } else {
                    neighbour_only.kind
                },
                frequency: if active_only.gain != 0. {
                    active_only.frequency
                } else {
                    neighbour_only.frequency
                },
                q: if active_only.gain != 0. {
                    active_only.q
                } else {
                    neighbour_only.q
                },
                gain: active_only.gain + neighbour_only.gain,
                low_cut: active_only.low_cut.max(neighbour_only.low_cut),
                high_cut: HIGH_CUT_OFF,
                definition: active_only.definition + neighbour_only.definition,
            };

            let mut with_neighbour = eq_at(rate, combined);
            let mut uninterrupted = eq_at(rate, neighbour_only);
            for n in 0..512 {
                let x = signal(n);
                with_neighbour.tick(x);
                uninterrupted.tick(x);
            }
            assert!(!section_is_zero(&with_neighbour));

            // Capture the neighbour's exact state before neutralising the section under test.
            let band_state_before = with_neighbour.band.state;
            let lc_before = with_neighbour.low_cut;

            let clears_before = with_neighbour.work().history_clears;
            with_neighbour.set(neighbour_only);
            assert!(section_is_zero(&with_neighbour));
            assert_eq!(with_neighbour.work().history_clears, clears_before);

            match section {
                Section::Band => {
                    // Low Cut sits downstream of the band, so compare against a reference
                    // initialised with Low Cut's preserved running pole.
                    assert_eq!(pole_probe(with_neighbour.low_cut), pole_probe(lc_before));
                    let mut ref_lc = eq_at(rate, neighbour_only);
                    ref_lc.low_cut = lc_before;
                    for n in 512..1024 {
                        let x = signal(n);
                        assert_eq!(with_neighbour.tick(x), ref_lc.tick(x));
                    }
                }
                Section::LowCut | Section::Definition => {
                    // Band sits upstream, so an uninterrupted Band-only reference
                    // has identical state and produces identical output after neutralisation.
                    assert_eq!(with_neighbour.band.state, band_state_before);
                    assert_eq!(with_neighbour.band.state, uninterrupted.band.state);
                    for n in 512..1024 {
                        let x = signal(n);
                        assert_eq!(with_neighbour.tick(x), uninterrupted.tick(x));
                    }
                }
            }
        }
    }

    #[test]
    fn high_cut_wakes_from_the_running_pole() {
        let rate = 192_000.;
        let mut eq = eq_at(rate, neutral());
        let mut ref_pole = OnePole::default();
        ref_pole.set(rate, HIGH_CUT_OFF);

        // Warm while High Cut is Off (20000 Hz): output is exact dry, pole advances.
        for n in 0..1024 {
            let x = signal(n) + 0.4;
            let y = eq.tick(x);
            assert_eq!(y.to_bits(), x.to_bits());
            let _ = ref_pole.tick(x);
        }
        assert!(!pole_is_zero(eq.high_cut));

        // Move just inside the active range (19900 Hz): matches continuously warmed pole from sample 0.
        let active_near = Settings {
            high_cut: 19_900.,
            ..neutral()
        };
        eq.set(active_near);
        ref_pole.set(rate, 19_900.);
        for n in 1024..2048 {
            let x = signal(n) + 0.4;
            assert_eq!(
                eq.tick(x),
                ref_pole.tick(x).0,
                "warm High Cut activation mismatch at n={n}"
            );
        }

        // Return to Off (20000 Hz): output returns to exact dry while pole keeps running at 20000 Hz.
        eq.set(neutral());
        ref_pole.set(rate, HIGH_CUT_OFF);
        for n in 2048..3072 {
            let x = signal(n) - 0.3;
            let y = eq.tick(x);
            assert_eq!(y.to_bits(), x.to_bits());
            let _ = ref_pole.tick(x);
        }

        // Re-enter at 5000 Hz: matches continuously advanced pole.
        let active_5k = Settings {
            high_cut: 5000.,
            ..neutral()
        };
        eq.set(active_5k);
        ref_pole.set(rate, 5000.);
        for n in 3072..4096 {
            let x = signal(n) - 0.3;
            assert_eq!(
                eq.tick(x),
                ref_pole.tick(x).0,
                "warm High Cut re-entry mismatch at n={n}"
            );
        }

        // Reset clears the pole so it matches a freshly reset cold pole.
        eq.reset();
        ref_pole.reset();
        assert!(pole_is_zero(eq.high_cut));
        for n in 4096..4608 {
            let x = signal(n);
            assert_eq!(eq.tick(x), ref_pole.tick(x).0);
        }
    }

    #[test]
    fn reset_and_reprepare_discard_history() {
        let active = Settings {
            kind: BandKind::HighShelf,
            frequency: 2400.,
            q: 1.3,
            gain: 7.5,
            low_cut: 180.,
            high_cut: 6500.,
            definition: -4.5,
        };

        let mut eq = eq_at(192_000., active);
        for n in 0..1024 {
            eq.tick(signal(n));
        }
        assert!(!eq.histories_are_zero());

        // Reset discards history but retains the active design.
        eq.reset();
        assert!(eq.histories_are_zero());
        let mut fresh = eq_at(192_000., active);
        for n in 0..512 {
            let x = signal(n);
            assert_eq!(eq.tick(x), fresh.tick(x));
        }

        // Reprepare at another rate and back.
        for rate in [352_800., 192_000.] {
            eq.prepare(rate);
            assert!(eq.is_resting());
            assert!(eq.histories_are_zero());
            eq.set(active);
            let mut fresh_rate = eq_at(rate, active);
            for n in 0..512 {
                let x = signal(n);
                assert_eq!(eq.tick(x), fresh_rate.tick(x));
            }
        }

        // Repeated identical set calls preserve the running result.
        let mut a = eq_at(192_000., active);
        let mut b = eq_at(192_000., active);
        for n in 0..512 {
            let x = signal(n);
            if n % 16 == 0 {
                a.set(active);
            }
            assert_eq!(a.tick(x), b.tick(x));
        }

        // Moving one section preserves its neighbours' histories.
        let mut moved = eq_at(192_000., active);
        for n in 0..256 {
            moved.tick(signal(n));
        }
        let band_before = moved.band.state;
        let hc_before = moved.high_cut;
        let def_before = moved.definition;

        moved.set(Settings {
            low_cut: 420.,
            ..active
        });
        assert_eq!(moved.band.state, band_before);
        assert_eq!(pole_probe(moved.high_cut), pole_probe(hc_before));
        assert_eq!(pole_probe(moved.definition), pole_probe(def_before));
    }

    #[test]
    fn only_changed_input_eq_sections_are_redesigned() {
        let base = Settings {
            kind: BandKind::Peaking,
            frequency: 1000.,
            q: 1.0,
            gain: 6.0,
            low_cut: 200.,
            high_cut: 8000.,
            definition: 4.0,
        };

        let mut eq = InputEq::default();
        eq.prepare(192_000.);

        let check_set =
            |eq: &mut InputEq, settings: Settings, expected: [usize; 4], label: &str| {
                let before = design_counts(eq);
                eq.set(settings);
                let got = design_deltas(before, design_counts(eq));
                assert_eq!(got, expected, "{label}");
            };

        // First active set after prepare.
        check_set(
            &mut eq,
            base,
            [1, 1, 1, 1],
            "first active set after prepare",
        );

        // Repeated identical set with intervening samples.
        for n in 0..32 {
            eq.tick(signal(n));
        }
        check_set(&mut eq, base, [0, 0, 0, 0], "repeated identical set");

        // Individual single-control changes (active-to-active).
        let mut cur = base;
        cur.frequency = 1500.;
        check_set(&mut eq, cur, [1, 0, 0, 0], "change frequency only");

        cur.q = 2.0;
        check_set(&mut eq, cur, [1, 0, 0, 0], "change Q only");

        cur.gain = -4.0;
        check_set(&mut eq, cur, [1, 0, 0, 0], "change active gain only");

        cur.kind = BandKind::LowShelf;
        check_set(&mut eq, cur, [1, 0, 0, 0], "change band shape only");

        cur.low_cut = 350.;
        check_set(&mut eq, cur, [0, 1, 0, 0], "change active low cut only");

        cur.high_cut = 5000.;
        check_set(&mut eq, cur, [0, 0, 1, 0], "change active high cut only");

        cur.definition = -3.0;
        check_set(&mut eq, cur, [0, 0, 0, 1], "change active definition only");

        // Reprepare at another rate.
        eq.prepare(384_000.);
        check_set(
            &mut eq,
            cur,
            [1, 1, 1, 1],
            "first fully active set after reprepare",
        );
        check_set(
            &mut eq,
            cur,
            [0, 0, 0, 0],
            "further identical set after reprepare",
        );

        // Rest and wake.
        eq.rest();
        check_set(
            &mut eq,
            cur,
            [1, 1, 1, 1],
            "first fully active set after rest",
        );
        check_set(
            &mut eq,
            cur,
            [0, 0, 0, 0],
            "further identical set after wake",
        );

        // High Cut Off still initialises its warming pole on wake and reprepare,
        // while neutral band, Low Cut and Definition avoid unused designs.
        let mut neutral_eq = InputEq::default();
        neutral_eq.prepare(192_000.);
        check_set(
            &mut neutral_eq,
            neutral(),
            [0, 0, 1, 0],
            "neutral wake initialises warming High Cut only",
        );
        check_set(
            &mut neutral_eq,
            neutral(),
            [0, 0, 0, 0],
            "repeated neutral set redesigns nothing",
        );
        neutral_eq.prepare(384_000.);
        check_set(
            &mut neutral_eq,
            neutral(),
            [0, 0, 1, 0],
            "neutral reprepare initialises warming High Cut only",
        );
        neutral_eq.rest();
        check_set(
            &mut neutral_eq,
            neutral(),
            [0, 0, 1, 0],
            "neutral wake after rest initialises warming High Cut only",
        );
    }

    #[test]
    fn rest_clears_all_sections_and_wake_matches_a_fresh_eq() {
        let rate = 192_000.;
        let active = Settings {
            kind: BandKind::Peaking,
            frequency: 900.,
            q: 1.8,
            gain: 9.,
            low_cut: 250.,
            high_cut: 6000.,
            definition: 6.,
        };

        // 1. Prepare, activate and excite all four sections.
        let mut eq = eq_at(rate, active);
        for n in 0..512 {
            eq.tick(signal(n));
        }
        assert!(!eq.histories_are_zero());
        let after_setup = eq.work();

        // 2. Call rest() once: exactly one whole-stage clear and zero histories.
        eq.rest();
        assert!(eq.is_resting());
        assert!(eq.histories_are_zero());
        let after_first_rest = eq.work();
        assert_eq!(
            after_first_rest.history_clears - after_setup.history_clears,
            1
        );
        assert_eq!(after_first_rest.ticks - after_setup.ticks, 0);
        assert_eq!(
            design_deltas(
                [
                    after_setup.band_designs,
                    after_setup.low_cut_designs,
                    after_setup.high_cut_designs,
                    after_setup.definition_designs,
                ],
                design_counts(&eq)
            ),
            [0, 0, 0, 0]
        );

        // 3. Repeated rest() calls and dry ticks while resting: zero further clears, ticks or designs.
        for n in 0..64 {
            eq.rest();
            let x = signal(n);
            assert_eq!(eq.tick(x).to_bits(), x.to_bits());
        }
        assert!(eq.is_resting());
        assert!(eq.histories_are_zero());
        assert_eq!(eq.work(), after_first_rest);

        // 4. Wake through set: initial designs + matches freshly prepared EQ from sample 0.
        let before_wake = eq.work();
        let next = Settings {
            kind: BandKind::HighShelf,
            frequency: 3000.,
            q: 1.1,
            gain: -5.,
            low_cut: 140.,
            high_cut: 9000.,
            definition: -3.,
        };
        eq.set(next);
        assert!(!eq.is_resting());
        assert_eq!(eq.work().history_clears, before_wake.history_clears);
        assert_eq!(
            design_deltas(
                [
                    before_wake.band_designs,
                    before_wake.low_cut_designs,
                    before_wake.high_cut_designs,
                    before_wake.definition_designs,
                ],
                design_counts(&eq)
            ),
            [1, 1, 1, 1]
        );

        let mut fresh = eq_at(rate, next);
        for n in 0..512 {
            let x = signal(n);
            assert_eq!(eq.tick(x), fresh.tick(x), "wake mismatch at n={n}");
        }
        assert!(!eq.histories_are_zero());

        // 5. Excite and rest again: exactly one additional whole-stage clear.
        let before_second_rest = eq.work();
        eq.rest();
        assert_eq!(
            eq.work().history_clears - before_second_rest.history_clears,
            1
        );
        assert!(eq.histories_are_zero());
        eq.rest();
        assert_eq!(
            eq.work().history_clears - before_second_rest.history_clears,
            1
        );
    }

    #[test]
    fn the_eq_is_linear_and_returns_to_exact_zero() {
        let configs = [
            Settings {
                kind: BandKind::Peaking,
                frequency: 800.,
                q: 2.5,
                gain: 12.,
                ..neutral()
            },
            Settings {
                low_cut: 300.,
                ..neutral()
            },
            Settings {
                high_cut: 4000.,
                ..neutral()
            },
            Settings {
                definition: -10.,
                ..neutral()
            },
            Settings {
                kind: BandKind::LowShelf,
                frequency: 450.,
                q: 3.0,
                gain: 10.,
                low_cut: 120.,
                high_cut: 7500.,
                definition: 7.5,
            },
        ];

        for rate in [128_000., 192_000., 352_800.] {
            for settings in configs {
                let mut a = eq_at(rate, settings);
                let mut b = eq_at(rate, settings);
                let mut sum = eq_at(rate, settings);
                let mut scaled = eq_at(rate, settings);
                let scale = -7.5;
                for n in 0..1024 {
                    let x = signal(n);
                    let z = signal(n + 137) * 0.6;
                    let ya = a.tick(x);
                    let yb = b.tick(z);
                    let y_sum = sum.tick(x + z);
                    assert!(
                        ((ya + yb) - y_sum).abs() < 1e-12,
                        "superposition failed at rate={rate} n={n}"
                    );
                    let y_scaled = scaled.tick(scale * x);
                    assert!(
                        (y_scaled - scale * ya).abs() < 1e-11,
                        "scaling failed at rate={rate} n={n}"
                    );
                }
            }
        }

        // Q 4 worst-case tail: 20 Hz, Q 4, +12 dB Peaking excited at its centre (20 Hz).
        let worst = Settings {
            kind: BandKind::Peaking,
            frequency: 20.,
            q: 4.,
            gain: 12.,
            ..neutral()
        };
        for rate in [128_000., 192_000., 384_000.] {
            let mut eq = eq_at(rate, worst);
            let excite_samples = (0.5 * rate) as usize;
            let mut peak_excite = 0.0_f64;
            for n in 0..excite_samples {
                let x = (TAU * 20. * n as f64 / rate).sin();
                let y = eq.tick(x);
                assert!(y.is_finite());
                peak_excite = peak_excite.max(y.abs());
            }
            assert!(peak_excite > 2.0, "expected strong 20 Hz resonance");

            let max_decay = (15. * rate) as usize;
            let target_60db = peak_excite * 1e-3;
            let mut time_60db_sample = None;
            let mut last_above_60db = 0usize;
            let mut last_nonzero_sample = 0usize;
            let mut exact_zero_sample = None;
            let rms_window_start = (0.7 * rate) as usize;
            let rms_window_len = (0.1 * rate) as usize;
            let mut rms_sq_sum = 0.0_f64;
            let mut rms_count = 0usize;

            for n in 0..max_decay {
                let y = eq.tick(0.);
                assert!(y.is_finite());
                if y.abs() > target_60db {
                    last_above_60db = n;
                }
                if n >= rms_window_start && n < rms_window_start + rms_window_len {
                    rms_sq_sum += y * y;
                    rms_count += 1;
                }
                if y != 0. || !eq.histories_are_zero() {
                    last_nonzero_sample = n;
                } else if exact_zero_sample.is_none() {
                    exact_zero_sample = Some(n);
                    break;
                }
            }
            if last_above_60db + 1 < max_decay {
                time_60db_sample = Some(last_above_60db + 1);
            }
            let exact_zero_n =
                exact_zero_sample.expect("20 Hz Q 4 +12 dB must return to exact zero");
            // Confirm it stays exactly zero afterwards.
            for _ in 0..128 {
                assert_eq!(eq.tick(0.), 0.);
                assert!(eq.histories_are_zero());
            }
            let t60 = time_60db_sample.unwrap() as f64 / rate;
            let t_zero = exact_zero_n as f64 / rate;
            let rms_after_07 = if rms_count > 0 {
                (rms_sq_sum / rms_count as f64).sqrt()
            } else {
                0.
            };
            println!(
                "Q4_TAIL rate={rate:.0} peak={peak_excite:.4} t60={t60:.4}s rms_at_0.7s={rms_after_07:.6e} exact_zero={t_zero:.4}s last_nonzero_sample={last_nonzero_sample}"
            );
            assert!(
                (0.7..=1.1).contains(&t60),
                "unexpected 60 dB decay time {t60}s at rate={rate}"
            );
        }
    }

    #[test]
    fn input_eq_does_not_allocate() {
        let mut eq = InputEq::default();
        let active = Settings {
            kind: BandKind::Peaking,
            frequency: 800.,
            q: 2.0,
            gain: 9.,
            low_cut: 240.,
            high_cut: 6000.,
            definition: 5.,
        };
        let (_, allocations) = soundor::testing::count_allocations(|| {
            eq.prepare(192_000.);
            eq.set(active);
            for n in 0..512 {
                std::hint::black_box(eq.tick(signal(n)));
            }
            eq.set(neutral());
            for n in 512..1024 {
                std::hint::black_box(eq.tick(signal(n)));
            }
            eq.set(Settings {
                kind: BandKind::HighShelf,
                frequency: 4000.,
                q: 4.,
                gain: -12.,
                low_cut: 100.,
                high_cut: 12_000.,
                definition: -10.,
            });
            for n in 1024..1536 {
                std::hint::black_box(eq.tick(signal(n)));
            }
            eq.rest();
            eq.rest();
            for n in 1536..1600 {
                std::hint::black_box(eq.tick(signal(n)));
            }
            eq.reset();
            eq.prepare(384_000.);
            eq.set(active);
            for n in 0..256 {
                std::hint::black_box(eq.tick(signal(n)));
            }
        });
        assert_eq!(allocations, 0);
    }
}
