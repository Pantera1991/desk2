# Komendy na głównym wątku Rusta

Stan: 28.12.2026, gałąź `wf/noc-2812/plynne-pisanie`, po zmianie. Ścieżki są względem `apps/desktop/src-tauri/src`.

Zwykła komenda (`#[tauri::command] fn`) działa na głównym wątku aplikacji. Dopóki nie skończy, okno nie przyjmuje klawiszy, kliknięć ani przesuwania. Komenda z `#[tauri::command(async)]` działa poza nim. W 2.0.20 zwykłych było 200, teraz 159.

## Co mogło zatrzymywać okno

1. **Mutex trzymany podczas wolnej pracy.** `thermal::Guard::tick` trzyma `inner` przez cały odczyt: lista procesów, spowalnianie, podprocesy wentylatorów. `thermal_status` prosi o ten sam mutex co 3 s. To samo, w mniejszej skali, robią zapisy botów (`with_store`) i serwera MCP (`save_state`).
2. **Dysk przy zmianie rozmowy.** `claude_discover_all` na tym Macu to co najmniej 45 ms z rozgrzaną pamięcią dysku (pomiar skryptem o podobnej pracy, nie samej komendy). Czyta też foldery z `/Volumes/agents` (50 z 225 folderów rozmów), a ten dysk potrafi się budzić kilka sekund.
3. **Podprocesy.** tmux ok. 9 ms, `pmset` ok. 10 ms, git 16–29 ms, gdy Mac jest wolny. Pod obciążeniem dłużej.

To przyczyny znalezione w kodzie i zmierzone osobno. Żadnego zacięcia nie złapano jeszcze w działającym Desku: do tego służy czujnik niżej.

## Przeniesione z głównego wątku (41)

