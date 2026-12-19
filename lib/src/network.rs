//! The resistors and capacitors around one valve stage, as a nodal circuit
//! advanced with the trapezoidal rule. A capacitor becomes a conductance and
//! a history current, so every sample is one small linear solve whose matrix
//! only changes when a control moves.
//! https://ccrma.stanford.edu/~dtyeh/papers/yeh10_taslp.pdf
//!
//! Voltages and currents are the signal only: what each differs by from the
//! circuit at idle. The supply is therefore ground, and a circuit left alone
//! rests at exactly zero instead of at the rounding error of 300 volts.

/// Ground, as either end of a part.
pub const GND: usize = usize::MAX;
/// A voltage supplied to `open` and `close` on every sample.
pub const EXT: usize = usize::MAX - 1;

#[derive(Clone, Copy, Default)]
struct Cap {
    a: usize,
    b: usize,
    g: f64,
    /// 1 for the trapezoidal rule, 0 for backward Euler.
    keep: f64,
    v: f64,
    i: f64,
    s: f64,
}

/// `N` nodes and up to `C` capacitors.
pub struct Net<const N: usize, const C: usize> {
    twice_rate: f64,
    resistive: [[f64; N]; N],
    inverse: [[f64; N]; N],
    feed: [f64; N],
    caps: [Cap; C],
    open: [f64; N],
    pub v: [f64; N],
}

impl<const N: usize, const C: usize> Default for Net<N, C> {
    fn default() -> Self {
        Self {
            twice_rate: 0.,
            resistive: [[0.; N]; N],
            inverse: [[0.; N]; N],
            feed: [0.; N],
            caps: [Cap::default(); C],
            open: [0.; N],
            v: [0.; N],
        }
    }
}

fn stamp<const N: usize>(m: &mut [[f64; N]; N], a: usize, b: usize, g: f64) {
    for (p, q) in [(a, b), (b, a)] {
        if p < N {
            m[p][p] += g;
            if q < N {
                m[p][q] -= g;
            }
        }
    }
}

/// Gauss-Jordan with partial pivoting. These matrices are diagonally
/// dominant conductances, so a zero pivot means a node with nothing on it.
fn invert<const N: usize>(mut m: [[f64; N]; N]) -> [[f64; N]; N] {
    let mut out = [[0.; N]; N];
    for (i, row) in out.iter_mut().enumerate() {
        row[i] = 1.;
    }
    for col in 0..N {
        let mut pivot = col;
        for row in col + 1..N {
            if m[row][col].abs() > m[pivot][col].abs() {
                pivot = row;
            }
        }
        m.swap(col, pivot);
        out.swap(col, pivot);
        let scale = 1. / m[col][col];
        for k in 0..N {
            m[col][k] *= scale;
            out[col][k] *= scale;
        }
        for row in 0..N {
            let factor = m[row][col];
            if row != col && factor != 0. {
                for k in 0..N {
                    m[row][k] -= factor * m[col][k];
                    out[row][k] -= factor * out[col][k];
                }
            }
        }
    }
    out
}

impl<const N: usize, const C: usize> Net<N, C> {
    /// Start describing the circuit. Capacitors keep their charge.
    pub fn begin(&mut self, oversampled_rate: f64) {
        self.twice_rate = 2. * oversampled_rate;
        self.resistive = [[0.; N]; N];
        self.feed = [0.; N];
    }

    pub fn resistor(&mut self, a: usize, b: usize, ohms: f64) {
        let g = 1. / ohms;
        stamp(&mut self.resistive, a, b, g);
        for (p, q) in [(a, b), (b, a)] {
            if p < N && q == EXT {
                self.feed[p] += g;
            }
        }
    }

    pub fn capacitor(&mut self, slot: usize, a: usize, b: usize, farads: f64) {
        let cap = &mut self.caps[slot];
        (cap.a, cap.b, cap.g, cap.keep) = (a, b, farads * self.twice_rate, 1.);
    }

    /// A capacitor that closes a loop of capacitors through `EXT` or ground.
    /// The trapezoidal rule lets a current circle such a loop for ever,
    /// changing sign on every sample, so this one is advanced by the
    /// backward Euler rule, which cannot carry it. For small capacitors
    /// only: it is the less exact rule near the top of the oversampled band.
    pub fn loop_capacitor(&mut self, slot: usize, a: usize, b: usize, farads: f64) {
        let cap = &mut self.caps[slot];
        (cap.a, cap.b, cap.g, cap.keep) = (a, b, 0.5 * farads * self.twice_rate, 0.);
    }

    pub fn finish(&mut self) {
        let mut y = self.resistive;
        for cap in &self.caps {
            stamp(&mut y, cap.a, cap.b, cap.g);
        }
        self.inverse = invert(y);
    }

    /// The transfer resistance from a current into node `from` to the
    /// voltage at node `to`, for this sample.
    #[inline]
    pub fn z(&self, to: usize, from: usize) -> f64 {
        self.inverse[to][from]
    }

    /// The voltage a node would take with nothing drawn from the ports.
    #[inline]
    pub fn idle(&self, node: usize) -> f64 {
        self.open[node]
    }

    /// First half of a sample: what the circuit does on its own.
    #[inline]
    pub fn open(&mut self, ext: f64) {
        let mut h = self.feed.map(|g| g * ext);
        for cap in &mut self.caps {
            cap.s = cap.g * cap.v + cap.keep * cap.i;
            if cap.a < N {
                h[cap.a] += cap.s + if cap.b == EXT { cap.g * ext } else { 0. };
            }
            if cap.b < N {
                h[cap.b] += if cap.a == EXT { cap.g * ext } else { 0. } - cap.s;
            }
        }
        for (out, row) in self.open.iter_mut().zip(&self.inverse) {
            *out = row.iter().zip(&h).map(|(a, b)| a * b).sum();
        }
    }

