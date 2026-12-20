//! Input noise gate on the guitar signal before the valves.
use crate::filters::approach;

#[derive(Default)]
pub(crate) struct Gate {
    peaks: [f32; 8],
    span: usize,
    slot: usize,
    count: usize,
    envelope: f32,
    gain: f32,
    rise: f32,
    fall: f32,
    tail_fall: f32,
    sustain_left: usize,
    baseline: f32,
    follow: f32,
    threshold: f32,
    decay: f32,
}

impl Gate {
    pub(crate) fn prepare(&mut self, rate: f32) {
        self.span = ((0.0025 * rate).round() as usize).max(1);
        self.rise = approach(rate, 0.00025);
        self.fall = approach(rate, 0.006);
        self.tail_fall = approach(rate, 0.030);
        self.follow = approach(rate, 0.012);
        self.decay = 1. - approach(rate, 0.008);
        self.reset();
    }

    pub(crate) fn reset(&mut self) {
        self.peaks = [0.; 8];
        self.slot = 0;
        self.count = 0;
        self.envelope = 0.;
        self.gain = 0.;
        self.sustain_left = 0;
        self.baseline = 0.;
        self.threshold = 0.;
    }

    pub(crate) fn tick(&mut self, input: f32, threshold: f32) -> f32 {
        if self.count == self.span {
            self.slot = (self.slot + 1) % self.peaks.len();
            self.peaks[self.slot] = 0.;
            self.count = 0;
        }
        self.peaks[self.slot] = self.peaks[self.slot].max(input.abs());
        self.count += 1;
        let recent = self.peaks.iter().copied().fold(0_f32, f32::max);
        self.envelope = recent.max(self.envelope * self.decay);
        if self.envelope < 1e-15 {
            self.envelope = 0.;
        }
        let floor = (3. / 11.) * threshold;
        let width = (8. / 11.) * threshold;
        let open = if self.envelope >= threshold {
            1.
        } else {
            ((self.envelope - floor) / width).clamp(0., 1.)
        };

        // A soft pick must clear the held gain by 3.5 dB and rise sharply
        // above the 12 ms average. Slow swells can clear the first test alone.
        let pick = recent > 1.5 * (floor + width * self.gain) && recent > 1.25 * self.baseline;
        self.baseline += self.follow * (recent.max(floor) - self.baseline);
        if self.baseline < 1e-15 {
            self.baseline = 0.;
        }
        // Remember the tail through short gaps, even though a mute still
        // closes fast. After half a second below the knee, start fresh.
        if threshold == 0. || threshold != self.threshold || (recent < threshold && pick) {
            self.sustain_left = 0;
        } else if recent >= threshold || (self.sustain_left > 0 && recent >= floor) {
            self.sustain_left = 200 * self.span;
        } else {
            self.sustain_left = self.sustain_left.saturating_sub(1);
        }
        self.threshold = threshold;
        let speed = if self.sustain_left > 0 && recent >= 0.5 * floor && open < 1. {
            if open > self.gain { 0. } else { self.tail_fall }
        } else if open > self.gain {
            self.rise
        } else {
            self.fall
        };
        self.gain += (open - self.gain) * speed;
        if self.gain < 1e-12 {
            self.gain = 0.;
        }
        input * self.gain
    }

