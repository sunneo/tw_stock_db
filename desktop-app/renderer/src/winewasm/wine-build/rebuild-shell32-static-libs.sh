#!/bin/sh
# The static libs linked into shell32 (libuuid.a, libwinecrt0.a) were built before the prefix-map
# wrapper existed; rebuild them through the wrapper, then relink shell32.
set -eu
export PATH="$HOME/wine-build/wrap:$PATH"
cd "$HOME/wine-build/build32"
rm -f libs/uuid/i386-windows/*.o libs/uuid/i386-windows/*.a dlls/winecrt0/i386-windows/*.o dlls/winecrt0/i386-windows/*.a
make -j2 libs/uuid/i386-windows/libuuid.a dlls/winecrt0/i386-windows/libwinecrt0.a > "$HOME/wine-build/static-libs.log" 2>&1
echo "static libs ok"
rm -f dlls/shell32/i386-windows/shell32.dll
make -j2 dlls/shell32/i386-windows/shell32.dll >> "$HOME/wine-build/static-libs.log" 2>&1 || make -j2 -C dlls/shell32 >> "$HOME/wine-build/static-libs.log" 2>&1
cd dlls/shell32/i386-windows
ls -l shell32.dll
sha256sum shell32.dll
echo "home-user-strings: $(strings -n 6 shell32.dll | grep -c /home/user || true)"
echo "build32 strings: $(strings -n 6 shell32.dll | grep -c 'build32' || true)"
strings -n 6 shell32.dll | grep -E "/home/user|build32" | sort | uniq -c | head -5 || true
