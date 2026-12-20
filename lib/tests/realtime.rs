use plugin::PluginProcessor;
use soundor::testing::{CountingAllocator, Status, TestProcessor, count_allocations};

#[global_allocator]
static ALLOCATOR: CountingAllocator = CountingAllocator;

fn input() -> Vec<f32> {
    (0..4800).map(|frame| (frame as f32 * 0.01).sin()).collect()
}

/// Panel moves, each followed by long enough to finish smoothing, so that
/// every stage of the circuit and the equaliser is rebuilt while counted.
const MOVES: &[&[(&str, f64)]] = &[
    &[
        ("double", 1.),
        ("cab", 0.),
        ("eq", 0.),
        ("eq80", 8.),
        ("eq240", -6.),
        ("eq750", 4.),
        ("eq2200", -9.),
        ("eq6600", 10.),
        ("volume", 9.),
        ("treble", 2.),
        ("bass", 8.),
        ("mid", 1.),
        ("leadDrive", 9.),
        ("leadMaster", 2.),
        ("master", 3.),
        ("rhythmBright", 1.),
        ("leadBright", 1.),
        ("leadFat", 1.),
        ("input", 6.),
        ("gate", -90.),
        ("output", -6.),
        ("spread", 20.),
        ("inputBoost", 1.),
        ("boostType", 1.),
        ("boostLevel", 24.),
    ],
    &[
        ("lead", 0.),
        ("gate", -20.),
        ("eq", 2.),
        ("eq80", -10.),
        ("eq750", -3.),
        ("eq6600", 0.),
        ("volume", 3.),
        ("treble", 9.),
        ("bass", 0.),
        ("mid", 10.),
        ("leadDrive", 0.),
        ("leadMaster", 10.),
        ("master", 10.),
        ("rhythmBright", 0.),
        ("leadFat", 0.),
        ("double", 0.),
        ("boostType", 2.),
        ("boostLevel", 0.),
    ],
    &[
        ("bypass", 1.),
        ("cab", 1.),
        ("lead", 1.),
        ("double", 1.),
        ("spread", 3.),
        ("gate", -40.),
        ("leadBright", 0.),
        ("boostType", 3.),
        ("boostLevel", 12.),
    ],
    &[
        ("bypass", 0.),
        ("eq", 1.),
        ("eq240", 10.),
        ("input", -12.),
        ("gate", -90.),
        ("boostType", 4.),
        ("boostLevel", 24.),
    ],
    &[("inputBoost", 0.), ("boostType", 0.), ("boostLevel", 6.)],
    &[("boostType", 2.), ("boostLevel", 18.)],
    &[("inputBoost", 1.), ("boostType", 1.), ("boostLevel", 15.)],
];

#[test]
fn moving_controls_does_not_allocate() {
    let input = input();
    for layout in ["mono", "guitar", "stereo"] {
        for block_size in [1, 63, 512, 4096] {
            let mut processor = TestProcessor::<PluginProcessor>::new()
                .named_layout(layout)
                .block_size(block_size)
                .build();
            let mut channels = vec![input.as_slice()];
            if layout == "stereo" {
                channels.push(input.as_slice());
            }
            processor.process(&[Vec::<f32>::new()]);
            processor.process(&channels);
            for (step, moves) in MOVES.iter().enumerate() {
                for &(id, value) in *moves {
                    processor.set_parameter(id, value);
                }
                processor.process(&channels);
                assert_eq!(
                    processor.allocations(),
                    0,
                    "{layout} block size {block_size}, after move {step}"
                );
            }
        }
    }
}

#[test]
fn changing_oversampling_does_not_allocate() {
    let input = input();
    for layout in ["mono", "guitar", "stereo"] {
        for block_size in [1, 63, 4096] {
            for gate in [-90., -40., -20.] {
                for boost_on in [0., 1.] {
                    let mut processor = TestProcessor::<PluginProcessor>::new()
                        .named_layout(layout)
                        .block_size(block_size)
                        .parameter("gate", gate)
                        .parameter("double", 1.)
                        .parameter("oversampling", 0.)
                        .parameter("inputBoost", boost_on)
                        .parameter("boostType", 1.)
                        .parameter("boostLevel", 18.)
                        .build();
                    let mut channels = vec![input.as_slice()];
                    if layout == "stereo" {
                        channels.push(input.as_slice());
                    }
                    processor.process(&[Vec::<f32>::new()]);
                    processor.process(&channels);
                    for (factor, option) in [(16, 2.), (8, 1.)] {
                        processor.set_parameter("oversampling", option);
                        processor.process(&channels);
                        assert_eq!(
                            processor.allocations(),
                            0,
                            "{layout} block size {block_size} gate {gate} boost {boost_on}, changing to {factor}x"
                        );
                    }
                }
            }
        }
    }
}

