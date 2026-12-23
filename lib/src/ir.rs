//! Third-party impulse responses: read from a WAV, packed into the session's
//! state, resampled, and cut into the kernels convolver.rs plays.
//!
//! Nothing here runs on the audio thread but [`id`], [`seconds`], [`rejected`]
//! and [`find_kernel`].
use crate::convolver::{BLOCK, Partitioner};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering::Relaxed};

/// The longest response played, in seconds. Cabinet captures have decayed long
/// before; what longer files hold after it is noise or capture residue.
pub const SECONDS: f64 = 0.2;
/// Samples of silence ahead of a response that is resampled, at its own rate.
/// Files start abruptly, on their peak or next to it, and what resampling
/// rings ahead of that carries up to 3 dB of the treble. Four samples (80 us,
/// a microphone 3 cm further away) keep it to about 0.2 dB.
const LEAD: usize = 4;
/// The longest kernel [`Ir::at_rate`] makes, in seconds.
pub const LONGEST: f64 = SECONDS + LEAD as f64 / 8_000.;
/// The largest file read, in bytes.
pub const MAX_FILE: usize = 16 * 1024 * 1024;
/// The rates kernels are made for while none is known to be in use.
const RATES: [f64; 6] = [44_100., 48_000., 88_200., 96_000., 176_400., 192_000.];
/// The rates the processing was prepared at, by every instance in this process:
/// the controller makes kernels for them, and is not told its own host's.
pub static PREPARED: RateSet = RateSet::new();

const MAX_RATE: u32 = 192_000;
const MAX_SAMPLES: usize = 38_400;
const FORMAT: u32 = 1;
const HEADER: usize = 4;
const MAX_NAME: usize = 120;
/// `IR_WORDS` in soundor.config.ts.
#[cfg(test)]
const MAX_WORDS: usize = HEADER + MAX_NAME / 4 + MAX_SAMPLES;

/// One mono response at the rate it was recorded at.
#[derive(Clone, Debug, PartialEq)]
pub struct Ir {
    pub name: String,
    pub rate: u32,
    pub samples: Vec<f32>,
    /// The file held more than [`SECONDS`]. Not saved.
    pub truncated: bool,
}

/// The last eight different rates it was given, from any thread, without a wait.
pub struct RateSet {
    /// An `f64`'s bits each, 0 while free.
    slots: [AtomicU64; 8],
    /// The one to replace, once none is free.
    next: AtomicUsize,
}

impl RateSet {
    const fn new() -> Self {
        Self {
            slots: [const { AtomicU64::new(0) }; 8],
            next: AtomicUsize::new(0),
        }
    }

    pub fn record(&self, rate: f64) {
        if !usable(rate) {
            return;
        }
        let bits = rate.to_bits();
        for slot in &self.slots {
            match slot.compare_exchange(0, bits, Relaxed, Relaxed) {
                Ok(_) => return,
                Err(held) if f64::from_bits(held) as f32 == rate as f32 => return,
                Err(_) => {}
            }
        }
        let oldest = self.next.fetch_add(1, Relaxed) % self.slots.len();
        self.slots[oldest].store(bits, Relaxed);
    }

    /// What to make kernels for: the rates recorded, or else [`RATES`], and the
    /// editor's, unless that is 0 for none.
    pub fn rates(&self, editor_rate: f64) -> Vec<f64> {
        let mut rates = vec![];
        let add = |rates: &mut Vec<f64>, rate| {
            if usable(rate) && !has_rate(rates, rate) {
                rates.push(rate);
            }
        };
        for slot in &self.slots {
            add(&mut rates, f64::from_bits(slot.load(Relaxed)));
        }
        if rates.is_empty() {
            rates.extend(RATES);
        }
        add(&mut rates, editor_rate);
        rates
    }
}

fn usable(rate: f64) -> bool {
    rate.is_finite() && rate > 0.
}

/// Whether kernels made for `rates` include `rate`'s. They are told apart as the
/// `f32` that [`Ir::kernels`] writes.
pub fn has_rate(rates: &[f64], rate: f64) -> bool {
    rates.iter().any(|x| *x as f32 == rate as f32)
}