    pub(crate) fn gain(&self) -> f32 {
        self.gain
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f64::consts::TAU;

    const RATES: [f32; 5] = [32_000., 44_100., 48_000., 96_000., 192_000.];

    fn linear(db: f32) -> f32 {
        10.0_f32.powf(db / 20.)
    }

    fn uneven(hz: f64, seconds: f64) -> f32 {
        let phase = TAU * hz * seconds;
        ((phase.sin() + 0.5 * (2. * phase).cos()) / 1.5) as f32
    }

    fn movement(rate: f32, hz: f64, threshold: f32) -> f32 {
        let mut gate = Gate::default();
        gate.prepare(rate);
        let peak = threshold * linear(-4.);
        let settle = (0.2 * rate).round() as usize;
        let measure = rate.round() as usize;
        let (mut lo, mut hi) = (f32::MAX, 0.0_f32);
        for i in 0..(settle + measure) {
            let x = peak * uneven(hz, i as f64 / f64::from(rate));
            gate.tick(x, threshold);
            if i >= settle {
                let g = gate.gain();
                lo = lo.min(g);
                hi = hi.max(g);
            }
        }
        assert!(lo > 0., "rate {rate} hz {hz}: gain closed ({lo})");
        20. * (hi / lo).log10()
    }

    fn closing_times(rate: f32, above_db: f32, offset: usize) -> [f32; 3] {
        let mut gate = Gate::default();
        gate.prepare(rate);
        let threshold = linear(-40.);
        let peak = threshold * linear(above_db);
        for _ in 0..offset {
            gate.tick(0., threshold);
        }
        // 22 full cycles of 220 Hz = 100 ms, stopping at a zero crossing.
        let tone_samples = (0.1 * rate).round() as usize;
        for i in 0..tone_samples {
            let x = peak * (TAU * 220. * i as f64 / f64::from(rate)).sin() as f32;
            gate.tick(x, threshold);
        }
        let targets = [linear(-6.), linear(-20.), linear(-60.)];
        let mut times = [None; 3];
        let max_samples = (0.5 * rate).round() as usize;
        for n in 1..=max_samples {
            gate.tick(0., threshold);
            let g = gate.gain();
            for (slot, &target) in times.iter_mut().zip(&targets) {
                if slot.is_none() && g <= target {
                    *slot = Some(n as f32 / rate * 1000.);
                }
            }
            if times.iter().all(Option::is_some) {
                break;
            }
        }
        times.map(|t| {
            t.unwrap_or_else(|| {
                panic!("missing closing crossing at rate {rate}, +{above_db} dB, offset {offset}")
            })
        })
    }

    #[test]
    fn resting_gain_follows_the_threshold() {
        let curve: &[(f32, Option<f32>)] = &[
            (6.0, Some(0.0)),
            (0.0, Some(0.0)),
            (-1.0, Some(-1.4)),
            (-2.0, Some(-2.9)),
            (-3.0, Some(-4.5)),
            (-4.0, Some(-6.2)),
            (-6.0, Some(-10.1)),
            (-8.0, Some(-15.3)),
            (-10.0, Some(-24.5)),
            (-11.0, Some(-38.0)),
            (-11.3, None),
        ];
        for rate in RATES {
            let settle = (0.3 * rate).round() as usize;
            for threshold_db in [-40.0_f32, -20.0, -89.9] {
                let threshold = linear(threshold_db);
                for &(rel_db, expected_db) in curve {
                    for sign in [1.0_f32, -1.0] {
                        let mut gate = Gate::default();
                        gate.prepare(rate);
                        let x = sign * threshold * linear(rel_db);
                        for _ in 0..settle {
                            gate.tick(x, threshold);
                        }
                        let g = gate.gain();
                        match expected_db {
                            Some(want_db) => {
                                assert!(
                                    g > 0.,
                                    "rate {rate} th {threshold_db} rel {rel_db} sign {sign}: got 0"
                                );
                                let got_db = 20. * g.log10();
                                assert!(
                                    (got_db - want_db).abs() <= 0.1,
                                    "rate {rate} th {threshold_db} rel {rel_db} sign {sign}: got {got_db:.2} dB, want {want_db:.2} dB"
                                );
                            }
                            None => {
                                assert_eq!(
                                    g, 0.,
                                    "rate {rate} th {threshold_db} rel {rel_db} sign {sign}: expected closed, got {g}"
                                );
                            }
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn the_oldest_peak_expires_on_slot_rotation() {
        for rate in RATES {
            let span = ((0.0025 * rate).round() as usize).max(1);
            let decay = 1. - approach(rate, 0.008);
            let threshold = linear(-40.);

            // Peak at start of slot 0: held through sample 8 * span - 1, decays on 8 * span.
            let mut gate = Gate::default();
            gate.prepare(rate);
            let peak = 0.1_f32;
            gate.tick(peak, threshold);
            for i in 1..(8 * span) {
                gate.tick(0., threshold);
                assert_eq!(
                    gate.envelope, peak,
                    "rate {rate}: start peak expired early at sample {i} (span {span})"
                );
            }
            gate.tick(0., threshold);
            assert!(
                (gate.envelope - peak * decay).abs() <= 1e-7,
                "rate {rate}: start peak did not decay on eviction: got {}, want {}",
                gate.envelope,
                peak * decay
            );

            // Peak at end of slot 0: held for 7 * span more samples, decays on the next.
            gate.reset();
            for _ in 0..(span - 1) {
                gate.tick(0., threshold);
            }
            gate.tick(peak, threshold);
            for i in 1..=(7 * span) {
                gate.tick(0., threshold);
                assert_eq!(
                    gate.envelope, peak,
                    "rate {rate}: end peak expired early at +{i} (span {span})"
                );
            }
            gate.tick(0., threshold);
            assert!(
                (gate.envelope - peak * decay).abs() <= 1e-7,
                "rate {rate}: end peak did not decay on eviction: got {}, want {}",
                gate.envelope,
                peak * decay
            );

            // Wraparound and immediate response to a larger peak.
            gate.reset();
            for _ in 0..(10 * span + 3) {
                gate.tick(0., threshold);
            }
            gate.tick(peak, threshold);
            assert_eq!(gate.envelope, peak);
            let hold = 7 * span + (span - 4);
            for _ in 0..hold {
                gate.tick(0., threshold);
                assert_eq!(gate.envelope, peak);
            }
            gate.tick(0., threshold);
            assert!((gate.envelope - peak * decay).abs() <= 1e-7);

            // New larger peak takes effect immediately.
            let louder = 0.25_f32;
            gate.tick(louder, threshold);
            assert_eq!(gate.envelope, louder);
        }
    }

    #[test]
    fn uneven_notes_hold_their_gain_between_peaks() {
        let cases: &[(f64, f32, f32)] = &[
            (41.2, 1.2, 0.1),
            (46.2, 0.4, 0.1),
            (55.0, 0.0, 0.02),
            (61.7, 0.0, 0.02),
            (82.4, 0.0, 0.02),
            (110.0, 0.0, 0.02),
            (220.0, 0.0, 0.02),
        ];
        let threshold = linear(-40.);
        for rate in RATES {
            for &(hz, want, tol) in cases {
                let got = movement(rate, hz, threshold);
                assert!(
                    (got - want).abs() <= tol,
                    "rate {rate} hz {hz}: movement {got:.4} dB, want {want:.2} ± {tol}"
                );
            }
        }
    }

    #[test]
    fn a_dying_note_does_not_reopen() {
        let threshold = linear(-40.);
        for rate in RATES {
            for hz in [55.0_f64, 82.4, 110.0, 196.0] {
                let mut gate = Gate::default();
                gate.prepare(rate);
                let total = (1.5 * rate).round() as usize;
                let mut prev = 0.0_f32;
                let mut cross_high: Option<usize> = None;
                let mut cross_low: Option<usize> = None;
                let mut reached_zero = false;
                for i in 0..total {
                    let t = i as f64 / f64::from(rate);
                    let amp = threshold * linear(4. - 20. * t as f32);
                    let x = amp * uneven(hz, t);
                    gate.tick(x, threshold);
                    let g = gate.gain();
                    if cross_high.is_none() && prev >= 0.9 && g < 0.9 {
                        cross_high = Some(i);
                    }
                    if let Some(start) = cross_high {
                        assert!(
                            g <= prev + 1e-6,
                            "rate {rate} hz {hz} sample {i}: gain rose from {prev} to {g}"
                        );
                        if cross_low.is_none() && g <= 0.1 {
                            cross_low = Some(i);
                        }
                        if g == 0. {
                            reached_zero = true;
                            if cross_low.is_some() && i > start {
                                break;
                            }
                        }
                    }
                    prev = g;
                }
                let start = cross_high
                    .unwrap_or_else(|| panic!("rate {rate} hz {hz}: never crossed 0.9 downward"));
                let end = cross_low
                    .unwrap_or_else(|| panic!("rate {rate} hz {hz}: never crossed 0.1 downward"));
                assert!(reached_zero, "rate {rate} hz {hz}: never reached floor");
                let ms = (end - start) as f32 / rate * 1000.;
                assert!(
                    (ms - 429.).abs() <= 8.,
                    "rate {rate} hz {hz}: 0.9->0.1 took {ms:.2} ms, want 429 ± 8 ms"
                );
            }
        }
    }

    #[test]
    fn a_swell_in_the_tail_does_not_reopen_the_gate_but_a_pick_does() {
        for rate in RATES {
            let mut gate = Gate::default();
            gate.prepare(rate);
            let threshold = linear(-40.);
            let mut play = |relative_db: f32, seconds: f32| {
                let peak = threshold * linear(relative_db);
                for i in 0..(rate * seconds).round() as usize {
                    let t = i as f64 / f64::from(rate);
                    gate.tick(peak * (TAU * 80. * t).sin() as f32, threshold);
                }
                gate.gain()
            };
            play(6., 0.1);
            let low = play(-8., 0.4);
            let swell = play(-5.5, 0.5);
            assert!((0.14..0.21).contains(&low), "{rate}: {low}");
            assert!(swell <= low + 0.001, "{rate}: {low} -> {swell}");
            assert!(play(-3., 0.0125) > 0.55, "{rate}: missed soft pick");
            for _ in 0..(0.001 * rate) as usize {
                gate.tick(0.1, threshold);
            }
            assert!(gate.gain() > 0.97, "{rate}: missed loud pick");
        }
    }

    #[test]
    fn a_quiet_return_after_a_short_gap_needs_a_new_attack() {
        for rate in RATES {
            let threshold = linear(-40.);
            let mut gate = Gate::default();
            gate.prepare(rate);
            for _ in 0..(rate * 0.1) as usize {
                gate.tick(0.1, threshold);
            }
            for _ in 0..(rate * 0.3) as usize {
                gate.tick(0., threshold);
            }
            // The same chord swells back into the knee over 250 ms.
            for i in 0..(rate * 0.25) as usize {
                let t = i as f64 / f64::from(rate);
                gate.tick(
                    threshold * (2.4 * t * (TAU * 80. * t).sin()) as f32,
                    threshold,
                );
                assert_eq!(gate.gain(), 0., "{rate}: reopened at {t}");
            }
            // A distinct pick still gets through below the full-open threshold.
            for _ in 0..(rate * 0.002) as usize {
                gate.tick(0.85 * threshold, threshold);
            }
            assert!(gate.gain() > 0.75, "{rate}: missed pick");
        }
    }

    #[test]
    fn stops_close_on_time_at_every_rate() {
        let cases: &[(f32, [(f32, f32); 3])] = &[
            (0., [(26., 28.), (36., 38.), (63., 65.)]),
            (10., [(35., 37.), (45., 47.), (73., 74.)]),
            (20., [(44., 46.), (54., 56.), (82., 84.)]),
            (34., [(57., 59.), (67., 69.), (95., 96.)]),
        ];
        for rate in RATES {
            let span = ((0.0025 * rate).round() as usize).max(1);
            let offsets = [0, span / 4, span / 2, (3 * span) / 4, span - 1];
            for &(above_db, ranges) in cases {
                for offset in offsets {
                    let got = closing_times(rate, above_db, offset);
                    for (k, (&ms, &(lo, hi))) in got.iter().zip(&ranges).enumerate() {
                        assert!(
                            ms >= lo - 3. && ms <= hi + 3.,
                            "rate {rate} +{above_db} dB offset {offset} drop#{k}: {ms:.2} ms, want {lo}..={hi} ± 3 ms"
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn a_loud_step_opens_at_the_existing_rate() {
        let threshold = linear(-40.);
        for rate in RATES {
            let mut gate = Gate::default();
            gate.prepare(rate);
            let mut t50 = None;
            let mut t90 = None;
            let limit = (0.01 * rate).round() as usize;
            for n in 1..=limit {
                gate.tick(0.5, threshold);
                let g = gate.gain();
                if t50.is_none() && g >= 0.5 {
                    t50 = Some(n as f32 / rate * 1000.);
                }
                if t90.is_none() && g >= 0.9 {
                    t90 = Some(n as f32 / rate * 1000.);
                    break;
                }
            }
            let tol = 1000. / rate + 0.02;
            let t50 = t50.expect("never reached 0.5");
            let t90 = t90.expect("never reached 0.9");
            assert!(
                (t50 - 0.17).abs() <= tol,
                "rate {rate}: 0.5 took {t50:.4} ms, want 0.17 ± {tol:.4}"
            );
            assert!(
                (t90 - 0.56).abs() <= tol,
                "rate {rate}: 0.9 took {t90:.4} ms, want 0.56 ± {tol:.4}"
            );
        }
    }

    #[test]
    fn off_passes_quiet_and_loud_samples() {
        let threshold = linear(-40.);
        for rate in RATES {
            let mut gate = Gate::default();
            gate.prepare(rate);
            let settle = (0.01 * rate).round() as usize;
            for _ in 0..settle {
                gate.tick(0., 0.);
            }
            assert!(gate.gain().is_finite());
            assert!(
                (gate.gain() - 1.).abs() < 2e-6,
                "rate {rate}: Off gain {}",
                gate.gain()
            );
            for x in [1e-5_f32, -1e-5, 1e-9, 0.5, -0.8, 0.0] {
                let y = gate.tick(x, 0.);
                assert!(y.is_finite(), "rate {rate} x {x}: non-finite output {y}");
                assert!(
                    (y - x).abs() <= 2e-6 * x.abs().max(1e-6),
                    "rate {rate} x {x}: got {y}"
                );
                assert!((gate.gain() - 1.).abs() < 2e-6);
            }

            // Enabled -> Off -> enabled: detector must keep tracking while Off,
            // so re-enabling directly into sub-knee input holds unity gain for
            // the retained peak window (~17.5–20 ms) before closing to zero.
            let mut g = Gate::default();
            g.prepare(rate);
            for _ in 0..(0.3 * rate).round() as usize {
                g.tick(0.001, threshold);
            }
            assert_eq!(g.gain(), 0.);
            for _ in 0..(0.025 * rate).round() as usize {
                let y = g.tick(0.05, 0.);
                assert!(y.is_finite());
            }
            assert!((g.gain() - 1.).abs() < 2e-6);
            // Re-enable immediately with sub-knee input: retained peaks hold
            // unity gain through the window (check 15 ms, inside 17.5 ms min).
            let hold = (0.015 * rate).round() as usize;
            for n in 1..=hold {
                g.tick(0.001, threshold);
                assert!(
                    (g.gain() - 1.).abs() < 2e-6,
                    "rate {rate}: re-enable dropped to {} after {:.2} ms",
                    g.gain(),
                    n as f32 / rate * 1000.
                );
            }
            // Continuing with sub-knee input lets the window expire and closes the gate.
            for _ in 0..(0.4 * rate).round() as usize {
                g.tick(0.001, threshold);
            }
            assert_eq!(g.gain(), 0.);
        }
    }

    #[test]
    fn silence_reaches_both_floors() {
        let threshold = linear(-40.);
        for rate in RATES {
            let mut gate = Gate::default();
            gate.prepare(rate);
            for _ in 0..(0.05 * rate).round() as usize {
                gate.tick(0.5, threshold);
            }
            assert!(gate.gain() > 0.99);

            let mut gain_zero_at = None;
            let mut env_zero_at = None;
            let limit = (0.5 * rate).round() as usize;
            for n in 1..=limit {
                let y = gate.tick(0., threshold);
                assert_eq!(y, 0.);
                if gain_zero_at.is_none() && gate.gain == 0. {
                    gain_zero_at = Some(n as f32 / rate * 1000.);
                }
                if env_zero_at.is_none() && gate.envelope == 0. {
                    env_zero_at = Some(n as f32 / rate * 1000.);
                }
                if gain_zero_at.is_some() && env_zero_at.is_some() {
                    break;
                }
            }
            let gain_ms = gain_zero_at
                .unwrap_or_else(|| panic!("rate {rate}: gain did not reach exact 0 within 500 ms"));
            let env_ms = env_zero_at.unwrap_or_else(|| {
                panic!("rate {rate}: envelope did not reach exact 0 within 500 ms")
            });
            assert!(
                gain_ms < 260.,
                "rate {rate}: gain reached 0 too late ({gain_ms:.1} ms)"
            );
            assert!(
                env_ms < 400.,
                "rate {rate}: envelope reached 0 too late ({env_ms:.1} ms)"
            );
            for _ in 0..1000 {
                assert_eq!(gate.tick(0., threshold), 0.);
                assert_eq!(gate.gain, 0.);
                assert_eq!(gate.envelope, 0.);
            }

            // Sub-floor input stays at exact zero.
            let mut sub = Gate::default();
            sub.prepare(rate);
            for _ in 0..1000 {
                assert_eq!(sub.tick(1e-20, threshold), 0.);
                assert_eq!(sub.envelope, 0.);
                assert_eq!(sub.gain, 0.);
            }
        }
    }

    #[test]
    fn reset_discards_the_previous_note() {
        let threshold = linear(-40.);
        let mut a = Gate::default();
        a.prepare(48000.);
        let span = ((0.0025 * 48000_f32).round() as usize).max(1);

        // Partly filled slot.
        a.tick(0.5, threshold);
        for _ in 0..(span / 2) {
            a.tick(0., threshold);
        }
        a.reset();

        let mut fresh = Gate::default();
        fresh.prepare(48000.);
        for x in [0.002_f32, 0.005, 0.01, 0.0, 0.0] {
            assert_eq!(a.tick(x, threshold), fresh.tick(x, threshold));
            assert_eq!(a.gain(), fresh.gain());
            assert_eq!(a.envelope, fresh.envelope);
        }

        // Wrapped window + repeated reset.
        for i in 0..(10 * span + 3) {
            a.tick(if i % 50 == 0 { 0.4 } else { 0.01 }, threshold);
        }
        a.reset();
        a.reset();
        let mut fresh2 = Gate::default();
        fresh2.prepare(48000.);
        for i in 0..(2 * span) {
            let x = if i == 10 { 0.006 } else { 0.0 };
            assert_eq!(a.tick(x, threshold), fresh2.tick(x, threshold));
            assert_eq!(a.gain(), fresh2.gain());
            assert_eq!(a.envelope, fresh2.envelope);
        }

        // Reprepare at another session rate and compare with a fresh instance.
        for rate in [96_000_f32, 32_000.] {
            a.prepare(rate);
            let mut fresh_rate = Gate::default();
            fresh_rate.prepare(rate);
            for i in 0..500 {
                let x = if i < 100 { 0.05 } else { 0.0 };
                assert_eq!(a.tick(x, threshold), fresh_rate.tick(x, threshold));
                assert_eq!(a.gain(), fresh_rate.gain());
                assert_eq!(a.envelope, fresh_rate.envelope);
            }
        }
    }
}
