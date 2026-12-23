import { mockNative } from '@soundor/testing-library';
import { beforeEach } from 'vitest';

// The editor calls it as soon as it is open. ir.spec.tsx tests what with.
beforeEach(() => mockNative('syncIrs', () => {}));
