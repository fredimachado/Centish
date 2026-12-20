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
        ("inEq", 1.),
        ("inEqType", 0.),
        ("inEqFreq", 800.),
        ("inEqQ", 2.2),
        ("inEqGain", 9.),
        ("inLowCut", 260.),
        ("inHighCut", 5500.),
        ("definition", 6.),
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
        ("inEqType", 1.),
        ("inEqFreq", 300.),
        ("inEqQ", 0.5),
        ("inEqGain", -8.),
        ("inLowCut", 20.),
        ("inHighCut", 20_000.),
        ("definition", -7.),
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
        ("inEqType", 2.),
        ("inEqFreq", 3200.),
        ("inEqQ", 4.),
        ("inEqGain", 12.),
        ("inLowCut", 400.),
        ("inHighCut", 4000.),
        ("definition", 10.),
    ],
    &[
        ("bypass", 0.),
        ("eq", 1.),
        ("eq240", 10.),
        ("input", -12.),
        ("gate", -90.),
        ("boostType", 4.),
        ("boostLevel", 24.),
        ("inEq", 0.),
        ("inEqType", 0.),
        ("inEqFreq", 1000.),
        ("inEqGain", 0.),
    ],
    &[
        ("inputBoost", 0.),
        ("boostType", 0.),
        ("boostLevel", 6.),
        ("inEqFreq", 600.),
        ("inEqQ", 1.5),
        ("inEqGain", 5.),
    ],
    &[
        ("boostType", 2.),
        ("boostLevel", 18.),
        ("inEq", 1.),
        ("inEqType", 1.),
    ],
    &[
        ("inputBoost", 1.),
        ("boostType", 1.),
        ("boostLevel", 15.),
        ("inEqType", 2.),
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

#[test]
fn retargeting_and_resting_input_eq_does_not_allocate() {
    let input = input();
    for layout in ["mono", "guitar", "stereo"] {
        for block_size in [1, 63, 512, 4096] {
            let mut processor = TestProcessor::<PluginProcessor>::new()
                .named_layout(layout)
                .sample_rate(48000.)
                .block_size(block_size)
                .parameter("double", 1.)
                .parameter("inEq", 1.)
                .parameter("inEqType", 0.)
                .parameter("inEqFreq", 800.)
                .parameter("inEqQ", 1.8)
                .parameter("inEqGain", 9.)
                .parameter("inLowCut", 220.)
                .parameter("inHighCut", 6000.)
                .parameter("definition", 4.)
                .parameter("rightInEq", 1.)
                .parameter("rightInEqType", 2.)
                .parameter("rightInEqFreq", 2400.)
                .parameter("rightInEqQ", 2.2)
                .parameter("rightInEqGain", -7.)
                .parameter("rightInLowCut", 140.)
                .parameter("rightInHighCut", 4800.)
                .parameter("rightDefinition", -5.)
                .build();

            let mut offset = 0usize;
            let run = |processor: &mut TestProcessor<PluginProcessor>,
                       offset: &mut usize,
                       frames: usize,
                       tag: &str| {
                let mut remaining = frames;
                while remaining > 0 {
                    let take = remaining.min(input.len() - *offset);
                    let slice = &input[*offset..*offset + take];
                    *offset = (*offset + take) % input.len();
                    let mut channels = vec![slice];
                    if layout == "stereo" {
                        channels.push(slice);
                    }
                    let out = processor.process(&channels);
                    assert_eq!(processor.allocations(), 0, "{layout} {block_size} {tag}");
                    assert!(out.iter().flatten().all(|s| s.is_finite()));
                    remaining -= take;
                }
            };

            // Rapid shape/setting retargets separated by 1, 16, 32, 63 frames, followed by a
            // complete Type transition (both fade legs at 48 kHz need ~6,800 frames), full
            // disable into sustained rest (>3,317 frames), disabled edits, true wake and resample.
            run(&mut processor, &mut offset, 256, "warm");
            for (id, value, frames) in [
                ("inEqType", 1., 1),
                ("inEqFreq", 2400., 16),
                ("inEqType", 2., 32),
                ("inEqQ", 4., 63),
                ("inEqGain", -9., 16),
                ("inLowCut", 450., 32),
                ("inHighCut", 3200., 1),
                ("definition", -8., 63),
                // Complete Type transition to Low Shelf (fade out -> neutral swap -> fade in).
                ("inEqType", 1., 8000),
                // Full fade-out into sustained rest.
                ("inEq", 0., 4800),
                // Disabled edits while truly resting.
                ("inEqType", 2., 63),
                ("inEqFreq", 500., 32),
                ("inEqGain", 12., 16),
                ("inLowCut", 20., 1),
                // Wake from rest, settle, and resample.
                ("inEq", 1., 4800),
                // Independently move Right EQ while Left runs, rest Right, sleep/wake Double,
                // then rest both sides and edit both while resting.
                ("rightInEqType", 0., 16),
                ("rightInEqFreq", 600., 32),
                ("rightInEqQ", 3.4, 63),
                ("rightInEqGain", 10., 16),
                ("rightInLowCut", 320., 32),
                ("rightInHighCut", 3500., 1),
                ("rightDefinition", 7., 63),
                ("rightInEqType", 1., 8000),
                ("rightInEq", 0., 4800),
                ("rightInEqType", 2., 32),
                ("rightInEqGain", -11., 16),
                ("double", 0., 3600),
                ("rightInEq", 1., 64),
                ("rightInEqFreq", 1900., 32),
                ("double", 1., 1024),
                ("inEq", 0., 64),
                ("rightInEq", 0., 4800),
                ("inEqFreq", 1200., 32),
                ("rightInEqFreq", 2800., 32),
                ("inEq", 1., 64),
                ("rightInEq", 1., 1024),
                ("oversampling", 2., 1024),
                ("oversampling", 0., 1024),
            ] {
                processor.set_parameter(id, value);
                run(&mut processor, &mut offset, frames, id);
            }

            // Reset while driven, then restart on a non-empty block.
            let (status, allocs) = count_allocations(|| processor.reset());
            assert_eq!(status, Status::Ok);
            assert_eq!(allocs, 0, "{layout} {block_size} reset");
            processor.set_parameter("inEqType", 1.);
            processor.set_parameter("inEqGain", 6.);
            processor.set_parameter("rightInEqType", 2.);
            processor.set_parameter("rightInEqGain", -8.);
            processor.process(&[Vec::<f32>::new()]);
            assert_eq!(processor.allocations(), 0, "{layout} {block_size} empty");
            run(&mut processor, &mut offset, 512, "restart");
        }
    }
}

#[test]
fn moving_independent_boosts_does_not_allocate() {
    let input = input();
    for layout in ["mono", "guitar", "stereo"] {
        for block_size in [1, 63, 512, 4096] {
            let mut processor = TestProcessor::<PluginProcessor>::new()
                .named_layout(layout)
                .sample_rate(48000.)
                .block_size(block_size)
                .parameter("double", 1.)
                .parameter("inputBoost", 1.)
                .parameter("boostType", 1.)
                .parameter("boostLevel", 18.)
                .parameter("rightInputBoost", 1.)
                .parameter("rightBoostType", 4.)
                .parameter("rightBoostLevel", 6.)
                .build();

            let mut offset = 0usize;
            let mut run =
                |processor: &mut TestProcessor<PluginProcessor>, frames: usize, tag: &str| {
                    let mut remaining = frames;
                    while remaining > 0 {
                        let take = remaining.min(input.len() - offset);
                        let slice = &input[offset..offset + take];
                        offset = (offset + take) % input.len();
                        let mut channels = vec![slice];
                        if layout == "stereo" {
                            channels.push(slice);
                        }
                        let out = processor.process(&channels);
                        assert_eq!(processor.allocations(), 0, "{layout} {block_size} {tag}");
                        assert!(out.iter().flatten().all(|s| s.is_finite()));
                        remaining -= take;
                    }
                };

            run(&mut processor, 256, "warm");

            type BoostStep = (&'static [(&'static str, f64)], usize, &'static str);
            // Asymmetric moves, opposing enables, Double sleep/wake with Right edits,
            // and both-off rest followed by asymmetric wake.
            let schedule: &[BoostStep] = &[
                (
                    &[
                        ("boostType", 2.),
                        ("rightBoostType", 0.),
                        ("rightBoostLevel", 24.),
                    ],
                    64,
                    "opposing_move",
                ),
                (
                    &[
                        ("boostLevel", 0.),
                        ("rightBoostType", 3.),
                        ("rightBoostLevel", 15.),
                    ],
                    32,
                    "retarget",
                ),
                (
                    &[
                        ("inputBoost", 0.),
                        ("rightInputBoost", 1.),
                        ("rightBoostType", 1.),
                    ],
                    128,
                    "left_off_right_on",
                ),
                (&[("double", 0.)], 3600, "double_sleep"),
                (
                    &[
                        ("rightBoostType", 4.),
                        ("rightBoostLevel", 21.),
                        ("inputBoost", 1.),
                    ],
                    256,
                    "edit_while_sleeping",
                ),
                (&[("double", 1.)], 512, "double_wake"),
                (
                    &[("inputBoost", 0.), ("rightInputBoost", 0.)],
                    3600,
                    "all_off_rest",
                ),
                (
                    &[
                        ("boostType", 3.),
                        ("rightBoostType", 2.),
                        ("rightBoostLevel", 12.),
                    ],
                    64,
                    "edits_at_rest",
                ),
                (
                    &[
                        ("inputBoost", 1.),
                        ("rightInputBoost", 1.),
                        ("boostLevel", 18.),
                    ],
                    512,
                    "re_enable",
                ),
            ];
            for &(changes, frames, tag) in schedule {
                for &(id, value) in changes {
                    processor.set_parameter(id, value);
                }
                run(&mut processor, frames, tag);
            }

            let (status, allocs) = count_allocations(|| processor.reset());
            assert_eq!(status, Status::Ok, "{layout} {block_size} reset");
            assert_eq!(allocs, 0, "{layout} {block_size} reset");
            processor.set_parameter("boostType", 4.);
            processor.set_parameter("rightBoostType", 1.);
            processor.set_parameter("rightBoostLevel", 9.);
            processor.process(&[Vec::<f32>::new()]);
            assert_eq!(processor.allocations(), 0, "{layout} {block_size} empty");
            run(&mut processor, 512, "restart");
        }
    }
}
