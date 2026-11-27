# Independent Skill Router package

The unpublished `@viniciusbuscacio/skill-router@0.1.0-dev.0` is packaged from exact
commit `b1f19b30a38a74c11d5225794cb9067923553a03`. The adjacent manifest records the
SHA-256 and npm SHA-512 integrity of the exact tracked tarball. MIT license is
included both alongside and inside it. Research tooling/corpora/models are not
packaged. This is not an npm publication.

Reproduce from an isolated exact-commit checkout with the library lockfile:
`npm ci --include=dev --ignore-scripts && npm run build && npm pack --json`.
Pop's workspace lock pins transitive dependencies and the local tarball integrity.
The library uses static128 int8 and @huggingface/tokenizers 0.2.0, not Transformers
or ONNX. It is separate from Pop's unchanged Transformers 3 memory/dedup embedder.
The manifest records the complete model fingerprint and its SHA-256, also included
in router diagnostics. Runtime archives retain this directory; source Git bundles
include it automatically.

## Bundled model

`static128-model/` holds the prepared model the router loads, so an installation
needs no download and no manual placement:

- `sentence-transformers/static-similarity-mrl-multilingual-v1/<revision>/prefix128-int8-v1/`
  with `tokenizer.json`, `table.i8` and `scales.f32` (about 16.5 MB), exactly the
  sizes and SHA-256 values recorded in `skill-router-manifest.json`. A test
  checks the files against the manifest, and the library checks them again
  before every use.
- `THIRD_PARTY_NOTICES.md` and `Apache-2.0.txt`. The upstream model and tokenizer
  are Apache-2.0. `table.i8` and `scales.f32` are derived artifacts (the first
  128 columns of the upstream table, quantized to int8 with a per-row scale),
  not upstream releases; the tokenizer JSON is unmodified. Keep the notices and
  the license with the bundle wherever it is copied.

To replace the bundle, prepare it with the library from the pinned upstream
revision, update the manifest, and let the test confirm the hashes.
