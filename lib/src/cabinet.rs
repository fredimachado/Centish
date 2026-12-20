//! The matched speaker and microphone response for one amp voice.
use crate::filters::{Filter, Shape::*, approach, cascade};

// Broad spectral fit, stored as bell filters (Hz, Q, dB). No sampled audio.
// The amp's own tone controls and graphic equaliser make the scooped
// middle; this is what was left for the speaker and microphone.
const VOICING: &[(f64, f64, f64)] = &[
    (68.3, 3.049, -2.00),
    (106.9, 3.442, -1.02),
    (139.6, 4.249, 6.07),
    (188.5, 3.887, -4.55),
    (351.6, 3.185, -6.22),
    (590.1, 3.090, 0.89),
    (654.6, 2.847, 1.26),
    (1015.4, 1.968, 0.65),
    (1339.7, 2.971, -1.43),
    (2294.0, 0.975, 2.35),
    (2759.0, 1.943, 3.59),
    (2917.5, 1.803, 3.56),
    (4041.4, 0.400, 0.91),
    (5049.7, 2.487, -4.23),
];
const TRIM: f32 = 0.728239;

// The pick band's leveller. Above its threshold (a mean square of EDGE_FLOOR)
// it compresses by 4:3 at every level, so harder drive is not squashed
// harder, and it lets go over 60 ms rather than 16 so picking still shows.
const EDGE_FLOOR: f32 = 0.00042;
const EDGE_GAIN: f32 = 2.293_32; // 0.047 / EDGE_FLOOR.sqrt()
const EDGE_RATIO: f32 = 0.375; // half of 0.75: the share of the level change removed
const EDGE_ATTACK: f32 = 0.016;
const EDGE_RELEASE: f32 = 0.06;

#[derive(Default)]
pub struct Cabinet {
    filters: Vec<Filter>,
    split: f32,
    thump: Filter,
    body: f32,
    body_rate: f32,
    low: f32,
    edge: f32,
    edge_rise: f32,
    edge_fall: f32,
}

impl Cabinet {
    pub fn prepare(&mut self, rate: f32, other: bool, pitch: f64) {
        let make = |hz, q, kind| Filter::new(rate, hz, q, kind);
        self.filters.clear();
        self.filters.push(make(75., 0.9, High));
        if other {
            self.filters.push(make(91., 0.86, Bell(-1.4)));
            self.filters.push(make(175., 2.0, Bell(-0.8)));
            self.filters.push(make(360., 2.0, Bell(-1.0)));
            self.filters.push(make(2900., 0.80, Bell(0.8)));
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
        self.edge_rise = approach(rate, EDGE_ATTACK);
        self.edge_fall = approach(rate, EDGE_RELEASE);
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
        let rise = hi * hi - self.edge;
        self.edge += rise
            * if rise > 0. {
                self.edge_rise
            } else {
                self.edge_fall
            };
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
        let level = (EDGE_FLOOR / (EDGE_FLOOR + self.edge)).powf(EDGE_RATIO);
        self.low + hi * EDGE_GAIN * level + self.thump.tick(y) * punch * 1.15
    }
}
