// Linux links the plugin with -z nodelete, so it stays mapped until the host
// ends. The first async native method starts a Rust thread, which registers a
// thread-local destructor on the host's main thread; glibc then keeps the
// plugin mapped after dlclose and unmaps it inside its own static destructor
// during exit(), and the host crashes with a segmentation fault. Soundor pins
// its own module the same way on Windows.
const NODELETE = '-Wl,-z,nodelete';

// `flags` is LDFLAGS as the Soundor builder reads it: split on whitespace.
export function pinLinuxPlugin(flags: string | undefined): string {
  if (!flags) return NODELETE;
  return flags.split(/\s+/).includes(NODELETE) ? flags : `${flags} ${NODELETE}`;
}

export function pinOnLinux(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): void {
  if (platform === 'linux') env.LDFLAGS = pinLinuxPlugin(env.LDFLAGS);
}
