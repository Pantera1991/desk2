// C ABI of libdesk_iroh.a (see src/lib.rs). All calls block; call off the UI thread.
// Strings returned must be released with desk_iroh_free_string.
#ifndef DESK_IROH_H
#define DESK_IROH_H
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#ifdef __cplusplus
extern "C" {
#endif
typedef struct DeskIrohClient DeskIrohClient;
typedef struct DeskIrohAudio DeskIrohAudio;
#ifdef __ANDROID__
// Once in a process, before desk_iroh_connect. Without it iroh panics and the app ends.
void desk_iroh_android_init(void *java_vm, void *application_context);
#endif
char *desk_iroh_generate_key(void);
char *desk_iroh_public_id(const char *secret_hex, char **err);
DeskIrohClient *desk_iroh_connect(const char *secret_hex, const char *node, const char *relay, const char *addrs, char **err);
char *desk_iroh_request(DeskIrohClient *client, const char *json, char **err);
// Full-duplex binary call audio stream over the existing encrypted desk/1 connection.
DeskIrohAudio *desk_iroh_audio_open(DeskIrohClient *client, const char *call_id, char **err);
bool desk_iroh_audio_send(DeskIrohAudio *audio, uint8_t tag, const uint8_t *data, size_t len, char **err);
// Reads one binary frame: returns payload length (>= 0), -1 on EOF, -2 on error.
int32_t desk_iroh_audio_recv(DeskIrohAudio *audio, uint8_t *out_tag, uint8_t *out_buf, size_t max_len, char **err);
void desk_iroh_audio_close(DeskIrohAudio *audio);
// Hangs up until the next request, which dials again. False when a request is on its way.
bool desk_iroh_sleep(DeskIrohClient *client);
void desk_iroh_close(DeskIrohClient *client);
// Wake-on-LAN for `mac`, to comma-separated IPv4 addresses. Needs no client.
bool desk_iroh_wake(const char *mac, const char *targets, char **err);
void desk_iroh_free_string(char *s);
#ifdef __cplusplus
}
#endif
#endif
