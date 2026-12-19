cmake_minimum_required(VERSION 3.22)
project(CentishLive VERSION 0.1.0 LANGUAGES C CXX)
if(NOT WIN32)
  message(FATAL_ERROR "This host uses Windows ASIO")
endif()

# Keep the host separate from the Soundor plug-in. No DSP lives here.
include(FetchContent)
set(JUCE_MODULES_ONLY ON CACHE BOOL "" FORCE)
FetchContent_Declare(juce
    GIT_REPOSITORY https://github.com/juce-framework/JUCE.git
    GIT_TAG 70ab2dbca5af5768dea1c1c2de71cff9f74e7c85)
FetchContent_MakeAvailable(juce)
add_executable(CentishLive WIN32 main.cpp)
target_compile_features(CentishLive PRIVATE cxx_std_20)
target_compile_definitions(CentishLive PRIVATE
    JUCE_GLOBAL_MODULE_SETTINGS_INCLUDED=1 JUCE_STANDALONE_APPLICATION=1
    JUCE_PLUGINHOST_VST3=1 JUCE_PLUGINHOST_VST=0 JUCE_ASIO=1
    JUCE_WEB_BROWSER=0 JUCE_USE_CURL=0 JUCE_WIN_PER_MONITOR_DPI_AWARE=1
    NOMINMAX WIN32_LEAN_AND_MEAN UNICODE _UNICODE)
target_compile_options(CentishLive PRIVATE /MP6 /bigobj /utf-8)
target_link_libraries(CentishLive PRIVATE juce::juce_audio_processors juce::juce_audio_devices)
set_target_properties(CentishLive PROPERTIES OUTPUT_NAME "Centish Live"
    MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")
