//! Input noise gate on the guitar signal before the valves.
use crate::filters::approach;

#[derive(Default)]
pub(crate) struct Gate {
    envelope: f32,
    gain: f32,
    rise: f32,
    fall: f32,
    decay: f32,
}

impl Gate {
    pub(crate) fn prepare(&mut self, rate: f32) {
        self.rise = approach(rate, 0.00025);
        self.fall = approach(rate, 0.012);
        self.decay = 1. - approach(rate, 0.016);
        self.reset();
    }

    pub(crate) fn reset(&mut self) {
        self.envelope = 0.;
        self.gain = 0.;
    }

    pub(crate) fn tick(&mut self, input: f32) -> f32 {
        self.envelope = input.abs().max(self.envelope * self.decay);
        if self.envelope < 1e-15 {
            self.envelope = 0.;
        }
        // Soft expander between phrases. Gain stays open through the pick transient.
        let open = ((self.envelope - 0.003) / 0.008).clamp(0., 1.);
        self.gain += (open - self.gain)
            * if open > self.gain {
                self.rise
            } else {
                self.fall
            };
        if self.gain < 1e-12 {
            self.gain = 0.;
        }
        input * self.gain
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f64::consts::TAU;

    fn uneven(hz: f64, seconds: f64) -> f32 {
        let phase = TAU * hz * seconds;
        ((phase.sin() + 0.5 * (2. * phase).cos()) / 1.5) as f32
    }

    fn probe_sequence(rate: f64) -> Vec<f32> {
        let mut xs = Vec::with_capacity(57000);
        xs.extend(std::iter::repeat_n(0.0_f32, 48));
        xs.extend(std::iter::repeat_n(0.5_f32, 100));
        let low_e_peak = 0.011_f32 * 10.0_f32.powf(-4. / 20.);
        for i in 0..24000 {
            xs.push(low_e_peak * uneven(82.4, i as f64 / rate));
        }
        let loud_peak = 0.011_f32 * 10.0_f32.powf(34. / 20.);
        for i in 0..4800 {
            xs.push(loud_peak * (TAU * 220. * i as f64 / rate).sin() as f32);
        }
        xs.extend(std::iter::repeat_n(0.0_f32, 28000));
        xs
    }

    #[test]
    fn legacy_expander_matches_the_recorded_probe() {
        let mut gate = Gate::default();
        gate.prepare(48000.);
        let xs = probe_sequence(48000.);
        let expected: &[(usize, f32, f32)] = &[
            (20, 0.0, 0.0),
            (48, 0.07995558, 0.5),
            (56, 0.52763337, 0.5),
            (75, 0.903028, 0.5),
            (147, 0.9997596, 0.5),
            (12000, 0.4029657, 0.004432596),
            (12300, 0.47808826, 0.0064037014),
            (24147, 0.4340266, 0.004957867),
            (28947, 0.99999964, 0.5147037),
            (32740, 0.5077063, 0.0036870125),
            (33700, 0.09823825, 0.0010563533),
            (36340, 0.0010040711, 3.3957076e-5),
            (48448, 0.0, 4.831083e-12),
            (52947, 0.0, 1.3801593e-14),
            (56947, 0.0, 0.0),
        ];
        let mut next = 0;
        for (i, &x) in xs.iter().enumerate() {
            let y = gate.tick(x);
            assert_eq!(y, x * gate.gain);
            if next < expected.len() && expected[next].0 == i {
                let (_, gain, env) = expected[next];
                assert_eq!(gate.gain, gain, "gain mismatch at sample {i}");
                assert_eq!(gate.envelope, env, "envelope mismatch at sample {i}");
                next += 1;
            }
        }
        assert_eq!(next, expected.len());
    }

    #[test]
    fn reset_discards_the_previous_note() {
        let mut a = Gate::default();
        a.prepare(48000.);
        for _ in 0..4000 {
            a.tick(0.5);
        }
        assert!(a.gain > 0.99);
        a.reset();

        let mut fresh = Gate::default();
        fresh.prepare(48000.);
        for x in [0.002_f32, 0.005, 0.01, 0.0, 0.0] {
            assert_eq!(a.tick(x), fresh.tick(x));
            assert_eq!(a.gain, fresh.gain);
            assert_eq!(a.envelope, fresh.envelope);
        }

        // Reprepare at another session rate and compare with a fresh instance.
        a.prepare(96000.);
        let mut fresh96 = Gate::default();
        fresh96.prepare(96000.);
        for i in 0..200 {
            let x = if i < 100 { 0.05 } else { 0.0 };
            assert_eq!(a.tick(x), fresh96.tick(x));
            assert_eq!(a.gain, fresh96.gain);
            assert_eq!(a.envelope, fresh96.envelope);
        }
    }
}
