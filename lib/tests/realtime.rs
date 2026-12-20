use plugin::PluginProcessor;
use soundor::testing::{CountingAllocator, Status, TestProcessor, count_allocations};

#[global_allocator]
static ALLOCATOR: CountingAllocator = CountingAllocator;

fn input() -> Vec<f32> {
    (0..4800).map(|frame| (frame as f32 * 0.01).sin()).collect()
}

/// Panel moves, each followed by long enough to finish smoothing, so that
/// every stage of the circuit and the equaliser is rebuilt while counted.
const MOVES: [&[(&str, f64)]; 4] = [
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
    ],
    &[
        ("bypass", 1.),
        ("cab", 1.),
        ("lead", 1.),
        ("double", 1.),
        ("spread", 3.),
        ("gate", -40.),
        ("leadBright", 0.),
    ],
    &[
        ("bypass", 0.),
        ("eq", 1.),
        ("eq240", 10.),
        ("input", -12.),
        ("gate", -90.),
    ],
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
                let mut processor = TestProcessor::<PluginProcessor>::new()
                    .named_layout(layout)
                    .block_size(block_size)
                    .parameter("gate", gate)
                    .parameter("double", 1.)
                    .parameter("oversampling", 0.)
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
                        "{layout} block size {block_size} gate {gate}, changing to {factor}x"
                    );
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
