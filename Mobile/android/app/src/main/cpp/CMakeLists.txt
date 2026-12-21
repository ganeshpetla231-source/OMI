# OMI on-device language model: llama.cpp (static) + the JNI bridge used by OmiLlmPlugin.
cmake_minimum_required(VERSION 3.22.1)
project(omi_llm C CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

if(NOT DEFINED OMI_LLAMA_DIR)
  set(OMI_LLAMA_DIR "${CMAKE_CURRENT_SOURCE_DIR}/../../../../../native-deps/llama.cpp")
endif()

set(BUILD_SHARED_LIBS OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_TESTS OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_TOOLS OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_SERVER OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_COMMON OFF CACHE BOOL "" FORCE)
set(LLAMA_CURL OFF CACHE BOOL "" FORCE)
set(GGML_OPENMP OFF CACHE BOOL "" FORCE)
set(GGML_NATIVE OFF CACHE BOOL "" FORCE)
set(GGML_LLAMAFILE ON CACHE BOOL "" FORCE)

if(ANDROID_ABI STREQUAL "arm64-v8a")
  # ARMv8.2 dot-product instructions (2018+ phones) make 4-bit inference about twice as fast.
  set(GGML_CPU_ARM_ARCH "armv8.2-a+dotprod+fp16" CACHE STRING "" FORCE)
elseif(ANDROID_ABI STREQUAL "x86_64")
  # Emulator builds only.
  set(GGML_AVX ON CACHE BOOL "" FORCE)
  set(GGML_AVX2 ON CACHE BOOL "" FORCE)
  set(GGML_FMA ON CACHE BOOL "" FORCE)
  set(GGML_F16C ON CACHE BOOL "" FORCE)
endif()

add_subdirectory(${OMI_LLAMA_DIR} llama-build EXCLUDE_FROM_ALL)

add_library(omi_llm SHARED omi_llm.cpp)
target_link_libraries(omi_llm PRIVATE llama ggml android log)
target_compile_options(omi_llm PRIVATE -O3 -fvisibility=hidden)
target_link_options(omi_llm PRIVATE -Wl,--gc-sections -Wl,-z,max-page-size=16384)
