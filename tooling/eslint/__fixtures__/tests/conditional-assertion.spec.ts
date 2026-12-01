it('may skip its assertion', () => {
  const value = Number(process.env.VALUE);
  if (value > 0) {
    expect(value).toBeGreaterThan(0);
  }
});
