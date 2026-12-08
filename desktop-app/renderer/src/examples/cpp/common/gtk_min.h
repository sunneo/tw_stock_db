// 最小的 GTK3 宣告（不需要 GTK 標頭）。只包含 llvm_host.js 實作的函式。
// 回呼函式指標在 wasm 裡就是函式表索引；用 reinterpret_cast<void*>(&fn) 傳給 g_signal_connect_data／g_timeout_add。
#ifndef FA_GTK_MIN_H
#define FA_GTK_MIN_H
#include <cstdint>

extern "C" {
void gtk_init(int* argc, char*** argv);
void gtk_main(void);
void gtk_main_quit(void);
void* gtk_window_new(int type);
void gtk_window_set_title(void* w, const char* title);
void gtk_window_set_default_size(void* w, int width, int height);
void gtk_container_add(void* c, void* child);
void gtk_container_set_border_width(void* c, unsigned width);
void gtk_widget_show_all(void* w);
void gtk_widget_show(void* w);
void gtk_widget_destroy(void* w);
void gtk_widget_set_sensitive(void* w, int sensitive);
void* gtk_box_new(int orientation, int spacing);
void gtk_box_pack_start(void* box, void* child, int expand, int fill, unsigned padding);
void gtk_box_pack_end(void* box, void* child, int expand, int fill, unsigned padding);
void* gtk_label_new(const char* text);
void gtk_label_set_text(void* label, const char* text);
const char* gtk_label_get_text(void* label);
void* gtk_entry_new(void);
void gtk_entry_set_text(void* entry, const char* text);
const char* gtk_entry_get_text(void* entry);
void* gtk_button_new_with_label(const char* label);
void gtk_button_set_label(void* b, const char* label);
void gtk_button_clicked(void* b);
void* gtk_check_button_new_with_label(const char* label);
int gtk_toggle_button_get_active(void* b);
void gtk_toggle_button_set_active(void* b, int active);
void* gtk_progress_bar_new(void);
void gtk_progress_bar_set_fraction(void* p, double fraction);
int g_signal_connect_data(void* obj, const char* signal, void* cb, void* data, void* destroy, int flags);
unsigned g_timeout_add(unsigned interval_ms, int (*fn)(void*), void* data);
}

#define GTK_WINDOW_TOPLEVEL 0
#define GTK_ORIENTATION_HORIZONTAL 0
#define GTK_ORIENTATION_VERTICAL 1
#endif
