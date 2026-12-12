# Native image libraries

The Docker image includes the shared libvips library from the unmodified
`@img/sharp-libvips-linuxmusl-x64` npm package version `1.3.4`. The package
uses LGPL-3.0-or-later. The original [binary package][binary],
[packaging source][source] and [dependency build recipes][recipes] are
available from its upstream maintainers. The build recipes list the library
versions and their upstream source locations.

See the [component notices](sharp-libvips-notices.md),
[LGPL license](LGPL-3.0.txt), [GPL license](GPL-3.0.txt) and
[Mozilla Public License](MPL-1.1.txt). Sharp loads libvips as a shared library.
The respective licenses apply to the bundled components.

[binary]: https://registry.npmjs.org/@img/sharp-libvips-linuxmusl-x64/-/sharp-libvips-linuxmusl-x64-1.3.4.tgz
[source]: https://github.com/lovell/sharp-libvips/tree/ebb95f8add54eee8bed840e3fb587e4cbec857d7
[recipes]: https://github.com/lovell/sharp-libvips/blob/ebb95f8add54eee8bed840e3fb587e4cbec857d7/build/posix.sh

## Audiobook metadata

FireLight runs FFprobe, a command-line tool from [FFmpeg](https://ffmpeg.org/),
to read M4B audiobook metadata. The Docker image uses the unmodified Alpine
Linux packages. Alpine lists their licenses as GPL-2.0-or-later and
LGPL-2.1-or-later. The FireLight release downloads include the corresponding
FFmpeg source, license texts, Alpine build recipe, and packaging patches.
