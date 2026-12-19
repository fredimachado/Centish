//! The extra take is generated before distortion. Drift between independent
//! targets, with continuous delay and pitch at segment boundaries.
//! https://www.dsprelated.com/freebooks/pasp/Delay_Line_Interpolation.html
use crate::filters::{Filter, Shape};

#[derive(Default)]
pub struct SecondTake {
    ring: Vec<f32>,
    pos: usize,
    rate: f32,
    seed: u32,
    phase: f32,
    step: f32,
    from: [f32; 2],
    to: [f32; 2],
    dispersion: [Filter; 2],
}

impl SecondTake {
    pub fn prepare(&mut self, rate: f32) {
        self.rate = rate;
        self.ring.resize((0.030 * rate) as usize + 8, 0.);
        self.dispersion = [
            Filter::new(rate, 193., 0.66, Shape::All),
            Filter::new(rate, 1360., 0.88, Shape::All),
        ];
        self.reset();
    }
    pub fn reset(&mut self) {
        self.ring.fill(0.);
        self.pos = 0;
        self.seed = 0xC3A516;
        self.phase = 1.;
        self.to = [0.0115, 1.0];
        for f in &mut self.dispersion {
            f.clear();
        }
    }

    fn random(&mut self) -> f32 {
        self.seed = self.seed.wrapping_mul(1664525).wrapping_add(1013904223);
        (self.seed >> 8) as f32 / 16777216.0
    }

    pub fn tick(&mut self, x: f32) -> f32 {
        if self.phase >= 1. {
            self.phase -= 1.;
            self.from = self.to;
            // Reflect at the limits instead of sticking at a fixed delay.
            let amount = 0.00065 + self.random() * 0.0011;
            let direction = if self.random() > 0.5 { 1. } else { -1. };
            let next = self.from[0] + amount * direction;
            let time = if (0.009..=0.017).contains(&next) {
                next
            } else {
                self.from[0] - amount * direction
            };
            self.to = [time, 0.89 + 0.22 * self.random()];
            self.step = 1. / (self.rate * (0.38 + 0.21 * self.random()));
        }
        let t = self.phase * self.phase * (3. - 2. * self.phase);
        self.phase += self.step;
        let interp = |i: usize| self.from[i] + t * (self.to[i] - self.from[i]);
        let delay = interp(0) * self.rate;
        let whole = delay as usize;
        let mix = delay - whole as f32;
        let len = self.ring.len();
        self.ring[self.pos] = x;
        let i = (self.pos + len - whole) % len;
        let j = if i == 0 { len - 1 } else { i - 1 };
        self.pos = (self.pos + 1) % len;
        let y = self.ring[i] + (self.ring[j] - self.ring[i]) * mix;
        let colored = self.dispersion[0].tick(y) * interp(1);
        self.dispersion[1].tick(colored)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn timing_keeps_moving_inside_the_double_tracking_window() {
        let mut take = SecondTake::default();
        take.prepare(44100.);
        for _ in 0..44100 * 12 {
            take.tick(0.);
            assert!((0.009..=0.017).contains(&take.to[0]));
            assert!((take.to[0] - take.from[0]).abs() >= 0.00064);
        }
    }
}
