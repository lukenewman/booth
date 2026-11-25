#!/bin/bash
# Parses a stick-shaped folder with rekordcrate and crate-digger's Kaitai spec,
# the two independent readers the CDJ export is checked against.
#   scripts/cdj-validate.sh <stick-root>
# Setup (once): cargo install --git https://github.com/Holzhaus/rekordcrate --locked; Kaitai specs compiled to
# Python under ~/.booth-tools/crate-digger (see docs/CONTEXT.md, "CDJ USB export").
set -uo pipefail
ROOT="$1"
KS=~/.booth-tools/crate-digger
RC=$(command -v rekordcrate || echo ~/.cargo/bin/rekordcrate)
fail=0
count=0
check_py() { # $1 module, $2 constructor args after the stream, $3 file
  "$KS/venv/bin/python" -I -c "import sys; sys.path.insert(0, '$KS'); import $1 as m; from kaitaistruct import KaitaiStream; c = [v for k, v in vars(m).items() if k.startswith('Rekordbox')][0]; c($2KaitaiStream(open(sys.argv[1], 'rb')))" "$3" 2> /dev/null \
    || { echo "kaitai FAIL: $3"; fail=1; }
}
for pdb in "$ROOT"/PIONEER/rekordbox/export.pdb; do
  [ -f "$pdb" ] || continue
  "$RC" dump-pdb "$pdb" > /dev/null 2>&1 || { echo "rekordcrate FAIL: $pdb"; fail=1; }
  check_py rekordbox_pdb "False, " "$pdb"
  count=$((count + 1))
done
while IFS= read -r -d '' f; do
  "$RC" dump-anlz "$f" > /dev/null 2>&1 || { echo "rekordcrate FAIL: $f"; fail=1; }
  check_py rekordbox_anlz "" "$f"
  count=$((count + 1))
done < <(find "$ROOT/PIONEER/USBANLZ" -type f \( -name '*.DAT' -o -name '*.EXT' \) -print0 2>/dev/null)
[ $count = 0 ] && { echo "no stick files under $ROOT"; exit 1; }
[ $fail = 0 ] && echo "all $count files parse"
exit $fail
