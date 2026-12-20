//! Linear input-boost voicings at the session rate, before the valve model.
use crate::one_pole::OnePole;

#[derive(Clone, Copy, Default)]
struct Section {
    pole: OnePole,
    low: f64,
    high: f64,
}

impl Section {
    fn high_pass(rate: f64, hz: f64) -> Self {
        let mut pole = OnePole::default();
        pole.set(rate, hz);
        Self {
            pole,
            low: 0.,
            high: 1.,
        }
    }

    fn low_pass(rate: f64, hz: f64) -> Self {
        let mut pole = OnePole::default();
        pole.set(rate, hz);
        Self {
            pole,
            low: 1.,
            high: 0.,
        }
    }

    fn shelf(rate: f64, zero: f64, pole: f64) -> Self {
        let mut section = Self::low_pass(rate, pole);
        section.high = pole / zero;
        section
    }

    #[inline]
    fn tick(&mut self, x: f64) -> f64 {
        let (low, high) = self.pole.tick(x);
        self.low * low + self.high * high
    }
}

#[derive(Default)]
pub(crate) struct Boost {
    t808: [Section; 4],
    super_od: [Section; 7],
    ac_boost: [Section; 4],
    treble_boost: OnePole,
    scale: [f64; 3],
    resting: bool,
}

impl Boost {
    pub(crate) fn prepare(&mut self, rate: f64) {
        self.t808 = [
            Section::high_pass(rate, 15.6),
            Section::high_pass(rate, 15.9),
            Section::shelf(rate, 60.8, 720.5),
            Section::low_pass(rate, 868.),
        ];
        self.super_od = [
            Section::high_pass(rate, 7.05),
            Section::high_pass(rate, 88.4),
            Section::shelf(rate, 89.8, 720.5),
            Section::shelf(rate, 469.3, 402.4),
            Section::shelf(rate, 3654.7, 2367.6),
            Section::low_pass(rate, 1591.5),
            Section::high_pass(rate, 10.8),
        ];
        self.ac_boost = [
            Section::high_pass(rate, 8.),
            Section::high_pass(rate, 338.6),
            Section::low_pass(rate, 1634.),
            Section::low_pass(rate, 22575.),
        ];
        self.treble_boost.set(rate, 2650.);
        self.scale = [-16.24, -13.32, 1.81].map(|db| 10f64.powf(db / 20.));
        self.reset();
    }

    pub(crate) fn reset(&mut self) {
        for section in self
            .t808
            .iter_mut()
            .chain(&mut self.super_od)
            .chain(&mut self.ac_boost)
        {
            section.pole.reset();
        }
        self.treble_boost.reset();
        self.resting = true;
    }

    #[inline]
    pub(crate) fn tick(&mut self, guitar: f32, mix: f32, gain: f32, weights: [f32; 5]) -> f32 {
        if mix == 0. {
            if !self.resting {
                self.reset();
            }
            return guitar;
        }
        self.resting = false;
        let x = f64::from(guitar);
        // Every curve shares the running input history while the boost is active.
        let responses = [
            x,
            cascade(&mut self.t808, x) * self.scale[0],
            cascade(&mut self.super_od, x) * self.scale[1],
            cascade(&mut self.ac_boost, x) * self.scale[2],
            self.treble_boost.tick(x).1,
        ];
        let wet = responses
            .into_iter()
            .zip(weights)
            .map(|(sample, weight)| sample * f64::from(weight))
            .sum::<f64>();
        (x + f64::from(mix) * (wet * f64::from(gain) - x)) as f32
    }
}