| Komenda | Miejsce | Co robi | Kiedy woła ją front | Ryzyko przed zmianą |
|---|---|---|---|---|
| `thermal_status` | `lib.rs:2578` | mutex strażnika temperatury; wątek w tle trzyma go podczas odczytu procesów, spowalniania i podprocesów wentylatorów | cyklicznie co 3 s (pasek stanu) | wysokie |
| `claude_discover_all` | `lib.rs:2017` | skan katalogu domowego (3 poziomy), nagłówki rozmów Claude, konfiguracje i `.git` projektów, także na dysku zewnętrznym | przy zmianie rozmowy, gdy dane mają ponad 60 s | wysokie |
| `mirror_open` | `mirror.rs:974` | podproces tmux | przy otwarciu czatu sesji | wysokie |
| `save_layout` | `lib.rs:3242` | odczyt i zapis układu, `tmux source-file` po zmianie menu | zmiana układu, ukrycie sesji, Opcje | wysokie |
| `cloud_status` | `lib.rs:2613` | `canonicalize` każdego projektu, także na dysku zewnętrznym, pod mutexem | lista sesji, Opcje; dane starsze niż 10 s | wysokie |
| `mcp_plan` | `lib.rs:4709` | plik planu, a z filtrem `canonicalize` folderów projektów | cyklicznie co 15 s (Start) | średnie |
| `automations_list` | `lib.rs:2940` | mutex botów, trzymany podczas zapisu na dysk | cyklicznie co 30 s (Start), Sesje, Boty | średnie |
| `automations_runs` | `lib.rs:3091` | ten sam mutex | ekran bota | średnie |
| `servers_load` | `lib.rs:3741` | `servers.json` albo konfiguracja SSH | cyklicznie co 60 s (pasek stanu) | średnie |
| `account_usage_history` | `lib.rs:2835` | plik do 32 MB, odczyt i sortowanie | cyklicznie co 60 s (Start, Konta) | średnie |
| `cloudflared_status` | `lib.rs:1418` | szukanie programu na dysku, mutex tunelu | cyklicznie co 5 s (Zdalnie) | średnie |
| `mcp_status` | `lib.rs:4675` | mutex serwera MCP, trzymany podczas zapisu stanu | cyklicznie co 5 s (Opcje) | średnie |
| `mcp_action_log` | `lib.rs:4704` | ten sam mutex | Automatyzacje, Opcje | średnie |
| `mcp_pending_approvals` | `lib.rs:4680` | ten sam mutex | powiadomienia | średnie |
| `api_bots_snapshot` | `api_bots/commands.rs:23` | pliki kont i botów API | cyklicznie co 10 s (panel botów API), także przy limicie konta | średnie |
| `list_agents` | `lib.rs:2036` | wszystkie foldery z PATH dla każdego agenta | powrót do okna (fokus), Konta, nowa sesja | średnie |
| `tmux_available` | `lib.rs:223` | szukanie i pierwsze uruchomienie tmux pod blokadą zapisu | fokus i cyklicznie, tylko gdy tmux brakuje | średnie |
| `coffee_status` | `lib.rs:3555` | podproces `pmset -g` (zmierzone 9–11 ms) | start, skrót, Opcje | średnie |
| `session_limit` | `lib.rs:4046` | lista sesji z tmux i zapis rozmowy | koniec pracy sesji, zmiana konta | średnie |
| `chat_shared_mcp` | `chat/connectors.rs:27` | pliki konfiguracji MCP | przy zmianie rozmowy (agenci ACP) | średnie |
| `accounts_list` | `lib.rs:2699` | pliki kont | start, wybór modelu, Konta | średnie |
| `git_branches` | `lib.rs:3511` | podproces git w folderze projektu (zmierzone 16–29 ms, dysk obudzony) | menu gałęzi, Przegląd | wysokie |
| `run_targets` | `lib.rs:3506` | pliki projektu | okno uruchamiania | średnie |
| `read_text` | `lib.rs:2427` | plik projektu | otwarcie pliku | wysokie |
| `write_text` | `lib.rs:2432` | odczyt i zapis pliku projektu | zapis pliku | wysokie |
| `create_project` | `lib.rs:2041` | foldery i `git init` | nowy projekt | średnie |
| `mirror_interrupt` | `mirror.rs:1346` | podproces tmux | Escape i Stop w czacie sesji | średnie |
| `mirror_answer` | `mirror.rs:1372` | kilka wywołań tmux i odczyt ekranu | zgoda w czacie sesji | średnie |
| `agent_calls_status` | `agent_calls/runtime.rs:157` | lista sesji z tmux; mutex połączeń brany teraz dopiero po niej | ustawienia połączeń | średnie |
| `onboarding_status` | `lib.rs:251` | kilka plików i lista agentów | start, Pierwsze kroki | średnie |
| `temp_chat_close` | `chat_mcp.rs:302` | usunięcie folderu rozmowy tymczasowej | zamknięcie rozmowy tymczasowej | średnie |
| `transcription_list` | `voice/transcription.rs:2198` | odczyt każdej zapisanej transkrypcji | panel transkrypcji, szukanie w nim | średnie |
| `transcription_get` | `voice/transcription.rs:2215` | plik transkrypcji | otwarcie transkrypcji | niskie |
| `thermal_resume` | `lib.rs:2654` | ten sam mutex co `thermal_status` | przycisk Wznów | średnie |
| `reveal_path` | `lib.rs:3467` | `exists()` na ścieżce projektu, podproces `open` | klik | średnie |
| `open_file` | `lib.rs:3487` | jak wyżej, edytor | klik | średnie |
| `open_folder_in_editor` | `lib.rs:3477` | jak wyżej | klik | średnie |
| `open_in_terminal` | `lib.rs:3472` | jak wyżej | klik | średnie |
| `file_panel_external` | `lib.rs:3390` | ścieżka i odczyt pliku, podproces | klik w panelu plików | średnie |
| `open_external` | `lib.rs:2897` | szukanie przeglądarki, podproces | klik w link | średnie |
| `browser_name` | `lib.rs:3434` | szukanie przeglądarki na dysku | ustawienia linków | niskie |

Kolejność i bezpieczeństwo:

- `save_layout`: front wysyła następny zapis dopiero po poprzednim (`pendingLayoutSave`). Straż Esc Esc (`computer::layout_changed`) wraca na główny wątek przez `run_on_main_thread`. `layout::save` ma mutex, bo wszystkie zapisy dzielą jeden plik tymczasowy.
- `write_text`: edytory nie zaczynają drugiego zapisu tego samego pliku, dopóki trwa pierwszy.
- `mirror_open` i `mirror_close`: front ustawia je w kolejce dla każdej rozmowy (`src/lib/mirrorOrder.ts`). Bez tego szybkie zamknięcie mogłoby wyprzedzić otwarcie i zostawić wątek, który dalej śledzi terminal. Wysyłanie czeka na koniec otwierania.
- `mirror_answer`: zgoda jest zużywana pod mutexem, więc dwa kliknięcia dają jedną odpowiedź.
- Pozostałe tylko czytają, otwierają inny program albo zmieniają jedną rzecz, na którą front czeka.

## Zostawione świadomie

