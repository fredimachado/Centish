//! The MESA/Boogie Studio Preamp's valve stages, part for part from its
//! schematic, in Lead or Rhythm mode. Voltages are real volts.
//!
//! ```text
//! input - V1A - treble/bass/middle - volume - V1B -+- lead drive - V3A - V3B -+- V2A - lead master, master - V2B - out
//!                                                  +---------- 3.32M ---------+
//! ```
//!
//! Each valve is solved against the circuit between its plate and the next
//! grid, so the tone controls sit before the overdrive, the next grid loads
//! and clamps the stage before it, and the coupling capacitors shift bias
//! under drive as they do in the amp. The reverb is left out.
use crate::network::{EXT, GND, Net};
use crate::triode::{Curve, Triode, grid};

const SUPPLY: f64 = 300.;
/// What drives V1A's grid, which has no resistor of its own: roughly a
/// humbucker's windings in the guitar's range. It only matters once a note
/// is louder than the valve's bias and the grid starts to draw current.
const SOURCE: f64 = 20e3;
/// Resistance left at the end of a pot's track.
const END: f64 = 50.;
/// Estimated grid, wiring and Miller capacitance of a stage's input.
const STRAY: [f64; 5] = [150e-12, 100e-12, 45e-12, 40e-12, 90e-12];

/// Front panel positions from 0 to 1. Switches fade between 0 and 1.
#[derive(Clone, Copy, PartialEq, Default)]
pub struct Knobs {
    pub volume: f32,
    pub treble: f32,
    pub bass: f32,
    pub middle: f32,
    pub lead_drive: f32,
    pub lead_master: f32,
    pub master: f32,
    pub rhythm_bright: f32,
    pub lead_bright: f32,
    pub lead_fat: f32,
    pub lead: f32,
}

impl Knobs {
    /// How much of V2A's signal Master and Lead Master pass on to V2B, so
    /// the stages after the preamp can be kept at the level they were
    /// voiced at whatever the two say.
    pub fn passed(&self) -> f64 {
        let beside = |a: f64, b: f64| a * b / (a + b);
        let turn = audio(self.master);
        let below = beside(1e6 * turn + END, 3.3e6 + 102.5e3);
        let pot = 1e6 * (1. - turn) + END + below;
        let shunt = 250e3 * audio(self.lead_master) + cell(self.lead);
        let bus = 1. / (1. / 82.5e3 + 1. / 825e3 + 1. / shunt + 1. / pot);
        // 68k is about what V2A's plate presents with its cathode unbypassed.
        bus / (bus + 22.1e3 + 68e3) * below / pot
    }
}

/// Audio taper: a tenth of the track at half rotation.
fn audio(position: f32) -> f64 {
    (81f64.powf(f64::from(position).clamp(0., 1.)) - 1.) / 80.
}

/// A light dependent resistor: megohms dark, a few hundred ohms lit.
fn cell(lit: f32) -> f64 {
    30e6 * (300f64 / 30e6).powf(f64::from(lit).clamp(0., 1.))
}

// The plate is node 0 of every stage.
const P: usize = 0;
mod tone {
    pub const TOP: usize = 1;
    pub const SLOPE: usize = 2;
    pub const BASS: usize = 3;
    pub const MID: usize = 4;
    pub const WIPER: usize = 5;
    pub const GRID: usize = 6;
}
mod drive {
    pub const COUPLED: usize = 1;
    pub const POT: usize = 2;
    pub const GRID: usize = 3;
}
mod mix {
    pub const COUPLED: usize = 1;
    pub const LEAD: usize = 2;
    pub const GRID: usize = 3;
}
mod master {
    pub const COUPLED: usize = 1;
    pub const BUS: usize = 2;
    pub const WIPER: usize = 3;
    pub const GRID: usize = 4;
}

#[derive(Default)]
pub struct Preamp {
    rate: f64,
    other: bool,
    applied: Option<Knobs>,
    v1a: Triode,
    v1b: Triode,
    v3a: Triode,
    v3b: Triode,
    v2a: Triode,
    v2b: Triode,
    tone: Net<7, 5>,
    drive: Net<4, 2>,
    lead: Net<3, 2>,
    mix: Net<4, 5>,
    master: Net<5, 2>,
    send: Net<3, 1>,
    /// Grid current of V1B, V3A, V3B, V2A and V2B on the previous sample.
    grids: [f64; 5],
}

