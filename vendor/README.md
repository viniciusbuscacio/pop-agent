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
in shadow diagnostics; model artifacts are not vendored. Runtime archives retain this directory; source Git bundles
include it automatically. No release was built or activated merely by vendoring.