| Komenda | Miejsce | Co robi | Kiedy | Dlaczego zostaje |
|---|---|---|---|---|
| `autocorrect` | `autocorrect.rs:5` | sprawdzanie pisowni AppKit, musi być na głównym wątku; do 21 ms na kawałek słowa | przy pisaniu | rzadziej pytane; Enter czeka na odpowiedź do 150 ms |
| `bootstrap` | `lib.rs:228` | tmux, układ, `id -F` | raz przy starcie | jedno wywołanie; zostaje, bo inaczej mógłby odczytać układ sprzed zapisu |
| `chat_dir` | `lib.rs:2869` | kilka małych operacji w folderze Deska na dysku systemowym | raz na uruchomienie | bez podprocesu i dysku zewnętrznego |
| `temp_chat_create` | `chat_mcp.rs:283` | jak wyżej | nowa rozmowa tymczasowa | jak wyżej |
| `temp_chat_list` | `chat_mcp.rs:307` | jak wyżej | start | jak wyżej |
| `remote_devices` | `lib.rs:1234` | mutex zdalnego dostępu | cyklicznie co 5 s (Zdalnie) | nie znalazłem wolnej pracy pod tym mutexem; czujnik to pokaże |
| `computer_status` | `computer/tauri_bridge.rs:178` | ustawia straż Esc Esc (AppKit) | Opcje | musi być na głównym wątku |
| `pty_resize` | `lib.rs:3175` | mutex terminali i `ioctl` | zmiana rozmiaru | zapis do terminala zwalnia mutex wcześniej; kolejność rozmiarów ma znaczenie |
| `pty_close` | `lib.rs:3180` | mutex terminali | zamknięcie terminala | kończenie procesu ma już własny wątek |
| `mirror_close` | `mirror.rs:1110` | krótki mutex | zamknięcie czatu sesji | szybkie; front ustawia je w kolejce za `mirror_open` |
| `voice_live_start` | `voice/live.rs:1994` | głos | start rozmowy na żywo | kolejność start/stop ma znaczenie; nie sprawdzone do końca |
| `voice_start` | `voice/mod.rs:545` | mikrofon | start dyktowania | jak wyżej |
| `voice_speak` | `voice/tts.rs:2341` | mowa | czytanie na głos | jak wyżej |
| `skills_mcp_sync` | `lib.rs:2821` | zapis konfiguracji kont | przycisk w Skillach | rzadkie, zapisuje wiele plików |
| `account_add` | `lib.rs:2745` | zapis konta i instalacja skilli | dodanie konta | rzadkie, zapis |
| `account_remove` | `lib.rs:2786` | zapis kont | usunięcie konta | rzadkie, zapis |
| `servers_scan_ssh` | `lib.rs:3746` | konfiguracja SSH | przycisk | rzadkie |
| `servers_map_result` | `lib.rs:3784` | plik wyniku | ekran Serwery w trakcie mapowania | mały plik na dysku systemowym, zapisuje |
| `open_camera_settings` | `gesture_environment.rs:54` | podproces `open` | klik w ustawieniach | rzadkie |
| `computer_permission_settings` | `computer/tauri_bridge.rs:282` | podproces `open` | klik w ustawieniach | rzadkie |
| `open_notification_settings` | `mac_notices.rs:246` | podproces `open` | klik w ustawieniach | rzadkie |

## Pozostałe (138)

Przejrzane skrótowo (początek treści i miejsca wywołania). Nie znalazłem w nich naraz wolnej pracy i częstego wołania: to krótkie odczyty pamięci, okna i AppKit, albo rzadkie zapisy po kliknięciu. Jeśli któraś zatrzyma okno, czujnik poda jej nazwę.