/// One valve, the circuit on its plate and the grid that circuit feeds.
/// Returns that grid's voltage and current.
#[inline]
fn stage<const N: usize, const C: usize>(
    valve: &mut Triode,
    net: &mut Net<N, C>,
    ext: f64,
    (grid_volts, grid_amps): (f64, f64),
    out: usize,
    next_cathode: f64,
    drawn: &mut f64,
) -> (f64, f64) {
    net.open(ext);
    let plate = valve.tick(grid_volts, net.idle(P) - net.z(P, out) * *drawn, grid_amps);
    let next = grid(
        net.idle(out) - net.z(out, P) * plate,
        net.z(out, out),
        next_cathode,
    );
    net.close(ext, [(P, plate), (out, next.1)]);
    *drawn = next.1;
    next
}

impl Preamp {
    /// `rate` is the oversampled rate. The second voice gets parts a few
    /// percent off nominal, as two amps would have.
    pub fn prepare(&mut self, rate: f64, other: bool, knobs: Knobs) {
        self.rate = rate;
        self.other = other;
        self.applied = None;
        let curve = Curve::shared();
        // The lead stages can drive V2A in and out of cutoff as a chord
        // beats. A wider knee here eases the bursts of upper harmonics.
        for (valve, plate, knee) in [
            (&mut self.v1a, 150e3, 0.6),
            (&mut self.v1b, 100e3, 0.6),
            (&mut self.v3a, 82.5e3, 0.6),
            (&mut self.v3b, 274e3, 0.6),
            (&mut self.v2a, 100e3, 1.6),
            (&mut self.v2b, 100e3, 0.6),
        ] {
            valve.prepare(curve, SUPPLY, plate, knee);
            valve.set_cathode(1500., 15e-6, 0., rate);
        }
        self.v2a.set_cathode(1500., 0., 0., rate);
        let off = |percent: f64| if other { 1. + percent / 100. } else { 1. };

        // V3A to V3B: 20 nF, then 274k against 68.1k and 1 nF.
        let n = &mut self.lead;
        n.begin(rate);
        n.resistor(P, GND, 82.5e3);
        n.capacitor(0, P, 1, 0.02e-6);
        n.resistor(1, 2, 274e3);
        n.resistor(2, GND, 68.1e3);
        n.capacitor(1, 2, GND, 1e-9 * off(6.) + STRAY[2]);
        n.finish();
        self.v3a.set_load(n.z(P, P));

        // V2B to the equaliser: 0.22 uF, 47.5k, then 22.1k beside its input.
        let n = &mut self.send;
        n.begin(rate);
        n.resistor(P, GND, 100e3);
        n.capacitor(0, P, 1, 0.22e-6);
        n.resistor(1, 2, 47.5e3);
        n.resistor(2, GND, 16.4e3);
        n.finish();
        self.v2b.set_load(n.z(P, P));

        self.set(knobs);
        self.reset();
    }

