it('asserts the awaited result', async () => {
  await expect(Promise.resolve(1)).resolves.toBe(1);
});
