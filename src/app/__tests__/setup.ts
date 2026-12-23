import { mockNative } from '@soundor/testing-library';
import { beforeEach } from 'vitest';

// The editor calls the first as soon as it is open, and the other for a level
// being changed. ir.spec.tsx tests what with.
beforeEach(() => {
  mockNative('syncIrs', () => {});
  mockNative('previewIrTrim', () => {});
});
