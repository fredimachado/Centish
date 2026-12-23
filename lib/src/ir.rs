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
pub const TOO_LARGE: &str = "This file is too large for an impulse response.";
/// The rates kernels are made for while none is known to be in use.
const RATES: [f64; 6] = [44_100., 48_000., 88_200., 96_000., 176_400., 192_000.];
/// The rates the processing was prepared at, by every instance in this process:
/// the controller makes kernels for them, and is not told its own host's.
pub static PREPARED: RateSet = RateSet::new();

const MAX_RATE: u32 = 192_000;
const FORMAT: u32 = 1;
const HEADER: usize = 4;
const MAX_NAME: usize = 120;
/// `IR_WORDS` in soundor.config.ts.
#[cfg(test)]
const MAX_WORDS: usize = HEADER + MAX_NAME / 4 + limit(MAX_RATE);

/// The most samples a response at `rate` has.
const fn limit(rate: u32) -> usize {
    (rate as f64 * SECONDS) as usize
}

/// One mono response at the rate it was recorded at.
#[derive(Clone, Debug, PartialEq)]
pub struct Ir {
    pub name: String,
    pub rate: u32,
    pub samples: Vec<f32>,
    /// The file held more than [`SECONDS`]. Not saved.
    pub truncated: bool,
}

/// What a WAV file holds for the cabinets.
#[derive(Clone, Debug, PartialEq)]
pub enum Capture {
    Mono(Ir),
    /// The channels as recorded: what one is behind the other is kept.
    Stereo {
        left: Ir,
        right: Ir,
    },
    /// The left channel of a stereo file, read for one cabinet.
    LeftOnly(Ir),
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

/// A WAV file's samples, still encoded. Reads what real response packs hold:
/// unknown chunks anywhere, odd ones padded, and data that ends in part of a
/// frame, which is ignored.
struct Wav<'a> {
    rate: u32,
    encoding: Encoding,
    channels: usize,
    data: &'a [u8],
}

