//! Zero-latency convolution of one voice: the first [`BLOCK`] taps directly,
//! the rest as uniformly partitioned overlap-save FFTs, whose results are
//! ready one block before they are heard. Holds two kernels, to crossfade.
use rustfft::{Fft, FftPlanner, num_complex::Complex};
use std::sync::Arc;

pub const BLOCK: usize = 128;
/// Seconds a change of cabinet takes.
const FADE: f32 = 0.02;
/// Seconds a change of a response's trim takes.
const RAMP: f32 = 0.006;

type Plan = Arc<dyn Fft<f32>>;

/// Cuts responses into kernels: [`BLOCK`] taps reversed, then for each later
/// block its spectrum's real parts and its imaginary parts.
pub struct Partitioner {
    block: usize,
    plan: Plan,
}

impl Partitioner {
    pub fn new(block: usize) -> Self {
        let plan = FftPlanner::new().plan_fft_forward(2 * block);
        Self { block, plan }
    }

    pub fn kernel(&mut self, response: &[f32]) -> Vec<f32> {
        let mut blocks = response.chunks(self.block);
        let mut out = vec![0.; self.block];
        for (tap, x) in out.iter_mut().rev().zip(blocks.next().unwrap_or(&[])) {
            *tap = *x;
        }
        // The inverse transform's scale, applied once here.
        let scale = 0.5 / self.block as f32;
        for block in blocks {
            let mut bins = vec![Complex::default(); 2 * self.block];
            for (bin, x) in bins.iter_mut().zip(block) {
                bin.re = x * scale;
            }
            self.plan.process(&mut bins);
            out.extend(bins[..=self.block].iter().map(|bin| bin.re));
            out.extend(bins[..=self.block].iter().map(|bin| bin.im));
        }
        out
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
enum Source {
    #[default]
    BuiltIn,
    Slot(usize),
}

/// The gain of a trim, which is in tenths of a dB.
fn linear(trim: i16) -> f32 {
    10_f32.powf(f32::from(trim) / 200.)
}

/// What a response is multiplied by, in a straight line to its target.
#[derive(Default)]
struct Gain {
    current: f32,
    target: f32,
    /// Samples until it is there.
    remaining: usize,
}

impl Gain {
    fn new(gain: f32) -> Self {
        Self {
            current: gain,
            target: gain,
            remaining: 0,
        }
    }

    /// Sets out for `target` from where it is, unless it is on its way there.
    fn ramp(&mut self, target: f32, samples: usize) {
        if target != self.target {
            self.target = target;
            self.remaining = samples;
        }
    }

    fn tick(&mut self, x: f32) -> f32 {
        if self.remaining > 0 {
            self.current += (self.target - self.current) / self.remaining as f32;
            self.remaining -= 1;
            if self.remaining == 0 {
                self.current = self.target;
            }
        }
        // At 0 dB a response is heard exactly as recorded.
        if self.current == 1. {
            x
        } else {
            x * self.current
        }
    }
}

#[derive(Default)]
struct Slot {
    id: u32,
    gain: Gain,
    kernel: Vec<f32>,
    length: usize,
    /// What the later blocks add to the outputs of the block being filled.
    tail: Vec<f32>,
}

#[derive(Default)]
pub struct Convolver {
    block: usize,
    plans: Option<[Plan; 2]>,
    work: Vec<Complex<f32>>,
    scratch: Vec<Complex<f32>>,
    /// The last block of input, then the one being filled.
    recent: Vec<f32>,
    filled: usize,
    /// The spectra of past input, a ring, newest at `newest`.
    past: Vec<f32>,
    newest: usize,
    parts: usize,
    slots: [Slot; 2],
    from: Source,
    to: Source,
    /// From 0 to 1, as `from` gives way to `to`.
    fade: f32,
    step: f32,
    /// Samples a change of trim takes.
    ramp: usize,
}

impl Convolver {
    /// Allocates for responses of up to `length` samples.
    pub fn prepare(&mut self, rate: f32, length: usize, block: usize) {
        let mut planner = FftPlanner::new();
        let plans = [
            planner.plan_fft_forward(2 * block),
            planner.plan_fft_inverse(2 * block),
        ];
        let scratch = plans.iter().map(|plan| plan.get_inplace_scratch_len());
        self.scratch = vec![Complex::default(); scratch.max().unwrap_or(0)];
        self.plans = Some(plans);
        self.block = block;
        self.work = vec![Complex::default(); 2 * block];
        self.recent = vec![0.; 2 * block];
        self.parts = length.div_ceil(block).max(2) - 1;
        self.past = vec![0.; self.parts * self.bins()];
        for slot in &mut self.slots {
            *slot = Slot {
                kernel: vec![0.; block + self.parts * 2 * (block + 1)],
                tail: vec![0.; block],
                ..Slot::default()
            };
        }
        self.to = Source::BuiltIn;
        self.step = 1. / (FADE * rate);
        self.ramp = (RAMP * rate) as usize;
        self.reset();
    }

    /// Floats in one block's spectrum.
    fn bins(&self) -> usize {
        2 * (self.block + 1)
    }

    /// Clears the history and ends a crossfade and a ramp. Allocates nothing.
    pub fn reset(&mut self) {
        self.recent.fill(0.);
        self.past.fill(0.);
        self.filled = 0;
        self.newest = 0;
        for slot in &mut self.slots {
            slot.tail.fill(0.);
            slot.gain = Gain::new(slot.gain.target);
        }
        self.from = self.to;
        self.fade = 1.;
    }

    fn id(&self, source: Source) -> u32 {
        match source {
            Source::BuiltIn => 0,
            Source::Slot(slot) => self.slots[slot].id,
        }
    }

    /// The response playing, or being faded to: 0 for the built-in cabinet.
    pub fn playing(&self) -> u32 {
        self.id(self.to)
    }

    /// Whether [`playing`](Self::playing) is still being faded to.
    pub fn fading(&self) -> bool {
        self.from != self.to
    }

    /// Whether [`select`](Self::select) with the same arguments would leave
    /// response `id` playing, or being faded to.
    pub fn can_select(&self, id: u32, kernel: Option<&[f32]>, jump: bool) -> bool {
        let fits = |kernel: &[f32]| {
            kernel.len() >= self.block
                && kernel.len() <= self.slots[0].kernel.len()
                && (kernel.len() - self.block).is_multiple_of(self.bins())
        };
        id == self.playing() || (jump || !self.fading()) && (id == 0 || kernel.is_some_and(fits))
    }

    /// Changes to response `id` (0: the built-in cabinet), at once with `jump`,
    /// else by a crossfade. Without its kernel, or during another crossfade,
    /// the one playing stays: ask again next block. Copies the kernel, so that
    /// its owner may replace it meanwhile. Allocates nothing.
    ///
    /// `trim` is that response's, in tenths of a dB: with `jump` it is taken at
    /// once, else in a short ramp. One being faded out keeps the gain it had.
    pub fn select(&mut self, id: u32, kernel: Option<&[f32]>, trim: i16, jump: bool) {
        if jump {
            self.from = self.to;
            self.fade = 1.;
        }
        if id == self.playing() {
            self.set_trim(trim, jump);
            return;
        }
        if !self.can_select(id, kernel, jump) {
            return;
        }
        let next = if id == 0 {
            Source::BuiltIn
        } else {
            let Some(kernel) = kernel else {
                return;
            };
            let free = usize::from(self.to == Source::Slot(0));
            let slot = &mut self.slots[free];
            slot.id = id;
            slot.gain = Gain::new(linear(trim));
            slot.length = kernel.len();
            slot.kernel[..kernel.len()].copy_from_slice(kernel);
            // The history is shared, so the new kernel starts with all of it.
            self.fill_tail(free);
            Source::Slot(free)
        };
        // The one giving way stays at the level it is heard at now.
        if let Source::Slot(slot) = self.from {
            let outgoing = &mut self.slots[slot].gain;
            *outgoing = Gain::new(outgoing.current);
        }
        self.to = next;
        if jump {
            self.from = next;
        } else {
            self.fade = 0.;
        }
    }

    /// The trim alone of the response [`playing`](Self::playing), as
    /// [`select`](Self::select) takes it. The built-in cabinet has none.
    pub fn set_trim(&mut self, trim: i16, jump: bool) {
        if let Source::Slot(slot) = self.to {
            let playing = &mut self.slots[slot].gain;
            if jump {
                *playing = Gain::new(linear(trim));
            } else {
                playing.ramp(linear(trim), self.ramp);
            }
        }
    }

    /// The cabinet's output: `built_in` itself while no response is loaded.
    /// The history is kept even then, so that one can be faded in mid-note.
    pub fn tick(&mut self, direct: f32, built_in: f32) -> f32 {
        let direct = if direct.abs() < 1e-20 { 0. } else { direct };
        self.recent[self.block + self.filled] = direct;
        let mut y = self.output(self.to, built_in);
        if self.from != self.to {
            let old = self.output(self.from, built_in);
            self.fade = (self.fade + self.step).min(1.);
            y = old + (y - old) * self.fade * self.fade * (3. - 2. * self.fade);
            if self.fade >= 1. {
                self.from = self.to;
            }
        }
        self.filled += 1;
        if self.filled == self.block {
            self.filled = 0;
            self.transform();
        }
        y
    }

    fn output(&mut self, source: Source, built_in: f32) -> f32 {
        let Source::Slot(slot) = source else {
            return built_in;
        };
        let slot = &mut self.slots[slot];
        let recent = &self.recent[self.filled + 1..][..self.block];
        let y = dot(&slot.kernel[..self.block], recent) + slot.tail[self.filled];
        slot.gain.tick(y)
    }

    /// A block of input is complete: its spectrum joins the past, and both
    /// kernels' later blocks give the next block's tail.
    fn transform(&mut self) {
        let Some([forward, _]) = &self.plans else {
            return;
        };
        for (bin, x) in self.work.iter_mut().zip(&self.recent) {
            *bin = Complex::new(*x, 0.);
        }
        forward.process_with_scratch(&mut self.work, &mut self.scratch);
        self.newest = if self.newest == 0 {
            self.parts - 1
        } else {
            self.newest - 1
        };
        let bins = self.bins();
        let (re, im) = self.past[self.newest * bins..][..bins].split_at_mut(self.block + 1);
        for ((re, im), bin) in re.iter_mut().zip(im).zip(&self.work) {
            (*re, *im) = (bin.re, bin.im);
        }
        self.recent.copy_within(self.block.., 0);
        for slot in 0..2 {
            if self.from == Source::Slot(slot) || self.to == Source::Slot(slot) {
                self.fill_tail(slot);
            }
        }
    }

    fn fill_tail(&mut self, slot: usize) {
        let Some([_, inverse]) = &self.plans else {
            return;
        };
        let bins = 2 * (self.block + 1);
        let slot = &mut self.slots[slot];
        let later = &slot.kernel[self.block..slot.length];
        if later.is_empty() {
            slot.tail.fill(0.);
            return;
        }
        // Real and imaginary sums side by side, so the compiler vectorizes them.
        let (sum, _) = self.work.split_at_mut(self.block + 1);
        sum.fill(Complex::default());
        let (new, old) = self.past.split_at(self.newest * bins);
        let past = old.chunks_exact(bins).chain(new.chunks_exact(bins));
        for (kernel, past) in later.chunks_exact(bins).zip(past) {
            let (hr, hi) = kernel.split_at(self.block + 1);
            let (xr, xi) = past.split_at(self.block + 1);
            for (((sum, (hr, hi)), xr), xi) in sum.iter_mut().zip(hr.iter().zip(hi)).zip(xr).zip(xi)
            {
                sum.re += hr * xr - hi * xi;
                sum.im += hr * xi + hi * xr;
            }
        }
        for bin in 1..self.block {
            self.work[2 * self.block - bin] = self.work[bin].conj();
        }
        inverse.process_with_scratch(&mut self.work, &mut self.scratch);
        for (tail, bin) in slot.tail.iter_mut().zip(&self.work[self.block..]) {
            *tail = bin.re;
        }
    }
}

/// Eight sums at a time: strict float order would keep it scalar.
pub fn dot(a: &[f32], b: &[f32]) -> f32 {
    let (a8, a1) = a.as_chunks::<8>();
    let (b8, b1) = b.as_chunks::<8>();
    let mut sums = [0.; 8];
    for (a, b) in a8.iter().zip(b8) {
        for i in 0..8 {
            sums[i] += a[i] * b[i];
        }
    }
    let rest: f32 = a1.iter().zip(b1).map(|(a, b)| a * b).sum();
    sums.iter().sum::<f32>() + rest
}

#[cfg(test)]
mod tests {
    use super::*;

    fn noise(length: usize, mut seed: u32) -> Vec<f32> {
        (0..length)
            .map(|_| {
                seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                seed as f32 / u32::MAX as f32 * 2. - 1.
            })
            .collect()
    }

    fn response(length: usize, seed: u32) -> Vec<f32> {
        let mut x = noise(length, seed);
        for (i, x) in x.iter_mut().enumerate() {
            *x *= 0.5 * (-5. * i as f32 / length as f32).exp();
        }
        x
    }

    /// The definition of convolution, in double precision.
    fn reference(x: &[f32], h: &[f32]) -> Vec<f32> {
        (0..x.len())
            .map(|n| {
                let taps = h.len().min(n + 1);
                (0..taps)
                    .map(|k| f64::from(h[k]) * f64::from(x[n - k]))
                    .sum::<f64>() as f32
            })
            .collect()
    }

    fn loaded(h: &[f32], block: usize) -> Convolver {
        let mut convolver = Convolver::default();
        convolver.prepare(48_000., h.len(), block);
        let kernel = Partitioner::new(block).kernel(h);
        convolver.select(1, Some(&kernel), 0, true);
        assert_eq!(convolver.playing(), 1);
        convolver
    }

    fn rms(x: &[f32]) -> f32 {
        (x.iter().map(|x| x * x).sum::<f32>() / x.len() as f32).sqrt()
    }

    #[test]
    fn matches_plain_convolution_from_the_first_sample() {
        let x = noise(6_000, 1);
        for block in [32, 64, 128, 256] {
            for length in [1, 2, 127, 128, 129, 255, 256, 257, 1_000, 4_000] {
                let h = response(length, 2);
                let mut convolver = loaded(&h, block);
                let y: Vec<f32> = x.iter().map(|x| convolver.tick(*x, 99.)).collect();
                let wanted = reference(&x, &h);
                let off: Vec<f32> = y.iter().zip(&wanted).map(|(a, b)| a - b).collect();
                let error = 20. * (rms(&off) / rms(&wanted)).log10();
                assert!(error < -120., "block {block}, {length} taps: {error} dB");
            }
        }
    }

    #[test]
    fn a_unit_impulse_passes_the_signal_unchanged() {
        let mut convolver = loaded(&[1.], BLOCK);
        for x in noise(2_000, 3) {
            assert_eq!(convolver.tick(x, 99.), x);
        }
        // Moved by whole samples across the direct and the later blocks.
        let x = noise(4_000, 3);
        for delay in [1, 127, 128, 129, 1_000] {
            let mut h = vec![0.; delay + 1];
            h[delay] = 1.;
            let mut convolver = loaded(&h, BLOCK);
            for n in 0..x.len() {
                let wanted = if n < delay { 0. } else { x[n - delay] };
                let y = convolver.tick(x[n], 99.);
                assert!((y - wanted).abs() < 1e-6, "delay {delay}, sample {n}");
            }
        }
    }

    #[test]
    fn plays_the_built_in_cabinet_untouched_until_a_kernel_is_selected() {
        let mut convolver = Convolver::default();
        convolver.prepare(48_000., 1_000, BLOCK);
        for x in noise(500, 4) {
            assert_eq!(convolver.tick(9., x).to_bits(), x.to_bits());
        }
        // No kernel, a damaged one, or one too long: the built-in stays.
        for kernel in [
            None,
            Some(vec![0.; 5]),
            Some(vec![0.; BLOCK + 1]),
            Some(vec![0.; 100_000]),
        ] {
            convolver.select(5, kernel.as_deref(), 0, true);
            assert_eq!(convolver.playing(), 0);
        }
    }

    #[test]
    fn can_select_says_what_select_does() {
        let kernel = |seed| Partitioner::new(BLOCK).kernel(&response(500, seed));
        let (a, b) = (kernel(1), kernel(2));
        // The long one of whole blocks, one more than fit.
        let (short, long) = (vec![0.; 5], vec![0.; BLOCK + 4 * 2 * (BLOCK + 1)]);
        let mut said = [0; 2];
        for fading in [false, true] {
            for jump in [false, true] {
                for id in [0, 1, 2, 3] {
                    for kernel in [None, Some(&b), Some(&short), Some(&long)] {
                        let mut convolver = Convolver::default();
                        convolver.prepare(48_000., 500, BLOCK);
                        convolver.select(1, Some(&a), 0, true);
                        if fading {
                            convolver.select(2, Some(&b), 0, false);
                        }
                        let kernel = kernel.map(Vec::as_slice);
                        let can = convolver.can_select(id, kernel, jump);
                        convolver.select(id, kernel, 0, jump);
                        assert_eq!(can, convolver.playing() == id);
                        said[usize::from(can)] += 1;
                    }
                }
            }
        }
        assert!(said[0] > 10 && said[1] > 10, "{said:?}");
    }

    #[test]
    fn a_change_joins_both_responses_without_a_step() {
        // Two responses whose steady outputs differ: a hard cut would step.
        let sine = |n: usize| (n as f32 * 0.03).sin();
        let (a, b) = (response(3_000, 5), response(2_000, 6));
        let x: Vec<f32> = (0..20_000).map(sine).collect();
        let (ya, yb) = (reference(&x, &a), reference(&x, &b));
        let steepest = |y: &[f32]| {
            y[4_000..]
                .windows(2)
                .map(|w| (w[1] - w[0]).abs())
                .fold(0., f32::max)
        };
        let allowed = 1.5 * steepest(&ya).max(steepest(&yb)) + 0.01;
        let kernel = Partitioner::new(BLOCK).kernel(&b);
        let mut widest = 0_f32;
        for at in [8_000, 8_001, 8_063, 8_127] {
            let mut convolver = Convolver::default();
            convolver.prepare(48_000., 3_000, BLOCK);
            convolver.select(1, Some(&Partitioner::new(BLOCK).kernel(&a)), 0, true);
            let mut y = vec![];
            for (n, x) in x.iter().enumerate() {
                if n == at {
                    convolver.select(2, Some(&kernel), 0, false);
                }
                y.push(convolver.tick(*x, 0.));
            }
            assert!(steepest(&y) < allowed, "{} over {allowed}", steepest(&y));
            let cut = (ya[at - 1] - yb[at]).abs();
            widest = widest.max(cut);
            // The new one is exact once in: it had the whole history.
            let end = at + 960;
            for n in end + 1..x.len() {
                assert!((y[n] - yb[n]).abs() < 1e-4, "sample {n}");
            }
        }
        assert!(widest > 5. * allowed, "a cut would pass too: {widest}");
    }

    /// A trim's gain, and what a ramp that began at sample `start` (6 ms, or
    /// 288 samples) makes of it at sample `n`.
    fn level(trim: i16) -> f32 {
        10_f64.powf(f64::from(trim) / 200.) as f32
    }
    fn ramp(from: f32, to: f32, start: usize, n: usize) -> f32 {
        from + (to - from) * ((n + 1).saturating_sub(start) as f32 / 288.).min(1.)
    }

    #[test]
    fn same_response_trim_ramps_once() {
        // A constant through a unit impulse: what comes out is the gain. Asked
        // for the same trim before every block, as the processing does.
        for block in [1, 37, 512] {
            let mut convolver = loaded(&[1.], BLOCK);
            let mut play = |trim, count: usize| -> Vec<f32> {
                let mut y = vec![];
                while y.len() < count {
                    convolver.select(1, None, trim, false);
                    y.extend((0..block.min(count - y.len())).map(|_| convolver.tick(1., 99.)));
                }
                y
            };
            assert!(play(0, 300).iter().all(|y| *y == 1.));
            let mut from = 1.;
            // The third is cut short: the one after it starts where it got to.
            for (trim, count) in [(-360, 700), (120, 700), (-60, 100), (90, 700), (0, 700)] {
                let y = play(trim, count);
                for (n, y) in y.iter().enumerate() {
                    let wanted = ramp(from, level(trim), 0, n);
                    let case = format!("blocks of {block}, to {trim}, sample {n}");
                    assert!((y - wanted).abs() < 1e-5, "{case}: {y}, not {wanted}");
                }
                from = y[count - 1];
                if count > 288 {
                    assert!((from - level(trim)).abs() < 1e-6, "{from}");
                    assert!(y[288..].iter().all(|y| *y == from));
                }
            }
            assert_eq!(from, 1.);
        }
    }

    #[test]
    fn a_jump_takes_the_trim_at_once() {
        let mut convolver = loaded(&[1.], BLOCK);
        convolver.select(1, None, -60, true);
        assert!((convolver.tick(1., 99.) - level(-60)).abs() < 1e-6);
        // A reset ends a ramp, as it does a crossfade.
        convolver.select(1, None, 60, false);
        convolver.tick(1., 99.);
        convolver.reset();
        assert!((convolver.tick(1., 99.) - level(60)).abs() < 1e-6);
    }

    #[test]
    fn fade_keeps_each_slots_gain() {
        let x = noise(9_000, 14);
        let (a, b) = (response(3_000, 15), response(2_000, 16));
        let (old, new) = (reference(&x, &a), reference(&x, &b));
        let kernel = |h: &[f32]| Partitioner::new(BLOCK).kernel(h);
        let mut convolver = Convolver::default();
        convolver.prepare(48_000., 3_000, BLOCK);
        convolver.select(1, Some(&kernel(&a)), -120, true);
        for n in 0..x.len() {
            match n {
                // Replaced 100 samples into a ramp, whose gain it keeps.
                5_000 => convolver.select(1, None, 60, false),
                5_100 => convolver.select(2, Some(&kernel(&b)), 30, false),
                // The new one's trim moves as it fades in.
                5_300 => convolver.select(2, None, -200, false),
                // Another waits for the fade, and its trim with it.
                5_700 => convolver.select(1, Some(&kernel(&a)), 120, false),
                _ => {}
            }
            let y = convolver.tick(x[n], 0.);
            let old = old[n] * ramp(level(-120), level(60), 5_000, n.min(5_099));
            let new = new[n] * ramp(level(30), level(-200), 5_300, n);
            let fade = ((n + 1).saturating_sub(5_100) as f32 / 960.).min(1.);
            let wanted = old + (new - old) * fade * fade * (3. - 2. * fade);
            assert!((y - wanted).abs() < 1e-4, "sample {n}: {y}, not {wanted}");
        }
    }

    #[test]
    fn a_response_loaded_mid_note_has_heard_the_note() {
        let (x, h) = (noise(9_000, 12), response(4_000, 13));
        let wanted = reference(&x, &h);
        let mut convolver = Convolver::default();
        convolver.prepare(48_000., 4_000, BLOCK);
        for n in 0..x.len() {
            if n == 5_050 {
                convolver.select(1, Some(&Partitioner::new(BLOCK).kernel(&h)), 0, false);
            }
            let y = convolver.tick(x[n], 0.);
            if n > 5_050 + 960 {
                assert!((y - wanted[n]).abs() < 1e-4, "sample {n}");
            }
        }
    }

    #[test]
    fn another_change_waits_for_the_one_in_progress() {
        let mut convolver = loaded(&response(500, 7), BLOCK);
        let kernel = |seed| Partitioner::new(BLOCK).kernel(&response(500, seed));
        convolver.select(2, Some(&kernel(8)), 0, false);
        convolver.tick(0.1, 0.);
        convolver.select(3, Some(&kernel(9)), 0, false);
        assert_eq!(convolver.playing(), 2);
        for _ in 0..1_000 {
            convolver.tick(0.1, 0.);
        }
        convolver.select(3, Some(&kernel(9)), 0, false);
        assert_eq!(convolver.playing(), 3);
        for _ in 0..1_000 {
            convolver.tick(0.1, 0.);
        }
        convolver.select(0, None, 0, false);
        for _ in 0..1_000 {
            convolver.tick(0.1, 0.);
        }
        assert_eq!(convolver.tick(0.1, 0.25), 0.25);
    }

    #[test]
    fn reset_forgets_the_past() {
        let h = response(2_000, 10);
        let x = noise(3_000, 11);
        let mut used = loaded(&h, BLOCK);
        for x in &x {
            used.tick(*x, 0.);
        }
        used.reset();
        let mut fresh = loaded(&h, BLOCK);
        for x in &x {
            assert_eq!(used.tick(*x, 0.), fresh.tick(*x, 0.));
        }
    }
}