    /// Rebuilds only the stages a moved control belongs to.
    pub fn set(&mut self, k: Knobs) {
        let old = self.applied;
        let moved = |pick: fn(&Knobs) -> [f32; 6]| old.is_none_or(|o| pick(&o) != pick(&k));
        let rate = self.rate;
        let off = |percent: f64| if self.other { 1. + percent / 100. } else { 1. };

        if moved(|k| {
            [
                k.volume,
                k.treble,
                k.bass,
                k.middle,
                k.rhythm_bright,
                k.lead_fat * k.lead,
            ]
        }) {
            use tone::*;
            let n = &mut self.tone;
            n.begin(rate);
            n.resistor(P, GND, 150e3);
            // Lead Fat adds 250 pF beside the 680 pF treble capacitor.
            let fat = f64::from(k.lead_fat * k.lead);
            n.capacitor(0, P, TOP, (680e-12 + 250e-12 * fat) * off(5.));
            n.resistor(P, SLOPE, 82.5e3);
            n.capacitor(1, SLOPE, BASS, 0.1e-6);
            n.capacitor(2, SLOPE, MID, 0.047e-6 * off(-5.));
            let treble = audio(k.treble);
            n.resistor(TOP, WIPER, 250e3 * (1. - treble) + END);
            n.resistor(WIPER, BASS, 250e3 * treble + END);
            n.resistor(BASS, MID, 250e3 * audio(k.bass) + END);
            n.resistor(MID, GND, 10e3 * f64::from(k.middle) + END);
            let volume = audio(k.volume);
            n.resistor(WIPER, GRID, 1e6 * (1. - volume) + END);
            n.resistor(GRID, GND, 1e6 * volume + END);
            n.capacitor(3, WIPER, GRID, 120e-12 * f64::from(k.rhythm_bright) + 1e-15);
            n.capacitor(4, GRID, GND, STRAY[0]);
            n.finish();
            self.v1a.set_load(n.z(P, P));
        }
        if moved(|k| [k.lead_drive, k.lead, 0., 0., 0., 0.]) {
            use drive::*;
            let n = &mut self.drive;
            n.begin(rate);
            n.resistor(P, GND, 100e3);
            n.capacitor(0, P, COUPLED, 0.047e-6);
            n.resistor(COUPLED, GND, 100e3);
            n.resistor(COUPLED, POT, 1e6 + cell(k.lead));
            let turn = audio(k.lead_drive);
            n.resistor(POT, GRID, 250e3 * (1. - turn) + END);
            n.resistor(GRID, GND, 250e3 * turn + END);
            n.resistor(GRID, GND, 475e3);
            n.capacitor(1, GRID, GND, STRAY[1]);
            n.finish();
            self.v1b.set_load(n.z(P, P));
        }
        if moved(|k| [k.lead, 0., 0., 0., 0., 0.]) {
            use mix::*;
            // V3B through 150k and 500 pF onto 100k and 250 pF, switched to
            // V2A's grid. The Rhythm signal arrives there through 3.32M.
            let n = &mut self.mix;
            n.begin(rate);
            n.resistor(P, GND, 274e3);
            n.capacitor(0, P, COUPLED, 0.047e-6);
            n.resistor(COUPLED, LEAD, 150e3);
            n.capacitor(1, COUPLED, LEAD, 500e-12 * off(-5.));
            n.resistor(LEAD, GND, 100e3);
            n.capacitor(2, LEAD, GND, 250e-12);
            n.resistor(LEAD, GRID, cell(k.lead));
            n.resistor(GRID, GND, 475e3);
            n.capacitor(3, GRID, GND, 47e-12 + STRAY[3]);
            n.resistor(EXT, GRID, 3.32e6);
            // With the capacitor on the grid this one closes a loop.
            n.loop_capacitor(4, EXT, GRID, 20e-12);
            n.finish();
            self.v3b.set_load(n.z(P, P));
        }
        if moved(|k| [k.lead_master, k.master, k.lead, 0., 0., 0.]) {
            use master::*;
            let n = &mut self.master;
            n.begin(rate);
            n.resistor(P, GND, 100e3);
            n.capacitor(0, P, COUPLED, 0.1e-6);
            n.resistor(COUPLED, BUS, 22.1e3);
            n.resistor(BUS, GND, 82.5e3);
            n.resistor(BUS, GND, 825e3);
            // Lead Master shunts the signal to ground, in Lead mode only.
            n.resistor(BUS, GND, 250e3 * audio(k.lead_master) + cell(k.lead));
            let turn = audio(k.master);
            n.resistor(BUS, WIPER, 1e6 * (1. - turn) + END);
            n.resistor(WIPER, GND, 1e6 * turn + END);
            // The reverb mixer in front of V2B: 3.3M against 150k and the
            // reverb return's 274k.
            n.resistor(WIPER, GRID, 3.3e6);
            n.resistor(GRID, GND, 102.5e3);
            n.capacitor(1, GRID, GND, STRAY[4]);
            n.finish();
            self.v2a.set_load(n.z(P, P));
        }
        if moved(|k| [k.lead_bright, 0., 0., 0., 0., 0.]) {
            // Lead Bright shorts the 22.1k in series with V3B's 0.22 uF
            // cathode bypass.
            let series = 22.1e3 * (5f64 / 22.1e3).powf(f64::from(k.lead_bright));
            self.v3b.set_cathode(3320., 0.22e-6, series, rate);
        }
        self.applied = Some(k);
    }

    /// Idle, as after warming up.
    pub fn reset(&mut self) {
        self.tone.reset();
        self.drive.reset();
        self.lead.reset();
        self.mix.reset();
        self.master.reset();
        self.send.reset();
        for valve in [
            &mut self.v1a,
            &mut self.v1b,
            &mut self.v3a,
            &mut self.v3b,
            &mut self.v2a,
            &mut self.v2b,
        ] {
            valve.reset();
        }
        self.grids = [0.; 5];
    }

    /// Lets a decay end at exact rest. Call every few samples.
    pub fn flush(&mut self) {
        self.tone.flush();
        self.drive.flush();
        self.lead.flush();
        self.mix.flush();
        self.master.flush();
        self.send.flush();
        for valve in [
            &mut self.v1a,
            &mut self.v1b,
            &mut self.v3a,
            &mut self.v3b,
            &mut self.v2a,
            &mut self.v2b,
        ] {
            valve.flush();
        }
    }

