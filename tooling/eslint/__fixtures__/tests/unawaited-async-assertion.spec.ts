it('passes even if the promise rejects', async () => {
  await Promise.resolve();
  expect(Promise.resolve(1)).resolves.toBe(1);
});