/// How a WAV stores a sample, little-endian.
#[derive(Clone, Copy)]
enum Encoding {
    Unsigned8,
    /// Of this many bytes.
    Signed(usize),
    Float32,
    Float64,
}

impl Encoding {
    fn bytes(self) -> usize {
        match self {
            Self::Unsigned8 => 1,
            Self::Signed(bytes) => bytes,
            Self::Float32 => 4,
            Self::Float64 => 8,
        }
    }

    fn sample(self, bytes: &[u8]) -> f32 {
        let mut word = [0; 8];
        match self {
            Self::Unsigned8 => (f32::from(bytes[0]) - 128.) / 128.,
            Self::Signed(size) => {
                // At the top of the word, so that the sign lands where it belongs.
                word[4 - size..4].copy_from_slice(bytes);
                let word = i32::from_le_bytes([word[0], word[1], word[2], word[3]]);
                (f64::from(word) / 2_147_483_648.) as f32
            }
            Self::Float32 => f32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]),
            Self::Float64 => {
                word.copy_from_slice(bytes);
                f64::from_le_bytes(word) as f32
            }
        }
    }
}

/// A mono WAV file's samples, still encoded. Reads what real response packs
/// hold: unknown chunks anywhere, odd ones padded, and data that ends in part
/// of a sample, which is ignored.
struct Wav<'a> {
    rate: u32,
    encoding: Encoding,
    data: &'a [u8],
}

impl<'a> Wav<'a> {
    fn read(file: &'a [u8]) -> Result<Self, String> {
        const UNREADABLE: &str = "This is not a readable WAV file.";
        if file.get(..4) != Some(b"RIFF") || file.get(8..12) != Some(b"WAVE") {
            return Err(UNREADABLE.into());
        }
        let mut rest = &file[12..];
        let mut format = None;
        while let Some((header, body)) = rest.split_at_checked(8) {
            let size = u32::from_le_bytes([header[4], header[5], header[6], header[7]]) as usize;
            let chunk = body.get(..size).ok_or(UNREADABLE)?;
            match &header[..4] {
                b"fmt " => format = Some(Self::format(chunk)?),
                b"data" => {
                    let (rate, encoding) = format.ok_or(UNREADABLE)?;
                    return Ok(Self {
                        rate,
                        encoding,
                        data: chunk,
                    });
                }
                _ => {}
            }
            rest = body.get(size + size % 2..).unwrap_or(&[]);
        }
        Err(UNREADABLE.into())
    }

    fn format(chunk: &[u8]) -> Result<(u32, Encoding), String> {
        let short = |at: usize| {
            let bytes = chunk.get(at..at + 2)?;
            Some(u16::from_le_bytes([bytes[0], bytes[1]]))
        };
        let unsupported = || "This WAV format is not supported.".to_owned();
        let field = |at| short(at).ok_or_else(unsupported);
        // An extensible format says what it holds in its sub-format's first bytes.
        let code = match field(0)? {
            0xFFFE => field(24)?,
            code => code,
        };
        let (channels, align, bits) = (field(2)?, field(12)?, field(14)?);
        let rate = u32::from(field(4)?) | u32::from(field(6)?) << 16;
        if channels != 1 {
            return Err("Only mono impulse responses are supported.".into());
        }
        if !(8_000..=MAX_RATE).contains(&rate) {
            return Err("This file's sample rate is not supported.".into());
        }
        let encoding = match (code, bits) {
            (1, 8) => Encoding::Unsigned8,
            (1, 16 | 24 | 32) => Encoding::Signed(usize::from(bits / 8)),
            (3, 32) => Encoding::Float32,
            (3, 64) => Encoding::Float64,
            _ => return Err(unsupported()),
        };
        if usize::from(align) != encoding.bytes() {
            return Err(unsupported());
        }
        Ok((rate, encoding))
    }
}

/// Names a response in the state, and the kernels made from it. Never 0: that
/// is the built-in cabinet.
fn hash(rate: u32, samples: &[f32]) -> u32 {
    let words = std::iter::once(rate).chain(samples.iter().map(|x| x.to_bits()));
    let fnv = words
        .flat_map(u32::to_le_bytes)
        .fold(0x811C_9DC5_u32, |h, byte| {
            (h ^ u32::from(byte)).wrapping_mul(0x0100_0193)
        });
    fnv.max(1)
}

