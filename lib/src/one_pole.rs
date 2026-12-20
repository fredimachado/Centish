//! Complementary, prewarped TPT low-pass and high-pass for the boost and input EQ.
use std::f64::consts::PI;

#[derive(Clone, Copy, Default)]
pub(crate) struct OnePole {
    a: f64,
    state: f64,
}

impl OnePole {
    pub(crate) fn set(&mut self, rate: f64, hz: f64) {
        let g = (PI * (hz / rate).min(0.49)).tan();
        self.a = g / (1. + g);
    }
    pub(crate) fn reset(&mut self) {
        self.state = 0.;
    }
    pub(crate) fn tick(&mut self, x: f64) -> (f64, f64) {
        let v = (x - self.state) * self.a;
        let low = v + self.state;
        self.state = low + v;
        if self.state.abs() < 1e-30 {
            self.state = 0.;
        }
        (low, x - low)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f64::consts::TAU;

    fn pole(rate: f64, hz: f64) -> OnePole {
        let mut pole = OnePole::default();
        pole.set(rate, hz);
        pole
    }

    fn magnitude(rate: f64, corner: f64, hz: f64) -> (f64, f64) {
        let mut p = pole(rate, corner);
        let mut real = [0.; 2];
        let mut imag = [0.; 2];
        for n in 0..rate as usize / 2 {
            let (low, high) = p.tick(if n == 0 { 1. } else { 0. });
            assert!(low.is_finite() && high.is_finite(), "rate={rate}, n={n}");
            let phase = TAU * hz * n as f64 / rate;
            for (i, y) in [low, high].into_iter().enumerate() {
                real[i] += y * phase.cos();
                imag[i] += y * phase.sin();
            }
        }
        (real[0].hypot(imag[0]), real[1].hypot(imag[1]))
    }

    #[test]
    fn low_and_high_sum_to_the_input() {
        let mut p = pole(48000., 720.5);
        for n in 0..4096 {
            let x = if n == 0 {
                1.
            } else {
                (n as f64 * 0.31).sin() * 0.7
            };
            let (low, high) = p.tick(x);
            assert!((low + high - x).abs() < 3e-16, "n={n}");
        }
    }

    #[test]
    fn one_pole_reaches_minus_three_db_at_its_corner() {
        for rate in [32000., 44100., 48000., 96000., 192000.] {
            for corner in [88.4, 2650., rate * 0.4] {
                let (low, high) = magnitude(rate, corner, corner);
                for gain in [low, high] {
                    let db = 20. * gain.log10();
                    assert!(
                        (db + 3.0103).abs() < 0.01,
                        "rate={rate} corner={corner} db={db}"
                    );
                }
                let (low, high) = magnitude(rate, corner, corner / 20.);
                assert!(low > 0.998 && high < 0.051);
                let (low, high) = magnitude(rate, corner, rate * 0.499);
                assert!(low < 0.01 && high > 0.999);
            }
        }
    }

    #[test]
    fn changing_the_cutoff_keeps_history_and_reset_clears_it() {
        let mut p = pole(48000., 720.5);
        p.tick(1.);
        let held = p.state;
        assert!(held > 0.);
        p.set(96000., 1634.);
        assert_eq!(p.state, held);
        let a = p.a;
        let expected = held * (1. - a);
        assert_eq!(p.tick(0.).0, expected);
        p.reset();
        p.reset();
        assert_eq!(p.a, a);
        assert_eq!(p.tick(0.), (0., 0.));
        let mut fresh = pole(96000., 1634.);
        for x in [1., -0.4, 0., 0.7, 0.] {
            assert_eq!(p.tick(x), fresh.tick(x));
        }
    }

    #[test]
    fn a_corner_above_nyquist_stays_stable() {
        for rate in [32000f64, 44100., 48000., 96000., 192000.] {
            let mut p = pole(rate, 22575.);
            p.tick(1.);
            for _ in 0..rate as usize / 2 {
                let (low, high) = p.tick(0.);
                assert!(low.is_finite() && high.is_finite(), "rate={rate}");
            }
            assert_eq!(p.tick(0.), (0., 0.), "rate={rate}");
            let u = (PI * 10000. / rate).tan();
            let g = (PI * (22575. / rate).min(0.49)).tan();
            let (low, high) = magnitude(rate, 22575., 10000.);
            assert!((low - g / g.hypot(u)).abs() < 1e-12);
            assert!((high - u / g.hypot(u)).abs() < 1e-12);
        }
    }

    #[test]
    fn one_pole_returns_to_exact_silence() {
        let mut p = pole(192000., 7.05);
        for _ in 0..1000 {
            p.tick(1.);
        }
        for _ in 0..384000 {
            p.tick(0.);
        }
        for _ in 0..128 {
            assert_eq!(p.tick(0.), (0., 0.));
        }
    }
}
