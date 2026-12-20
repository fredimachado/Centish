//! The extra take is generated before distortion. Drift between independent
//! targets, with continuous delay and pitch at segment boundaries.
//! https://www.dsprelated.com/freebooks/pasp/Delay_Line_Interpolation.html
use crate::filters::{Filter, Shape};
use std::ops::RangeInclusive;

/// The Spread the drift was voiced at, in seconds. The drift's window, its
/// steps and where it starts are fractions of Spread, so at 13 ms the take
/// moves through 9 to 17 ms exactly as it was voiced.
const VOICED: f32 = 0.013;
const WINDOW: RangeInclusive<f32> = (0.009 / VOICED)..=(0.017 / VOICED);
const START: f32 = 0.0115 / VOICED;
/// The longest Spread, in seconds. The ring holds the far end of its window.
const LONGEST: f32 = 0.020;
/// How fast a new Spread is reached, in seconds of delay per second: a
/// moving Spread bends the take's pitch by no more than two percent.
const SLEW: f32 = 0.02;

#[derive(Default)]
pub struct SecondTake {
    ring: Vec<f32>,
    pos: usize,
    rate: f32,
    seed: u32,
    phase: f32,
    step: f32,
    /// Delay as a fraction of Spread, and level.
    from: [f32; 2],
    to: [f32; 2],
    /// Spread in seconds, as it slides toward the control's.
    spread: f32,
    slew: f32,
    dispersion: [Filter; 2],
}

impl SecondTake {
    pub fn prepare(&mut self, rate: f32, spread: f32) {
        self.rate = rate;
        self.slew = SLEW / rate;
        self.ring
            .resize((LONGEST * WINDOW.end() * rate) as usize + 8, 0.);
        self.dispersion = [
            Filter::new(rate, 193., 0.66, Shape::All),
            Filter::new(rate, 1360., 0.88, Shape::All),
        ];
        self.reset(spread);
    }
    pub fn reset(&mut self, spread: f32) {
        self.ring.fill(0.);
        self.pos = 0;
        self.seed = 0xC3A516;
        self.phase = 1.;
        self.to = [START, 1.0];
        self.spread = spread.clamp(0., LONGEST);
        for f in &mut self.dispersion {
            f.clear();
        }
    }

    fn random(&mut self) -> f32 {
        self.seed = self.seed.wrapping_mul(1664525).wrapping_add(1013904223);
        (self.seed >> 8) as f32 / 16777216.0
    }

    /// The take's delay now, in seconds.
    fn delay(&self, t: f32) -> f32 {
        (self.from[0] + t * (self.to[0] - self.from[0])) * self.spread
    }

    pub fn tick(&mut self, x: f32, spread: f32) -> f32 {
        let spread = spread.clamp(0., LONGEST);
        self.spread += (spread - self.spread).clamp(-self.slew, self.slew);
        if self.phase >= 1. {
            self.phase -= 1.;
            self.from = self.to;
            // Reflect at the limits instead of sticking at a fixed delay.
            let amount = (0.00065 + self.random() * 0.0011) / VOICED;
            let direction = if self.random() > 0.5 { 1. } else { -1. };
            let next = self.from[0] + amount * direction;
            let time = if WINDOW.contains(&next) {
                next
            } else {
                self.from[0] - amount * direction
            };
            self.to = [time, 0.89 + 0.22 * self.random()];
            self.step = 1. / (self.rate * (0.38 + 0.21 * self.random()));
        }
        let t = self.phase * self.phase * (3. - 2. * self.phase);
        self.phase += self.step;
        let delay = self.delay(t) * self.rate;
        let whole = delay as usize;
        let mix = delay - whole as f32;
        let len = self.ring.len();
        self.ring[self.pos] = x;
        let i = (self.pos + len - whole) % len;
        let j = if i == 0 { len - 1 } else { i - 1 };
        self.pos = (self.pos + 1) % len;
        let y = self.ring[i] + (self.ring[j] - self.ring[i]) * mix;
        let level = self.from[1] + t * (self.to[1] - self.from[1]);
        let colored = self.dispersion[0].tick(y) * level;
        self.dispersion[1].tick(colored)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn timing_keeps_moving_inside_the_double_tracking_window() {
        let mut take = SecondTake::default();
        take.prepare(44100., VOICED);
        for _ in 0..44100 * 12 {
            take.tick(0., VOICED);
            let to = take.to[0] * VOICED;
            assert!((0.009..=0.017).contains(&to));
            assert!((to - take.from[0] * VOICED).abs() >= 0.00064);
        }
    }

    #[test]
    fn the_window_follows_spread() {
        for spread in [0.003, 0.006, 0.020] {
            let mut take = SecondTake::default();
            take.prepare(44100., spread);
            let (mut low, mut high) = (f32::MAX, 0_f32);
            for _ in 0..44100 * 12 {
                take.tick(0., spread);
                let delay = take.delay(take.phase * take.phase * (3. - 2. * take.phase));
                (low, high) = (low.min(delay), high.max(delay));
            }
            let window = spread * WINDOW.start() * 0.999..=spread * WINDOW.end() * 1.001;
            assert!(
                window.contains(&low) && window.contains(&high),
                "{spread}: {low}..{high}"
            );
            // The drift uses most of its window.
            assert!(high - low > spread * 0.4, "{spread}: {low}..{high}");
        }
    }

    #[test]
    fn a_new_spread_is_reached_without_a_jump() {
        let rate = 44100.;
        let mut take = SecondTake::default();
        take.prepare(rate, 0.003);
        let mut previous = take.spread;
        let mut samples = 0;
        while take.spread < 0.020 {
            take.tick(0., 0.020);
            assert!(take.spread - previous <= SLEW / rate * 1.001);
            previous = take.spread;
            samples += 1;
        }
        // 17 ms more delay, two percent at a time.
        assert!((samples as f32 / rate - 0.017 / SLEW).abs() < 0.01);
    }
}
