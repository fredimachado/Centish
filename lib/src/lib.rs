mod cabinet;
mod controller;
mod double;
mod filters;
mod processor;

pub use controller::PluginController;
pub use processor::PluginProcessor;

soundor::export!(PluginProcessor, PluginController);
