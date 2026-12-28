/* Jedna sonda dla wszystkich silników. Kompiluje się osobno z -DTINY (tinyasr) i -DSHERPA (Whisper Turbo, Parakeet).
 *
 *   sonda-tiny   plik|zywo LISTA MODELE_TINY [plik ze słowami podpowiedzi]
 *   sonda-sherpa plik|zywo LISTA whisper|parakeet MODELE_DESKA
 *
 * „plik”: cała wypowiedź naraz, po puszczeniu klawisza. „zywo”: dźwięk przychodzi w swoim tempie według zegara
 * umownego (czas dźwięku + zmierzony czas liczenia), więc próba nie czeka, a opóźnienia są prawdziwe.
 * Na wyjściu JSON, jedna linia na nagranie. Niczego nie odtwarza i nie otwiera mikrofonu. */
#include <mach/mach.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/resource.h>
#include <time.h>

#define RATE 16000
#define THREADS 4

static double now(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return t.tv_sec + t.tv_nsec / 1e9;
}
static double cpu(void) {
    struct rusage u;
    getrusage(RUSAGE_SELF, &u);
    return u.ru_utime.tv_sec + u.ru_stime.tv_sec + (u.ru_utime.tv_usec + u.ru_stime.tv_usec) / 1e6;
}
/* To samo, co Monitor aktywności pokazuje jako „Pamięć”. */
static double memory_mb(int peak) {
    task_vm_info_data_t info;
    mach_msg_type_number_t n = TASK_VM_INFO_COUNT;
    task_info(mach_task_self(), TASK_VM_INFO, (task_info_t)&info, &n);
    return (peak ? info.ledger_phys_footprint_peak : (int64_t)info.phys_footprint) / 1048576.0;
}
static void quoted(const char *s) {
    putchar('"');
    for (; *s; s++) {
        if (*s == '"' || *s == '\\') putchar('\\');
        if ((unsigned char)*s >= 32) putchar(*s);
    }
    putchar('"');
}
/* Pliki pisze przygotuj.py: PCM 16 bitów, mono, 16 kHz. */
static float *wav(const char *path, size_t *n) {
    FILE *f = fopen(path, "rb");
    if (!f) { perror(path); exit(1); }
    fseek(f, 0, SEEK_END);
    long size = ftell(f);
    rewind(f);
    uint8_t *b = malloc(size);
    if (fread(b, 1, size, f) != (size_t)size) exit(1);
    fclose(f);
    long i = 12;
    uint32_t len = 0;
    for (; i + 8 <= size; i += 8 + len + (len & 1)) {
        memcpy(&len, b + i + 4, 4);
        if (!memcmp(b + i, "data", 4)) break;
    }
    if (i + 8 + (long)len > size) { fprintf(stderr, "zły plik: %s\n", path); exit(1); }
    *n = len / 2;
    float *x = malloc(sizeof(float) * (*n + 1));
    for (size_t k = 0; k < *n; k++) {
        int16_t s;
        memcpy(&s, b + i + 8 + 2 * k, 2);
        x[k] = s / 32768.0f;
    }
    free(b);
    return x;
}

#ifdef TINY
#include "tinyasr.h"
static tinyasr_models *models;
static char hints[4096];
static double lag; /* zegar umowny dla sesji: tyle dodać do prawdziwego */
static double session_clock(void) { return now() + lag; }

