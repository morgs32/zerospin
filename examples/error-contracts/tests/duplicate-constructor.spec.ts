import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('reports both module URLs when a browser loads distinct error constructors', async () => {
  vi.stubGlobal('window', globalThis);
  vi.stubGlobal(Symbol.for('@zerospin/error/ZerospinError'), undefined);
  const report = vi.spyOn(console, 'error').mockImplementation(() => {});

  const first = await import('@zerospin/error');
  const same = await import('@zerospin/error');
  expect(same.ZerospinError).toBe(first.ZerospinError);
  expect(report).not.toHaveBeenCalled();

  // The source module and the built package evaluate the class at distinct URLs.
  const second = await import('../../../packages/error/src/ScopedError.ts');
  expect(second.ZerospinError).not.toBe(first.ZerospinError);
  expect(report).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining(
      'how @zerospin/sdk/browser and @zerospin/core resolve @zerospin/error',
    ),
    {
      firstModuleUrl: new URL(
        'ScopedError.js',
        import.meta.resolve('@zerospin/error'),
      ).href,
      currentModuleUrl: new URL(
        '../../../packages/error/src/ScopedError.ts',
        import.meta.url,
      ).href,
    },
  );
});
