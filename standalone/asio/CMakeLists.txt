cmake_minimum_required(VERSION 3.22)
project(CentishLive VERSION 0.1.0 LANGUAGES C CXX)
if(APPLE)
  enable_language(OBJC OBJCXX)
endif()

# Keep the host separate from the Soundor plug-in. No DSP lives here.
# Windows plays through ASIO, macOS through CoreAudio and Linux through ALSA.
include(FetchContent)
set(JUCE_MODULES_ONLY ON CACHE BOOL "" FORCE)
FetchContent_Declare(juce
    GIT_REPOSITORY https://github.com/juce-framework/JUCE.git
    GIT_TAG 70ab2dbca5af5768dea1c1c2de71cff9f74e7c85)
FetchContent_MakeAvailable(juce)

set(assets "${CMAKE_CURRENT_SOURCE_DIR}/../../assets")
if(WIN32)
  add_executable(CentishLive WIN32 main.cpp Live.rc)
  target_include_directories(CentishLive PRIVATE "${assets}")
elseif(APPLE)
  add_executable(CentishLive MACOSX_BUNDLE main.cpp "${assets}/centish.icns")
  set_source_files_properties("${assets}/centish.icns" PROPERTIES MACOSX_PACKAGE_LOCATION Resources)
else()
  add_executable(CentishLive main.cpp)
endif()
target_compile_features(CentishLive PRIVATE cxx_std_20)
target_compile_definitions(CentishLive PRIVATE
    JUCE_GLOBAL_MODULE_SETTINGS_INCLUDED=1 JUCE_STANDALONE_APPLICATION=1
    JUCE_PLUGINHOST_VST3=1 JUCE_PLUGINHOST_VST=0
    JUCE_WEB_BROWSER=0 JUCE_USE_CURL=0)
target_link_libraries(CentishLive PRIVATE juce::juce_audio_processors juce::juce_audio_devices)
set_target_properties(CentishLive PROPERTIES OUTPUT_NAME "Centish Live")

if(WIN32)
  target_compile_definitions(CentishLive PRIVATE
      JUCE_ASIO=1 JUCE_WIN_PER_MONITOR_DPI_AWARE=1 NOMINMAX WIN32_LEAN_AND_MEAN UNICODE _UNICODE)
  target_compile_options(CentishLive PRIVATE /MP6 /bigobj /utf-8)
  set_target_properties(CentishLive PROPERTIES MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")
elseif(APPLE)
  # macOS asks for the microphone only when the app declares why it needs it.
  set_target_properties(CentishLive PROPERTIES
      MACOSX_BUNDLE_INFO_PLIST ${CMAKE_CURRENT_SOURCE_DIR}/Info.plist.in
      MACOSX_BUNDLE_BUNDLE_NAME "Centish Live"
      MACOSX_BUNDLE_GUI_IDENTIFIER "com.centish.live"
      MACOSX_BUNDLE_BUNDLE_VERSION ${PROJECT_VERSION}
      MACOSX_BUNDLE_SHORT_VERSION_STRING ${PROJECT_VERSION})
endif()