static void start(char **a, int n) {
    char asr[1024], vad[1024], err[512];
    snprintf(asr, sizeof asr, "%s/pl-cs-sk.tzf", a[0]);
    snprintf(vad, sizeof vad, "%s/silero_vad.onnx", a[0]);
    models = tinyasr_load_file(asr, vad, err, sizeof err);
    if (!models) { fprintf(stderr, "%s\n", err); exit(1); }
    tinyasr_set_threads(models, THREADS);
    if (n > 1) {
        FILE *f = fopen(a[1], "r");
        if (!f) { perror(a[1]); exit(1); }
        hints[fread(hints, 1, sizeof hints - 1, f)] = 0;
        fclose(f);
    }
}
static void whole(const float *x, size_t n) {
    char err[512];
    tinyasr_file *f = tinyasr_file_new(models, "pl", 0, err, sizeof err);
    if (!f) { fprintf(stderr, "%s\n", err); exit(1); }
    if (*hints) tinyasr_file_set_context(f, hints, NULL, NULL, 0);
    tinyasr_file_push(f, x, n);
    tinyasr_file_finish(f);
    const char *piece;
    int first = 1;
    printf("\"kawalki\":[");
    while ((piece = tinyasr_file_next(f))) {
        printf("%s%s", first ? "" : ",", piece);
        first = 0;
    }
    printf("]");
    tinyasr_file_free(f);
}
static void live(const float *x, size_t n) {
    char err[512];
    tinyasr_session *s = tinyasr_session_new(models, "pl", session_clock, 0, 0, err, sizeof err);
    if (!s) { fprintf(stderr, "%s\n", err); exit(1); }
    if (*hints) tinyasr_session_set_context(s, hints, NULL, NULL, 0);
    double t = 0; /* kiedy silnik skończył poprzedni kawałek */
    const size_t block = 1024;
    printf("\"zdarzenia\":[");
    int first = 1;
    for (size_t i = 0; i <= n; i += block) {
        int last = i + block > n;
        size_t k = last ? n - i : block;
        double heard = (double)(i + k) / RATE, begin = heard > t ? heard : t, real = now();
        lag = begin - real;
        const char *ev = k ? tinyasr_session_push(s, x + i, k) : "[]";
        t = begin + now() - real;
        if (ev && strcmp(ev, "[]")) { printf("%s[%.4f,%s]", first ? "" : ",", t, ev); first = 0; }
        if (last) {
            real = now();
            ev = tinyasr_session_finish(s);
            t += now() - real;
            printf("%s[%.4f,%s]", first ? "" : ",", t, ev ? ev : "[]");
        }
    }
    printf("],\"po_mowie\":%.4f", t - (double)n / RATE);
    tinyasr_session_free(s);
}
#else
#include "c-api.h"
static const SherpaOnnxOfflineRecognizer *rec;