    /// Second half: apply the currents the valves draw at two nodes and
    /// move every capacitor on by one sample.
    #[inline]
    pub fn close(&mut self, ext: f64, drawn: [(usize, f64); 2]) {
        self.v = self.open;
        for (node, amps) in drawn {
            if amps != 0. {
                for (v, row) in self.v.iter_mut().zip(&self.inverse) {
                    *v -= row[node] * amps;
                }
            }
        }
        let at = |node: usize, v: &[f64; N]| match node {
            GND => 0.,
            EXT => ext,
            n => v[n],
        };
        for cap in &mut self.caps {
            let across = at(cap.a, &self.v) - at(cap.b, &self.v);
            cap.i = cap.g * across - cap.s;
            cap.v = across;
        }
    }

    /// Idle: no signal anywhere.
    pub fn reset(&mut self) {
        for cap in &mut self.caps {
            (cap.v, cap.i, cap.s) = (0., 0., 0.);
        }
        self.open = [0.; N];
        self.v = [0.; N];
    }

    /// Ends a decay at exact rest, before it reaches numbers too small for
    /// the processor to handle at full speed. Call now and then.
    pub fn flush(&mut self) {
        for cap in &mut self.caps {
            if cap.v.abs() < 1e-18 && cap.i.abs() < 1e-18 {
                (cap.v, cap.i) = (0., 0.);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f64::consts::TAU;

    #[test]
    fn a_coupling_capacitor_and_divider_match_their_analog_response() {
        // 100 V behind 10k, then 22 nF into 30k and 10k to ground.
        let rate = 384_000.;
        let mut net = Net::<3, 1>::default();
        net.begin(rate);
        net.resistor(EXT, 0, 10e3);
        net.capacitor(0, 0, 1, 22e-9);
        net.resistor(1, 2, 30e3);
        net.resistor(2, GND, 10e3);
        net.finish();
        net.reset();
        for hz in [50., 144.7, 2000.] {
            let mut peak = 0f64;
            for n in 0..(rate as usize) / 2 {
                let x = (TAU * hz * n as f64 / rate).sin();
                net.open(x);
                net.close(x, [(0, 0.), (2, 0.)]);
                if n > rate as usize / 4 {
                    peak = peak.max(net.v[2].abs());
                }
            }
            let w = TAU * hz * 22e-9 * 50e3;
            let expected = 0.2 * w / (1. + w * w).sqrt();
            assert!(
                (peak / expected - 1.).abs() < 0.01,
                "{hz} {peak} {expected}"
            );
        }
    }

    #[test]
    fn a_plate_sees_its_load_beside_the_next_stage_and_rest_is_exact() {
        // A 100k plate load, then 47 nF into a 1M grid leak.
        let rate = 384_000;
        let mut net = Net::<2, 1>::default();
        net.begin(rate as f64);
        net.resistor(0, GND, 100e3);
        net.capacitor(0, 0, 1, 47e-9);
        net.resistor(1, GND, 1e6);
        net.finish();
        net.reset();
        let parallel = 1. / (1. / 100e3 + 1. / (1e6 + 1. / (47e-9 * 768_000.)));
        assert!((net.z(0, 0) / parallel - 1.).abs() < 1e-9);
        // 1 mA more plate current: the plate ends 100 V lower and the
        // capacitor keeps that from the grid.
        for _ in 0..rate {
            net.open(0.);
            net.close(0., [(0, 1e-3), (1, 0.)]);
        }
        assert!((net.v[0] + 100.).abs() < 1e-3 && net.v[1].abs() < 1e-3);
        for n in 0..8 * rate {
            net.open(0.);
            net.close(0., [(0, 0.), (1, 0.)]);
            if n % 64 == 0 {
                net.flush();
            }
        }
        assert_eq!(net.v, [0.; 2]);
    }

    #[test]
    fn a_loop_of_capacitors_comes_to_rest() {
        // A grid with 87 pF to ground, fed through 3.32M beside 20 pF: the
        // two capacitors and the source make a loop.
        let rate = 1_536_000;
        let mut net = Net::<1, 2>::default();
        net.begin(rate as f64);
        net.resistor(EXT, 0, 3.32e6);
        net.resistor(0, GND, 475e3);
        net.capacitor(0, 0, GND, 87e-12);
        net.loop_capacitor(1, EXT, 0, 20e-12);
        net.finish();
        net.reset();
        // A square wave of 100 V, whose edges are what set a loop going.
        let mut heard = 0f64;
        for n in 0..rate / 10 {
            let ext = if n / 700 % 2 == 0 { 100. } else { -100. };
            net.open(ext);
            net.close(ext, [(0, 0.), (0, 0.)]);
            heard = heard.max(net.v[0].abs());
        }
        // The capacitors divide an edge by 20 / 107, the resistors a level
        // by 475 / 3795.
        assert!((12. ..40.).contains(&heard), "{heard}");
        for n in 0..rate {
            net.open(0.);
            net.close(0., [(0, 0.), (0, 0.)]);
            if n % 64 == 0 {
                net.flush();
            }
        }
        assert_eq!(net.v, [0.]);
        net.open(0.);
        assert_eq!(net.idle(0), 0.);
    }
}
