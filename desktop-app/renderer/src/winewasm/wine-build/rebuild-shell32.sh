#!/bin/sh
# Rebuild Wine 10.0 shell32.dll (i386) with debug path prefixes mapped to neutral names.
set -eu
REAL=$(command -v i686-w64-mingw32-gcc)
echo "real=$REAL"
mkdir -p "$HOME/wine-build/wrap"
cat > "$HOME/wine-build/wrap/i686-w64-mingw32-gcc" <<EOF
#!/bin/sh
exec $REAL -fdebug-prefix-map=$HOME/wine-build=/build -fmacro-prefix-map=$HOME/wine-build=/build "\$@"
EOF
chmod +x "$HOME/wine-build/wrap/i686-w64-mingw32-gcc"
cd "$HOME/wine-build/build32/dlls/shell32"
rm -f i386-windows/*.o
START=$(date +%s)
PATH="$HOME/wine-build/wrap:$PATH" make -j2 > "$HOME/wine-build/shell32-build.log" 2>&1
END=$(date +%s)
echo "make exit ok, $((END - START)) s"
grep -iE "error" "$HOME/wine-build/shell32-build.log" | head -5 || true
cd i386-windows
ls -l shell32.dll
sha256sum shell32.dll
echo "home-user-strings: $(strings -n 6 shell32.dll | grep -c /home/user || true)"
strings -n 6 shell32.dll | grep -E "/build/|/home/" | head -3 || true
