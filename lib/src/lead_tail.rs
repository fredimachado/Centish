//! Preserve the pick and ease excess distortion on dark, sustained notes.
use crate::filters::{Filter, Shape, approach, cascade};
use crate::one_pole::OnePole;

#[derive(Default)]
pub(crate) struct LeadTail {
    highs: [Filter; 2],
    shelf: [OnePole; 2],
    power: f32,
    treble: f32,
    amount: f32,
    average: f32,
    release: f32,
    attack: f32,
}

impl LeadTail {
    pub fn prepare(&mut self, rate: f32) {
        // A fourth-order high-pass rejects even the strong low partials of a chord.
        self.highs = [0.541196, 1.306563].map(|q| Filter::new(rate, 1800., q, Shape::High));
        for f in &mut self.shelf {
            f.set(rate.into(), 1000.);
        }
        self.average = approach(rate, 0.08);
        self.release = approach(rate, 0.60);
        self.attack = approach(rate, 0.002);
    }

    pub fn reset(&mut self) {
        for f in &mut self.highs {
            f.clear();
        }
        for f in &mut self.shelf {
            f.reset();
        }
        self.power = 0.;
        self.treble = 0.;
        self.amount = 0.;
    }

    pub fn tick(&mut self, input: f32, mut y: f32, drive: f32) -> f32 {
        let high = cascade(&mut self.highs, input);
        self.power += self.average * (input * input - self.power);
        self.treble += self.average * (high * high - self.treble);
        if self.power < 1e-24 {
            self.power = 0.;
        }
        if self.treble < 1e-24 {
            self.treble = 0.;
        }
        // Follow the guitar, before distortion adds harmonics of its own.
        // Fade in as treble drops from -40 to -46 dB relative to the note.
        // A new pick restores the full band quickly.
        let target = if self.power < 1e-10 {
            0. // Silence must leave the next pick untouched.
        } else {
            let ratio = self.treble / self.power;
            ((1e-4 - ratio) / 7.5e-5).clamp(0., 1.)
        };
        self.amount += (target - self.amount)
            * if target > self.amount {
                self.release
            } else {
                self.attack
            };
        if self.amount < 1e-12 {
            self.amount = 0.;
        }
        // Two gentle shelves. Keep their histories warm even at zero mix.
        let mix = drive * self.amount;
        for f in &mut self.shelf {
            let (_, hi) = f.tick(y.into());
            y -= 0.85 * mix * hi as f32;
        }
        // As the amp comes out of saturation, bass can get louder even as
        // the input falls. Return some of the guitar's dynamics below -36 dBFS.
        let quiet = (1. - 60. * self.power.sqrt()).max(0.);
        y * (1. - 0.70 * mix * quiet)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f64::consts::TAU;

    #[test]
    fn a_dark_tail_tracks_the_falling_guitar_and_releases_on_a_pick() {
        for rate in [32_000., 44_100., 48_000., 96_000., 192_000.] {
            let mut tail = LeadTail::default();
            tail.prepare(rate);
            let mut play = |hz: f64, peak: f32, seconds: f32| {
                let mut out = 0.;
                for i in 0..(rate * seconds) as usize {
                    let phase = TAU * hz * i as f64 / f64::from(rate);
                    // A compressed amp holding the same output as its input fades.
                    out = tail.tick(peak * phase.sin() as f32, 0.1, 1.);
                }
                out
            };
            assert_eq!(play(0., 0., 1.), 0.1);
            assert_eq!(play(3000., 0.03, 0.1), 0.1);
            let loud = play(80., 0.025, 2.);
            let quiet = play(80., 0.008, 1.);
            assert!(
                loud > 0.099 && quiet < 0.7 * loud,
                "{rate}: {loud} -> {quiet}"
            );
            assert!(play(3000., 0.03, 0.01) > 0.099);
            assert_eq!(tail.tick(0., 0.1, 0.), 0.1);
            tail.reset();
            assert_eq!(tail.tick(0., 0.1, 1.), 0.1);
        }
    }
}