impl<'a> Wav<'a> {
    fn read(file: &'a [u8]) -> Result<Self, String> {
        const UNREADABLE: &str = "This is not a readable WAV file.";
        if file.len() > MAX_FILE {
            return Err(TOO_LARGE.into());
        }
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
                    let (rate, encoding, channels) = format.ok_or(UNREADABLE)?;
                    return Ok(Self {
                        rate,
                        encoding,
                        channels,
                        data: chunk,
                    });
                }
                _ => {}
            }
            rest = body.get(size + size % 2..).unwrap_or(&[]);
        }
        Err(UNREADABLE.into())
    }

    /// The rate, the encoding and how many channels.
    fn format(chunk: &[u8]) -> Result<(u32, Encoding, usize), String> {
        /// What follows the format's code in an extensible format's sub-format.
        const SUBTYPE: [u8; 14] = [0, 0, 0, 0, 0x10, 0, 0x80, 0, 0, 0xAA, 0, 0x38, 0x9B, 0x71];
        let short = |at: usize| {
            let bytes = chunk.get(at..at + 2)?;
            Some(u16::from_le_bytes([bytes[0], bytes[1]]))
        };
        let unsupported = || "This WAV format is not supported.".to_owned();
        let field = |at| short(at).ok_or_else(unsupported);
        let code = match field(0)? {
            0xFFFE if chunk.get(26..40) == Some(&SUBTYPE) => field(24)?,
            0xFFFE => return Err(unsupported()),
            code => code,
        };
        let (channels, align, bits) = (usize::from(field(2)?), field(12)?, field(14)?);
        let rate = u32::from(field(4)?) | u32::from(field(6)?) << 16;
        if !(1..=2).contains(&channels) {
            return Err("Only mono and stereo impulse responses are supported.".into());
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
        if usize::from(align) != channels * encoding.bytes() {
            return Err(unsupported());
        }
        Ok((rate, encoding, channels))
    }

    /// One channel, cut to [`SECONDS`] and without the zeros at its end.
    fn response(&self, name: &str, channel: usize) -> Result<Ir, String> {
        let size = self.encoding.bytes();
        let frames = self.data.chunks_exact(self.channels * size);
        let limit = limit(self.rate);
        let truncated = frames.len() > limit;
        let mut samples: Vec<f32> = frames
            .take(limit)
            .map(|frame| self.encoding.sample(&frame[channel * size..][..size]))
            .collect();
        if truncated {
            // End at zero instead of on a step.
            let fade = (self.rate as usize / 200).min(samples.len());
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
        let ir = Ir {
            name: name[..end].to_owned(),
            rate: self.rate,
            samples,
            truncated,
        };
        ir.check()?;
        Ok(ir)
    }
}

impl Capture {
    /// Reads PCM of 8, 16, 24 or 32 bits, or float of 32 or 64, for both
    /// cabinets when they are `linked`, else for one. A channel that is not
    /// asked for is not looked at.
    pub fn from_wav(name: &str, wav: &[u8], linked: bool) -> Result<Self, String> {
        let wav = Wav::read(wav)?;
        let left = wav.response(name, 0)?;
        Ok(if wav.channels == 1 {
            Self::Mono(left)
        } else if linked {
            let right = wav.response(name, 1)?;
            Self::Stereo { left, right }
        } else {
            Self::LeftOnly(left)
        })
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

/// How long the response in a state field plays at `rate`: as long as what
/// [`Ir::at_rate`] makes of it.
pub fn seconds(words: &[u32], rate: f64) -> f64 {
    if words.len() <= HEADER || words[1] == 0 {
        return 0.;
    }
    let from = f64::from(words[1]);
    let name = (words[3] as usize).min(MAX_NAME).div_ceil(4);
    let samples = words.len().saturating_sub(HEADER + name);
    let played = if from == rate {
        samples
    } else {
        resampled(LEAD + samples, from, rate)
    };
    played as f64 / rate
}

impl Ir {
    /// Reads a mono file, as [`Capture::from_wav`] does.
    pub fn from_wav(name: &str, wav: &[u8]) -> Result<Self, String> {
        let wav = Wav::read(wav)?;
        if wav.channels != 1 {
            return Err("Only mono impulse responses are supported.".into());
        }
        wav.response(name, 0)
    }

    fn check(&self) -> Result<(), String> {
        if self.samples.iter().all(|x| *x == 0.) {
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
        (ir.samples.len() <= limit(*rate) && ir.check().is_ok() && ir.id() == *id).then_some(ir)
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

/// How many samples [`resample`] makes of `length`.
fn resampled(length: usize, from: f64, to: f64) -> usize {
    ((length as f64 * to / from).ceil() as usize).max(1)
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
    let length = resampled(x.len(), from, to);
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
    use crate::dialog::{read_file, tests::Folder};
    use std::io::Cursor;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::AtomicBool;

    fn wav(rate: u32, bits: u16, float: bool, channels: &[&[f32]]) -> Vec<u8> {
        let mut out = Cursor::new(Vec::new());
        let spec = hound::WavSpec {
            channels: channels.len() as u16,
            sample_rate: rate,
            bits_per_sample: bits,
            sample_format: if float {
                hound::SampleFormat::Float
            } else {
                hound::SampleFormat::Int
            },
        };
        let mut writer = hound::WavWriter::new(&mut out, spec).unwrap();
        for i in 0..channels[0].len() {
            for channel in channels {
                let x = channel[i];
                if float {
                    writer.write_sample(x).unwrap();
                } else {
                    let full = (1_i64 << (bits - 1)) as f64;
                    let x = (f64::from(x) * full).round().clamp(-full, full - 1.);
                    writer.write_sample(x as i32).unwrap();
                }
            }
        }
        writer.finalize().unwrap();
        out.into_inner()
    }

    /// A WAV of these chunks, whether they make sense or not.
    fn riff(chunks: &[(&[u8; 4], &[u8])]) -> Vec<u8> {
        let mut out = b"RIFF\0\0\0\0WAVE".to_vec();
        for (name, body) in chunks {
            out.extend(*name);
            out.extend((body.len() as u32).to_le_bytes());
            out.extend(*body);
            out.extend(&[0][..body.len() % 2]);
        }
        let size = (out.len() - 8) as u32;
        out[4..8].copy_from_slice(&size.to_le_bytes());
        out
    }

    fn format(code: u16, channels: u16, rate: u32, bits: u16) -> Vec<u8> {
        let align = channels * bits / 8;
        let second = rate * u32::from(align);
        let [rate, second] = [rate, second].map(u32::to_le_bytes);
        let [code, channels, align, bits] = [code, channels, align, bits].map(u16::to_le_bytes);
        [&code[..], &channels, &rate, &second, &align, &bits].concat()
    }

    /// The same, said in an extensible format.
    fn extensible(code: u16, channels: u16, rate: u32, bits: u16) -> Vec<u8> {
        let mut out = format(0xFFFE, channels, rate, bits);
        out.extend([22, 0, bits as u8, 0, 0, 0, 0, 0]);
        out.extend(code.to_le_bytes());
        // KSDATAFORMAT_SUBTYPE_PCM's and _IEEE_FLOAT's: 0000-0010-8000-00AA00389B71.
        out.extend(b"\0\0\0\0\x10\0\x80\0\0\xAA\0\x38\x9B\x71");
        out
    }

    fn floats(x: &[f32]) -> Vec<u8> {
        x.iter().flat_map(|x| x.to_le_bytes()).collect()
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
                let ir = Ir::from_wav("cab.wav", &wav(rate, bits, float, &[&x])).unwrap();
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
        let plain = wav(48_000, 24, false, &[&response(300)]);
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
        let mut file = wav(48_000, 24, false, &[&x]);
        let at = file.windows(4).position(|w| w == b"data").unwrap() + 4;
        file[at..at + 4].copy_from_slice(&901_u32.to_le_bytes());
        file.push(7);
        let ir = Ir::from_wav("a", &file).unwrap();
        assert!(worst(&ir.samples, &x) < 1e-6);
    }

    /// Reads a stereo file's channels, for linked cabinets.
    fn both(file: &[u8]) -> (Ir, Ir) {
        match Capture::from_wav("a", file, true).unwrap() {
            Capture::Stereo { left, right } => (left, right),
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn reads_complete_stereo_frames() {
        let x = response(1_001);
        let (l, r) = (&x[..500], &x[501..]);
        let interleaved = l.iter().zip(r).flat_map(|(l, r)| [*l, *r]);
        let doubles: Vec<u8> = interleaved
            .flat_map(|x| f64::from(x).to_le_bytes())
            .collect();
        let of_doubles = |code: fn(u16, u16, u32, u16) -> Vec<u8>| {
            riff(&[(b"fmt ", &code(3, 2, 96_000, 64)), (b"data", &doubles)])
        };
        for (file, bytes, error) in [
            (wav(96_000, 8, false, &[l, r]), 1, 0.005),
            (wav(96_000, 16, false, &[l, r]), 2, 2e-5),
            (wav(96_000, 24, false, &[l, r]), 3, 1e-7),
            (wav(96_000, 32, false, &[l, r]), 4, 1e-7),
            (wav(96_000, 32, true, &[l, r]), 4, 0.),
            (of_doubles(format), 8, 0.),
            (of_doubles(extensible), 8, 0.),
        ] {
            let read = both(&file);
            for (ir, x) in [(&read.0, l), (&read.1, r)] {
                assert_eq!((ir.rate, ir.truncated), (96_000, false));
                let mut samples = ir.samples.clone();
                samples.resize(x.len(), 0.);
                let off = worst(&samples, x);
                assert!(off <= error, "{bytes} bytes a sample: {off}");
            }
            // The same between odd chunks, with all but a byte of another frame.
            let at = file.windows(4).position(|w| w == b"data").unwrap();
            let mut data = file[at + 8..].to_vec();
            data.extend(vec![0x3E; 2 * bytes - 1]);
            let size = u32::from_le_bytes(file[16..20].try_into().unwrap()) as usize;
            let odd = riff(&[
                (b"junk", b"abc"),
                (b"fmt ", &file[20..20 + size]),
                (b"LIST", b"x"),
                (b"data", &data),
            ]);
            assert!(both(&odd) == read, "{bytes} bytes a sample");
        }
    }

    #[test]
    fn extensible_requires_the_supported_subtype() {
        let x = response(300);
        let halves: Vec<u8> = x
            .iter()
            .flat_map(|x| ((x * 32_768.) as i16).to_le_bytes())
            .collect();
        for (code, bits, data) in [(1, 16, halves), (3, 32, floats(&x))] {
            let file = |format: &[u8]| riff(&[(b"fmt ", format), (b"data", &data)]);
            let read = |format: &[u8]| Capture::from_wav("a", &file(format), true);
            let good = extensible(code, 1, 48_000, bits);
            let plain = read(&format(code, 1, 48_000, bits)).unwrap();
            assert_eq!(read(&good).unwrap(), plain);
            for i in 24..40 {
                let mut bad = good.clone();
                bad[i] ^= 0x40;
                let error = read(&bad).unwrap_err();
                assert!(error.contains("not supported"), "byte {i}: {error}");
            }
            for end in 0..40 {
                let error = read(&good[..end]).unwrap_err();
                assert!(error.contains("not supported"), "cut to {end}: {error}");
            }
        }
    }

    #[test]
    fn linked_keeps_both_unlinked_keeps_left() {
        let x = response(600);
        let (l, r) = (&x[..300], &x[300..]);
        let read = |channels: &[&[f32]], linked| {
            Capture::from_wav("a", &wav(48_000, 32, true, channels), linked)
        };
        let alone = |x: &[f32]| Ir::from_wav("a", &wav(48_000, 32, true, &[x])).unwrap();
        let (left, right) = (alone(l), alone(r));
        assert_eq!(left.samples, l);
        for linked in [false, true] {
            assert_eq!(read(&[l], linked), Ok(Capture::Mono(left.clone())));
        }
        let stereo = Capture::Stereo {
            left: left.clone(),
            right,
        };
        assert_eq!(read(&[l, r], true), Ok(stereo));
        let left = Ok(Capture::LeftOnly(left));
        assert_eq!(read(&[l, r], false), left);

        // A channel that cannot be played matters only where it is to play.
        for (bad, why) in [(0., "silent"), (f32::NAN, "invalid")] {
            let bad = [bad; 300];
            assert!(read(&[l, &bad], true).unwrap_err().contains(why));
            assert_eq!(read(&[l, &bad], false), left);
            for linked in [false, true] {
                assert!(read(&[&bad, r], linked).unwrap_err().contains(why));
            }
        }
        for channels in [[l, r], [&[0.; 300], r]] {
            let refused = Ir::from_wav("a", &wav(48_000, 32, true, &channels));
            let mono = "Only mono impulse responses are supported.";
            assert_eq!(refused, Err(mono.into()));
        }
    }

    #[test]
    fn shortening_preserves_channel_timing() {
        for (rate, limit) in [(11_026, 2_205), (44_100, 8_820), (192_000, 38_400)] {
            let l = vec![0.5; limit + 1];
            let mut r = vec![0.25; limit + 1];
            r[..37].fill(0.);
            let file = |frames| wav(rate, 32, true, &[&l[..frames], &r[..frames]]);

            let (left, right) = both(&file(limit));
            assert!(!left.truncated && !right.truncated);
            assert!(left.samples == l[..limit] && right.samples == r[..limit]);

            let (left, right) = both(&file(limit + 1));
            assert!(left.truncated && right.truncated);
            // The last faded sample is an exact zero, which is not kept.
            assert_eq!(
                (left.samples.len(), right.samples.len()),
                (limit - 1, limit - 1)
            );
            let start = limit - rate as usize / 200;
            assert!(left.samples[..start] == l[..start] && right.samples[..start] == r[..start]);
            assert!(left.samples[start] < 0.5 && left.samples[limit - 2] < 0.01);
            for (l, r) in left.samples[start..].iter().zip(&right.samples[start..]) {
                assert_eq!(l / 2., *r, "{rate} Hz");
            }
        }
    }

    #[test]
    fn refuses_invalid_capture() {
        let good = wav(48_000, 24, false, &[&response(300)]);
        let (fmt, data) = (format(3, 1, 48_000, 32), floats(&response(300)));
        let with = |format: &[u8]| riff(&[(b"fmt ", format), (b"data", &data)]);
        let of = |x: &[f32]| wav(48_000, 32, true, &[x]);
        let changed = |at: usize, to: &[u8]| {
            let mut bad = good.clone();
            bad[at..at + to.len()].copy_from_slice(to);
            bad
        };
        let mut too_large = with(&fmt);
        too_large.resize(MAX_FILE + 1, 0);
        for (case, file, why) in [
            ("empty", vec![], "not a readable"),
            (
                "mp3",
                b"ID3 this is an mp3, not a wav".to_vec(),
                "not a readable",
            ),
            ("big-endian", changed(0, b"RIFX"), "not a readable"),
            ("another RIFF", changed(8, b"AVI "), "not a readable"),
            (
                "cut short",
                good[..good.len() - 7].to_vec(),
                "not a readable",
            ),
            ("endless chunk", changed(16, &[0xFF; 4]), "not a readable"),
            ("no format", riff(&[(b"data", &data)]), "not a readable"),
            ("no data", riff(&[(b"fmt ", &fmt)]), "not a readable"),
            (
                "format last",
                riff(&[(b"data", &data), (b"fmt ", &fmt)]),
                "not a readable",
            ),
            ("too large", too_large, "too large"),
            ("short format", with(&fmt[..15]), "not supported"),
            ("ADPCM", with(&format(2, 1, 48_000, 16)), "not supported"),
            ("12 bits", with(&format(1, 1, 48_000, 12)), "not supported"),
            (
                "half floats",
                with(&format(3, 1, 48_000, 16)),
                "not supported",
            ),
            (
                "no channel",
                with(&format(3, 0, 48_000, 32)),
                "mono and stereo",
            ),
            (
                "surround",
                with(&format(3, 6, 48_000, 32)),
                "mono and stereo",
            ),
            ("7999 Hz", with(&format(3, 1, 7_999, 32)), "sample rate"),
            ("192001 Hz", with(&format(3, 1, 192_001, 32)), "sample rate"),
            (
                "frame of 8",
                with(&[&fmt[..12], &[8, 0, 32, 0]].concat()),
                "not supported",
            ),
            ("no samples", of(&[]), "silent"),
            ("silence", of(&[0.; 300]), "silent"),
            ("NaN", of(&[1., f32::NAN]), "invalid"),
            ("infinity", of(&[1., f32::NEG_INFINITY]), "invalid"),
            ("loud", of(&[1., -1_000.1]), "invalid"),
        ] {
            for linked in [false, true] {
                let error = Capture::from_wav("a", &file, linked).expect_err(case);
                assert!(error.contains(why), "{case}: {error:?} instead of {why:?}");
            }
        }
        assert!(Capture::from_wav("a", &with(&fmt), true).is_ok());
        assert!(Capture::from_wav("a", &of(&[1_000.]), true).is_ok());
        // Every cut and every changed header byte: an answer, not a panic.
        for good in [good, wav(48_000, 16, false, &[&[0.5; 100], &[0.5; 100]])] {
            for end in 0..good.len() {
                let _ = Capture::from_wav("a", &good[..end], true);
            }
            for i in 0..68 {
                for value in [0, 1, 0x7F, 0xFF] {
                    let mut bad = good.clone();
                    bad[i] = value;
                    let _ = Capture::from_wav("a", &bad, true);
                }
            }
        }
    }

    #[test]
    fn keeps_200_ms_and_fades_the_cut() {
        for rate in [44_100, 48_000, 192_000] {
            let ir = Ir::from_wav("a", &wav(rate, 32, true, &[&vec![0.5; rate as usize]])).unwrap();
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
        for rate in [48_000., 44_100., 47_952., 96_000., 44_055.944_055_944_06] {
            let played = ir.at_rate(rate).len() as f64 / rate;
            assert_eq!(seconds(&words, rate), played, "{rate}");
        }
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
        assert_eq!((id(&[]), seconds(&[], 48_000.)), (0, 0.));
    }

    #[test]
    fn saved_words_are_valid_at_their_rate() {
        // With the id the samples have, whatever they are.
        let saved = |rate, samples: &[f32]| {
            Ir {
                name: "Mésa".into(),
                rate,
                samples: samples.to_vec(),
                truncated: false,
            }
            .to_words()
        };
        let valid = |words: &[u32]| Ir::from_words(words).is_some();

        let longest = Ir {
            name: "é".repeat(MAX_NAME / 2),
            rate: MAX_RATE,
            samples: vec![0.5; 38_400],
            truncated: false,
        };
        let words = longest.to_words();
        assert_eq!(words.len(), MAX_WORDS);
        assert_eq!(Ir::from_words(&words).as_ref(), Some(&longest));
        let name = "n".repeat(MAX_NAME + 1);
        assert!(!valid(&Ir { name, ..longest }.to_words()), "long name");

        for (rate, longest) in [(8_000, 1_600), (44_100, 8_820), (192_000, 38_400)] {
            let x = vec![0.5; longest + 1];
            assert!(valid(&saved(rate, &x[..longest])), "{rate}");
            assert!(!valid(&saved(rate, &x)), "too long at {rate}");
        }
        for rate in [0, 7_999, 192_001] {
            assert!(!valid(&saved(rate, &[0.5; 100])), "{rate} Hz");
        }
        assert!(!valid(&saved(48_000, &[])), "no samples");
        assert!(!valid(&saved(48_000, &[0.; 100])), "silence");
        for bad in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY, -1_000.1] {
            assert!(!valid(&saved(48_000, &[0.5, bad, 0.5])), "{bad}");
        }

        let good = saved(48_000, &[0.5; 100]);
        assert!(valid(&good));
        for (word, bad, why) in [
            (0, 0, "version"),
            (0, 2, "version"),
            (1, 44_100, "another rate"),
            (2, 0, "id"),
            (2, good[2] ^ 1, "id"),
            (3, MAX_NAME as u32 + 1, "name's length"),
            (3, u32::MAX, "name's length"),
            (HEADER, u32::MAX, "name's text"),
            (good.len() - 1, 0.25_f32.to_bits(), "sample"),
        ] {
            let mut words = good.clone();
            words[word] = bad;
            assert!(!valid(&words), "{why}: word {word} is {bad}");
        }
    }

    #[test]
    fn the_longest_response_fills_the_state_field_and_no_more() {
        let ir = Ir::from_wav(
            &"n".repeat(500),
            &wav(192_000, 32, true, &[&vec![0.5; 100_000]]),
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

    /// Reads every WAV in a folder, given in CENTISH_IRS, and below it. Says how
    /// many and never which: they may be anyone's.
    /// `cargo test --release corpus -- --ignored --nocapture`.
    #[test]
    #[ignore = "needs a folder of impulse responses in CENTISH_IRS"]
    fn corpus() {
        let mut folders = vec![PathBuf::from(
            std::env::var_os("CENTISH_IRS").expect("CENTISH_IRS"),
        )];
        let (mut mono, mut stereo, mut cut, mut slowest) = (0, 0, 0, 0);
        let mut refused = std::collections::BTreeMap::<String, usize>::new();
        while let Some(folder) = folders.pop() {
            for entry in std::fs::read_dir(folder).expect("a folder that can be read") {
                let entry = entry.expect("a folder that can be read");
                let path = entry.path();
                if entry.file_type().is_ok_and(|kind| kind.is_dir()) {
                    folders.push(path);
                    continue;
                }
                if !path
                    .extension()
                    .is_some_and(|x| x.eq_ignore_ascii_case("wav"))
                {
                    continue;
                }
                let read = read_file(&path, &AtomicBool::new(false));
                let start = std::time::Instant::now();
                match read.and_then(|(name, wav)| Capture::from_wav(&name, &wav, true)) {
                    Ok(capture) => {
                        let irs = match &capture {
                            Capture::Stereo { left, right } => vec![left, right],
                            Capture::Mono(ir) | Capture::LeftOnly(ir) => vec![ir],
                        };
                        for ir in &irs {
                            let words = ir.to_words();
                            let saved = Ir::from_words(&words).map(|ir| ir.to_words());
                            assert!(saved == Some(words), "one is not saved as it is");
                        }
                        mono += usize::from(irs.len() == 1);
                        stereo += usize::from(irs.len() == 2);
                        cut += usize::from(irs[0].truncated);
                    }
                    Err(error) => *refused.entry(error).or_default() += 1,
                }
                slowest = slowest.max(start.elapsed().as_micros());
            }
        }
        println!("{mono} mono, {stereo} stereo, {cut} of them longer than 200 ms");
        println!("refused: {refused:?}");
        println!("the slowest took {slowest} us");
        assert!(mono + stereo > 0, "none was read");
    }

    #[test]
    fn corpus_output_is_anonymous() {
        let folder = Folder::new("centish sentinel pack");
        let scan = |folder: &Path| {
            let run = std::process::Command::new(std::env::current_exe().unwrap())
                .args(["ir::tests::corpus", "--exact", "--ignored", "--nocapture"])
                .env("CENTISH_IRS", folder)
                .output()
                .unwrap();
            let said = [run.stdout, run.stderr].map(|x| String::from_utf8_lossy(&x).into_owned());
            let said = said.concat();
            assert!(!said.to_lowercase().contains("sentinel"), "{said}");
            (run.status.success(), said)
        };
        let below = folder.0.join("Sentinel pack.wav");
        std::fs::create_dir(&below).unwrap();
        let x = response(300);
        let good = wav(48_000, 24, false, &[&x]);
        for (name, file) in [
            ("mono", &good),
            ("both", &wav(48_000, 24, false, &[&x, &x])),
            ("long", &wav(8_000, 16, false, &[&[0.5; 2_000]])),
            ("cut", &good[..100].to_vec()),
            ("silent", &wav(48_000, 16, false, &[&[0.; 9]])),
        ] {
            std::fs::write(below.join(format!("Sentinel {name}.WAV")), file).unwrap();
        }
        let large = std::fs::File::create(below.join("Sentinel large.wav")).unwrap();
        large.set_len(MAX_FILE as u64 + 1).unwrap();

        let (passed, said) = scan(&folder.0);
        assert!(passed, "{said}");
        for expected in [
            "2 mono, 1 stereo, 1 of them longer",
            "\"This is not a readable WAV file.\": 1",
            "\"This impulse response is silent.\": 1",
            "large for an impulse response.\": 1",
        ] {
            assert!(said.contains(expected), "no {expected:?} in {said}");
        }
        for (missing, why) in [
            ("Sentinel empty", "none was read"),
            ("Sentinel gone", "a folder"),
        ] {
            let missing = folder.0.join(missing);
            if why == "none was read" {
                std::fs::create_dir(&missing).unwrap();
            }
            let (passed, said) = scan(&missing);
            assert!(!passed && said.contains(why), "{said}");
        }
    }
}
