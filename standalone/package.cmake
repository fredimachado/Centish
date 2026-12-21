# Both local builds and CI use the same immutable Soundor standalone-app snapshot.
cmake_minimum_required(VERSION 3.25)
file(REAL_PATH "${CMAKE_CURRENT_LIST_DIR}/.." root)
set(PLAYER_BUNDLE "${root}/.soundor/dist/vst3/Centish.vst3")
if(NOT IS_DIRECTORY "${PLAYER_BUNDLE}")
  message(FATAL_ERROR "Build the release VST3 first with npm run build:vst3")
endif()

set(revision "6d3cde809acf7abd756d33b42ff06dcb11e10974")
set(archive "${root}/work/soundor-${revision}.tar.gz")
file(MAKE_DIRECTORY "${root}/work")
file(DOWNLOAD "https://codeload.github.com/fredimachado/soundor/tar.gz/${revision}"
  "${archive}" TLS_VERIFY ON
  EXPECTED_HASH SHA256=c47c16df94f11a1e5d267804bf3cd0e74b9a12eec9e560bcf4af155f7a901f3d)
set(source "soundor-${revision}/hosts/vst3-host")
file(ARCHIVE_EXTRACT INPUT "${archive}" DESTINATION "${root}/work" PATTERNS "${source}/*")

set(PLAYER_NAME "Centish Live")
set(PLAYER_TOOLBAR ON)
set(PLAYER_FRAMES 128)
string(SUBSTRING "${revision}" 0 12 short_revision)
set(PLAYER_BUILD "${root}/work/player-${short_revision}")
set(PLAYER_OUT "${PLAYER_BUILD}/packages")
if(CMAKE_HOST_WIN32)
  set(PLAYER_ICON "${root}/assets/centish.ico")
  set(guide "Quick start.txt")
elseif(CMAKE_HOST_APPLE)
  set(PLAYER_ICON "${root}/assets/centish.icns")
  set(guide "Quick start macOS.txt")
else()
  set(guide "Quick start Linux.txt")
endif()

# The packager builds the host, stages its licenses and checks the bundled
# plugin without opening a device. It leaves the checked app in ${folder}.
include("${root}/work/${source}/cmake/Standalone.cmake")
set(stage "${root}/staging/Centish")
if(NOT IS_DIRECTORY "${folder}")
  message(FATAL_ERROR "Soundor did not produce a standalone app")
endif()
file(REMOVE_RECURSE "${stage}")
file(MAKE_DIRECTORY "${stage}")
if(CMAKE_HOST_APPLE)
  file(COPY "${folder}" DESTINATION "${stage}")
else()
  file(COPY "${folder}/" DESTINATION "${stage}")
  if(CMAKE_HOST_WIN32)
    execute_process(COMMAND "${stage}/Centish Live.exe" --check
      WORKING_DIRECTORY "${stage}" TIMEOUT 30 COMMAND_ERROR_IS_FATAL ANY)
  else()
    file(COPY "${root}/assets/centish.png" DESTINATION "${stage}")
  endif()
endif()
file(COPY_FILE "${root}/standalone/${guide}" "${stage}/Quick start.txt")
file(WRITE "${stage}/Source.txt"
  "Centish: https://github.com/fredimachado/Centish\n"
  "Soundor player and dependency build scripts: https://github.com/fredimachado/soundor/tree/${revision}/hosts/vst3-host\n")
