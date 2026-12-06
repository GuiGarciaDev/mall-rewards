import { eventually, EventuallyTimeoutError } from './eventually';

describe('eventually', () => {
  it('resolves with the assertion result on the first successful attempt', async () => {
    let attempts = 0;

    const result = await eventually(() => {
      attempts += 1;
      return 'done';
    });

    expect(result).toBe('done');
    expect(attempts).toBe(1);
  });

  it('retries until the assertion stops throwing and does not call it again afterwards', async () => {
    let attempts = 0;

    const result = await eventually(
      () => {
        attempts += 1;
        expect(attempts).toBeGreaterThanOrEqual(3);
        return attempts;
      },
      { timeoutMs: 1_000, intervalMs: 5 },
    );

    expect(result).toBe(3);
    expect(attempts).toBe(3);
  });

  it('awaits asynchronous assertions', async () => {
    let attempts = 0;

    const result = await eventually(
      async () => {
        attempts += 1;
        await Promise.resolve();
        expect(attempts).toBeGreaterThanOrEqual(2);
        return 'async done';
      },
      { timeoutMs: 1_000, intervalMs: 5 },
    );

    expect(result).toBe('async done');
    expect(attempts).toBe(2);
  });

  it('rejects after the timeout with the last assertion error as cause', async () => {
    let attempts = 0;

    const promise = eventually(
      () => {
        attempts += 1;
        throw new Error(`attempt ${String(attempts)} failed`);
      },
      { timeoutMs: 100, intervalMs: 10 },
    );

    await expect(promise).rejects.toBeInstanceOf(EventuallyTimeoutError);
    await expect(promise).rejects.toHaveProperty('name', 'EventuallyTimeoutError');
    await expect(promise).rejects.toThrow(/timed out after 100ms/);
    await expect(promise).rejects.toThrow(`attempt ${String(attempts)} failed`);
    await expect(promise).rejects.toHaveProperty(
      'cause.message',
      `attempt ${String(attempts)} failed`,
    );
    expect(attempts).toBeGreaterThanOrEqual(4);
  });

  it('waits at least the timeout before giving up and does not overshoot it by much', async () => {
    const startedAt = performance.now();

    await expect(
      eventually(
        () => {
          throw new Error('never');
        },
        { timeoutMs: 150, intervalMs: 20 },
      ),
    ).rejects.toBeInstanceOf(EventuallyTimeoutError);

    const elapsed = performance.now() - startedAt;
    expect(elapsed).toBeGreaterThanOrEqual(145);
    expect(elapsed).toBeLessThan(400);
  });

  it('describes non-Error failures in the timeout message', async () => {
    await expect(
      eventually(
        () => {
          // eslint-disable-next-line @typescript-eslint/only-throw-error -- covers assertions that throw non-Error values
          throw 'plain string failure';
        },
        { timeoutMs: 30, intervalMs: 5 },
      ),
    ).rejects.toThrow('plain string failure');
  });

  it('rejects invalid options', async () => {
    await expect(eventually(() => true, { timeoutMs: 0 })).rejects.toThrow(
      new RangeError('timeoutMs and intervalMs must be positive'),
    );
    await expect(eventually(() => true, { intervalMs: 0 })).rejects.toThrow(
      new RangeError('timeoutMs and intervalMs must be positive'),
    );
  });
});