/// The response a state field holds: 0 for none.
pub fn id(words: &[u32]) -> u32 {
    if words.len() > HEADER { words[2] } else { 0 }
}

/// How long the response in a state field is.
pub fn seconds(words: &[u32]) -> f64 {
    if words.len() <= HEADER || words[1] == 0 {
        return 0.;
    }
    let name = (words[3] as usize).min(MAX_NAME).div_ceil(4);
    words.len().saturating_sub(HEADER + name) as f64 / f64::from(words[1])
}

impl Ir {
    /// Reads mono PCM of 8, 16, 24 or 32 bits, or float of 32 or 64.
    pub fn from_wav(name: &str, wav: &[u8]) -> Result<Self, String> {
        if wav.len() > MAX_FILE {
            return Err("This file is too large for an impulse response.".into());
        }
        let Wav {
            rate,
            encoding,
            data,
        } = Wav::read(wav)?;
        let limit = (f64::from(rate) * SECONDS) as usize;
        let truncated = data.len() / encoding.bytes() > limit;
        let mut samples: Vec<f32> = data
            .chunks_exact(encoding.bytes())
            .take(limit)
            .map(|bytes| encoding.sample(bytes))
            .collect();
        if truncated {
            // End at zero instead of on a step.
            let fade = (rate as usize / 200).min(samples.len());
            let start = samples.len() - fade;
            for (i, x) in samples[start..].iter_mut().enumerate() {
                *x *= 1. - (i + 1) as f32 / fade as f32;
            }
        }
        while samples.last() == Some(&0.) {
            samples.pop();
        }
        let mut end = name.len().min(MAX_NAME);
        while !name.is_char_boundary(end) {
            end -= 1;
        }
        let ir = Self {
            name: name[..end].to_owned(),
            rate,
            samples,
            truncated,
        };
        ir.check()?;
        Ok(ir)
    }

    fn check(&self) -> Result<(), String> {
        if self.samples.is_empty() {
            return Err("This impulse response is silent.".into());
        }
        if self
            .samples
            .iter()
            .any(|x| !x.is_finite() || x.abs() > 1000.)
        {
            return Err("This file holds invalid samples.".into());
        }
        Ok(())
    }

    pub fn id(&self) -> u32 {
        hash(self.rate, &self.samples)
    }

    /// The state field's value: format, rate, id and name length, the name's
    /// bytes, then every sample's exact bits. One field, so that an edit, its
    /// undo and what the processing sees are always whole.
    pub fn to_words(&self) -> Vec<u32> {
        let mut words = vec![FORMAT, self.rate, self.id(), self.name.len() as u32];
        words.extend(self.name.as_bytes().chunks(4).map(|bytes| {
            let mut word = [0; 4];
            word[..bytes.len()].copy_from_slice(bytes);
            u32::from_le_bytes(word)
        }));
        words.extend(self.samples.iter().map(|x| x.to_bits()));
        words
    }

    /// Reads a state field: `None` when it is empty, damaged or not of this format.
    pub fn from_words(words: &[u32]) -> Option<Self> {
        let [FORMAT, rate, id, length, rest @ ..] = words else {
            return None;
        };
        let length = *length as usize;
        if length > MAX_NAME || !(8_000..=MAX_RATE).contains(rate) {
            return None;
        }
        let (name, samples) = rest.split_at_checked(length.div_ceil(4))?;
        let mut name: Vec<u8> = name.iter().flat_map(|word| word.to_le_bytes()).collect();
        name.truncate(length);
        let ir = Self {
            name: String::from_utf8(name).ok()?,
            rate: *rate,
            samples: samples.iter().map(|&bits| f32::from_bits(bits)).collect(),
            truncated: false,
        };
        (ir.samples.len() <= MAX_SAMPLES && ir.check().is_ok() && ir.id() == *id).then_some(ir)
    }

    /// The response as a filter at `rate`: the samples themselves when that is theirs.
    /// Resampled, it plays [`LEAD`] later.
    pub fn at_rate(&self, rate: f64) -> Vec<f32> {
        let from = f64::from(self.rate);
        if from == rate {
            return self.samples.clone();
        }
        resample(&[&[0.; LEAD], &self.samples[..]].concat(), from, rate)
    }

