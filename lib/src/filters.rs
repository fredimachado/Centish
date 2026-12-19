//! Normalized direct form II transposed biquads. Coefficients from
//! https://www.w3.org/TR/audio-eq-cookbook/ . Design once in prepare().

use std::f64::consts::TAU;

pub enum Shape {
    High,
    Low,
    Band,
    All,
    Bell(f64),
}

#[derive(Clone, Copy, Default)]
pub struct Filter {
    b: [f32; 3],
    a: [f32; 2],
    z: [f32; 2],
}

impl Filter {
    pub fn new(rate: f32, hz: f64, q: f64, kind: Shape) -> Self {
        let (s, c) = (TAU * (hz / rate as f64).min(0.46)).sin_cos();
        let k = s / (2.0 * q);
        let a = if let Shape::Bell(db) = kind {
            10f64.powf(db / 40.)
        } else {
            1.
        };
        let scale = 1. / (1. + k / a);
        let m = -2. * c;
        let b = match kind {
            Shape::High => [(1. + c) * 0.5, -1. - c, (1. + c) * 0.5],
            Shape::Low => [(1. - c) * 0.5, 1. - c, (1. - c) * 0.5],
            Shape::Band => [k, 0., -k],
            Shape::All => [1. - k, m, 1. + k],
            Shape::Bell(_) => [1. + k * a, m, 1. - k * a],
        };
        Self {
            b: b.map(|v| (v * scale) as f32),
            a: [m, 1. - k / a].map(|v| (v * scale) as f32),
            z: [0.; 2],
        }
    }

    #[inline]
    pub fn tick(&mut self, x: f32) -> f32 {
        let y = self.b[0] * x + self.z[0];
        self.z[0] = self.b[1] * x - self.a[0] * y + self.z[1];
        self.z[1] = self.b[2] * x - self.a[1] * y;
        if y.abs() < 1e-20 && self.z[0].abs() < 1e-20 {
            self.clear();
        }
        y
    }
    pub fn clear(&mut self) {
        self.z = [0.; 2];
    }
}

#[inline]
pub fn cascade(filters: &mut [Filter], mut x: f32) -> f32 {
    for f in filters {
        x = f.tick(x);
    }
    x
}

pub fn approach(rate: f32, seconds: f32) -> f32 {
    -(-1. / (rate * seconds)).exp_m1()
}
