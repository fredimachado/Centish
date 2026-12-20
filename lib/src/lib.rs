mod cabinet;
mod controller;
mod double;
mod filters;
mod gate;
mod graphic;
mod network;
mod preamp;
mod processor;
mod triode;

pub use controller::PluginController;
pub use processor::PluginProcessor;

soundor::export!(PluginProcessor, PluginController);
