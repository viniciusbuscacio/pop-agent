import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Palette previews and contrast checks read the shipped semantic color maps.
    css: { include: [/tokens\.css\?raw$/] },
    // The pi SDK is a large prebuilt ESM bundle; piping it through vitest's
    // module transformer takes tens of seconds. Import it as-is from disk.
    server: {
      deps: {
        external: [/@earendil-works\/pi-coding-agent/],
      },
    },
  },
});