    /// One oversampled sample: volts at the input jack to volts at the
    /// equaliser's input.
    #[inline]
    pub fn tick(&mut self, input: f64) -> f64 {
        let [g1, g2, g3, g4, g5] = &mut self.grids;
        let at = grid(input, SOURCE, self.v1a.cathode);
        let at = stage(
            &mut self.v1a,
            &mut self.tone,
            0.,
            at,
            tone::GRID,
            self.v1b.cathode,
            g1,
        );
        let at = stage(
            &mut self.v1b,
            &mut self.drive,
            0.,
            at,
            drive::GRID,
            self.v3a.cathode,
            g2,
        );
        let rhythm = self.drive.v[drive::COUPLED];
        let at = stage(
            &mut self.v3a,
            &mut self.lead,
            0.,
            at,
            2,
            self.v3b.cathode,
            g3,
        );
        let at = stage(
            &mut self.v3b,
            &mut self.mix,
            rhythm,
            at,
            mix::GRID,
            self.v2a.cathode,
            g4,
        );
        let at = stage(
            &mut self.v2a,
            &mut self.master,
            0.,
            at,
            master::GRID,
            self.v2b.cathode,
            g5,
        );
        self.send.open(0.);
        let plate = self.v2b.tick(at.0, self.send.idle(P), at.1);
        self.send.close(0., [(P, plate), (2, 0.)]);
        self.send.v[2]
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f64::consts::TAU;

    const RATE: f64 = 384_000.;

    fn knobs() -> Knobs {
        Knobs {
            volume: 0.7,
            treble: 0.7,
            bass: 0.3,
            middle: 0.5,
            lead_drive: 0.5,
            lead_master: 0.4,
            master: 0.5,
            lead: 1.,
            ..Knobs::default()
        }
    }

    fn amp(k: Knobs) -> Preamp {
        let mut p = Preamp::default();
        p.prepare(RATE, false, k);
        p
    }

    /// Peak output and the level of the fundamental for a sine at the input.
    fn drive(p: &mut Preamp, hz: f64, volts: f64) -> (f64, f64) {
        p.reset();
        let n = (RATE * 0.25) as usize;
        let (mut peak, mut re, mut im) = (0f64, 0., 0.);
        for i in 0..n {
            let phase = TAU * hz * i as f64 / RATE;
            let y = p.tick(volts * phase.sin());
            assert!(y.is_finite());
            if i >= n / 2 {
                peak = peak.max(y.abs());
                re += y * phase.cos();
                im += y * phase.sin();
            }
        }
        (peak, 4. * (re * re + im * im).sqrt() / n as f64)
    }

    #[test]
    fn stays_silent_at_idle_and_returns_to_it() {
        let mut p = amp(knobs());
        for _ in 0..2000 {
            assert_eq!(p.tick(0.), 0.);
        }
        // Moving a control at idle makes no sound either.
        p.set(Knobs {
            volume: 0.9,
            lead_drive: 0.8,
            lead_bright: 1.,
            master: 0.8,
            ..knobs()
        });
        for _ in 0..2000 {
            assert_eq!(p.tick(0.), 0.);
        }
        // After a loud note the charge drains and it is exactly silent again.
        drive(&mut p, 220., 1.);
        let mut tail = [0f64; 2];
        for n in 0..(RATE * 4.) as usize {
            let y = p.tick(0.).abs();
            if n == (RATE * 0.2) as usize {
                tail[0] = y;
            }
            tail[1] = y;
            if n % 256 == 0 {
                p.flush();
            }
        }
        assert!(tail[0] < 2e-3, "{}", tail[0]);
        assert_eq!(tail[1], 0.);
    }

    #[test]
    fn idle_voltages_match_a_12ax7_on_these_loads() {
        let p = amp(knobs());
        // 150k, 100k, 82.5k and 274k plate loads from 300 V.
        for (valve, plate, cathode) in [
            (&p.v1a, 160. ..200., 1.0..1.5),
            (&p.v1b, 185. ..215., 1.2..1.8),
            (&p.v3a, 195. ..225., 1.3..1.9),
            (&p.v3b, 160. ..200., 1.2..1.9),
        ] {
            assert!(plate.contains(&valve.plate), "{}", valve.plate);
            assert!(cathode.contains(&valve.cathode), "{}", valve.cathode);
        }
    }

    #[test]
    fn rhythm_is_clean_and_lead_saturates() {
        let mut rhythm = amp(Knobs {
            lead: 0.,
            ..knobs()
        });
        let (small, _) = drive(&mut rhythm, 440., 0.005);
        let (large, _) = drive(&mut rhythm, 440., 0.05);
        assert!((large / small - 10.).abs() < 1.5, "{small} {large}");

        let mut lead = amp(knobs());
        let (soft, _) = drive(&mut lead, 440., 0.02);
        let (hard, _) = drive(&mut lead, 440., 0.5);
        assert!(hard / soft < 6., "{soft} {hard}");
        assert!(hard > 0.05 && hard < 60., "{hard}");
    }

    #[test]
    fn lead_drive_volume_and_treble_all_add_gain() {
        let level = |k: Knobs| drive(&mut amp(k), 1000., 0.002).1;
        let base = level(knobs());
        assert!(
            level(Knobs {
                lead_drive: 0.8,
                ..knobs()
            }) > 2. * base
        );
        assert!(
            level(Knobs {
                volume: 0.9,
                ..knobs()
            }) > 2. * base
        );
        assert!(
            level(Knobs {
                treble: 1.,
                ..knobs()
            }) > 1.3 * base
        );
        assert!(
            level(Knobs {
                master: 0.7,
                ..knobs()
            }) > 1.5 * base
        );
        assert!(
            level(Knobs {
                lead_master: 0.8,
                ..knobs()
            }) > 1.2 * base
        );
    }

    #[test]
    fn passed_tracks_what_the_masters_do_to_the_level() {
        let level = |k: Knobs| drive(&mut amp(k), 1000., 0.002).1;
        let base = knobs();
        for k in [
            Knobs {
                master: 0.8,
                ..base
            },
            Knobs {
                master: 0.2,
                lead_master: 0.7,
                ..base
            },
            Knobs {
                lead_master: 1.,
                ..base
            },
            Knobs {
                lead_master: 0.1,
                master: 1.,
                ..base
            },
        ] {
            let (heard, said) = (level(k) / level(base), k.passed() / base.passed());
            assert!((heard / said - 1.).abs() < 0.12, "{heard} {said}");
        }
    }

    #[test]
    fn tone_stack_and_switches_shape_the_small_signal_response() {
        let at = |k: Knobs, hz: f64| drive(&mut amp(k), hz, 0.0005).1;
        let ratio = |k: Knobs, a: f64, b: f64| at(k, a) / at(k, b);
        // Bass lifts the lows, middle fills the scoop, bright and fat act where named.
        let flat = Knobs {
            lead: 0.,
            ..knobs()
        };
        assert!(ratio(Knobs { bass: 0.9, ..flat }, 80., 1000.) > 2. * ratio(flat, 80., 1000.));
        assert!(
            at(Knobs { middle: 1., ..flat }, 500.) > 1.3 * at(Knobs { middle: 0., ..flat }, 500.)
        );
        let quiet = Knobs {
            volume: 0.3,
            ..flat
        };
        assert!(
            at(
                Knobs {
                    rhythm_bright: 1.,
                    ..quiet
                },
                6000.
            ) > 1.5 * at(quiet, 6000.)
        );
        assert!(
            at(
                Knobs {
                    lead_fat: 1.,
                    ..knobs()
                },
                700.
            ) > 1.05 * at(knobs(), 700.)
        );
        assert!(
            at(
                Knobs {
                    lead_bright: 1.,
                    ..knobs()
                },
                3000.
            ) > 1.3 * at(knobs(), 3000.)
        );
    }

    #[test]
    fn stays_bounded_with_everything_up_and_a_square_wave_in() {
        let k = Knobs {
            volume: 1.,
            treble: 1.,
            bass: 1.,
            middle: 1.,
            lead_drive: 1.,
            lead_master: 1.,
            master: 1.,
            rhythm_bright: 1.,
            lead_bright: 1.,
            lead_fat: 1.,
            lead: 1.,
        };
        for rate in [128_000., 352_800., 384_000., 768_000., 3_072_000.] {
            let mut p = Preamp::default();
            p.prepare(rate, true, k);
            for i in 0..(rate * 0.2) as usize {
                let x = if (i / 400) % 2 == 0 { 12. } else { -12. };
                let y = p.tick(x);
                assert!(y.is_finite() && y.abs() < 300., "{rate} {i} {y}");
            }
        }
    }
}
