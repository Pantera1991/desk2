cmake_minimum_required(VERSION 3.20)
project(desk_zonos3_helper LANGUAGES C CXX)

if(NOT DEFINED ZONOS3_SOURCE)
  message(FATAL_ERROR "Build with scripts/zonos3-helper.mjs")
endif()

set(CMAKE_C_STANDARD 11)
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(BUILD_SHARED_LIBS OFF CACHE BOOL "" FORCE)
set(BUILD_TESTING OFF CACHE BOOL "" FORCE)
set(ZONOS3_APP OFF CACHE BOOL "" FORCE)
set(GGML_BUILD_TESTS OFF CACHE BOOL "" FORCE)
set(GGML_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)
set(GGML_NATIVE OFF CACHE BOOL "" FORCE)
set(GGML_CUDA OFF CACHE BOOL "" FORCE)
set(GGML_VULKAN OFF CACHE BOOL "" FORCE)
set(GGML_SYCL OFF CACHE BOOL "" FORCE)
set(GGML_HIP OFF CACHE BOOL "" FORCE)

if(APPLE)
  set(GGML_METAL ON CACHE BOOL "" FORCE)
  set(GGML_METAL_EMBED_LIBRARY ON CACHE BOOL "" FORCE)
  set(CMAKE_OSX_DEPLOYMENT_TARGET "13.3" CACHE STRING "" FORCE)
else()
  set(GGML_METAL OFF CACHE BOOL "" FORCE)
endif()

add_subdirectory("${ZONOS3_SOURCE}/servers/ggml" zonos3_upstream EXCLUDE_FROM_ALL)

# Embed upstream MIT / Apache-2.0 / OpenLDAP license notices into --license output.
set(_desk_notice_text "")
foreach(_pair
  "ZONOS3-Mini (MIT)|${ZONOS3_SOURCE}/LICENSE"
  "ggml (MIT)|${ZONOS3_SOURCE}/servers/ggml/ggml/LICENSE"
  "zyphra-textnorm (MIT / Apache-2.0 / Unicode-3.0)|${ZONOS3_SOURCE}/third_party/zyphra-textnorm/LICENSE"
  "zyphra-textnorm NOTICE|${ZONOS3_SOURCE}/third_party/zyphra-textnorm/NOTICE"
)
  string(REPLACE "|" ";" _parts "${_pair}")
  list(GET _parts 0 _title)
  list(GET _parts 1 _file)
  if(EXISTS "${_file}")
    file(READ "${_file}" _content)
    string(APPEND _desk_notice_text "=== ${_title} ===\n${_content}\n\n")
  endif()
endforeach()
string(APPEND _desk_notice_text
  "=== Vendored C++ libraries in ZONOS3-Mini ===\n"
  "- nlohmann/json: MIT License\n"
  "- yhirose/cpp-httplib: MIT License\n"
  "- pboettch/json-schema-validator: MIT License\n"
  "- OpenLDAP LMDB 0.9.36: OpenLDAP Public License (BSD-style permissive)\n\n"
  "=== ZONOS3-Mini Model Weights (downloaded separately on demand) ===\n"
  "Zyphra/ZONOS3-Mini weights (backbone-ptq-edit.gguf, zac-keep2.gguf) and derived\n"
  "synthetic Polish voice profiles are licensed under Apache License 2.0.\n"
)

file(WRITE "${CMAKE_CURRENT_BINARY_DIR}/zonos3-notices.txt" "${_desk_notice_text}")
file(READ "${CMAKE_CURRENT_BINARY_DIR}/zonos3-notices.txt" _notice_hex HEX)
string(LENGTH "${_notice_hex}" _notice_hex_len)
math(EXPR _notice_len "${_notice_hex_len} / 2")
string(REGEX REPLACE "([0-9a-f][0-9a-f])" "0x\\1," _notice_bytes "${_notice_hex}")
file(WRITE "${CMAKE_CURRENT_BINARY_DIR}/generated/desk-zonos3-licenses.h"
  "#pragma once\n"
  "#include <cstddef>\n"
  "static const unsigned char DESK_ZONOS3_LICENSES[] = {${_notice_bytes}0x00};\n"
  "static const size_t DESK_ZONOS3_LICENSES_LEN = ${_notice_len};\n"
)

add_executable(zonos3-tts-helper
  main.cpp
  "${ZONOS3_SOURCE}/servers/ggml/src/server/main.cpp"
)
target_compile_definitions(zonos3-tts-helper PRIVATE ZONOS3_APP_EMBED)
target_compile_features(zonos3-tts-helper PRIVATE cxx_std_17)
target_include_directories(zonos3-tts-helper PRIVATE
  "${CMAKE_CURRENT_BINARY_DIR}/generated"
  "${ZONOS3_SOURCE}/servers/ggml/src"
  "${ZONOS3_SOURCE}/servers/ggml/vendor"
  "${ZONOS3_SOURCE}/servers/ggml/ggml/include"
)
target_link_libraries(zonos3-tts-helper PRIVATE zonos3-server-core)
if(WIN32)
  target_link_libraries(zonos3-tts-helper PRIVATE ws2_32)
endif()