    /// Every rate's kernel, for the processing to find its own in: a [`header`],
    /// then each rate, where its kernel starts and its length.
    pub fn kernels(&self, rates: &[f64]) -> Vec<f32> {
        let mut partitioner = Partitioner::new(BLOCK);
        let made: Vec<_> = rates
            .iter()
            .map(|rate| partitioner.kernel(&self.at_rate(*rate)))
            .collect();
        let mut out = header(self.id(), rates.len()).to_vec();
        let mut start = out.len() + 3 * rates.len();
        for (rate, kernel) in rates.iter().zip(&made) {
            out.extend([*rate as f32, start as f32, kernel.len() as f32]);
            start += kernel.len();
        }
        for kernel in &made {
            out.extend(kernel);
        }
        out
    }
}

/// The id's halves (a float holds 24 bits exactly) and how many kernels follow.
fn header(id: u32, count: usize) -> [f32; 3] {
    [(id >> 16) as f32, (id & 0xFFFF) as f32, count as f32]
}

/// In place of [`Ir::kernels`], for a state field that [`Ir::from_words`]
/// refuses and that claims to hold response `id`: no kernel at all.
pub fn rejection(id: u32) -> Vec<f32> {
    header(id, 0).to_vec()
}

/// What follows the [`header`] of response `id`, and how many kernels it holds.
fn made_for(kernels: Option<&[f32]>, id: u32) -> Option<(usize, &[f32])> {
    let [high, low, count, rest @ ..] = kernels? else {
        return None;
    };
    ((*high as u32) << 16 | *low as u32 == id).then_some((*count as usize, rest))
}

/// On the audio thread: whether this is the [`rejection`] of `id`.
pub fn rejected(kernels: Option<&[f32]>, id: u32) -> bool {
    made_for(kernels, id).is_some_and(|(count, _)| count == 0)
}

/// On the audio thread: the kernel of response `id` at `rate` in what
/// [`Ir::kernels`] made.
pub fn find_kernel(kernels: Option<&[f32]>, id: u32, rate: f64) -> Option<&[f32]> {
    let (count, rest) = made_for(kernels, id)?;
    let entry = rest
        .as_chunks::<3>()
        .0
        .iter()
        .take(count)
        .find(|entry| entry[0] == rate as f32)?;
    let start = entry[1] as usize;
    kernels?.get(start..start + entry[2] as usize)
}

