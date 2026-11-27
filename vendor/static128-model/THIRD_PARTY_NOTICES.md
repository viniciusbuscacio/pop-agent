# Third-party model and tokenizer notices

The MIT license covers this library, not its upstream model artifacts.

- Model: sentence-transformers/static-similarity-mrl-multilingual-v1, by the Sentence Transformers authors, revision b68f4122911bcffcd6e1f695f2d99cd6788972d8. https://huggingface.co/sentence-transformers/static-similarity-mrl-multilingual-v1/tree/b68f4122911bcffcd6e1f695f2d99cd6788972d8
- Upstream model and tokenizer are Apache-2.0 (as declared in the pinned model card); a copy is in licenses/Apache-2.0.txt. The pinned repository lists no separate NOTICE file. The model card cautions that this model is not intended for retrieval use cases.
- **Modified/derived artifacts:** this library physically takes the first 128 columns of the 105879×1024 float32 embedding table, converts each row to symmetric int8 plus a float32 scale using JS Math.round, and normalizes pooled outputs. These derived tables are not original upstream releases. The tokenizer JSON is unmodified. Model/tokenizer weights are downloaded separately, not bundled in this npm package.
- Runtime dependency @huggingface/tokenizers 0.2.0, Hugging Face, Apache-2.0; its license remains in the dependency distribution. https://github.com/huggingface/tokenizers.js

Redistributing prepared model bundles requires retaining this attribution, modification notice and Apache-2.0 license. No endorsement by the upstream authors is implied.
