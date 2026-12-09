#!/bin/bash
# Builds the ffmpeg and ffprobe that ship inside booth.app and the Intel zip (BOO-248).
#
#   packaging/ffmpeg/build.sh arm64|x64     → packaging/ffmpeg/out/<arch>/{ffmpeg,ffprobe,LICENSE-ffmpeg.txt}
#
# Only what Booth uses: decoding the audio formats a music library holds, MP3 and
# AIFF for stick copies, WAV play copies, and the JPEG/PNG cover art a file
# embeds, cut down to a stick's thumbnails. No --enable-gpl, so the result is
# LGPL 2.1+ (LAME is LGPL too) and a few MB rather than the ~70 MB of a
# full-featured static build. Runs once per version: a finished build is kept
# and reused until this script changes. x64 cross-builds from an Apple silicon
# Mac with the system clang; it skips x86 assembly so it doesn't need nasm.
set -euo pipefail

ARCH="${1:?usage: build.sh arm64|x64}"
case "$ARCH" in
	arm64) CLANG_ARCH=arm64; HOST=aarch64-apple-darwin ;;
	x64) CLANG_ARCH=x86_64; HOST=x86_64-apple-darwin ;;
	*) echo "build.sh: arch must be arm64 or x64" >&2; exit 1 ;;
esac

FFMPEG_VERSION=9.1
FFMPEG_SHA256=1a4d394ae63d190a526cd052eb4415c156b5c5e2df37efab41a7de0b8fde2433
LAME_VERSION=4.0
LAME_SHA256=3df5124d5ad3a98312ffd7ba6a9b36230e4f8a3e66d3ce0f425e336c32d216eb
MACOS_MIN=11.0

HERE="$(cd "$(dirname "$0")" && pwd)"
OUT="$HERE/out/$ARCH"
STAMP="$(shasum -a 256 "$HERE/build.sh" | cut -c1-16)"
if [ -x "$OUT/ffmpeg" ] && [ -x "$OUT/ffprobe" ] && [ "$(cat "$OUT/.stamp" 2>/dev/null)" = "$STAMP" ]; then
	echo "ffmpeg $FFMPEG_VERSION ($ARCH): already built in $OUT"
	exit 0
fi

WORK="$HERE/work/$ARCH"
SRC="$HERE/work/src"
rm -rf "$WORK" "$OUT" && mkdir -p "$WORK" "$SRC" "$OUT"

fetch() { # url sha256 file
	local file="$SRC/$3"
	if [ ! -f "$file" ] || [ "$(shasum -a 256 "$file" | cut -d' ' -f1)" != "$2" ]; then
		curl -fsSL -o "$file.part" "$1"
		mv "$file.part" "$file"
	fi
	if [ "$(shasum -a 256 "$file" | cut -d' ' -f1)" != "$2" ]; then
		echo "build.sh: checksum mismatch for $3" >&2
		rm -f "$file"
		exit 1
	fi
}
fetch "https://ffmpeg.org/releases/ffmpeg-$FFMPEG_VERSION.tar.xz" "$FFMPEG_SHA256" "ffmpeg-$FFMPEG_VERSION.tar.xz"
fetch "https://downloads.sourceforge.net/project/lame/lame/$LAME_VERSION/lame-$LAME_VERSION.tar.gz" "$LAME_SHA256" "lame-$LAME_VERSION.tar.gz"

JOBS="$(sysctl -n hw.ncpu)"
CC="clang -arch $CLANG_ARCH -mmacosx-version-min=$MACOS_MIN -w"
PREFIX="$WORK/prefix"

# 1. LAME, static, for MP3 stick copies.
tar -xzf "$SRC/lame-$LAME_VERSION.tar.gz" -C "$WORK"
(
	cd "$WORK/lame-$LAME_VERSION"
	./configure --host="$HOST" --prefix="$PREFIX" CC="$CC" \
		--disable-shared --enable-static --disable-frontend --disable-decoder --disable-gtktest >/dev/null
	make -j"$JOBS" >/dev/null
	make install >/dev/null
)