fn cascade(sections: &mut [Section], mut x: f64) -> f64 {
    for section in sections {
        x = section.tick(x);
    }
    x
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f64::consts::{PI, TAU};

    #[global_allocator]
    static ALLOCATOR: soundor::testing::CountingAllocator = soundor::testing::CountingAllocator;

    const RATES: [f64; 5] = [32000., 44100., 48000., 96000., 192000.];
    const HZ: [f64; 12] = [
        50., 100., 200., 300., 500., 700., 1000., 1500., 2000., 3000., 5000., 10000.,
    ];
    const NAMES: [&str; 5] = ["Neutral", "T808", "Super OD", "AC Boost", "Treble Boost"];
    // Published analog reference rows from issue #9.
    const ANALOG: [[f64; 12]; 5] = [
        [0.; 12],
        [
            -14.9, -10.9, -6.1, -3.4, -0.9, -0.1, -0.2, -1.6, -3.3, -6.1, -10.2, -16.1,
        ],
        [
            -18.6, -12.6, -7., -4.2, -1.4, -0.3, 0., -0.9, -2.4, -5.3, -9.8, -16.1,
        ],
        [
            -14.6, -8.8, -3.8, -1.6, -0.2, 0., -0.5, -1.6, -2.7, -4.8, -8.4, -14.4,
        ],
        [
            -34.5, -28.5, -22.5, -19., -14.6, -11.9, -9.1, -6.2, -4.4, -2.5, -1.1, -0.3,
        ],
    ];

    fn boost(rate: f64) -> Boost {
        let mut b = Boost::default();
        b.prepare(rate);
        b
    }

    fn weights(voice: usize) -> [f32; 5] {
        std::array::from_fn(|i| if i == voice { 1. } else { 0. })
    }

    fn input(n: usize) -> f32 {
        ((n as f64 * 0.073).sin() * 0.4 + (n as f64 * 0.019).cos() * 0.2) as f32
    }

    fn level(rate: f64, voice: usize, hz: f64, gain: f32) -> f64 {
        let mut b = boost(rate);
        let (mut real, mut imag) = (0., 0.);
        for n in 0..rate as usize / 2 {
            let x = if n == 0 { 1. } else { 0. };
            let y = f64::from(b.tick(x, 1., gain, weights(voice)));
            assert!(y.is_finite());
            let phase = TAU * hz * n as f64 / rate;
            real += y * phase.cos();
            imag += y * phase.sin();
        }
        20. * real.hypot(imag).log10()
    }

    // Evaluate section magnitudes independently of production construction and state.
    fn digital(rate: f64, voice: usize, hz: f64) -> f64 {
        let u = (PI * hz / rate).tan();
        let warped = |corner: f64| (PI * (corner / rate).min(0.49)).tan();
        let lp = |corner| {
            let g = warped(corner);
            g / g.hypot(u)
        };
        let hp = |corner| {
            let g = warped(corner);
            u / g.hypot(u)
        };
        let shelf = |zero, pole| {
            let g = warped(pole);
            g.hypot(u * pole / zero) / g.hypot(u)
        };
        let (magnitude, scale) = match voice {
            0 => (1., 0.),
            1 => (hp(15.6) * hp(15.9) * shelf(60.8, 720.5) * lp(868.), -16.24),
            2 => (
                hp(7.05)
                    * hp(88.4)
                    * shelf(89.8, 720.5)
                    * shelf(469.3, 402.4)
                    * shelf(3654.7, 2367.6)
                    * lp(1591.5)
                    * hp(10.8),
                -13.32,
            ),
            3 => (hp(8.) * hp(338.6) * lp(1634.) * lp(22575.), 1.81),
            4 => (hp(2650.), 0.),
            _ => unreachable!(),
        };
        20. * magnitude.log10() + scale
    }

    #[test]
    fn each_voicing_follows_its_reference() {
        for rate in RATES {
            for voice in 0..5 {
                let mut row = Vec::new();
                for (i, hz) in HZ.into_iter().enumerate() {
                    let got = level(rate, voice, hz, 1.);
                    let want = digital(rate, voice, hz);
                    assert!(
                        (got - want).abs() < 0.05,
                        "{} rate={rate} hz={hz} measured={got} digital={want}",
                        NAMES[voice]
                    );
                    let low_rate_exception = rate == 32000.
                        && ((voice == 1 || voice == 2) && hz >= 5000.
                            || voice == 3 && hz == 10000.);
                    if !low_rate_exception {
                        let tolerance = if voice == 0 {
                            0.01
                        } else if hz == 10000. {
                            2.
                        } else if voice == 3 {
                            1.
                        } else {
                            0.5
                        };
                        assert!(
                            (got - ANALOG[voice][i]).abs() < tolerance,
                            "{} rate={rate} hz={hz} measured={got} analog={}",
                            NAMES[voice],
                            ANALOG[voice][i]
                        );
                    }
                    if rate == 32000. && hz >= 5000. && voice > 0 {
                        let targets = [
                            [-10.878, -19.660],
                            [-10.493, -19.807],
                            [-8.968, -17.574],
                            [-0.962, -0.135],
                        ];
                        let target = targets[voice - 1][usize::from(hz == 10000.)];
                        assert!((got - target).abs() < 0.05);
                    }
                    row.push(format!("{got:.3}/{want:.3}"));
                }
                println!("RESPONSE {rate:.0} {} {}", NAMES[voice], row.join(" "));
            }
        }
    }

    #[test]
    fn neutral_and_level_are_plain_gain() {
        for rate in RATES {
            for db in [0f64, 0.1, 12., 17.3, 24.] {
                let gain = 10f64.powf(db / 20.) as f32;
                let mut b = boost(rate);
                for x in [1f32, -1., 0.125, -0.7] {
                    let y = b.tick(x, 1., gain, weights(0));
                    assert_eq!(y, x * gain);
                    if db == 0. {
                        assert_eq!(y.to_bits(), x.to_bits());
                    }
                    if db == 24. && x.abs() == 1. {
                        assert!(y.abs() > 15.);
                    }
                }
                for voice in 0..5 {
                    let difference =
                        level(rate, voice, 1000., gain) - level(rate, voice, 1000., 1.);
                    assert!(
                        (difference - db).abs() < 0.01,
                        "rate={rate} voice={voice} db={db} difference={difference}"
                    );
                }
            }
        }
    }

    #[test]
    fn boost_is_linear_and_off_is_exact() {
        for rate in RATES {
            for w in [
                weights(0),
                weights(1),
                weights(2),
                weights(3),
                weights(4),
                [0.1, 0.2, 0.3, 0.15, 0.25],
            ] {
                for gain in [
                    1.,
                    10f32.powf(0.1 / 20.),
                    10f32.powf(12. / 20.),
                    10f32.powf(17.3 / 20.),
                    10f32.powf(24. / 20.),
                ] {
                    let (mut a, mut b, mut sum) = (boost(rate), boost(rate), boost(rate));
                    for n in 0..1024 {
                        let x = input(n);
                        let z = input(n + 99) * 0.3;
                        for mix in [0.2, 1.] {
                            let separate = a.tick(x, mix, gain, w) + b.tick(z, mix, gain, w);
                            let together = sum.tick(x + z, mix, gain, w);
                            assert!((separate - together).abs() < 3e-6, "rate={rate} n={n}");
                        }
                    }
                    for x in [0f32, -0., 1., -1., 0.37, -0.81, f32::MIN_POSITIVE] {
                        assert_eq!(sum.tick(x, 0., gain, w).to_bits(), x.to_bits());
                    }
                }
            }
        }
    }

    #[test]
    fn fractional_weights_and_partial_mix_follow_the_running_references() {
        for rate in RATES {
            for mix in [1., 0.4] {
                for gain in [1., 3.7] {
                    let mut blended = boost(rate);
                    let mut references: [Boost; 5] = std::array::from_fn(|_| boost(rate));
                    for n in 0..4096 {
                        let x = input(n);
                        let w = match n / 1024 {
                            0 => weights(0),
                            1 => [0., 0.3, 0.7, 0., 0.],
                            2 => [0., 0.2, 0.3, 0.5, 0.],
                            _ => [0.2, 0., 0.3, 0., 0.5],
                        };
                        let wet = references
                            .iter_mut()
                            .enumerate()
                            .map(|(voice, reference)| {
                                f64::from(reference.tick(x, 1., 1., weights(voice)))
                                    * f64::from(w[voice])
                            })
                            .sum::<f64>();
                        let expected = f64::from(x) * (1. - f64::from(mix))
                            + wet * f64::from(gain) * f64::from(mix);
                        let got = f64::from(blended.tick(x, mix, gain, w));
                        assert!(
                            (got - expected).abs() < 3e-6,
                            "rate={rate} n={n} mix={mix} gain={gain} weights={w:?} measured={got} expected={expected}"
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn switching_to_a_warm_curve_uses_the_running_history() {
        for rate in RATES {
            for voice in 1..5 {
                let (mut changing, mut reference) = (boost(rate), boost(rate));
                for n in 0..4096 {
                    let reference_y = reference.tick(input(n), 1., 3., weights(voice));
                    let w = if n < 2048 { weights(0) } else { weights(voice) };
                    let got = changing.tick(input(n), 1., 3., w);
                    if n >= 2048 {
                        assert_eq!(got, reference_y, "rate={rate} voice={voice} n={n}");
                    }
                }
            }
        }
    }

    fn histories_are_silent(b: &Boost) -> bool {
        b.t808
            .iter()
            .chain(&b.super_od)
            .chain(&b.ac_boost)
            .all(|s| {
                let mut pole = s.pole;
                pole.tick(0.) == (0., 0.)
            })
            && {
                let mut pole = b.treble_boost;
                pole.tick(0.) == (0., 0.)
            }
    }

    #[test]
    fn a_resting_boost_computes_nothing_and_restarts_clean() {
        for rate in RATES {
            let mut b = boost(rate);
            for n in 0..2048 {
                b.tick(input(n), 1., 4., weights(2));
            }
            for n in 0..128 {
                b.tick(input(n), 1. - n as f32 / 128., 4., weights(1));
            }
            for n in 0..2048 {
                let x = input(n);
                assert_eq!(b.tick(x, 0., 15., weights(n % 5)), x);
                assert!(
                    histories_are_silent(&b),
                    "resting histories advanced at rate={rate} n={n}"
                );
            }
            let mut fresh = boost(rate);
            for n in 0..4096 {
                let mix = (n as f32 / 128.).min(1.);
                let w = weights(n % 5);
                assert_eq!(
                    b.tick(input(n), mix, 4., w),
                    fresh.tick(input(n), mix, 4., w)
                );
            }
        }
    }

    #[test]
    fn boost_reset_and_reprepare_match_a_fresh_instance() {
        let mut b = Boost::default();
        for rate in RATES.into_iter().chain(RATES.into_iter().rev()) {
            b.prepare(rate);
            for n in 0..1024 {
                b.tick(input(n), 1., 5., weights(n % 5));
            }
            b.reset();
            b.reset();
            assert!(histories_are_silent(&b));
            let mut fresh = boost(rate);
            for n in 0..1024 {
                assert_eq!(
                    b.tick(input(n), 0.7, 2., weights(n % 5)),
                    fresh.tick(input(n), 0.7, 2., weights(n % 5))
                );
            }
            // Reprepare a driven instance, even when the rate has not changed.
            b.prepare(rate);
            let mut fresh = boost(rate);
            for n in 0..1024 {
                assert_eq!(
                    b.tick(input(n), 1., 3., weights(n % 5)),
                    fresh.tick(input(n), 1., 3., weights(n % 5))
                );
            }
        }
    }

    #[test]
    fn voicing_peaks_keep_the_prescribed_scales() {
        for rate in RATES {
            for (voice, frequencies, target, tolerance) in [
                (1, [781., 791., 801.], 0., 0.03),
                (2, [922., 932., 942.], 0., 0.03),
                (3, [650., 700., 750.], 0.18, 0.03),
                (4, [rate * 0.48, rate * 0.485, rate * 0.49], 0., 0.01),
            ] {
                let got = frequencies
                    .into_iter()
                    .map(|hz| level(rate, voice, hz, 1.))
                    .fold(f64::NEG_INFINITY, f64::max);
                assert!(
                    (got - target).abs() < tolerance,
                    "rate={rate} voice={voice} frequencies={frequencies:?} db={got}"
                );
                println!("PEAK {rate} {} {frequencies:?} {got:.6}", NAMES[voice]);
            }
        }
    }

    #[test]
    fn boost_tick_and_reset_do_not_allocate() {
        let mut b = boost(192000.);
        let (_, allocations) = soundor::testing::count_allocations(|| {
            for n in 0..4096 {
                let mix = if n % 128 < 64 {
                    0.
                } else {
                    (n % 64) as f32 / 63.
                };
                std::hint::black_box(b.tick(input(n), mix, 15., weights(n % 5)));
                if n % 127 == 0 {
                    b.reset();
                }
            }
        });
        assert_eq!(allocations, 0);
    }
}