/// Kaiser-windowed sinc interpolation, scaled so that the response keeps its
/// gain as a filter. What would ring ahead of the first sample is lost.
fn resample(x: &[f32], from: f64, to: f64) -> Vec<f32> {
    use std::f64::consts::PI;
    const ZEROS: f64 = 48.;
    const BETA: f64 = 9.;
    fn bessel(x: f64) -> f64 {
        let (mut sum, mut term) = (1., 1.);
        for k in 1..40 {
            term *= (x / 2. / f64::from(k)).powi(2);
            sum += term;
        }
        sum
    }
    let cutoff = 0.95 * (to / from).min(1.);
    let half = (ZEROS / cutoff).ceil();
    let gain = cutoff * from / to;
    let length = ((x.len() as f64 * to / from).ceil() as usize).max(1);
    // The filter repeats after this many outputs when both rates are whole.
    let (mut a, mut b) = (from as u64, to as u64);
    while b != 0 {
        (a, b) = (b, a % b);
    }
    let whole = from.fract() == 0. && to.fract() == 0.;
    let phases = if whole {
        (to as u64 / a) as usize
    } else {
        length
    }
    .min(length);
    let taps = 2 * half as usize;
    let normal = bessel(BETA);
    let mut table = Vec::with_capacity(phases * taps);
    for n in 0..phases {
        let fraction = (n as f64 * from / to).fract();
        for k in 0..taps {
            let t = k as f64 - half + 1. - fraction;
            let sinc = if t == 0. {
                1.
            } else {
                (PI * cutoff * t).sin() / (PI * cutoff * t)
            };
            let edge = (1. - (t / half).powi(2)).max(0.).sqrt();
            table.push((gain * sinc * bessel(BETA * edge) / normal) as f32);
        }
    }
    (0..length)
        .map(|n| {
            let first = (n as f64 * from / to) as isize - half as isize + 1;
            let row = &table[n % phases * taps..][..taps];
            let skip = (-first).max(0) as usize;
            let start = first.max(0) as usize;
            if skip >= taps || start >= x.len() {
                return 0.;
            }
            row[skip..]
                .iter()
                .zip(&x[start..])
                .map(|(h, x)| h * x)
                .sum()
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn wav(rate: u32, bits: u16, float: bool, channels: u16, frames: &[f32]) -> Vec<u8> {
        let mut out = Cursor::new(Vec::new());
        let spec = hound::WavSpec {
            channels,
            sample_rate: rate,
            bits_per_sample: bits,
            sample_format: if float {
                hound::SampleFormat::Float
            } else {
                hound::SampleFormat::Int
            },
        };
        let mut writer = hound::WavWriter::new(&mut out, spec).unwrap();
        for x in frames {
            for _ in 0..channels {
                if float {
                    writer.write_sample(*x).unwrap();
                } else {
                    let full = (1_i64 << (bits - 1)) as f64;
                    let x = (f64::from(*x) * full).round().clamp(-full, full - 1.);
                    writer.write_sample(x as i32).unwrap();
                }
            }
        }
        writer.finalize().unwrap();
        out.into_inner()
    }

    /// Decaying noise-like taps, different at every index.
    fn response(length: usize) -> Vec<f32> {
        let mut seed = 0x1234_5678_u32;
        (0..length)
            .map(|i| {
                seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                let noise = seed as f32 / u32::MAX as f32 * 2. - 1.;
                0.9 * noise * (-6. * i as f32 / length as f32).exp()
            })
            .collect()
    }

    fn worst(a: &[f32], b: &[f32]) -> f32 {
        assert_eq!(a.len(), b.len());
        a.iter()
            .zip(b)
            .fold(0., |worst, (a, b)| worst.max((a - b).abs()))
    }

    #[test]
    fn reads_every_common_sample_format() {
        let x = response(500);
        for (bits, float, error) in [
            (8, false, 0.005),
            (16, false, 2e-5),
            (24, false, 1e-7),
            (32, false, 1e-7),
            (32, true, 0.),
        ] {
            for rate in [44_100, 48_000, 96_000, 192_000] {
                let ir = Ir::from_wav("cab.wav", &wav(rate, bits, float, 1, &x)).unwrap();
                assert_eq!((ir.rate, ir.truncated), (rate, false));
                let mut read = ir.samples.clone();
                read.resize(x.len(), 0.);
                let off = worst(&read, &x);
                assert!(off <= error, "{bits}-bit float {float}: {off}");
            }
        }
    }

    #[test]
    fn skips_chunks_it_does_not_know() {
        let plain = wav(48_000, 24, false, 1, &response(300));
        // An odd-sized chunk, with its padding byte, before the format.
        let mut extra = plain[..12].to_vec();
        extra.extend(b"junk\x03\0\0\0abc\0");
        extra.extend(&plain[12..]);
        extra.extend(b"LIST\x04\0\0\0INFO");
        let size = (extra.len() - 8) as u32;
        extra[4..8].copy_from_slice(&size.to_le_bytes());
        assert_eq!(
            Ir::from_wav("a", &extra).unwrap(),
            Ir::from_wav("a", &plain).unwrap()
        );
    }

    #[test]
    fn ignores_part_of_a_sample_at_the_end() {
        // As several files of a real pack are: 24-bit data of 3n + 1 bytes.
        let x = response(300);
        let mut file = wav(48_000, 24, false, 1, &x);
        let at = file.windows(4).position(|w| w == b"data").unwrap() + 4;
        file[at..at + 4].copy_from_slice(&901_u32.to_le_bytes());
        file.push(7);
        let ir = Ir::from_wav("a", &file).unwrap();
        assert!(worst(&ir.samples, &x) < 1e-6);
    }

    #[test]
    fn refuses_what_it_cannot_play_and_never_panics() {
        let good = wav(48_000, 24, false, 1, &response(300));
        let refused = |bytes: &[u8], why: &str| {
            let error = Ir::from_wav("a", bytes).unwrap_err();
            assert!(error.contains(why), "{error:?} instead of {why:?}");
        };
        refused(&[], "not a readable");
        refused(b"ID3 this is an mp3, not a wav at all", "not a readable");
        refused(&good[..good.len() - 7], "not a readable");
        refused(&wav(48_000, 24, false, 2, &response(300)), "mono");
        refused(&wav(4_000, 24, false, 1, &response(300)), "sample rate");
        refused(&wav(384_000, 24, false, 1, &response(300)), "sample rate");
        refused(&wav(48_000, 24, false, 1, &[0.; 300]), "silent");
        refused(&wav(48_000, 24, false, 1, &[]), "silent");
        refused(&wav(48_000, 32, true, 1, &[1., f32::NAN]), "invalid");
        refused(&wav(48_000, 32, true, 1, &[1., f32::INFINITY]), "invalid");
        refused(&vec![0; MAX_FILE + 1], "too large");
        // Every cut and every changed header byte: an answer, not a panic.
        for end in 0..good.len() {
            let _ = Ir::from_wav("a", &good[..end]);
        }
        for i in 0..60 {
            for value in [0, 1, 0x7F, 0xFF] {
                let mut bad = good.clone();
                bad[i] = value;
                let _ = Ir::from_wav("a", &bad);
            }
        }
    }

    #[test]
    fn keeps_200_ms_and_fades_the_cut() {
        for rate in [44_100, 48_000, 192_000] {
            let ir = Ir::from_wav("a", &wav(rate, 32, true, 1, &vec![0.5; rate as usize])).unwrap();
            assert!(ir.truncated);
            let limit = (f64::from(rate) * SECONDS) as usize;
            // The last faded sample is an exact zero, which is not kept.
            assert_eq!(ir.samples.len(), limit - 1);
            assert_eq!(ir.samples[limit - rate as usize / 200 - 1], 0.5);
            assert!(ir.samples[limit - 2].abs() < 0.01);
        }
    }

    #[test]
    fn a_saved_response_reads_back_exactly_and_a_damaged_one_does_not() {
        let ir = Ir {
            name: "Mésa 4×12 – SM57.wav".into(),
            rate: 48_000,
            samples: response(9_600),
            truncated: false,
        };
        let words = ir.to_words();
        assert_eq!(Ir::from_words(&words).as_ref(), Some(&ir));
        assert_eq!(id(&words), ir.id());
        assert!((seconds(&words) - 0.2).abs() < 1e-9);
        for i in 0..words.len() {
            let mut bad = words.clone();
            bad[i] ^= 1 << (i % 32);
            // The name is not in the hash: only a break in its text shows.
            let name = (HEADER..HEADER + ir.name.len().div_ceil(4)).contains(&i);
            assert!(name || Ir::from_words(&bad).is_none(), "word {i}");
        }
        for end in [0, 1, 3, 4, 5, 100, words.len() - 1] {
            assert_eq!(Ir::from_words(&words[..end]), None, "cut to {end}");
        }
        assert_eq!((id(&[]), seconds(&[])), (0, 0.));
    }

    #[test]
    fn the_longest_response_fills_the_state_field_and_no_more() {
        let ir = Ir::from_wav(
            &"n".repeat(500),
            &wav(192_000, 32, true, 1, &vec![0.5; 100_000]),
        )
        .unwrap();
        // One less: the end of the fade is a zero, which is not kept.
        assert_eq!(ir.to_words().len(), MAX_WORDS - 1);
        let mut plugin = soundor::testing::TestProcessor::<crate::PluginProcessor>::new().build();
        let field = &mut plugin.state_mut().ir_left;
        assert!(field.set(&vec![0; MAX_WORDS]));
        assert!(!field.set(&vec![0; MAX_WORDS + 1]));
    }

    /// The gain of `x` as a filter at `rate`, at `hz`, with its phase.
    fn response_at(x: &[f32], rate: f64, hz: f64) -> (f64, f64) {
        let w = std::f64::consts::TAU * hz / rate;
        x.iter().enumerate().fold((0., 0.), |(re, im), (i, x)| {
            let x = f64::from(*x);
            let (sin, cos) = (w * i as f64).sin_cos();
            (re + x * cos, im - x * sin)
        })
    }

    /// A band-limited response that starts softly: what resampling can keep whole.
    fn soft(rate: f64) -> Vec<f32> {
        (0..(rate * 0.05) as usize)
            .map(|i| {
                let t = i as f64 / rate;
                let rise = (1. - (-t * 4000.).exp()).powi(4);
                let tone = |hz: f64, decay: f64| {
                    (std::f64::consts::TAU * hz * t).sin() * (-t * decay).exp()
                };
                (0.05 * rise * (tone(120., 100.) + tone(1500., 400.) + tone(4000., 900.))) as f32
            })
            .collect()
    }

    #[test]
    fn resampling_keeps_gain_and_phase() {
        for from in [44_100_u32, 48_000, 96_000] {
            let ir = Ir {
                name: String::new(),
                rate: from,
                samples: soft(f64::from(from)),
                truncated: false,
            };
            let later = [&[0.; LEAD], &ir.samples[..]].concat();
            for to in [
                44_100., 47_952., 48_000., 88_200., 96_000., 176_400., 192_000.,
            ] {
                if to == f64::from(from) {
                    continue;
                }
                let there = ir.at_rate(to);
                let scale = response_at(&ir.samples, f64::from(from), 1500.);
                let scale = scale.0.hypot(scale.1);
                for hz in [40., 120., 400., 1500., 4000., 8000., 14_000.] {
                    let a = response_at(&later, f64::from(from), hz);
                    let b = response_at(&there, to, hz);
                    let off = (a.0 - b.0).hypot(a.1 - b.1) / scale;
                    assert!(off < 1e-3, "{from} to {to} at {hz} Hz: {off}");
                }
            }
        }
    }

    /// As most cabinet files do, it starts on its loudest sample.
    #[test]
    fn resampling_keeps_the_treble_of_an_abrupt_start() {
        let samples: Vec<f32> = (0..2_000)
            .map(|i| (-(i as f32) / 12.).exp() * (i as f32 * 0.9).cos())
            .collect();
        let ir = Ir {
            name: String::new(),
            rate: 48_000,
            samples,
            truncated: false,
        };
        let level = |x: &[f32], rate, hz| {
            let (re, im) = response_at(x, rate, hz);
            re.hypot(im)
        };
        let bands = [100., 1_000., 5_000., 8_000., 12_000.];
        let loudest = bands
            .map(|hz| level(&ir.samples, 48_000., hz))
            .into_iter()
            .fold(0., f64::max);
        let error = |there: &[f32], to| {
            bands
                .map(|hz| (level(there, to, hz) - level(&ir.samples, 48_000., hz)).abs() / loudest)
                .into_iter()
                .fold(0., f64::max)
        };
        for to in [44_100., 88_200., 96_000., 192_000.] {
            let kept = error(&ir.at_rate(to), to);
            assert!(kept < 0.02, "to {to}: {kept}");
        }
        let without = error(&resample(&ir.samples, 48_000., 96_000.), 96_000.);
        assert!(without > 0.05, "no lead is needed: {without}");
    }

    #[test]
    fn rates_are_bounded_and_distinct() {
        let set = RateSet::new();
        assert_eq!(set.rates(0.), RATES);
        // As a browser's processing leaves it: the editor's rate comes on top.
        assert_eq!(set.rates(48_000.), RATES);
        assert_eq!(set.rates(47_952.), [&RATES[..], &[47_952.]].concat());
        for bad in [0., -48_000., f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            set.record(bad);
            assert_eq!(set.rates(bad), RATES, "{bad}");
        }

        // One is known: only it, however often and close, and the editor's.
        for _ in 0..3 {
            set.record(44_055.944_055_944_06);
        }
        set.record(44_055.944);
        assert_eq!(set.rates(0.), [44_055.944_055_944_06]);
        assert_eq!(set.rates(44_055.944), [44_055.944_055_944_06]);
        assert_eq!(set.rates(96_000.), [44_055.944_055_944_06, 96_000.]);

        // From several threads at once, no rate is lost or held twice.
        let set = RateSet::new();
        let eight: Vec<f64> = (0..8).map(|i| 50_000. + f64::from(i)).collect();
        std::thread::scope(|scope| {
            for shift in 0..4 {
                let (set, eight) = (&set, &eight);
                scope.spawn(move || {
                    for i in 0..800 {
                        set.record(eight[(i + 2 * shift) % 8]);
                    }
                });
            }
        });
        let sorted = |mut rates: Vec<f64>| {
            rates.sort_by(f64::total_cmp);
            rates
        };
        assert_eq!(sorted(set.rates(0.)), eight);

        // A ninth takes the place of one, round after round.
        for i in 0..20 {
            let newest = 60_000. + f64::from(i);
            set.record(newest);
            let rates = set.rates(0.);
            assert_eq!(rates.len(), 8);
            assert!(rates.contains(&newest));
        }
        let last: Vec<f64> = (12..20).map(|i| 60_000. + f64::from(i)).collect();
        assert_eq!(sorted(set.rates(0.)), last);

        // One that is the same as an `f32` takes no place in a full set.
        let set = RateSet::new();
        let full = [&eight[..7], &[44_055.944_055_944_06]].concat();
        for rate in &full {
            set.record(*rate);
        }
        set.record(44_055.944);
        assert_eq!(set.rates(0.), full);
    }

    #[test]
    fn the_same_rate_and_the_prepared_kernels_are_exact() {
        let ir = Ir {
            name: String::new(),
            rate: 48_000,
            samples: response(3_000),
            truncated: false,
        };
        assert_eq!(ir.at_rate(48_000.), ir.samples);
        let rates = [&RATES[..], &[47_952., 44_055.944_055_944_06]].concat();
        let kernels = ir.kernels(&rates);
        for rate in rates {
            let own = Partitioner::new(BLOCK).kernel(&ir.at_rate(rate));
            assert_eq!(
                find_kernel(Some(&kernels), ir.id(), rate),
                Some(own.as_slice())
            );
        }
        assert_eq!(find_kernel(Some(&kernels), ir.id() ^ 1, 48_000.), None);
        assert_eq!(find_kernel(Some(&kernels), ir.id(), 47_953.), None);
        assert_eq!(find_kernel(None, ir.id(), 48_000.), None);
        assert_eq!(find_kernel(Some(&[1.]), 1, 48_000.), None);
        let none = rejection(ir.id());
        assert_eq!(find_kernel(Some(&none), ir.id(), 48_000.), None);
        assert!(rejected(Some(&none), ir.id()));
        assert!(!rejected(Some(&none), ir.id() ^ 1));
        assert!(!rejected(Some(&kernels), ir.id()) && !rejected(None, ir.id()));
    }

    /// Reads a folder of real responses, given in CENTISH_IRS:
    /// `cargo test --release corpus -- --ignored --nocapture`.
    #[test]
    #[ignore = "needs a folder of impulse responses in CENTISH_IRS"]
    fn corpus() {
        let mut folders = vec![std::path::PathBuf::from(
            std::env::var("CENTISH_IRS").expect("CENTISH_IRS"),
        )];
        let (mut read, mut cut, mut longest) = (0, 0, 0_u128);
        let mut refused = std::collections::BTreeMap::<String, usize>::new();
        while let Some(folder) = folders.pop() {
            for entry in std::fs::read_dir(folder).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    folders.push(path);
                } else if path
                    .extension()
                    .is_some_and(|x| x.eq_ignore_ascii_case("wav"))
                {
                    let bytes = std::fs::read(&path).unwrap();
                    let name = path.file_stem().unwrap().to_string_lossy();
                    let start = std::time::Instant::now();
                    match Ir::from_wav(&name, &bytes) {
                        Ok(ir) => {
                            assert_eq!(Ir::from_words(&ir.to_words()).unwrap().samples, ir.samples);
                            assert!(ir.to_words().len() <= MAX_WORDS);
                            read += 1;
                            cut += usize::from(ir.truncated);
                        }
                        Err(error) => {
                            if !error.contains("mono") && !error.contains("large") {
                                println!("{}: {error}", path.display());
                            }
                            *refused.entry(error).or_default() += 1;
                        }
                    }
                    longest = longest.max(start.elapsed().as_micros());
                }
            }
        }
        println!(
            "read {read}, {cut} longer than 200 ms, refused {refused:?}, slowest {longest} us"
        );
        assert!(read > 0);
    }
}
