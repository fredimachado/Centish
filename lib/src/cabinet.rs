//! The matched speaker and microphone response for one amp voice.
use crate::filters::{Filter, Shape::*, approach, cascade};

// Broad spectral fit, stored as bell filters (Hz, Q, dB). No sampled audio.
// The amp's own tone controls and graphic equaliser make the scooped
// middle; this is what was left for the speaker and microphone.
const VOICING: &[(f64, f64, f64)] = &[
    (60.2, 2.692, 2.16),
    (108.2, 4.429, -4.77),
    (135.6, 4.152, 3.42),
    (190.0, 2.646, -1.83),
    (342.4, 4.832, -3.63),
    (554.4, 3.466, 0.94),
    (658.8, 3.180, 1.32),
    (1055.1, 2.014, 0.33),
    (1369.5, 3.116, -1.55),
    (2134.3, 0.929, 1.47),
    (2652.0, 2.286, 3.92),
    (3044.6, 2.009, 3.57),
    (4073.1, 0.400, 1.12),
    (4980.6, 2.197, -4.87),
];
const TRIM: f32 = 0.693723;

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
