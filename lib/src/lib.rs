#[cfg(test)]
mod boost;
mod cabinet;
mod controller;
mod double;
mod filters;
mod gate;
mod graphic;
mod network;
#[cfg(test)]
mod one_pole;
mod preamp;
mod processor;
mod triode;

pub use controller::PluginController;
pub use processor::PluginProcessor;

soundor::export!(PluginProcessor, PluginController);