- `agent_browser/login.rs`: `browser_login_end`:318
- `agent_calls/runtime.rs`: `agent_calls_save`:212, `agent_call_finish`:357, `agent_call_answer`:482, `agent_call_end`:1031
- `agent_calls/talk.rs`: `agent_call_mute`:49
- `agents.rs`: `agent_cli_command`:1034
- `api_bots/commands.rs`: `api_bots_save`:37, `api_bots_add_key`:75, `api_bots_web_settings`:108, `api_bots_web_complete`:135, `api_bots_web_open`:163
- `apns.rs`: `apns_status`:373, `apns_configure`:379, `apns_remove`:388
- `bot_calls.rs`: `bot_call_check_ring`:157, `bot_call_live`:442, `bot_call_progress`:464
- `browser_extensions.rs`: `browser_extension_open`:664
- `chat_mcp.rs`: `temp_chat_keep`:290, `handoff_for_session_cmd`:312
- `computer/tauri_bridge.rs`: `computer_permissions`:183, `computer_answer`:187, `computer_pause`:253, `computer_resume`:258
- `freefall.rs`: `show_desk`:168, `freefall_order`:304, `freefall_view`:319, `freefall_fit`:331, `freefall_orders`:345, `freefall_show`:351, `freefall_marks`:402, `freefall_open`:407, `freefall_close`:412, `freefall_shortcut`:419
- `gesture_environment.rs`: `gesture_environment`:48
- `guardian/mod.rs`: `guardian_model_download`:1173, `guardian_model_cancel`:1183, `guardian_model_remove`:1191, `guardian_events`:1201
- `lib.rs`: `changelog_text`:218, `onboarding_mark_shown`:257, `onboarding_save`:263, `onboarding_import_legacy`:270, `full_disk_access`:276, `call_pending_dismiss`:1195, `remote_revoke`:1239, `remote_set_terminal_access`:1244, `remote_set_rights`:1254, `remote_settings`:1265, `cloudflared_start`:1423, `cloudflared_stop`:1428, `cancel_system_quit`:1483, `system_quit_dialog_shown`:1489, `quit_desk`:1508, `prompt_ai_vpn`:2006, `set_prompt_ai_vpn`:2012, `restore_discard`:2351, `preview_visible`:2417, `preview_close`:2422, `files_unsaved`:2440, `preview_nav`:2449, `routing_get`:2469, `routing_save`:2473, `work_power`:2598, `cloud_rules`:2618, `cloud_consent`:2628, `cloud_runs`:2642, `account_rename`:2780, `account_set_default`:2796, `dropdown_apply`:2911, `dropdown_leave`:2920, `automations_create`:2956, `automations_update`:2966, `automations_delete`:2977, `automations_pause`:3021, `automations_run_now`:3033, `automations_wake`:3055, `automations_look`:3077, `automations_memory`:3096, `automations_save_memory`:3106, `automations_webhook`:3117, `automations_workspace`:3127, `automations_channels`:3137, `automations_templates`:3165, `is_locked`:3170, `call_voice_timings`:3237, `file_panel_close`:3408, `dropped_paths`:3456, `pasted_paths`:3461, `lens_try`:3516, `docker_logs_stop`:3672, `docker_set_agent_access`:3685, `servers_activity`:3703, `servers_save`:3753, `servers_map_prompt`:3763, `manager_chats`:4665, `mcp_answer_approval`:4692
- `native_browser.rs`: `native_select_all`:2054, `native_browser_state`:2062, `native_browser_activate_tab`:2090, `native_browser_follow_tab`:2110, `native_browser_close_tab`:2116, `native_browser_action`:2180
- `phone_window.rs`: `phone_answer`:69
- `screen/guard.rs`: `live_guard`:200
- `screen/mod.rs`: `screen_permissions`:125, `screen_dictate_insert`:407, `screen_activity`:426
- `stage.rs`: `native_place`:191
- `voice/live.rs`: `voice_engine_status`:1966, `voice_engine_set`:1971, `voice_engine_set_key`:1980, `voice_engine_clear_key`:1987, `voice_live_stop`:2081, `voice_live_text`:2096
- `voice/mod.rs`: `voice_stop`:568
- `voice/model.rs`: `voice_model_download`:665, `voice_model_cancel`:858
- `voice/shortcuts.rs`: `voice_shortcut`:175, `voice_set_shortcut`:180
- `voice/stt.rs`: `voice_retry_last`:1779
- `voice/transcription.rs`: `transcription_status`:2115, `transcription_settings`:2124, `transcription_set_settings`:2133, `transcription_accept_privacy`:2151, `transcription_start`:2168, `transcription_pause`:2180, `transcription_resume`:2185, `transcription_rename_speaker`:2227, `transcription_update_title`:2265, `transcription_set_task_status`:2285, `transcription_save_to_project`:2364, `transcription_append_note`:2385, `transcription_create_plan_task`:2408, `transcription_delete`:2483
- `voice/tts.rs`: `voice_tts_retry`:1890, `voice_speak_stop`:2355

## Czujnik zacięć

Plik `stalls.jsonl` w folderze danych Deska (`~/Library/Application Support/desk`), najwyżej ok. 256 KB, starsza połowa odpada. Wspólnego dziennika w Desku nie było. Nic nie wychodzi z komputera i nie ma tam treści: tylko czas, długość, nazwa komendy i rodzaj zdarzenia.

| `place` | Co znaczy | Jak mierzone |
|---|---|---|
| `command` | ta komenda trzymała główny wątek ponad 250 ms | czas każdej komendy, dokładnie |
| `main` | główny wątek nie odpowiadał | pytanie co 2 s; krótkie zacięcie może wypaść między pytaniami, a długość bywa zaniżona |
| `window` | okno czekało na klawisz lub klik (`event`), albo jego zegar się spóźnił (`tick`) | Event Timing przeglądarki, gdy jest, i zegar co 1 s |

`command` przy `main` i `window` to ostatnia komenda, a nie zawsze przyczyna.
