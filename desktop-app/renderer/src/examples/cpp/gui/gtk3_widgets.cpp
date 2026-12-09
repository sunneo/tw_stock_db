// GTK3 widget 範例（C++ 版，對應 llc/gui/gtk3_widgets.ll）。
// 視窗、盒子、標籤、輸入框、勾選框、按鈕、進度條；訊號：clicked、changed、toggled、destroy；計時器。
// 命令列第一個參數＝自己按幾次按鈕後離開（0＝等使用者，不自動離開）。
// 第二個參數＝自動點擊的間隔（毫秒，預設 50）：測試用，讓無頭執行能跑完。
#include <cstdio>
#include <cstdlib>
#include "../common/gtk_min.h"

static void* gLabel = nullptr;
static void* gEntry = nullptr;
static void* gCheck = nullptr;
static void* gButton = nullptr;
static void* gBar = nullptr;
static int gClicks = 0;
static int gAutoClicks = 0;     // 要自己按幾次
static int gSelfClicked = 0;
static double gFrac = 0.0;

static void on_destroy(void*, void*) { gtk_main_quit(); }

static void on_entry_changed(void*, void*) {
    gtk_label_set_text(gLabel, gtk_entry_get_text(gEntry));
}

static void on_toggled(void*, void*) {
    char buf[64];
    std::snprintf(buf, sizeof(buf), "checked: %d", gtk_toggle_button_get_active(gCheck));
    gtk_button_set_label(gButton, buf);
}

static void on_clicked(void*, void*) {
    gClicks++;
    char buf[64];
    std::snprintf(buf, sizeof(buf), "clicks=%d", gClicks);
    gtk_label_set_text(gLabel, buf);
    if (gAutoClicks > 0 && gClicks >= gAutoClicks) gtk_main_quit();
}

// 計時器：進度條慢慢增加；若設定了自動點擊，就由程式替使用者按按鈕（與 llc 版一樣的測試方式）
static int on_tick(void*) {
    gFrac += 0.01;
    if (gFrac > 1.0) gFrac = 0.0;
    gtk_progress_bar_set_fraction(gBar, gFrac);
    if (gAutoClicks > 0 && gSelfClicked < gAutoClicks) {
        gSelfClicked++;
        gtk_button_clicked(gButton);
    }
    return 1;   // 繼續呼叫
}

int main(int argc, char** argv) {
    gAutoClicks = argc >= 2 ? std::atoi(argv[1]) : 0;
    unsigned tick = argc >= 3 ? (unsigned)std::atoi(argv[2]) : 50;
    if (tick == 0) tick = 50;

    int gargc = 1;
    char* gargv_storage[1] = {argv[0]};
    char** gargv = gargv_storage;
    gtk_init(&gargc, &gargv);

    void* win = gtk_window_new(GTK_WINDOW_TOPLEVEL);
    gtk_window_set_title(win, "C++ GTK3 widgets");
    gtk_window_set_default_size(win, 360, 320);
    g_signal_connect_data(win, "destroy", reinterpret_cast<void*>(&on_destroy), nullptr, nullptr, 0);

    void* vbox = gtk_box_new(GTK_ORIENTATION_VERTICAL, 6);
    gtk_container_set_border_width(win, 8);
    gtk_container_add(win, vbox);

    gLabel = gtk_label_new("hello from C++");
    gtk_box_pack_start(vbox, gLabel, 0, 0, 0);

    gEntry = gtk_entry_new();
    gtk_entry_set_text(gEntry, "type here");
    g_signal_connect_data(gEntry, "changed", reinterpret_cast<void*>(&on_entry_changed), nullptr, nullptr, 0);
    gtk_box_pack_start(vbox, gEntry, 0, 0, 0);

    gCheck = gtk_check_button_new_with_label("enable");
    g_signal_connect_data(gCheck, "toggled", reinterpret_cast<void*>(&on_toggled), nullptr, nullptr, 0);
    gtk_box_pack_start(vbox, gCheck, 0, 0, 0);

    gButton = gtk_button_new_with_label("click");
    g_signal_connect_data(gButton, "clicked", reinterpret_cast<void*>(&on_clicked), nullptr, nullptr, 0);
    gtk_box_pack_start(vbox, gButton, 0, 0, 0);

    gBar = gtk_progress_bar_new();
    gtk_box_pack_start(vbox, gBar, 0, 0, 0);

    g_timeout_add(tick, &on_tick, nullptr);
    gtk_widget_show_all(win);
    gtk_main();

    std::printf("gtk done clicks=%d\n", gClicks);
    return 0;
}