#[test]
fn gate_release_and_retrigger_do_not_allocate() {
    let mut processor = TestProcessor::<PluginProcessor>::new()
        .sample_rate(48000.)
        .block_size(127)
        .parameter("gate", -40.)
        .build();
    // Four 100 ms steps through full attack, release, a small swell and a new pick.
    for peak in [0.1, 0.004, 0.005, 0.008] {
        processor.process(&[&[peak; 4800]]);
        assert_eq!(processor.allocations(), 0);
    }
}

#[test]
fn reset_after_a_note_does_not_allocate() {
    let note = input();
    for gate in [-90., -40., -20.] {
        let mut processor = TestProcessor::<PluginProcessor>::new()
            .parameter("gate", gate)
            .parameter("double", 1.)
            .build();

        processor.process(&[note.as_slice()]);
        let (status, allocations) = count_allocations(|| processor.reset());

        assert_eq!(status, Status::Ok, "Gate {gate}");
        assert_eq!(allocations, 0, "Gate {gate}");
    }
}

#[test]
fn retargeting_a_running_boost_does_not_allocate() {
    let input = input();
    for layout in ["mono", "guitar", "stereo"] {
        for block_size in [1, 63, 512, 4096] {
            let mut processor = TestProcessor::<PluginProcessor>::new()
                .named_layout(layout)
                .sample_rate(48000.)
                .block_size(block_size)
                .parameter("inputBoost", 1.)
                .parameter("boostType", 0.)
                .parameter("double", 1.)
                .build();

            let mut offset = 0;
            for (kind, frames) in [
                (0., 512),
                (1., 32),
                (2., 16),
                (4., 63),
                (3., 1),
                (0., 32),
                (1., 16),
            ] {
                processor.set_parameter("boostType", kind);
                let samples = &input[offset..offset + frames];
                let mut channels = vec![samples];
                if layout == "stereo" {
                    channels.push(samples);
                }
                let output = processor.process(&channels);
                assert_eq!(processor.allocations(), 0, "{layout} {block_size} {kind}");
                assert!(output.iter().flatten().all(|sample| sample.is_finite()));
                offset += frames;
            }

            // Interrupted level move and disable/re-enable sequence.
            for (id, value, frames) in [
                ("boostLevel", 24., 32),
                ("boostLevel", 0., 16),
                ("inputBoost", 0., 48),
                ("inputBoost", 1., 32),
                ("boostLevel", 15., 1024),
            ] {
                processor.set_parameter(id, value);
                let samples = &input[offset..offset + frames];
                let mut channels = vec![samples];
                if layout == "stereo" {
                    channels.push(samples);
                }
                let output = processor.process(&channels);
                assert_eq!(
                    processor.allocations(),
                    0,
                    "{layout} {block_size} {id}={value}"
                );
                assert!(output.iter().flatten().all(|sample| sample.is_finite()));
                offset += frames;
            }
            let tail = &input[offset..offset + 1024];
            let mut channels = vec![tail];
            if layout == "stereo" {
                channels.push(tail);
            }
            let output = processor.process(&channels);
            assert_eq!(processor.allocations(), 0, "{layout} {block_size} tail");
            assert!(output.iter().flatten().any(|sample| sample.abs() > 0.01));
        }
    }
}

#[test]
fn resetting_a_driven_boost_does_not_allocate() {
    let note = input();
    for kind in 0..5 {
        let mut processor = TestProcessor::<PluginProcessor>::new()
            .parameter("inputBoost", 1.)
            .parameter("boostType", f64::from(kind))
            .parameter("boostLevel", 18.)
            .parameter("double", 1.)
            .build();
        processor.process(&[note.as_slice()]);
        let (status, allocations) = count_allocations(|| processor.reset());
        assert_eq!(status, Status::Ok, "boostType {kind}");
        assert_eq!(allocations, 0, "boostType {kind}");

        processor.set_parameter("boostType", f64::from((kind + 1) % 5));
        processor.set_parameter("boostLevel", 6.);
        processor.set_parameter("spread", 14.);
        processor.process(&[Vec::<f32>::new()]);
        assert_eq!(processor.allocations(), 0, "empty block {kind}");

        processor.process(&[note.as_slice()]);
        assert_eq!(processor.allocations(), 0, "restart block {kind}");
    }
}
