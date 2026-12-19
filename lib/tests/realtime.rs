use plugin::PluginProcessor;
use soundor::testing::{CountingAllocator, TestProcessor};

#[global_allocator]
static ALLOCATOR: CountingAllocator = CountingAllocator;

#[test]
fn processing_does_not_allocate() {
    for layout in ["mono", "guitar", "stereo"] {
        for block_size in [1, 63, 512, 4096] {
            let mut processor = TestProcessor::<PluginProcessor>::new()
                .named_layout(layout)
                .block_size(block_size)
                .build();
            let input: Vec<f32> = (0..24000)
                .map(|frame| (frame as f32 * 0.01).sin())
                .collect();
            let mut channels = vec![input.as_slice()];
            if layout == "stereo" {
                channels.push(input.as_slice());
            }
            processor.process(&[Vec::<f32>::new()]);
            processor.process(&channels);
            processor.set_parameter("double", 1.);
            processor.set_parameter("cab", 0.);
            processor.set_parameter("bass", 10.);
            processor.set_parameter("gain", 8.);
            processor.process(&channels);
            processor.set_parameter("bypass", 1.);
            processor.set_parameter("cab", 1.);
            processor.process(&channels);
            assert_eq!(
                processor.allocations(),
                0,
                "{layout} block size {block_size}"
            );
        }
    }
}
