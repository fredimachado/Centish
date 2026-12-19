//! Render mono f32le input to interleaved stereo f32le for offline comparisons.
use plugin::PluginProcessor;
use soundor::testing::TestProcessor;
use std::{env, fs};

fn main() {
    let mut args = env::args().skip(1);
    let path = args.next().expect("input");
    let out = args.next().expect("output");
    let rate = args.next().expect("sample rate").parse().unwrap();
    let mut builder = TestProcessor::<PluginProcessor>::new()
        .sample_rate(rate)
        .named_layout("guitar");
    for arg in args {
        let (id, v) = arg.split_once('=').unwrap();
        builder = builder.parameter(id, v.parse().unwrap());
    }
    let bytes = fs::read(path).unwrap();
    let x: Vec<f32> = bytes
        .as_chunks::<4>()
        .0
        .iter()
        .map(|b| f32::from_le_bytes(*b))
        .collect();
    let y = builder.build().process(&[x]);
    let mut bytes = Vec::new();
    for (l, r) in y[0].iter().zip(&y[1]) {
        bytes.extend(l.to_le_bytes());
        bytes.extend(r.to_le_bytes());
    }
    fs::write(out, bytes).unwrap();
}
