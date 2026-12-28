// Bounded loopback server adapter for the pinned upstream ZONOS3-Mini GGUF engine.
// Models are local verified files. No downloads, no microphone access, no voice cloning.
// Exits automatically when stdin closes (parent process exit/crash on macOS, Linux, and Windows).
#include "desk-zonos3-licenses.h"
#include "httplib.h"
#include "server-embed.h"

#include <atomic>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <iostream>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>

#if defined(__APPLE__) && (defined(__arm64__) || defined(__aarch64__))
#define DESK_ZONOS3_BACKEND "Metal"
#define DESK_ZONOS3_DEFAULT_GPU true
#else
#define DESK_ZONOS3_BACKEND "CPU"
#define DESK_ZONOS3_DEFAULT_GPU false
#endif

namespace {

struct Options {
    bool serve = false;
    bool use_gpu = DESK_ZONOS3_DEFAULT_GPU;
    int threads = 4;
    std::filesystem::path model_dir;
    std::filesystem::path voices_dir;
    std::filesystem::path laci_pl;
};

Options parse_args(int argc, char **argv) {
    Options out;
    for (int i = 1; i < argc; ++i) {
        const std::string key = argv[i];
        if (key == "--serve") { out.serve = true; continue; }
        if (key == "--cpu") { out.use_gpu = false; continue; }
        if (key == "--gpu") { out.use_gpu = true; continue; }
        if (i + 1 >= argc) throw std::runtime_error("Brak wartości argumentu: " + key);
        const std::string value = argv[++i];
        if (key == "--model-dir") out.model_dir = value;
        else if (key == "--voices-dir") out.voices_dir = value;
        else if (key == "--laci-pl") out.laci_pl = value;
        else if (key == "--threads") {
            const int n = std::atoi(value.c_str());
            if (n < 1 || n > 16) throw std::runtime_error("Nieprawidłowa liczba wątków (1..16)");
            out.threads = n;
        } else {
            throw std::runtime_error("Nieobsługiwany argument pomocnika ZONOS3-Mini: " + key);
        }
    }
    if (!out.serve) throw std::runtime_error("Wymagana flaga --serve");
    if (out.model_dir.empty() || !out.model_dir.is_absolute())
        throw std::runtime_error("Wymagana bezwzględna ścieżka --model-dir");
    if (out.voices_dir.empty() || !out.voices_dir.is_absolute())
        throw std::runtime_error("Wymagana bezwzględna ścieżka --voices-dir");
    if (out.laci_pl.empty() || !out.laci_pl.is_absolute())
        throw std::runtime_error("Wymagana bezwzględna ścieżka --laci-pl");
    return out;
}

bool is_regular_no_symlink(const std::filesystem::path &path) {
    std::error_code ec;
    const auto status = std::filesystem::symlink_status(path, ec);
    return !ec && std::filesystem::is_regular_file(status);
}

void stop_server(zonos3_server_ctl &ctl) {
    if (httplib::Server *svr = ctl.svr.load()) {
        svr->stop();
    }
}

}  // namespace

int main(int argc, char **argv) {
    try {
        if (argc == 2 && std::string(argv[1]) == "--version") {
            std::cout << "desk-zonos3-helper 1 (local ZONOS3-Mini, GGUF, " DESK_ZONOS3_BACKEND ")\n";
            return 0;
        }
        if (argc == 2 && std::string(argv[1]) == "--license") {
            std::cout.write(reinterpret_cast<const char *>(DESK_ZONOS3_LICENSES),
                            static_cast<std::streamsize>(DESK_ZONOS3_LICENSES_LEN));
            return 0;
        }

        const Options opts = parse_args(argc, argv);
        const auto backbone = opts.model_dir / "backbone-ptq-edit.gguf";
        const auto zac = opts.model_dir / "zac-keep2.gguf";
        if (!is_regular_no_symlink(backbone) || !is_regular_no_symlink(zac)) {
            throw std::runtime_error("Brak pełnych wag ZONOS3-Mini (backbone-ptq-edit.gguf i zac-keep2.gguf)");
        }
        if (!is_regular_no_symlink(opts.laci_pl)) {
            throw std::runtime_error("Brak pliku głów LACI dla języka polskiego");
        }

        std::vector<std::string> owned_args = {
            argv[0],
            backbone.string(),
            "--zac", zac.string(),
            "--host", "127.0.0.1",
            "--port", "0",
            "--batch", "1",
            "--zac-threads", std::to_string(opts.threads),
            "--stream-decode-default", "prefix",
            "--tts-default-voices-dir", opts.voices_dir.string(),
            "--laci-heads", "pl=" + opts.laci_pl.string(),
            "--reference-idle-unload", "0",
        };
        if (opts.use_gpu) {
            owned_args.push_back("--gpu");
        } else {
            owned_args.push_back("--cpu");
            owned_args.push_back("--zac-cpu");
        }

        std::vector<char *> server_argv;
        server_argv.reserve(owned_args.size() + 1);
        for (auto &arg : owned_args) server_argv.push_back(arg.data());
        server_argv.push_back(nullptr);

        zonos3_server_ctl ctl;
        std::atomic<int> server_rc{0};
        std::thread server_thread([&] {
            server_rc.store(zonos3_server_main(static_cast<int>(owned_args.size()), server_argv.data(), &ctl));
        });

        while (ctl.port.load() == 0 && !ctl.failed.load()) {
            std::this_thread::sleep_for(std::chrono::milliseconds(10));
        }
        if (ctl.failed.load() || ctl.port.load() <= 0) {
            if (server_thread.joinable()) server_thread.join();
            std::cerr << "Pomocnik ZONOS3-Mini nie uruchomił serwera lokalnego\n";
            return server_rc.load() != 0 ? server_rc.load() : 1;
        }

        std::cout << "{\"port\":" << ctl.port.load() << "}\n" << std::flush;

        // Watch parent stdin: EOF (parent exit or crash) or {"op":"shutdown"} stops the helper.
        std::string line;
        while (std::getline(std::cin, line)) {
            if (line.find("\"shutdown\"") != std::string::npos) {
                break;
            }
        }

        stop_server(ctl);

        // Hard safety net: never leave an orphaned process if a long decode blocks shutdown.
        std::atomic<bool> joined{false};
        std::thread watchdog([&] {
            for (int i = 0; i < 30; ++i) {
                if (joined.load()) return;
                std::this_thread::sleep_for(std::chrono::milliseconds(50));
            }
            if (!joined.load()) std::_Exit(0);
        });
        watchdog.detach();

        if (server_thread.joinable()) server_thread.join();
        joined.store(true);
        return server_rc.load();
    } catch (const std::exception &error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