/* Te same ustawienia co `sherpa_whisper_paths` i `sherpa` w stt.rs; Whisper ma tu 4 wątki, w Desku do 8. */
static void start(char **a, int n) {
    static char p[4][1024];
    SherpaOnnxOfflineRecognizerConfig c;
    memset(&c, 0, sizeof c);
    if (n < 2) exit(2);
    c.feat_config.sample_rate = RATE;
    c.model_config.num_threads = THREADS;
    c.model_config.provider = "cpu";
    c.decoding_method = "greedy_search";
    if (!strcmp(a[0], "whisper")) {
        const char *names[3] = {"turbo-encoder.int8.onnx", "turbo-decoder.int8.onnx", "turbo-tokens.txt"};
        for (int i = 0; i < 3; i++) snprintf(p[i], 1024, "%s/sherpa-onnx-whisper-turbo/%s", a[1], names[i]);
        c.feat_config.feature_dim = 512;
        c.model_config.whisper.encoder = p[0];
        c.model_config.whisper.decoder = p[1];
        c.model_config.whisper.language = "pl";
        c.model_config.whisper.task = "transcribe";
        c.model_config.whisper.tail_paddings = 1000;
        c.model_config.tokens = p[2];
    } else {
        const char *names[4] = {"encoder.int8.onnx", "decoder.int8.onnx", "joiner.int8.onnx", "tokens.txt"};
        for (int i = 0; i < 4; i++) snprintf(p[i], 1024, "%s/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/%s", a[1], names[i]);
        c.feat_config.feature_dim = 128;
        c.model_config.transducer.encoder = p[0];
        c.model_config.transducer.decoder = p[1];
        c.model_config.transducer.joiner = p[2];
        c.model_config.tokens = p[3];
        c.model_config.model_type = "nemo_transducer";
    }
    rec = SherpaOnnxCreateOfflineRecognizer(&c);
    if (!rec) { fprintf(stderr, "nie wczytano modelu\n"); exit(1); }
}
static char text[8192];
static double decode(const float *x, size_t n) {
    size_t rest = RATE * 3 / 10; /* with_rest */
    float *y = calloc(n + rest, sizeof(float));
    memcpy(y, x, n * sizeof(float));
    double t = now();
    const SherpaOnnxOfflineStream *s = SherpaOnnxCreateOfflineStream(rec);
    SherpaOnnxAcceptWaveformOffline(s, RATE, y, (int32_t)(n + rest));
    SherpaOnnxDecodeOfflineStream(rec, s);
    const SherpaOnnxOfflineRecognizerResult *r = SherpaOnnxGetOfflineStreamResult(s);
    snprintf(text, sizeof text, "%s", r->text ? r->text : "");
    SherpaOnnxDestroyOfflineRecognizerResult(r);
    SherpaOnnxDestroyOfflineStream(s);
    t = now() - t;
    free(y);
    return t;
}
static void whole(const float *x, size_t n) {
    decode(x, n);
    printf("\"tekst\":");
    quoted(text);
}
/* Dyktowanie w Desku: co 0,55 s mowy cały początek od nowa, jedno liczenie naraz (`partial_fast`, `partial_pending`). */
static void live(const float *x, size_t n) {
    double t = 0, step = 0.55, end = (double)n / RATE, onset = 0;
    for (size_t i = 0; i < n; i++) if (fabsf(x[i]) > 0.05f) { onset = (double)i / RATE; break; }
    printf("\"zdarzenia\":[");
    for (double at = onset + step; at < end; at += step) {
        if (at < t) continue; /* poprzednie jeszcze trwa: ten kawałek przepada */
        t = at + decode(x, (size_t)(at * RATE));
        printf("[%.4f,", t);
        quoted(text);
        printf("],");
    }
    t = (end > t ? end : t) + decode(x, n); /* ostatnie zdanie czeka, aż skończy się liczony początek */
    printf("[%.4f,", t);
    quoted(text);
    printf("]],\"po_mowie\":%.4f", t - end);
}
#endif

int main(int argc, char **argv) {
    if (argc < 4) return 2;
    int is_live = !strcmp(argv[1], "zywo");
    FILE *list = fopen(argv[2], "r");
    if (!list) { perror(argv[2]); return 1; }
    double t = now(), c = cpu();
    start(argv + 3, argc - 3);
    printf("{\"start_s\":%.3f,\"start_cpu\":%.3f,\"pamiec_mb\":%.0f}\n", now() - t, cpu() - c, memory_mb(0));
    char path[1024];
    size_t n;
    /* Pierwsze liczenie rozgrzewa silnik i nie wchodzi do pomiaru; jego czas podany osobno. */
    int warm = 0;
    while (fgets(path, sizeof path, list)) {
        path[strcspn(path, "\n")] = 0;
        float *x = wav(path, &n);
        for (int again = !warm; again >= 0; again--) {
            printf("{\"plik\":");
            quoted(path);
            printf(",%s", again ? "\"rozgrzewka\":true," : "");
            t = now(), c = cpu();
            is_live ? live(x, n) : whole(x, n);
            printf(",\"sek\":%.3f,\"czas\":%.4f,\"cpu\":%.4f}\n", (double)n / RATE, now() - t, cpu() - c);
        }
        warm = 1;
        free(x);
        fflush(stdout);
    }
    printf("{\"szczyt_mb\":%.0f,\"pamiec_mb\":%.0f}\n", memory_mb(1), memory_mb(0));
    return 0;
}
