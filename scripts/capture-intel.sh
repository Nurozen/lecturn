#!/usr/bin/env bash
# Capture-only (not for merge): lets the app build for the simulator of an Intel Mac. libghostty is delivered without
# that slice, so the terminal gets an empty stand-in there. No captured scene opens a terminal. The same on both sides.
set -euo pipefail
[ "$(uname -m)" = x86_64 ] || { echo "INTEL not needed on $(uname -m)"; exit 0; }
work=$(mktemp -d)
cat > "$work/stub.c" <<'C'
#include "ghostty.h"
int ghostty_init(uintptr_t a, char** b) { return GHOSTTY_SUCCESS; }
void ghostty_app_free(ghostty_app_t a) {}
void ghostty_app_keyboard_changed(ghostty_app_t a) {}
ghostty_app_t ghostty_app_new(const ghostty_runtime_config_s* a, ghostty_config_t b) { return NULL; }
void ghostty_app_set_color_scheme(ghostty_app_t a, ghostty_color_scheme_e b) {}
void ghostty_app_tick(ghostty_app_t a) {}
void ghostty_config_finalize(ghostty_config_t a) {}
void ghostty_config_free(ghostty_config_t a) {}
void ghostty_config_load_file(ghostty_config_t a, const char* b) {}
ghostty_config_t ghostty_config_new() { return NULL; }
ghostty_surface_config_s ghostty_surface_config_new() { ghostty_surface_config_s s = {0}; return s; }
void ghostty_surface_draw(ghostty_surface_t a) {}
void ghostty_surface_feed_data(ghostty_surface_t a, const uint8_t* b, size_t c) {}
void ghostty_surface_free(ghostty_surface_t a) {}
void ghostty_surface_free_text(ghostty_surface_t a, ghostty_text_s* b) {}
void ghostty_surface_mouse_pos(ghostty_surface_t a, double b, double c, ghostty_input_mods_e d) {}
void ghostty_surface_mouse_scroll(ghostty_surface_t a, double b, double c, ghostty_input_scroll_mods_t d) {}
ghostty_surface_t ghostty_surface_new(ghostty_app_t a, const ghostty_surface_config_s* b) { return NULL; }
bool ghostty_surface_read_text(ghostty_surface_t a, ghostty_selection_s b, ghostty_text_s* c) { return false; }
void ghostty_surface_refresh(ghostty_surface_t a) {}
void ghostty_surface_set_color_scheme(ghostty_surface_t a, ghostty_color_scheme_e b) {}
void ghostty_surface_set_content_scale(ghostty_surface_t a, double b, double c) {}
void ghostty_surface_set_occlusion(ghostty_surface_t a, bool b) {}
void ghostty_surface_set_size(ghostty_surface_t a, uint32_t b, uint32_t c) {}
void ghostty_surface_set_write_callback(ghostty_surface_t a, ghostty_surface_write_fn b, void* c) {}
ghostty_surface_size_s ghostty_surface_size(ghostty_surface_t a) { ghostty_surface_size_s s = {0}; return s; }
void ghostty_surface_update_config(ghostty_surface_t a, ghostty_config_t b) {}
C
# The app's copy under node_modules is the one that is linked; Expo also looks into apps/mobile/modules.
for module in "$(cd apps/mobile/node_modules/@lecturn/mobile-terminal-native && pwd -P)" "$PWD/apps/mobile/modules/lecturn-terminal"; do
  kit="$module/Vendor/libghostty/GhosttyKit.xcframework"; slice="$kit/ios-arm64-simulator"
  xcrun -sdk iphonesimulator clang -target x86_64-apple-ios16.1-simulator -I "$slice/Headers" -c "$work/stub.c" -o "$work/stub.o"
  rm -f "$work/libghostty-fat.a"; xcrun -sdk iphonesimulator libtool -static -o "$work/libghostty-fat.a" "$work/stub.o"
  rm -f "$slice/libghostty-fat.a"; cp "$work/libghostty-fat.a" "$slice/libghostty-fat.a"
  # A new file each time: node_modules may share its files with the package store.
  cp "$kit/Info.plist" "$work/Info.plist"
  [ "$(/usr/libexec/PlistBuddy -c 'Print :AvailableLibraries:1:LibraryIdentifier' "$work/Info.plist")" = ios-arm64-simulator ]
  /usr/libexec/PlistBuddy -c 'Set :AvailableLibraries:1:SupportedArchitectures:0 x86_64' "$work/Info.plist"
  rm -f "$kit/Info.plist"; cp "$work/Info.plist" "$kit/Info.plist"
  grep -v EXCLUDED_ARCHS "$module/LecturnTerminalNative.podspec" > "$work/podspec"
  rm -f "$module/LecturnTerminalNative.podspec"; cp "$work/podspec" "$module/LecturnTerminalNative.podspec"
  echo "INTEL stand-in for libghostty in $module: $(lipo -info "$slice/libghostty-fat.a")"
done
