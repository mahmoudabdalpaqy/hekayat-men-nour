#!/usr/bin/env bash
# Put the two known Egyptian pronunciation defects right, in the engine's own dictionary.
#
# The patched espeak front end maps ق to ʔ everywhere (dictsource/arz_rules, group ق), and reads
# the 3rd-person ـه as /u/ instead of Cairene /o/. Neither can be fixed from outside: the model
# takes phonemes, and a phoneme passed through the front end is stripped. The lever is a word
# entry in dictsource/arz_list plus a recompile - data only, ~6 s, the checkpoint is untouched.
#
#   bash apply_arz_dict.sh [model-dir]
# Idempotent: it appends the block once and recompiles.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
DIR="${1:-$HERE/models/tiny-voca-neural}"
LIST="$DIR/espeak-arz/dictsource/arz_list"
PATCH="$HERE/arz_dict_patch.txt"
[ -f "$LIST" ] || { echo "no dictionary at $LIST - run setup_egy_voice.sh first" >&2; exit 2; }
[ -f "$PATCH" ] || { echo "missing $PATCH" >&2; exit 2; }
if grep -q "hekayat episode overrides" "$LIST"; then
  echo "dictionary patch already applied"
else
  cp "$LIST" "$LIST.before-hekayat"
  printf '\n' >> "$LIST"
  cat "$PATCH" >> "$LIST"
  echo "appended $(grep -c . "$PATCH") lines to $LIST (backup: $LIST.before-hekayat)"
fi
BUILD="$DIR/espeak-arz/build"
[ -x "$BUILD/src/espeak-ng" ] || { echo "espeak-ng not built at $BUILD" >&2; exit 2; }
( cd "$DIR/espeak-arz/dictsource" && ESPEAK_DATA_PATH="$BUILD" "$BUILD/src/espeak-ng" --compile=arz )
echo "recompiled arz dictionary"
