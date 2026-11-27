# Third-party notices

## Skill Router model

The repository and every server release contain a prepared copy of the
`sentence-transformers/static-similarity-mrl-multilingual-v1` model (revision
`b68f4122911bcffcd6e1f695f2d99cd6788972d8`) under `vendor/static128-model/`, by
the Sentence Transformers authors, licensed Apache-2.0. `tokenizer.json` is the
unmodified upstream file. `table.i8` and `scales.f32` are derived artifacts, not
upstream releases: the first 128 columns of the upstream float32 embedding
table, converted row by row to symmetric int8 with a float32 scale. The
Apache-2.0 license text and the full notice accompany the files in that
directory. No endorsement by the upstream authors is implied.

## FFmpeg

Prebuilt server releases contain an audio-only FFmpeg 9.0.1 executable under
LGPL 2.1 or later, with no GPL or nonfree components enabled. FFmpeg copyright
belongs to its contributors. The complete LGPL license, source checksum and
exact configure flags accompany the executable in `server/dist/audio/`.
The unmodified corresponding `ffmpeg-9.0.1.tar.xz` source is distributed as an
asset in the same GitHub release and is also available from
https://ffmpeg.org/releases/ffmpeg-9.0.1.tar.xz. The delivered checkout contains
`tools/build-audio-runtime.ts` and `tools/audio-runtime.ts` to rebuild it.
The binary is a separate executable invoked by Pop Agent; it is not linked
into Pop Agent. Users can replace it or select another compatible executable
with `POP_AGENT_FFMPEG`.

## whisper.cpp

The Ubuntu bootstrap downloads the pinned official `whisper.cpp` command-line
runtime from the ggml-org release archive. `whisper.cpp` is distributed under
the MIT License. Copyright (c) 2023-2026 The ggml authors.

Permission is hereby granted, free of charge, to any person obtaining a copy of
this software and associated documentation files (the "Software"), to deal in
the Software without restriction, including without limitation the rights to
use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of
the Software, and to permit persons to whom the Software is furnished to do so,
subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Lucide Balloon icon

The active Pop Agent icon uses the Balloon icon from Lucide.

ISC License

Copyright (c) 2026 Lucide Icons and Contributors

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.

## Tabler P icon

The backup P icon is based on the Letter P icon from Tabler Icons.

MIT License

Copyright (c) 2020-2026 Paweł Kuna

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
