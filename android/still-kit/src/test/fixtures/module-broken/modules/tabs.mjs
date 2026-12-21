// Fails on purpose: the app's own tabs stay, and the Packs page says why.
still.mount(() => {
  throw new Error('this module breaks on purpose');
});