# 2. ffmpeg and ffprobe.
tar -xJf "$SRC/ffmpeg-$FFMPEG_VERSION.tar.xz" -C "$WORK"
list() { local IFS=,; echo "$*"; }
DECODERS=(
	mp3 mp3float mp2 mp2float aac aac_latm alac flac vorbis opus wavpack ape
	pcm_s16le pcm_s16be pcm_s24le pcm_s24be pcm_s32le pcm_s32be pcm_f32le pcm_f32be pcm_f64le pcm_f64be pcm_u8 pcm_s8
	mjpeg png bmp gif
)
ENCODERS=(libmp3lame pcm_s16le pcm_s16be pcm_f32le mjpeg)
DEMUXERS=(mp3 aac mov flac ogg wav w64 aiff wv ape matroska image2 image_jpeg_pipe image_png_pipe)
MUXERS=(mp3 aiff wav pcm_f32le md5 mjpeg null)
PARSERS=(mpegaudio aac aac_latm flac vorbis opus mjpeg png)
FILTERS=(abuffer abuffersink buffer buffersink aformat aresample anull format null scale pad)
(
	cd "$WORK/ffmpeg-$FFMPEG_VERSION"
	CROSS=()
	[ "$ARCH" = x64 ] && CROSS=(--enable-cross-compile --arch=x86_64 --target-os=darwin --disable-x86asm)
	./configure \
		--cc="$CC" --prefix="$WORK/ffmpeg-out" --pkg-config=false ${CROSS[@]+"${CROSS[@]}"} \
		--extra-cflags="-I$PREFIX/include" --extra-ldflags="-L$PREFIX/lib" \
		--disable-everything --disable-autodetect --disable-network --disable-doc --disable-debug \
		--disable-ffplay --disable-avdevice --disable-shared --enable-static \
		--enable-zlib --enable-libmp3lame \
		--enable-protocol=file,pipe \
		--enable-decoder="$(list "${DECODERS[@]}")" \
		--enable-encoder="$(list "${ENCODERS[@]}")" \
		--enable-demuxer="$(list "${DEMUXERS[@]}")" \
		--enable-muxer="$(list "${MUXERS[@]}")" \
		--enable-parser="$(list "${PARSERS[@]}")" \
		--enable-filter="$(list "${FILTERS[@]}")" \
		--extra-version=booth >/dev/null
	make -j"$JOBS" >/dev/null
	strip ffmpeg ffprobe
	cp ffmpeg ffprobe "$OUT/"
	cp COPYING.LGPLv2.1 "$WORK/COPYING.LGPLv2.1"
)

# 3. The license note that travels with the binaries.
{
	echo "Booth includes ffmpeg and ffprobe $FFMPEG_VERSION (https://ffmpeg.org), built with LAME $LAME_VERSION"
	echo "(https://lame.sourceforge.io). Both are licensed under the GNU Lesser General Public"
	echo "License, version 2.1 or later; the full text follows."
	echo
	echo "Source code, unmodified:"
	echo "  https://ffmpeg.org/releases/ffmpeg-$FFMPEG_VERSION.tar.xz (sha256 $FFMPEG_SHA256)"
	echo "  https://downloads.sourceforge.net/project/lame/lame/$LAME_VERSION/lame-$LAME_VERSION.tar.gz (sha256 $LAME_SHA256)"
	echo "Build script, with the exact configuration: packaging/ffmpeg/build.sh in"
	echo "  https://github.com/lukenewman/booth"
	echo
	cat "$WORK/COPYING.LGPLv2.1"
} >"$OUT/LICENSE-ffmpeg.txt"

echo "$STAMP" >"$OUT/.stamp"
rm -rf "$WORK"
echo "ffmpeg $FFMPEG_VERSION ($ARCH): built in $OUT ($(du -sh "$OUT" | cut -f1))"
