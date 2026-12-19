//! The matched speaker and microphone response for one amp voice.
use crate::filters::{Filter, Shape::*, approach, cascade};

// Broad spectral fit, stored as bell filters (Hz, Q, dB). No sampled audio.
const VOICING: &[(f64, f64, f64)] = &[
    (67.8, 1.650, 9.21),
    (150.1, 1.798, 3.10),
    (211.4, 3.86, -3.51),
    (334.6, 2.045, -6.37),
    (518.2, 0.427, -4.34),
    (255.0, 3.3, 1.15),
    (804.0, 2.9, -1.23),
    (743.1, 0.386, -4.89),
    (1047.0, 0.808, -4.43),
    (1414.9, 1.123, -4.07),
    (2155.2, 0.908, 1.30),
    (2703.3, 1.755, 4.52),
    (3174.6, 1.413, 4.20),
    (4066.9, 0.81, -2.46),
    (5480.4, 1.18, -4.03),
];
const TRIM: f32 = 0.294510;

#[derive(Default)]
pub struct Cabinet {
    filters: Vec<Filter>,
    split: f32,
    thump: Filter,
    body: f32,
    body_rate: f32,
    low: f32,
    edge: f32,
    rms_rate: f32,
}

impl Cabinet {
    pub fn prepare(&mut self, rate: f32, other: bool, pitch: f64) {
        let make = |hz, q, kind| Filter::new(rate, hz, q, kind);
        self.filters.clear();
        self.filters.push(make(48., 0.75, High));
        if other {
            self.filters.push(make(91., 0.86, Bell(-1.4)));
            self.filters.push(make(2900., 0.80, Bell(1.55)));
        }
        for &(hz, q, db) in VOICING {
            self.filters.push(make(hz * pitch, q, Bell(db)));
        }
        // Eighth order acoustic roll-off above the cabinet's upper break-up.
        for q in [0.50980, 0.60134, 0.89998, 2.56292] {
            self.filters.push(make(4690. * pitch, q, Low));
        }
        self.thump = make(108., 0.81, Band);
        self.body_rate = approach(rate, 0.085);
        self.split = approach(rate, 1. / (std::f32::consts::TAU * 1160.));
        self.rms_rate = approach(rate, 0.016);
    }

    pub fn reset(&mut self) {
        for f in &mut self.filters {
            f.clear();
        }
        self.low = 0.;
        self.thump.clear();
        self.body = 0.;
        self.edge = 0.;
    }

    pub fn tick(&mut self, sample: f32) -> f32 {
        let y = cascade(&mut self.filters, sample) * TRIM;
        // Level the pick band independently so the high strings keep their
        // texture as the low strings bloom. The floor limits gain on tails.
        self.low += (y - self.low) * self.split;
        let hi = y - self.low;
        self.edge += (hi * hi - self.edge) * self.rms_rate;
        if self.edge < 1e-24 {
            self.edge = 0.;
        }
        if self.low.abs() < 1e-20 {
            self.low = 0.;
        }
        // A little extra speaker resonance at the front of a chord.
        self.body += (y * y - self.body) * self.body_rate;
        if self.body < 1e-24 {
            self.body = 0.;
        }
        let punch = (1. - self.body * 110.).clamp(0., 1.);
        self.low + hi * 0.052 / (0.00042 + self.edge).sqrt() + self.thump.tick(y) * punch * 1.15
    }
}
