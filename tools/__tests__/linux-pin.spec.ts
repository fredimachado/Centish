import { expect, test } from 'vitest';

import { pinLinuxPlugin, pinOnLinux } from '../linux-pin';

const nodelete = '-Wl,-z,nodelete';

test('keeps the flags that are set and adds nodelete once', () => {
  expect(pinLinuxPlugin(undefined)).toBe(nodelete);
  expect(pinLinuxPlugin('')).toBe(nodelete);
  expect(pinLinuxPlugin('-fuse-ld=lld -Wl,-z,now')).toBe(`-fuse-ld=lld -Wl,-z,now ${nodelete}`);
  expect(pinLinuxPlugin(nodelete)).toBe(nodelete);
  expect(pinLinuxPlugin(`-fuse-ld=lld\t${nodelete} -s`)).toBe(`-fuse-ld=lld\t${nodelete} -s`);
});

test('only Linux is linked with nodelete', () => {
  for (const platform of ['win32', 'darwin'] as const) {
    const unset: NodeJS.ProcessEnv = {};
    pinOnLinux(platform, unset);
    expect(unset).toEqual({});
    const set: NodeJS.ProcessEnv = { LDFLAGS: '-s' };
    pinOnLinux(platform, set);
    expect(set).toEqual({ LDFLAGS: '-s' });
  }
  const linux: NodeJS.ProcessEnv = { LDFLAGS: '-s' };
  pinOnLinux('linux', linux);
  expect(linux).toEqual({ LDFLAGS: `-s ${nodelete}` });
});
